import 'package:flutter/material.dart';
import '../widgets/business_forms.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:share_plus/share_plus.dart';

import '../services/api_service.dart';
import '../theme/app_theme.dart';
import '../widgets/nt_ui.dart';
import 'business_account.dart';
import '../screens/channels_screen.dart';
import '../screens/linked_devices_screen.dart';
import 'business_catalog_screen.dart';
import 'business_broadcasts_screen.dart';
import 'business_orders_screen.dart';
import 'business_status_screen.dart';
import 'business_verification_screen.dart';
import 'business_import_screen.dart';
import 'business_categories.dart';
import 'business_messaging_settings.dart';
import 'business_profile_screen.dart';
import 'business_auto_reply_screen.dart';
import 'business_credits_screen.dart';
import 'business_payments_screen.dart';
import 'business_sms_screen.dart';
import 'business_ads_screen.dart';
import 'business_assistant_screen.dart';
import 'business_groups_screen.dart';
import 'business_appeals.dart';

/// Business tools (WhatsApp Business → Tools): profile, catalog, automatic
/// replies, quick replies, link & QR, statistics and the verified tick.
class BusinessToolsScreen extends StatelessWidget {
  const BusinessToolsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final account = context.watch<BusinessAccount>();
    // Pushed screens sit above the shell's provider: hand the account on.
    void open(Widget screen) => Navigator.push(context, MaterialPageRoute(
          builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: screen),
        ));
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Tools')),
      body: RefreshIndicator(
        onRefresh: account.load,
        child: ListView(
          padding: const EdgeInsets.only(bottom: 32),
          children: [
            BusinessIdentityCard(onTap: () => open(const BusinessProfileScreen())),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: IntrinsicHeight(
                child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _shortcut(Icons.receipt_long_outlined, 'Orders', () => open(const BusinessOrdersScreen())),
                  const SizedBox(width: 10),
                  _shortcut(Icons.shopping_bag_outlined, 'Catalog', () => open(const BusinessCatalogScreen())),
                  const SizedBox(width: 10),
                  _shortcut(Icons.campaign_outlined, 'Broadcasts', () => open(const BusinessBroadcastsScreen())),
                  const SizedBox(width: 10),
                  _shortcut(Icons.account_balance_wallet_outlined, 'Wallet', () => open(const BusinessCreditsScreen())),
                ]),
              ),
            ),
            const _VerificationCard(),
            const _AccountHealthCard(),
            const NtGroupLabel('Answer customers'),
            _tool(Icons.support_agent, 'AI receptionist', 'Answers in chat and on calls, trained on your business', () => open(const BusinessAssistantScreen())),
            _tool(Icons.smart_toy_outlined, 'Auto-reply bot', 'Answer "price", "timings" and button taps instantly', () => open(const BusinessAutoReplyScreen())),
            _tool(Icons.waving_hand_outlined, 'Greeting message', 'Welcome new customers automatically', () => open(const GreetingMessageScreen())),
            _tool(Icons.schedule_outlined, 'Away message & hours', 'Reply when you are closed', () => open(const AwayMessageScreen())),
            _tool(Icons.bolt_outlined, 'Quick replies', 'Type / in a chat to send saved answers', () => open(const QuickRepliesScreen())),
            _tool(Icons.tips_and_updates_outlined, 'Chat suggestions', 'Questions customers can tap, and / commands', () => open(const ChatSuggestionsScreen())),
            _tool(Icons.assignment_outlined, 'Forms', 'Bookings, enquiries and feedback filled in inside the chat', () => open(const BusinessFormsScreen())),
            const NtGroupLabel('Get more customers'),
            _tool(Icons.qr_code_2, 'Short link & QR code', 'Let customers start a chat with you', () => open(const BusinessLinkScreen())),
            _tool(Icons.group_add_outlined, 'Import customers', 'From a CSV file or your phone contacts', () => open(const BusinessImportScreen())),
            _tool(Icons.amp_stories_outlined, 'Status', 'Offers and news for 24 hours, in each customer\'s language', () => open(const BusinessStatusScreen())),
            _tool(Icons.ads_click, 'Ads', 'Show up as "Sponsored" and get new chats', () => open(const BusinessAdsScreen())),
            _tool(Icons.groups_outlined, 'Groups', 'Chat with up to 8 customers together; they join with a link', () => open(const BusinessGroupsScreen())),
            _tool(Icons.podcasts_outlined, 'Channels', 'Post updates that followers read in their own language', () => open(const ChannelDirectoryScreen())),
            _tool(Icons.sms_outlined, 'SMS', 'Reach customers without NeuraTalk: an SMS with a link to your message', () => open(const BusinessSmsScreen())),
            const NtGroupLabel('Your business'),
            _tool(Icons.storefront_outlined, 'Business profile', 'Logo, about, address, website', () => open(const BusinessProfileScreen())),
            _tool(Icons.currency_rupee, 'Payments (UPI)', 'Your UPI ID; ask customers to pay in the chat', () => open(const BusinessPaymentsScreen())),
            _tool(Icons.insights_outlined, 'Statistics', 'Messages sent, delivered, read, received', () => open(const BusinessStatsScreen())),
            _tool(Icons.computer_outlined, 'Team and reports on a computer', 'Open neuratalk.in, tap Log in and scan the QR code here', () => open(const LinkedDevicesScreen())),
          ],
        ),
      ),
    );
  }

  Widget _tool(IconData icon, String title, String subtitle, VoidCallback onTap) =>
      NtMenuRow(icon: icon, title: title, subtitle: subtitle, onTap: onTap);

  /// The four things opened most, always at the top.
  Widget _shortcut(IconData icon, String label, VoidCallback onTap) => Expanded(
        child: Material(
          color: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: BorderSide(color: AppColors.border)),
          child: InkWell(
            borderRadius: BorderRadius.circular(18),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 14),
              child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                Icon(icon, color: AppColors.cyan, size: 26),
                const SizedBox(height: 8),
                FittedBox(fit: BoxFit.scaleDown, child: Text(label, style: TextStyle(color: AppColors.ink, fontSize: 13.5, fontWeight: FontWeight.w600))),
              ]),
            ),
          ),
        ),
      );
}

