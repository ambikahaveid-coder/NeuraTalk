import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../providers/personal_chat_provider.dart';
import '../theme/app_theme.dart';
import 'ai_hub_screen.dart';
import 'human_chat_list_screen.dart';
import 'calls_screen.dart';
import 'updates_screen.dart';
import 'settings_screen.dart';
import 'language_preferences_screen.dart';
import '../services/call_readiness.dart';
import '../services/voice_consent.dart';
import '../services/invite_links.dart';
import '../widgets/chat_wallpaper.dart';
import '../services/sim_binding.dart';
import '../services/live_location.dart';
import '../providers/auth_provider.dart';

class MainShell extends StatefulWidget {
  const MainShell({super.key});

  @override
  State<MainShell> createState() => _MainShellState();
}

class _MainShellState extends State<MainShell> with WidgetsBindingObserver {
  // Chats | Calls | AI | Updates | Me -- a messenger opens on its conversations.
  int _index = 0;
  final Set<int> _visited = {0};

  late final List<Widget> _screens = const [
    HumanChatListScreen(),
    CallsScreen(),
    // Built on first visit, so opening the app loads chats first.
    _LazyTab(index: 2, child: AiHubScreen()),
    _LazyTab(index: 3, child: UpdatesScreen()),
    SettingsScreen(),
  ];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // SIM binding: is this number's SIM still in the phone? (at start, on resume, at least daily)
    SimBinding.instance.start();
    // Live location shares that were running before the app closed keep going.
    LiveLocationService.instance.resume();
    // Chat wallpapers are kept on the server, the same on every device.
    WallpaperStore.instance.load(force: true);
    // A group invite link that opened the app (neuratalk.in/g/… or neuratalk://g/…).
    InviteLinks.instance.start();
    // First login on this device: ask which language to translate into (brand mockup 03).
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final needsLanguage = await LanguagePreferencesScreen.needsFirstRunChoice().catchError((_) => false);
      if (needsLanguage && mounted) {
        // Picked on the login screen: save it now instead of asking again.
        final pending = await LanguagePreferencesScreen.pendingChoice();
        final saved = mounted && pending != null && await LanguagePreferencesScreen.applyPendingChoice(context.read<AuthProvider>());
        if (!saved && mounted) {
          await Navigator.of(context).push(MaterialPageRoute(
            fullscreenDialog: true,
            builder: (_) => LanguagePreferencesScreen(firstRun: true, initialCode: pending),
          ));
        }
      }
      // One tap, once: translated words in your own voice. Asked here, before the first call,
      // because a question that pops up in the middle of a call gets "Not now".
      if (mounted) await VoiceConsent.askIfNeeded(context);
      // Then make sure calls can ring while the app is closed.
      if (mounted) await CallReadiness.ensure(context);
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    SimBinding.instance.stop();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) SimBinding.instance.onResume();
  }

  @override
  Widget build(BuildContext context) {
    final selected = AppColors.cyan;
    final unselected = AppColors.textSecondary;
    final unread = context.select<PersonalChatProvider, int>((p) => p.totalUnread);
    return Scaffold(
      body: Column(children: [
        SimBindingBanner(onSignInAgain: () => context.read<AuthProvider>().logout()),
        Expanded(
          child: _VisitedTabs(
            visited: _visited,
            child: IndexedStack(index: _index, children: _screens),
          ),
        ),
      ]),
      bottomNavigationBar: NavigationBarTheme(
        data: NavigationBarThemeData(
          backgroundColor: AppColors.background,
          indicatorColor: AppColors.blueTint,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          height: 70,
          labelTextStyle: WidgetStateProperty.resolveWith(
            (states) => TextStyle(
              fontFamily: 'Inter',
              fontSize: 12.5,
              fontWeight: states.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w500,
              color: states.contains(WidgetState.selected) ? selected : unselected,
            ),
          ),
          iconTheme: WidgetStateProperty.resolveWith(
            (states) => IconThemeData(
              size: 24,
              color: states.contains(WidgetState.selected) ? selected : unselected,
            ),
          ),
        ),
        child: DecoratedBox(
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: AppColors.border)),
          ),
          child: NavigationBar(
            selectedIndex: _index,
            onDestinationSelected: (i) => setState(() {
              _index = i;
              _visited.add(i);
            }),
            destinations: [
              NavigationDestination(
                icon: _withUnread(unread, const Icon(Icons.chat_bubble_outline_rounded)),
                selectedIcon: _withUnread(unread, const Icon(Icons.chat_bubble_rounded)),
                label: 'Chats',
              ),
              const NavigationDestination(icon: Icon(Icons.call_outlined), selectedIcon: Icon(Icons.call), label: 'Calls'),
              const NavigationDestination(icon: Icon(Icons.auto_awesome_outlined), selectedIcon: Icon(Icons.auto_awesome), label: 'AI'),
              // Status updates and channels.
              const NavigationDestination(icon: Icon(Icons.podcasts_outlined), selectedIcon: Icon(Icons.podcasts), label: 'Updates'),
              const NavigationDestination(icon: Icon(Icons.person_outline_rounded), selectedIcon: Icon(Icons.person_rounded), label: 'Me'),
            ],
          ),
        ),
      ),
    );
  }
}

/// Unread count on the Chats tab ("99+" past 99); nothing when all read.
Widget _withUnread(int unread, Widget icon) {
  if (unread <= 0) return icon;
  return Badge(
    label: Text(unread > 99 ? '99+' : '$unread', style: const TextStyle(fontWeight: FontWeight.w700)),
    backgroundColor: AppColors.cyan,
    textColor: AppColors.onAccent,
    child: icon,
  );
}

/// Shares which tabs have been opened with [_LazyTab]s below it.
class _VisitedTabs extends InheritedWidget {
  final Set<int> visited;
  const _VisitedTabs({required this.visited, required super.child});

  static Set<int> of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_VisitedTabs>()?.visited ?? const {};

  @override
  bool updateShouldNotify(_VisitedTabs oldWidget) => true;
}

class _LazyTab extends StatelessWidget {
  final int index;
  final Widget child;
  const _LazyTab({required this.index, required this.child});

  @override
  Widget build(BuildContext context) =>
      _VisitedTabs.of(context).contains(index) ? child : const SizedBox.shrink();
}
