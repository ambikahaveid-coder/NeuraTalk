import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';
import '../theme/app_theme.dart';
import '../providers/auth_provider.dart';
import '../services/api_service.dart';
import 'edit_profile_screen.dart';
import 'media_viewer_screen.dart';
import 'settings_screen.dart';
import 'teams_screen.dart';
import 'transcript_history_screen.dart';
import 'wallet_screen.dart';
import '../utils/phone_format.dart';

/// Profile / Subscription (brand mockup 13). Plan and minutes come from GET /api/billing/wallet.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  Map<String, dynamic>? _wallet;
  bool _walletFailed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final w = await ApiService.get('/api/billing/wallet');
      if (mounted && w is Map<String, dynamic>) setState(() => _wallet = w);
    } catch (_) {
      if (mounted) setState(() => _walletFailed = true);
    }
  }

  void _go(Widget screen) => Navigator.push(context, MaterialPageRoute(builder: (_) => screen));

  static String _date(dynamic raw) {
    final dt = DateTime.tryParse(raw?.toString() ?? '')?.toLocal();
    if (dt == null) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${dt.day} ${months[dt.month - 1]} ${dt.year}';
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user;
    final contact = user?['phone'] != null ? prettyPhone(user?['phone']) : (user?['email'] ?? '').toString();
    final username = (user?['username'] ?? '').toString();
    final hasName = username.isNotEmpty && username != contact;
    final avatarUrl = user?['avatarUrl'] as String?;
    final business = SettingsScreen.isBusiness(user);

    return Scaffold(
        backgroundColor: AppColors.background,
        appBar: AppBar(title: const Text('Profile')),
        body: RefreshIndicator(
          onRefresh: _load,
          color: AppColors.cyan,
          child: ListView(
            padding: EdgeInsets.zero,
            children: [
              // Photo, name and number on the plain page, like a contact card.
              const SizedBox(height: 8),
              Center(
                child: Semantics(
                  button: true,
                  label: avatarUrl != null ? 'Open photo' : 'Add a photo',
                  child: GestureDetector(
                    // Photo: open it full screen (zoomable). No photo yet: add one.
                    onTap: () => avatarUrl != null
                        ? _go(MediaViewerScreen(objectPath: avatarUrl, name: 'photo.jpg', title: hasName ? username : null))
                        : _go(const EditProfileScreen()),
                    child: CircleAvatar(
                      radius: 56,
                      backgroundColor: AppColors.blueTint,
                      backgroundImage: avatarUrl != null ? CachedNetworkImageProvider('${ApiService.baseUrl}$avatarUrl') : null,
                      child: avatarUrl == null
                          ? Text(hasName ? username.characters.first.toUpperCase() : '?',
                              style: TextStyle(color: AppColors.cyan, fontSize: 40, fontWeight: FontWeight.w600))
                          : null,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 24),
                child: Text(hasName ? username : 'Add your name', textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: AppColors.ink, fontSize: 22, fontWeight: FontWeight.w600)),
              ),
              const SizedBox(height: 4),
              Text(
                [business ? 'Business account' : 'Personal account', if (contact.isNotEmpty) contact].join(' · '),
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.textSecondary, fontSize: 15),
              ),
              const SizedBox(height: 24),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: _planCard()),
              const SizedBox(height: 16),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: _stats()),
              const SizedBox(height: 16),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Material(
                  color: AppColors.surface,
                  clipBehavior: Clip.antiAlias,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: AppColors.border)),
                  child: Column(
                    children: [
                      _row(Icons.workspace_premium_outlined, 'Plans and minutes', () => _go(const WalletScreen())),
                      const Divider(height: 1, indent: 60),
                      _row(Icons.edit_outlined, hasName ? 'Edit profile' : 'Add your name and photo', () => _go(const EditProfileScreen())),
                      const Divider(height: 1, indent: 60),
                      _row(Icons.history, 'Call history and transcripts', () => _go(const TranscriptHistoryScreen())),
                      const Divider(height: 1, indent: 60),
                      if (business) ...[
                        _row(Icons.groups_outlined, 'Teams', () => _go(const TeamsScreen())),
                        const Divider(height: 1, indent: 60),
                      ],
                      _row(Icons.person_add_alt_1_outlined, 'Invite friends', () {
                        Share.share("I use NeuraTalk for calls and chat translated live into my language. Try it: https://neuratalk.in");
                      }),
                      const Divider(height: 1, indent: 60),
                      ListTile(
                        leading: const Icon(Icons.logout, color: AppColors.red),
                        title: const Text('Log out', style: TextStyle(color: AppColors.red, fontWeight: FontWeight.w500)),
                        onTap: () => SettingsScreen.confirmLogout(context),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 32),
            ],
          ),
        ),
    );
  }

  Widget _planCard() {
    final sub = _wallet?['subscription'] as Map<String, dynamic>?;
    final active = sub != null;
    final title = _wallet == null
        ? (_walletFailed ? 'Plan unavailable' : 'Loading plan…')
        : (active ? (sub['planName']?.toString() ?? 'Active plan') : 'Free account');
    final subtitle = active
        ? (_date(sub['expiresAt']).isNotEmpty ? 'Valid till ${_date(sub['expiresAt'])}' : 'Active')
        : 'Choose a plan for more translated minutes';
    return Material(
      color: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: AppColors.border)),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _go(const WalletScreen()),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Icon(Icons.workspace_premium_outlined, color: AppColors.textSecondary, size: 24),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(subtitle, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5)),
                  ],
                ),
              ),
              if (active)
                const Text('Active', style: TextStyle(color: AppColors.green, fontSize: 14, fontWeight: FontWeight.w600))
              else if (_wallet != null)
                Text('Upgrade', style: TextStyle(color: AppColors.cyan, fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _stats() {
    String fmt(num? n) {
      if (n == null) return '–';
      if (n >= 1000) return '${(n / 1000).toStringAsFixed(n >= 10000 ? 0 : 1)}K';
      return n.toStringAsFixed(0);
    }

    final left = (_wallet?['minutesRemaining'] ?? _wallet?['remainingMinutes']) as num?;
    final used = _wallet?['minutesUsed'] as num?;
    final balance = (_wallet?['balanceInr'] as num?) ?? ((_wallet?['balancePaise'] as num?) != null ? (_wallet!['balancePaise'] as num) / 100 : null);
    final items = [
      (fmt(left), 'Minutes left'),
      (fmt(used), 'Minutes used'),
      (balance == null ? '–' : '₹${balance.toStringAsFixed(0)}', 'Wallet'),
    ];
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 16),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.border)),
      child: Row(
        children: [
          for (var i = 0; i < items.length; i++) ...[
            Expanded(
              child: Column(
                children: [
                  Text(items[i].$1, style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 2),
                  Text(items[i].$2, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
                ],
              ),
            ),
            if (i < items.length - 1) Container(width: 1, height: 36, color: AppColors.border),
          ],
        ],
      ),
    );
  }

  Widget _row(IconData icon, String title, VoidCallback onTap) {
    return ListTile(
      leading: Icon(icon, color: AppColors.textSecondary),
      title: Text(title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w500)),
      trailing: Icon(Icons.chevron_right, color: AppColors.textMuted),
      onTap: onTap,
    );
  }
}