/// Logo + name + verified tick: how customers see this business.
class BusinessIdentityCard extends StatelessWidget {
  const BusinessIdentityCard({super.key, this.onTap});
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final account = context.watch<BusinessAccount>();
    final b = account.business ?? const {};
    final about = [businessCategoryLabel(b['category']), b['city']].where((v) => v != null && '$v'.isNotEmpty).join(' · ');
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      decoration: BoxDecoration(gradient: AppColors.aiCardGradient, borderRadius: BorderRadius.circular(20), border: Border.all(color: AppColors.borderBright)),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(20),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Row(children: [
              NtAvatar(name: account.name, avatarUrl: account.logoUrl, size: 60, openOnTap: account.logoUrl != null),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Flexible(child: Text(account.name, maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: AppColors.ink, fontSize: 18.5, fontWeight: FontWeight.w600))),
                    if (account.verified)
                      Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.verified, size: 19, color: AppColors.cyan, semanticLabel: 'Verified')),
                  ]),
                  if (about.isNotEmpty) ...[
                    const SizedBox(height: 3),
                    Text(about, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 14)),
                  ],
                  if (account.logoUrl == null) ...[
                    const SizedBox(height: 3),
                    Text('Add your logo', style: TextStyle(color: AppColors.cyanDark, fontSize: 14, fontWeight: FontWeight.w600)),
                  ],
                ]),
              ),
              if (onTap != null) Icon(Icons.chevron_right, color: AppColors.textMuted),
            ]),
          ),
        ),
      ),
    );
  }
}

/// Quality rating and daily messaging limit (server: messaging/account-health).
/// Hidden when the account can't see it (e.g. a team member without access).
class _AccountHealthCard extends StatefulWidget {
  const _AccountHealthCard();

  @override
  State<_AccountHealthCard> createState() => _AccountHealthCardState();
}

