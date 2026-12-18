import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../theme/app_theme.dart';
import '../widgets/nt_ui.dart';
import '../providers/auth_provider.dart';
import '../services/api_service.dart';
import '../utils/languages.dart';

/// "Choose Your Language".
///
/// Chat language (default): PATCH /api/auth/me { preferredLanguage } — any of
/// the languages chat can translate (23). Shown once right after the first
/// login ([firstRun]) and from Settings → Chat language.
///
/// Call language ([forCalls]): PATCH /api/auth/me { callLanguage } — only the
/// languages that can be spoken on a call (the server's voice-ready list).
/// Odia, Italian and Dutch are chat-only, so they never appear here.
class LanguagePreferencesScreen extends StatefulWidget {
  final bool firstRun;
  /// Preselected language (e.g. the one picked on the login screen).
  final String? initialCode;
  final bool forCalls;
  const LanguagePreferencesScreen({super.key, this.firstRun = false, this.initialCode, this.forCalls = false});

  /// The language calls use for [user] now: their saved call language, else
  /// the server's resolved one. Null when they must choose one.
  static String? effectiveCallLanguage(Map<String, dynamic>? user) {
    final saved = user?['callLanguage']?.toString();
    if (saved != null && saved.isNotEmpty) return saved;
    if (user != null && user.containsKey('effectiveCallLanguage')) {
      final eff = user['effectiveCallLanguage']?.toString();
      return (eff == null || eff.isEmpty) ? null : eff;
    }
    // Server without call languages: calls follow the chat language.
    return user?['preferredLanguage']?.toString();
  }

  static const _chosenKey = 'language_chosen_v1';
  static const _pendingKey = 'language_pending_v1';

  /// Built-in list, used when the server list can't be loaded (and before login).
  static const fallbackCodes = ['en', 'hi', 'te', 'ta', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa', 'or', 'ur', 'es', 'fr', 'de', 'ar', 'ja', 'ko', 'zh', 'pt', 'ru', 'it', 'nl'];

  /// Language picked on the login screen, before there is an account to save it to.
  static Future<String?> pendingChoice() async {
    try {
      return (await SharedPreferences.getInstance()).getString(_pendingKey);
    } catch (_) {
      return null;
    }
  }

  static Future<void> setPendingChoice(String code) async {
    try {
      await (await SharedPreferences.getInstance()).setString(_pendingKey, code);
    } catch (_) {}
  }

  /// After the first login: saves the language picked on the login screen to the
  /// account. True when saved (the first-run language step can then be skipped).
  static Future<bool> applyPendingChoice(AuthProvider auth) async {
    final code = await pendingChoice();
    if (code == null) return false;
    try {
      await ApiService.patch('/api/auth/me', {'preferredLanguage': code});
      await auth.fetchProfile();
      await _markChosen();
      await (await SharedPreferences.getInstance()).remove(_pendingKey);
      return true;
    } catch (_) {
      return false;
    }
  }

  /// True when this device hasn't shown the first-run language step yet.
  static Future<bool> needsFirstRunChoice() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return !(prefs.getBool(_chosenKey) ?? false);
    } catch (_) {
      return false;
    }
  }

  static Future<void> _markChosen() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_chosenKey, true);
    } catch (_) {}
  }

  @override
  State<LanguagePreferencesScreen> createState() => _LanguagePreferencesScreenState();
}

class _LanguagePreferencesScreenState extends State<LanguagePreferencesScreen> {
  List<String> _codes = [];
  bool _loading = true;
  bool _loadFailed = false;
  bool _saving = false;
  String _query = '';
  String? _selected;

