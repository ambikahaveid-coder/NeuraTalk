import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../theme/app_theme.dart';
import '../providers/auth_provider.dart';
import '../services/api_service.dart';
import '../utils/external_link.dart';
import '../utils/languages.dart';
import 'profile_screen.dart';
import 'notifications_settings_screen.dart';
import 'language_preferences_screen.dart';
import 'translation_settings_screen.dart';
import 'calls_settings_screen.dart';
import 'privacy_screen.dart';
import 'teams_screen.dart';
import 'wallet_screen.dart';
import 'voice_clone_screen.dart';
import '../services/call_readiness.dart';
import '../widgets/chat_extras.dart';
import 'linked_devices_screen.dart';
import '../services/passkeys.dart';
import '../utils/phone_format.dart';
import '../widgets/nt_ui.dart';
import 'assistant_screen.dart';

/// "More" tab — Settings (brand mockup 12).
class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  Future<void> _openWebPage(BuildContext context, String path) async {
    final opened = await ExternalLink.open('${ApiService.baseUrl}$path');
    if (!opened && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not open this page. Visit neuratalk.in$path instead.')),
      );
    }
  }

  void _go(BuildContext context, Widget screen) => Navigator.push(context, MaterialPageRoute(builder: (_) => screen));

  static bool isBusiness(Map<String, dynamic>? user) {
    final role = user?['role']?.toString() ?? '';
    return role == 'company_admin' || role == 'super_admin' || role == 'agent' || user?['organizationId'] != null;
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user;
    final lang = Languages.of(user?['preferredLanguage']?.toString());
    final callCode = LanguagePreferencesScreen.effectiveCallLanguage(user);
    final callSubtitle = callCode == null
        ? 'Choose one to make calls'
        : callCode == 'auto'
            ? 'Detected automatically'
            : 'You speak ${Languages.of(callCode).name} on calls';
    final rows = <_Row>[
      _Row(Icons.person_outline, 'Account', 'Profile, plan and minutes', () => _go(context, const ProfileScreen())),
      _Row(Icons.language, 'Chat language', 'Messages in ${lang.name}', () => _go(context, const LanguagePreferencesScreen())),
      _Row(Icons.record_voice_over_outlined, 'Call language', callSubtitle, () => _go(context, const LanguagePreferencesScreen(forCalls: true))),
      _Row(Icons.translate, 'Translation', 'Auto-translate chats and calls', () => _go(context, const TranslationSettingsScreen())),
      _Row(Icons.support_agent, 'My AI assistant', 'Answers chats and calls when you are busy', () => _go(context, const AssistantScreen())),
      _Row(Icons.workspace_premium_outlined, 'Subscription', 'Plans and minutes', () => _go(context, const WalletScreen())),
      _Row(Icons.dark_mode_outlined, 'Appearance', _appearanceLabel(context.watch<ThemeController>().mode), () => _pickAppearance(context)),
      _Row(Icons.notifications_none, 'Notifications', 'Messages and calls', () => _go(context, const NotificationsSettingsScreen())),
      _Row(Icons.call_outlined, 'Calls', 'Microphone and call audio', () => _go(context, const CallsSettingsScreen())),
      _Row(Icons.shield_outlined, 'Privacy', 'Last seen, read receipts, blocked contacts', () => _go(context, const PrivacyScreen())),
      _Row(Icons.devices_other, 'Linked devices', 'Use NeuraTalk on your computer; sign devices out', () => _go(context, const LinkedDevicesScreen())),
      _Row(Icons.fingerprint, 'Passkeys', 'Sign in with fingerprint or face instead of a code', () => _go(context, const PasskeysScreen())),
      _Row(Icons.star_outline, 'Starred messages', 'Messages you starred in any chat', () => _go(context, const StarredMessagesScreen())),
      _Row(Icons.record_voice_over_outlined, 'Your voice', 'Translated calls in your own voice', () => _go(context, const VoiceCloneScreen())),
      _Row(Icons.ring_volume_outlined, 'Calls when the app is closed', 'Allow notifications, full-screen calls, no battery limit', () => CallReadiness.ensure(context, force: true)),
      if (isBusiness(user)) _Row(Icons.groups_outlined, 'Teams', 'Your organisation\'s teams', () => _go(context, const TeamsScreen())),
      _Row(Icons.help_outline, 'Help and support', 'FAQs, contact us', () => _openWebPage(context, '/help')),
      _Row(Icons.description_outlined, 'Terms and privacy policy', 'How we handle your data', () => _openWebPage(context, '/privacy')),
    ];

    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            Padding(
              padding: EdgeInsets.fromLTRB(20, 16, 20, 12),
              child: Text('Me', style: TextStyle(color: AppColors.ink, fontSize: 30, fontWeight: FontWeight.w800, letterSpacing: -0.5)),
            ),
            _ProfileCard(user: user, onTap: () => _go(context, const ProfileScreen())),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 18, 20, 4),
              child: Text('SETTINGS', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.8)),
            ),
            for (var i = 0; i < rows.length; i++) ...[
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
                leading: Container(
                  width: 44,
                  height: 44,
                  decoration: BoxDecoration(borderRadius: BorderRadius.circular(13), color: AppColors.blueTint),
                  child: Icon(rows[i].icon, color: AppColors.cyan, size: 22),
                ),
                title: Text(rows[i].title, style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w600)),
                subtitle: Text(rows[i].subtitle, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5)),
                trailing: Icon(Icons.chevron_right, color: AppColors.textMuted),
                onTap: rows[i].onTap,
              ),
              if (i < rows.length - 1) const Divider(height: 1, indent: 84, endIndent: 20),
            ],
            const SizedBox(height: 12),
            ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
              leading: Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(shape: BoxShape.circle, color: AppColors.red.withValues(alpha: 0.08)),
                child: const Icon(Icons.logout, color: AppColors.red, size: 22),
              ),
              title: const Text('Logout', style: TextStyle(color: AppColors.red, fontSize: 16, fontWeight: FontWeight.w700)),
              onTap: () => confirmLogout(context),
            ),
            const SizedBox(height: 12),
            Center(child: Text('NeuraTalk v2.0.0 · Mindwhile IT Solutions', style: TextStyle(color: AppColors.textMuted, fontSize: 13))),
          ],
        ),
      ),
    );
  }

  static String _appearanceLabel(ThemeMode mode) => switch (mode) {
        ThemeMode.light => 'Light',
        ThemeMode.dark => 'Dark',
        ThemeMode.system => 'Same as phone (System)',
      };

  Future<void> _pickAppearance(BuildContext context) async {
    final controller = context.read<ThemeController>();
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text('Appearance', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
            ),
            for (final (mode, icon) in const [
              (ThemeMode.light, Icons.light_mode_outlined),
              (ThemeMode.dark, Icons.dark_mode_outlined),
              (ThemeMode.system, Icons.settings_suggest_outlined),
            ])
              ListTile(
                leading: Icon(icon, color: AppColors.ink),
                title: Text(_appearanceLabel(mode)),
                trailing: controller.mode == mode ? Icon(Icons.check_circle, color: AppColors.cyan) : null,
                onTap: () {
                  controller.setMode(mode);
                  Navigator.pop(sheet);
                },
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  static Future<void> confirmLogout(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Log out?'),
        content: const Text('You will need your phone number and a new code to log back in.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Log out', style: TextStyle(color: AppColors.red))),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    await context.read<AuthProvider>().logout();
    if (!context.mounted) return;
    // Logged out: the app root (main.dart) now shows the login screen.
    Navigator.of(context, rootNavigator: true).popUntil((route) => route.isFirst);
  }
}