class _AccountHealthCardState extends State<_AccountHealthCard> {
  Map<String, dynamic>? _health;
  Appeals? _appeals;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final account = context.read<BusinessAccount>();
    if (account.business == null) return;
    try {
      final res = await ApiService.get('${account.base}/messaging/health');
      if (mounted && res is Map && res['health'] is Map) setState(() => _health = Map<String, dynamic>.from(res['health'] as Map));
      final appeals = await Appeals.load(account.base);
      if (mounted) setState(() => _appeals = appeals);
    } catch (_) {
      // Not available for this account: show nothing.
    }
  }

  static String _n(Object? v) {
    final n = (v as num?)?.toInt() ?? 0;
    final s = n.toString();
    if (s.length <= 3) return s;
    // Indian grouping: 1,00,000
    final last3 = s.substring(s.length - 3);
    var rest = s.substring(0, s.length - 3);
    final parts = <String>[];
    while (rest.length > 2) {
      parts.insert(0, rest.substring(rest.length - 2));
      rest = rest.substring(0, rest.length - 2);
    }
    if (rest.isNotEmpty) parts.insert(0, rest);
    return '${parts.join(',')},$last3';
  }

  @override
  Widget build(BuildContext context) {
    final h = _health;
    if (h == null) return const SizedBox.shrink();
    final quality = h['quality']?.toString() ?? 'new';
    final (label, color) = switch (quality) {
      'high' => ('High', AppColors.green),
      'medium' => ('Medium', AppColors.orange),
      'low' => ('Low', AppColors.red),
      _ => ('New', AppColors.textSecondary),
    };
    final limit = (h['effectiveLimit'] as num?)?.toInt() ?? 250;
    final used = (h['usedLast24h'] as num?)?.toInt() ?? 0;
    final progress = (used / (limit <= 0 ? 1 : limit)).clamp(0.0, 1.0);
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.health_and_safety_outlined, color: AppColors.cyan),
          const SizedBox(width: 8),
          Expanded(child: Text('Account health', style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w600))),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
            decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(20)),
            child: Text('Quality $label', style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 12.5)),
          ),
        ]),
        const SizedBox(height: 10),
        Text(h['restriction'] is Map
                ? 'New conversations are off for now'
                : 'You can message ${limit >= 1000000000 ? 'unlimited' : _n(limit)} customers a day${h['pinned'] == true ? ' (set by NeuraTalk)' : ''}',
            style: TextStyle(color: AppColors.textPrimary)),
        const SizedBox(height: 6),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: progress,
            minHeight: 6,
            color: progress >= 0.9 ? AppColors.red : AppColors.cyan,
            backgroundColor: AppColors.border,
          ),
        ),
        const SizedBox(height: 4),
        Text('${_n(used)} reached in the last 24 hours', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
        if (h['restriction'] is Map) ...[
          const SizedBox(height: 10),
          Builder(builder: (context) {
            final r = h['restriction'] as Map;
            final level = r['level']?.toString() ?? 'restricted';
            final until = r['until'] == null ? null : DateTime.tryParse(r['until'].toString())?.toLocal();
            final title = switch (level) {
              'locked' => 'Account locked by NeuraTalk. No messages can be sent.',
              'disabled' => 'Account disabled by NeuraTalk. No messages can be sent.',
              _ => 'Campaigns paused by NeuraTalk${until != null ? ' until ${until.day}/${until.month} ${until.hour.toString().padLeft(2, '0')}:${until.minute.toString().padLeft(2, '0')}' : ''}.',
            };
            return Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(color: AppColors.red.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(14)),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: TextStyle(color: AppColors.red, fontWeight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text('${r['reason'] ?? ''}', style: TextStyle(color: AppColors.ink, fontSize: 14, height: 1.35)),
                if (level == 'restricted')
                  Text('Replies to customers who write first, order updates and codes still go.', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
                AppealControl(
                  base: context.read<BusinessAccount>().base, appeals: _appeals, kind: 'policy',
                  targetId: (r['actionId'] as num?)?.toInt() ?? 0, what: "NeuraTalk's decision on your account", onChanged: _load,
                ),
              ]),
            );
          }),
        ],
        const SizedBox(height: 8),
        // The red box already says what's in force; the advice would repeat it.
        if (h['restriction'] is! Map) Text(h['advice']?.toString() ?? '', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        for (final n in ((h['notices'] as List?) ?? const []).whereType<Map>().where((n) => (h['restriction'] as Map?)?['actionId'] != n['id']).take(3))
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(
                padding: const EdgeInsets.only(top: 1, right: 8),
                child: Icon(n['action'] == 'lifted' || n['overturnedAt'] != null ? Icons.check_circle_outline : Icons.warning_amber_rounded,
                    size: 18, color: n['action'] == 'lifted' || n['overturnedAt'] != null ? AppColors.green : AppColors.orange),
              ),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                '${const {'warning': 'Warning', 'restricted': 'Campaigns paused', 'locked': 'Account locked', 'disabled': 'Account disabled', 'lifted': 'Back to normal'}[n['action']] ?? 'Notice'}: ${n['reason'] ?? ''}'
                '${n['overturnedAt'] != null ? ' (overturned after review)' : ''}',
                style: TextStyle(
                  color: AppColors.textSecondary,
                  fontSize: 13.5,
                  height: 1.35,
                  decoration: n['overturnedAt'] != null ? TextDecoration.lineThrough : null,
                ),
              ),
              if (n['action'] != 'lifted')
                AppealControl(
                  base: context.read<BusinessAccount>().base, appeals: _appeals, kind: 'policy',
                  targetId: (n['id'] as num).toInt(), what: 'This notice from NeuraTalk', onChanged: _load,
                ),
              ])),
            ]),
          ),
        if ((h['strikes'] as num? ?? 0) > 0)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('${h['strikes']} active ${h['strikes'] == 1 ? 'strike' : 'strikes'} in the last year. More violations lead to longer pauses, then a lock.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ),
        if (h['prices'] is Map)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              'Per message: offers ₹${(((h['prices'] as Map)['marketingPaise'] as num? ?? 0) / 100).toStringAsFixed(2)} · '
              'updates ₹${(((h['prices'] as Map)['utilityPaise'] as num? ?? 0) / 100).toStringAsFixed(2)} · '
              'codes ₹${(((h['prices'] as Map)['otpPaise'] as num? ?? 0) / 100).toStringAsFixed(2)}',
              style: TextStyle(color: AppColors.textMuted, fontSize: 12),
            ),
          ),
      ]),
    );
  }
}