  @override
  void initState() {
    super.initState();
    final user = context.read<AuthProvider>().user;
    _selected = widget.initialCode ??
        user?[widget.forCalls ? 'callLanguage' : 'preferredLanguage']?.toString();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _loadFailed = false;
    });
    try {
      // include=text: every language chat can translate (23), each with a voice flag.
      final res = await ApiService.get('/api/group-chats/languages?include=text') as List;
      final all = res.cast<Map>();
      _codes = (widget.forCalls ? all.where((l) => l['voice'] == true) : all).map((l) => l['code'].toString()).toList();
      if (widget.forCalls && _codes.isEmpty) _loadFailed = true;
    } catch (_) {
      if (widget.forCalls) {
        // No built-in list for calls: never offer a language whose voice isn't verified.
        _codes = [];
        _loadFailed = true;
      } else {
        // Chat: fall back to the built-in list so the step never blocks the user.
        _codes = LanguagePreferencesScreen.fallbackCodes;
      }
    }
    if (widget.forCalls && _selected != null && !_codes.contains(_selected)) _selected = null;
    if (mounted) setState(() => _loading = false);
  }

  Future<void> _continue() async {
    final code = _selected;
    if (code == null) return;
    setState(() => _saving = true);
    try {
      final auth = context.read<AuthProvider>();
      final Map<String, dynamic> body;
      if (widget.forCalls) {
        body = {'callLanguage': code};
      } else {
        body = {'preferredLanguage': code};
        // Changing the chat language must not silently change the call
        // language: someone whose calls followed their old chat language
        // keeps it for calls. (First run sets both from one choice.)
        final user = auth.user;
        final saved = user?['callLanguage']?.toString();
        final current = user?['effectiveCallLanguage']?.toString();
        final oldChat = user?['preferredLanguage']?.toString();
        if (!widget.firstRun && (saved == null || saved.isEmpty) && current != null && current.isNotEmpty &&
            current != 'auto' && oldChat != null && oldChat != code) {
          body['callLanguage'] = current;
        }
      }
      final res = await ApiService.patch('/api/auth/me', body);
      if (!mounted) return;
      await auth.fetchProfile();
      if (!widget.forCalls) {
        await LanguagePreferencesScreen._markChosen();
        try {
          await (await SharedPreferences.getInstance()).remove(LanguagePreferencesScreen._pendingKey);
        } catch (_) {}
      }
      if (!mounted) return;
      // A chat-only language (Odia, Italian, Dutch) can't be spoken on calls:
      // ask for a call language now rather than at the first call.
      final needsCallLanguage = !widget.forCalls && res['callLanguageRequired'] == true;
      // pop(), not maybePop(): on first run this screen blocks the back button
      // (PopScope canPop: false), which also blocks maybePop().
      if (needsCallLanguage) {
        await Navigator.of(context).pushReplacement(
            MaterialPageRoute(builder: (_) => const LanguagePreferencesScreen(forCalls: true)));
      } else {
        Navigator.of(context).pop(true);
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not save your language. Please try again.')));
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final q = _query.trim().toLowerCase();
    final visible = _codes.map(Languages.of).where((l) {
      return q.isEmpty || l.name.toLowerCase().contains(q) || l.native.toLowerCase().contains(q);
    }).toList();

    return PopScope(
      canPop: !widget.firstRun,
      child: Scaffold(
        backgroundColor: AppColors.background,
        appBar: AppBar(automaticallyImplyLeading: !widget.firstRun, toolbarHeight: widget.firstRun ? 24 : null),
        body: SafeArea(
          top: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 4, 24, 0),
                child: Text(widget.forCalls ? 'Call language' : (widget.firstRun ? 'Choose your language' : 'Chat language'),
                    style: TextStyle(color: AppColors.ink, fontSize: widget.firstRun ? 28 : 22, fontWeight: widget.firstRun ? FontWeight.w600 : FontWeight.w600, height: 1.2, letterSpacing: widget.firstRun ? -0.4 : 0)),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 10, 24, 16),
                child: Text(
                    widget.forCalls
                        ? 'The language you speak and hear on calls. Only languages that work for calls are shown.'
                        : 'Pick the language you want to read your chats in. What you say is detected automatically, even when you mix languages.',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.45)),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 24),
                child: TextField(
                  onChanged: (v) => setState(() => _query = v),
                  decoration: InputDecoration(
                    prefixIcon: Icon(Icons.search, color: AppColors.textMuted),
                    isDense: true,
                    contentPadding: NtSearch.padding,
                    prefixIconConstraints: NtSearch.iconBox,
                    border: NtSearch.border(AppColors.border),
                    enabledBorder: NtSearch.border(AppColors.border),
                    focusedBorder: NtSearch.border(AppColors.cyan, 1.5),
                    hintText: 'Search languages...',
                  ),
                ),
              ),
              const SizedBox(height: 8),
              Expanded(
                child: _loading
                    ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
                    : _loadFailed
                        ? Center(
                            child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
                              Text("Couldn't load call languages.", style: TextStyle(color: AppColors.textSecondary)),
                              TextButton(onPressed: _load, child: const Text('Try again')),
                            ])),
                          )
                        : visible.isEmpty
                        ? Center(child: Text('No language matches your search', style: TextStyle(color: AppColors.textMuted)))
                        : ListView.separated(
                            padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
                            itemCount: visible.length,
                            separatorBuilder: (_, __) => const Divider(height: 1, indent: 72, endIndent: 8),
                            itemBuilder: (_, i) => _tile(visible[i]),
                          ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 8, 24, 20),
                child: ElevatedButton(
                  onPressed: _selected == null || _saving ? null : _continue,
                  child: _saving
                      ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.onAccent))
                      : Text(widget.firstRun ? 'Continue' : 'Save'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _tile(LanguageInfo lang) {
    final selected = lang.code == _selected;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => setState(() => _selected = lang.code),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
        decoration: BoxDecoration(
          color: selected ? AppColors.blueTint : null,
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          children: [
            Container(
              width: 44,
              height: 44,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: AppColors.surfaceElevated, shape: BoxShape.circle, border: Border.all(color: AppColors.border)),
              child: Text(lang.flag, style: const TextStyle(fontSize: 22)),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(lang.name, style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w600)),
                  if (lang.native != lang.name)
                    Text(lang.native, style: TextStyle(color: AppColors.textSecondary, fontSize: 14)),
                ],
              ),
            ),
            if (selected) ...[
              Text('Selected', style: TextStyle(color: AppColors.cyan, fontSize: 13, fontWeight: FontWeight.w600)),
              const SizedBox(width: 8),
              Icon(Icons.check_circle, color: AppColors.cyan, size: 24),
            ] else
              Icon(Icons.radio_button_unchecked, color: AppColors.borderBright, size: 24),
          ],
        ),
      ),
    );
  }
}