class _Row {
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  const _Row(this.icon, this.title, this.subtitle, this.onTap);
}

/// Your photo, name and number at the top of Me; opens your profile.
class _ProfileCard extends StatelessWidget {
  final Map<String, dynamic>? user;
  final VoidCallback onTap;
  const _ProfileCard({required this.user, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final contact = user?['phone'] != null ? prettyPhone(user?['phone']) : (user?['email'] ?? '').toString();
    final username = (user?['displayName'] ?? user?['username'] ?? '').toString();
    final name = username.isNotEmpty && username != contact ? username : 'Add your name';
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Material(
        color: Colors.transparent,
        child: Ink(
          decoration: BoxDecoration(gradient: AppColors.aiCardGradient, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
          child: InkWell(
            key: const Key('me-profile-card'),
            borderRadius: BorderRadius.circular(18),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(children: [
                NtAvatar(name: name == 'Add your name' ? contact : name, avatarUrl: user?['avatarUrl'] as String?, size: 60),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 3),
                    Text(contact, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 14.5)),
                  ]),
                ),
                Text('Profile', style: TextStyle(color: AppColors.isDark ? AppColors.cyan : AppColors.cyanDark, fontSize: 14.5, fontWeight: FontWeight.w600)),
                Icon(Icons.chevron_right, color: AppColors.isDark ? AppColors.cyan : AppColors.cyanDark),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