/// The blue tick: what it means, and asking NeuraTalk to check the business.
class _VerificationCard extends StatefulWidget {
  const _VerificationCard();

  @override
  State<_VerificationCard> createState() => _VerificationCardState();
}

class _VerificationCardState extends State<_VerificationCard> {
  bool _sending = false;

  Future<void> _request() async {
    final account = context.read<BusinessAccount>();
    await Navigator.push(context, MaterialPageRoute(builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(
      value: account,
      child: const BusinessVerificationScreen(),
    )));
    if (mounted) await account.load();
  }

  @override
  Widget build(BuildContext context) {
    final account = context.watch<BusinessAccount>();
    if (account.business == null) return const SizedBox.shrink();
    final verified = account.verified;
    final requested = account.verificationRequested;
    if (verified) {
      return Padding(
        padding: const EdgeInsets.only(top: 8),
        child: NtMenuRow(icon: Icons.verified_outlined, title: 'Verified business', subtitle: 'Customers see the blue tick next to your name', onTap: _request),
      );
    }
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(color: AppColors.blueTint, borderRadius: BorderRadius.circular(20)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(Icons.verified_outlined, color: AppColors.cyan),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(
              requested ? 'Verification requested' : 'Get the verified tick',
              style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 2),
            Text(
              requested
                      ? 'NeuraTalk is checking your business. The tick appears once it is approved.'
                      : 'Customers trust businesses with the blue tick. Send your registration and PAN to NeuraTalk.',
              style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5),
            ),
            const SizedBox(height: 8),
            FilledButton(
              onPressed: _sending ? null : _request,
              child: Text(requested ? 'See status' : 'Get verified'),
            ),
          ]),
        ),
      ]),
    );
  }
}

/// neuratalk.in/b/<slug> + QR: anyone who opens it lands in a chat with you.
class BusinessLinkScreen extends StatelessWidget {
  const BusinessLinkScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final account = context.watch<BusinessAccount>();
    final link = account.link;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Short link & QR code')),
      body: link.isEmpty
          ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
          : ListView(padding: const EdgeInsets.all(24), children: [
              Center(
                child: Container(
                  padding: const EdgeInsets.all(18),
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20), border: Border.all(color: AppColors.border)),
                  child: Column(children: [
                    QrImageView(data: link, size: 220, backgroundColor: Colors.white),
                    const SizedBox(height: 8),
                    Text(account.name, style: const TextStyle(color: Colors.black, fontSize: 17, fontWeight: FontWeight.w600)),
                    const Text('Scan to chat on NeuraTalk', style: TextStyle(color: Colors.black54)),
                  ]),
                ),
              ),
              const SizedBox(height: 20),
              Text('Print it at your shop or share the link. Customers who open it can message you in their own language.',
                  textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
              const SizedBox(height: 20),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.border)),
                child: Row(children: [
                  Expanded(child: SelectableText(link, style: TextStyle(color: AppColors.ink))),
                  IconButton(
                    tooltip: 'Copy',
                    icon: const Icon(Icons.copy),
                    onPressed: () {
                      Clipboard.setData(ClipboardData(text: link));
                      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Link copied')));
                    },
                  ),
                ]),
              ),
              const SizedBox(height: 16),
              ElevatedButton.icon(
                onPressed: () => Share.share('Chat with ${account.name} on NeuraTalk: $link'),
                icon: const Icon(Icons.share),
                label: const Text('Share link'),
              ),
            ]),
    );
  }
}

/// Last 30 days: what you sent and how it landed, and what customers sent.
class BusinessStatsScreen extends StatefulWidget {
  const BusinessStatsScreen({super.key});

  @override
  State<BusinessStatsScreen> createState() => _BusinessStatsScreenState();
}

class _BusinessStatsScreenState extends State<BusinessStatsScreen> {
  Map<String, dynamic>? _stats;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get('${context.read<BusinessAccount>().base}/messaging-stats');
      if (mounted) setState(() { _stats = Map<String, dynamic>.from(res['stats'] as Map); _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Check your connection and try again.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _stats;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Statistics')),
      body: _error != null
          ? NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load statistics", message: _error!, error: true, actionLabel: 'Try again', onAction: _load)
          : s == null
              ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(padding: const EdgeInsets.all(16), children: [
                    Text('Last 30 days', style: TextStyle(color: AppColors.textMuted)),
                    const SizedBox(height: 12),
                    // Two per row; each tile grows with large system text instead of clipping.
                    Row(children: [
                      Expanded(child: _tile('Sent', s['sent'], Icons.send_outlined)),
                      const SizedBox(width: 12),
                      Expanded(child: _tile('Delivered', s['delivered'], Icons.done_all)),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: _tile('Read', s['read'], Icons.visibility_outlined)),
                      const SizedBox(width: 12),
                      Expanded(child: _tile('Received', s['received'], Icons.call_received)),
                    ]),
                    const SizedBox(height: 12),
                    _tile('Customer chats (all time)', s['chats'], Icons.forum_outlined),
                  ]),
                ),
    );
  }

  Widget _tile(String label, dynamic value, IconData icon) => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.center, children: [
          Icon(icon, color: AppColors.cyan),
          const SizedBox(height: 6),
          Text('${value ?? 0}', style: TextStyle(color: AppColors.ink, fontSize: 24, fontWeight: FontWeight.w600)),
          Text(label, style: TextStyle(color: AppColors.textSecondary)),
        ]),
      );
}
