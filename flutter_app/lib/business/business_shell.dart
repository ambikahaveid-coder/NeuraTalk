import 'dart:async';

import 'package:flutter/material.dart';
import '../widgets/business_forms.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';

import '../providers/auth_provider.dart';
import '../services/api_service.dart';
import '../services/call_readiness.dart';
import '../services/media_store.dart';
import '../theme/app_theme.dart';
import '../widgets/attachment_picker.dart';
import '../widgets/chat_attachments.dart';
import '../utils/languages.dart';
import '../widgets/brand_logo.dart';
import '../widgets/nt_ui.dart';
import '../widgets/chat_bubble.dart';
import '../widgets/reactions.dart';
import '../widgets/link_preview.dart';
import 'business_account.dart';
import '../screens/linked_devices_screen.dart';
import '../screens/human_chat_list_screen.dart';
import '../screens/calls_screen.dart';
import '../screens/call_screen.dart';
import '../services/call_service.dart';
import '../screens/two_step_screens.dart';
import '../utils/external_link.dart';
import 'business_categories.dart';
import 'business_onboarding_screen.dart';
import 'business_profile_screen.dart';
import 'business_tools_screen.dart';
import 'business_payments_screen.dart';
import 'template_picker.dart';
import '../widgets/business_chat_extras.dart';
import '../widgets/location_share.dart';
import '../widgets/product_cards.dart';
import '../utils/phone_format.dart';

/// NeuraTalk Business: like WhatsApp Business, inside NeuraTalk. Chats with
/// customers (each in the agent's own language), business tools (profile,
/// catalog, automatic replies, link & QR, statistics) and settings.
class BusinessShell extends StatefulWidget {
  const BusinessShell({super.key});

  @override
  State<BusinessShell> createState() => _BusinessShellState();
}

class _BusinessShellState extends State<BusinessShell> {
  int _tab = 0;
  BusinessAccount? _account;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(CallReadiness.ensure(context));
    });
  }

  @override
  void dispose() {
    _account?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user ?? const {};
    final businessId = int.tryParse('${user['organizationId'] ?? (user['organization'] as Map?)?['id'] ?? ''}');
    // No business on this number yet: create it right here.
    if (businessId == null) return const BusinessOnboardingScreen();
    if (_account?.businessId != businessId) {
      _account?.dispose();
      _account = BusinessAccount(businessId)..load();
    }
    return ChangeNotifierProvider<BusinessAccount>.value(
      value: _account!,
      child: Scaffold(
        body: IndexedStack(index: _tab, children: [
          BusinessInboxScreen(businessId: businessId),
          // Like WhatsApp Business: the owner also chats and calls their own contacts here.
          const HumanChatListScreen(title: 'Personal chats'),
          const CallsScreen(),
          const BusinessToolsScreen(),
          const BusinessSettingsScreen(),
        ]),
        bottomNavigationBar: NavigationBarTheme(
          data: ntNavigationBarTheme(),
          child: DecoratedBox(
            decoration: BoxDecoration(border: Border(top: BorderSide(color: AppColors.border))),
            child: NavigationBar(
              selectedIndex: _tab,
              onDestinationSelected: (i) => setState(() => _tab = i),
              destinations: const [
                NavigationDestination(icon: Icon(Icons.forum_outlined), selectedIcon: Icon(Icons.forum), label: 'Customers'),
                NavigationDestination(icon: Icon(Icons.chat_bubble_outline), selectedIcon: Icon(Icons.chat_bubble), label: 'Personal'),
                NavigationDestination(icon: Icon(Icons.call_outlined), selectedIcon: Icon(Icons.call), label: 'Calls'),
                NavigationDestination(icon: Icon(Icons.storefront_outlined), selectedIcon: Icon(Icons.storefront), label: 'Tools'),
                NavigationDestination(icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: 'Settings'),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Settings tab of the Business app.
class BusinessSettingsScreen extends StatelessWidget {
  const BusinessSettingsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user ?? const {};
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(children: [
        BusinessIdentityCard(
          onTap: () {
            final account = context.read<BusinessAccount>();
            Navigator.push(context, MaterialPageRoute(
              builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: const BusinessProfileScreen()),
            ));
          },
        ),
        const NtGroupLabel('You'),
        NtMenuRow(
          icon: Icons.person_outline,
          title: '${user['displayName'] ?? user['username'] ?? ''}',
          subtitle: '${prettyPhone(user['phone'])} · ${user['role'] == 'company_admin' ? 'Admin' : 'Team member'}',
        ),
        const NtGroupLabel('App'),
        NtMenuRow(
          icon: Icons.notifications_active_outlined,
          title: 'Notifications and calls',
          subtitle: 'Make sure this phone rings when the app is closed',
          onTap: () => CallReadiness.ensure(context, force: true),
        ),
        // Same account tools as WhatsApp Business: use it on a computer, protect it with a PIN, get help.
        NtMenuRow(
          icon: Icons.devices_other,
          title: 'Linked devices',
          subtitle: 'Use NeuraTalk Business on your computer; sign devices out',
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const LinkedDevicesScreen())),
        ),
        NtMenuRow(
          icon: Icons.pin_outlined,
          title: 'Two-step verification',
          subtitle: 'Ask for a PIN when this number signs in again',
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const TwoStepSettingsScreen())),
        ),
        NtMenuRow(
          icon: Icons.help_outline,
          title: 'Help and policies',
          subtitle: 'Business messaging rules, terms, contact us',
          onTap: () => ExternalLink.open('https://neuratalk.in/business-messaging-policy'),
        ),
        const SizedBox(height: 12),
        NtMenuRow(icon: Icons.logout, title: 'Log out', danger: true, onTap: () => context.read<AuthProvider>().logout()),
        const SizedBox(height: 24),
      ]),
    );
  }
}

/// "12:40 PM" today, then "Yesterday", weekday, date.
String businessWhen(Object? iso) {
  final dt = DateTime.tryParse('${iso ?? ''}')?.toLocal();
  if (dt == null) return '';
  final now = DateTime.now();
  final days = DateTime(now.year, now.month, now.day).difference(DateTime(dt.year, dt.month, dt.day)).inDays;
  if (days <= 0) {
    final h = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
    return '$h:${dt.minute.toString().padLeft(2, '0')} ${dt.hour < 12 ? 'AM' : 'PM'}';
  }
  if (days == 1) return 'Yesterday';
  if (days < 7) return const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][dt.weekday - 1];
  return '${dt.day}/${dt.month}/${dt.year % 100}';
}

/// The business's conversations with customers.
class BusinessInboxScreen extends StatefulWidget {
  const BusinessInboxScreen({super.key, required this.businessId});
  final int businessId;

  @override
  State<BusinessInboxScreen> createState() => _BusinessInboxScreenState();
}

class _BusinessInboxScreenState extends State<BusinessInboxScreen> {
  String _filter = 'all';
  bool _needsReply = false;
  String? _label;
  String _query = '';
  final _search = TextEditingController();
  List<Map<String, dynamic>> _conversations = [];
  bool _loading = true;
  String? _error;
  bool _noAccess = false;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _load();
    _poll = Timer.periodic(const Duration(seconds: 8), (_) => _load(quiet: true));
  }

  @override
  void dispose() {
    _poll?.cancel();
    _search.dispose();
    super.dispose();
  }

  String get _base => '/api/business/${widget.businessId}';

  Future<void> _load({bool quiet = false}) async {
    final filter = _filter;
    try {
      final res = await ApiService.get('$_base/conversations?assignment=$filter');
      if (filter != _filter) return; // another filter was tapped meanwhile
      final list = (res['conversations'] as List? ?? const []).whereType<Map>().map((c) => Map<String, dynamic>.from(c)).toList();
      if (mounted) setState(() { _conversations = list; _loading = false; _error = null; _noAccess = false; });
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _noAccess = e.statusCode == 403;
        if (!quiet || _conversations.isEmpty) _error = e.message;
      });
    } catch (_) {
      if (mounted && !quiet) setState(() { _loading = false; _error = 'Check your connection and try again.'; });
    }
  }

  Future<void> _turnOnAccess() async {
    try {
      final grantable = await ApiService.get('$_base/rbac/grantable-permissions');
      await ApiService.post('$_base/rbac/grant-business-access', {'permissions': grantable['permissions']});
      await _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not turn it on.')));
      }
    }
  }

  Future<void> _open(Map<String, dynamic> c) async {
    final account = context.read<BusinessAccount>();
    await Navigator.push(context, MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(
        value: account,
        child: BusinessConversationScreen(businessId: widget.businessId, conversationId: (c['id'] as num).toInt(), summary: c),
      ),
    ));
    _load(quiet: true);
  }

  Future<void> _newChat() async {
    final started = await showModalBottomSheet<int>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => _NewChatSheet(base: _base),
    );
    await _load(quiet: true);
    if (started == null || !mounted) return;
    final matches = _conversations.where((x) => (x['id'] as num).toInt() == started);
    if (matches.isNotEmpty) _open(matches.first);
  }

  /// Customer messages nobody has answered yet.
  static int _waiting(Map<String, dynamic> c) => (c['waitingReplies'] as num?)?.toInt() ?? 0;

  void _show({String filter = 'all', bool needsReply = false, String? label}) {
    final reload = filter != _filter;
    setState(() {
      _filter = filter;
      _needsReply = needsReply;
      _label = label;
      if (reload) _loading = true;
    });
    if (reload) _load();
  }

  List<Map<String, dynamic>> get _visible {
    final q = _query.trim().toLowerCase();
    return _conversations.where((c) {
      final labels = (c['labels'] as List? ?? const []).map((e) => '$e').toList();
      if (_needsReply && _waiting(c) == 0) return false;
      if (_label != null && !labels.contains(_label)) return false;
      if (q.isEmpty) return true;
      return '${c['customerName'] ?? ''} ${c['customerPhone'] ?? ''} ${(c['lastMessage'] as Map?)?['content'] ?? ''}'.toLowerCase().contains(q);
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final role = context.watch<AuthProvider>().user?['role'];
    final account = context.watch<BusinessAccount>();
    final usedLabels = {for (final c in _conversations) ...(c['labels'] as List? ?? const []).map((e) => '$e')}.toList();
    final visible = _visible;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        titleSpacing: 16,
        title: Row(children: [
          const NeuraMark(height: 34),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Flexible(child: Text(account.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 19, fontWeight: FontWeight.w800))),
                if (account.verified) Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.verified, size: 18, color: AppColors.cyan, semanticLabel: 'Verified')),
              ]),
              Text('NeuraTalk Business', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, fontWeight: FontWeight.w600)),
            ]),
          ),
        ]),
        actions: [
          IconButton(
            icon: Icon(Icons.qr_code_2, color: AppColors.ink),
            tooltip: 'Your chat link and QR code',
            onPressed: () => Navigator.push(context, MaterialPageRoute(
              builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: const BusinessLinkScreen()),
            )),
          ),
          const SizedBox(width: 4),
        ],
      ),
      floatingActionButton: _noAccess
          ? null
          : FloatingActionButton(
              heroTag: 'biz-new-chat',
              tooltip: 'New chat',
              onPressed: _newChat,
              child: const Icon(Icons.add_comment_outlined),
            ),
      body: RefreshIndicator(
        onRefresh: _load,
        color: AppColors.cyan,
        child: _loading
            ? ListView(children: [Padding(padding: const EdgeInsets.all(40), child: Center(child: CircularProgressIndicator(color: AppColors.cyan)))])
            : _noAccess
                ? ListView(children: [
                    NtEmptyState(
                      icon: Icons.lock_outline,
                      title: 'Business messaging is off for you',
                      message: role == 'company_admin'
                          ? 'Turn it on to see and answer your customers here.'
                          : 'Ask your company admin to give you access to customer messages.',
                      actionLabel: role == 'company_admin' ? 'Turn on' : null,
                      onAction: role == 'company_admin' ? _turnOnAccess : null,
                    ),
                  ])
                : _error != null
                    ? ListView(children: [
                        NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load your chats", message: _error!, error: true, actionLabel: 'Try again', onAction: _load),
                      ])
                    : _conversations.isEmpty && _filter == 'all'
                        ? ListView(children: [
                            NtEmptyState(
                              icon: Icons.forum_outlined,
                              title: 'No chats yet',
                              message: 'Customers who message ${account.name} appear here. Start a chat with the + button, or share your link from Tools.',
                            ),
                          ])
                        : ListView(
                            padding: const EdgeInsets.only(bottom: 96),
                            children: [
                              NtSearchField(controller: _search, hint: 'Search customers', onChanged: (v) => setState(() => _query = v)),
                              SingleChildScrollView(
                                scrollDirection: Axis.horizontal,
                                padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
                                child: Row(children: [
                                  NtFilterPill(label: 'All', selected: _filter == 'all' && !_needsReply && _label == null, onTap: _show),
                                  NtFilterPill(
                                    label: 'Needs reply',
                                    count: _conversations.where((c) => _waiting(c) > 0).length,
                                    selected: _needsReply,
                                    onTap: () => _show(needsReply: true),
                                  ),
                                  NtFilterPill(label: 'Mine', selected: _filter == 'mine', onTap: () => _show(filter: 'mine')),
                                  NtFilterPill(label: 'Unassigned', selected: _filter == 'unassigned', onTap: () => _show(filter: 'unassigned')),
                                  for (final l in usedLabels)
                                    NtFilterPill(icon: Icons.label_outline, label: l, selected: _label == l, onTap: () => _show(label: _label == l ? null : l)),
                                ]),
                              ),
                              if (visible.isEmpty)
                                NtEmptyState(
                                  icon: _query.trim().isNotEmpty ? Icons.search_off : Icons.forum_outlined,
                                  title: _query.trim().isNotEmpty ? 'No customers found' : _needsReply ? 'Everyone has a reply' : 'No chats here',
                                  message: _query.trim().isNotEmpty
                                      ? 'Check the name or number and try again.'
                                      : _needsReply
                                          ? 'Customers waiting for an answer show up here.'
                                          : _filter == 'mine'
                                              ? 'Chats you pick up show up here.'
                                              : 'No chats match this filter.',
                                ),
                              for (final c in visible) _tile(c),
                            ],
                          ),
      ),
    );
  }

  Widget _tile(Map<String, dynamic> c) {
    final last = (c['lastMessage'] as Map?) ?? const {};
    final name = c['customerName']?.toString() ?? 'Customer';
    final labels = (c['labels'] as List? ?? const []).map((e) => '$e').toList();
    final waiting = _waiting(c);
    final assigned = c['assignedToUsername']?.toString();
    return InkWell(
      onTap: () => _open(c),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
        child: Row(children: [
          NtAvatar(name: name, avatarUrl: c['customerAvatarUrl'] as String?, size: 52),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(
                  child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: AppColors.ink, fontSize: 16.5, fontWeight: waiting > 0 ? FontWeight.w800 : FontWeight.w600)),
                ),
                const SizedBox(width: 8),
                Text(businessWhen(last['createdAt']),
                    style: TextStyle(color: waiting > 0 ? AppColors.cyanDark : AppColors.textSecondary, fontSize: 12.5, fontWeight: waiting > 0 ? FontWeight.w700 : FontWeight.w400)),
              ]),
              const SizedBox(height: 3),
              Row(children: [
                Expanded(
                  child: Text('${last['content'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: waiting > 0 ? AppColors.ink : AppColors.textSecondary, fontSize: 14.5)),
                ),
                if (waiting > 0)
                  Semantics(
                    label: '$waiting waiting for your reply',
                    child: ExcludeSemantics(
                      child: Container(
                        margin: const EdgeInsets.only(left: 8),
                        constraints: const BoxConstraints(minWidth: 22),
                        height: 22,
                        alignment: Alignment.center,
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        decoration: BoxDecoration(color: AppColors.cyan, borderRadius: BorderRadius.circular(11)),
                        child: Text(waiting > 99 ? '99+' : '$waiting', style: const TextStyle(color: AppColors.onAccent, fontSize: 12.5, fontWeight: FontWeight.w700)),
                      ),
                    ),
                  ),
              ]),
              if (labels.isNotEmpty || assigned != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    for (final l in labels) LabelChip(l),
                    if (assigned != null)
                      Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.person_outline, size: 14, color: AppColors.textMuted),
                        const SizedBox(width: 3),
                        Text(assigned, style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
                      ]),
                  ]),
                ),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// Small coloured label; the same label always has the same colour.
class LabelChip extends StatelessWidget {
  const LabelChip(this.label, {super.key});
  final String label;

  static const _colors = [Color(0xFF1E66F5), Color(0xFF16A34A), Color(0xFFEA580C), Color(0xFF7C3AED), Color(0xFF0891B2), Color(0xFFDB2777)];

  @override
  Widget build(BuildContext context) {
    final color = _colors[label.hashCode.abs() % _colors.length];
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(8)),
      child: Text(label, style: TextStyle(color: color, fontSize: 11.5, fontWeight: FontWeight.w600)),
    );
  }
}

/// Message a customer first, by their mobile number (or pick from contacts).
class _NewChatSheet extends StatefulWidget {
  const _NewChatSheet({required this.base});
  final String base;

  @override
  State<_NewChatSheet> createState() => _NewChatSheetState();
}

class _NewChatSheetState extends State<_NewChatSheet> {
  final _phone = TextEditingController();
  final _name = TextEditingController();
  final _message = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _phone.dispose();
    _name.dispose();
    _message.dispose();
    super.dispose();
  }

  Future<void> _pickContact() async {
    try {
      final picked = await FlutterContacts.openExternalPick();
      if (picked == null) return;
      final full = picked.phones.isEmpty ? await FlutterContacts.getContact(picked.id) : picked;
      final number = (full?.phones.isNotEmpty ?? false) ? full!.phones.first.number : '';
      setState(() {
        _phone.text = number;
        if (_name.text.trim().isEmpty) _name.text = picked.displayName;
      });
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not open contacts. Type the number instead.');
    }
  }

  Future<void> _sendTemplate() async {
    final digits = _phone.text.replaceAll(RegExp(r'\D'), '');
    if (digits.length < 10) {
      setState(() => _error = 'Enter a 10-digit mobile number');
      return;
    }
    final pick = await pickApprovedTemplate(context, widget.base);
    if (pick == null || !mounted) return;
    await _send(template: pick);
  }

  Future<void> _send({Map<String, dynamic>? template}) async {
    final digits = _phone.text.replaceAll(RegExp(r'\D'), '');
    if (digits.length < 10) {
      setState(() => _error = 'Enter a 10-digit mobile number');
      return;
    }
    if (template == null && _message.text.trim().isEmpty) {
      setState(() => _error = 'Write a message, or send an approved template');
      return;
    }
    setState(() { _sending = true; _error = null; });
    try {
      final res = await ApiService.post('${widget.base}/chats', {
        'phone': _phone.text.trim(),
        if (_name.text.trim().isNotEmpty) 'name': _name.text.trim(),
        if (template != null) ...template else 'message': _message.text.trim(),
      });
      if (!mounted) return;
      if (res['onNeuraTalk'] == false) {
        final invite = await showDialog<bool>(
          context: context,
          builder: (d) => AlertDialog(
            title: const Text('Not on NeuraTalk yet'),
            content: const Text('Your message is saved. They get it as soon as they join NeuraTalk with this number. Invite them now?'),
            actions: [
              TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Later')),
              TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Invite')),
            ],
          ),
        );
        if (invite == true) {
          await Share.share('Chat with us on NeuraTalk — messages and calls in your own language: https://neuratalk.in');
        }
      }
      if (mounted) Navigator.pop(context, (res['conversationId'] as num?)?.toInt());
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Could not send. Try again.');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(context).viewInsets.bottom + 20),
      child: SingleChildScrollView(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('New chat', style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          Text('They see your business name and logo. A new conversation starts with a template NeuraTalk approved; '
              'you can type freely to customers who wrote to you in the last 24 hours.',
              style: TextStyle(color: AppColors.textSecondary)),
          const SizedBox(height: 16),
          Row(children: [
            Expanded(
              child: TextField(
                controller: _phone,
                keyboardType: TextInputType.phone,
                decoration: const InputDecoration(labelText: 'Mobile number', prefixText: '+91 '),
              ),
            ),
            IconButton(tooltip: 'Pick from contacts', icon: Icon(Icons.contacts_outlined, color: AppColors.cyan), onPressed: _pickContact),
          ]),
          const SizedBox(height: 12),
          TextField(controller: _name, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Name (optional)')),
          const SizedBox(height: 12),
          TextField(
            controller: _message,
            minLines: 2,
            maxLines: 5,
            maxLength: 4096,
            textCapitalization: TextCapitalization.sentences,
            decoration: const InputDecoration(labelText: 'Message (only if they wrote to you in the last 24 hours)', counterText: ''),
          ),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: AppColors.red))),
          const SizedBox(height: 16),
          SizedBox(
            height: 50,
            child: ElevatedButton.icon(
              onPressed: _sending ? null : _sendTemplate,
              icon: _sending
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.onAccent))
                  : const Icon(Icons.description_outlined),
              label: const Text('Send an approved template'),
            ),
          ),
          const SizedBox(height: 8),
          SizedBox(
            height: 46,
            child: OutlinedButton.icon(
              onPressed: _sending ? null : () => _send(),
              icon: const Icon(Icons.send),
              label: const Text('Send the typed message'),
            ),
          ),
        ]),
      ),
    );
  }
}

/// One customer conversation, for an agent.
class BusinessConversationScreen extends StatefulWidget {
  const BusinessConversationScreen({super.key, required this.businessId, required this.conversationId, this.summary, this.customerName});
  final int businessId;
  final int conversationId;
  /// The inbox row (name, photo, number, labels), when opened from the inbox.
  final Map<String, dynamic>? summary;
  final String? customerName;

  @override
  State<BusinessConversationScreen> createState() => _BusinessConversationScreenState();
}

class _BusinessConversationScreenState extends State<BusinessConversationScreen> {
  static const _ticks = {'queued': 'Sending', 'sent': 'Sent', 'delivered': 'Delivered', 'read': 'Seen', 'played': 'Played', 'failed': 'Not delivered'};
  final _input = TextEditingController();
  List<Map<String, dynamic>> _messages = [];
  // The business's own participant id: its reactions are keyed by it.
  int? _businessParticipantId;
  List<Map<String, dynamic>> _quickReplies = [];
  late Map<String, dynamic>? _summary = widget.summary;
  late List<String> _labels = (widget.summary?['labels'] as List? ?? const []).map((e) => '$e').toList();
  bool _loading = true;
  bool _sending = false;
  String? _error;
  Timer? _poll;

  String get _base => '/api/business/${widget.businessId}';
  String get _name => _summary?['customerName']?.toString() ?? widget.customerName ?? 'Customer';
  String? get _phone => _summary?['customerPhone']?.toString();
  String? get _avatar => _summary?['customerAvatarUrl'] as String?;

  /// Opened from a notification: fetch this chat's row (name, photo, labels).
  Future<void> _loadSummary() async {
    try {
      final res = await ApiService.get('$_base/conversations?assignment=all');
      final rows = (res['conversations'] as List? ?? const []).whereType<Map>().map((c) => Map<String, dynamic>.from(c));
      final match = rows.where((c) => (c['id'] as num).toInt() == widget.conversationId);
      if (match.isNotEmpty && mounted) {
        setState(() {
          _summary = match.first;
          _labels = (match.first['labels'] as List? ?? const []).map((e) => '$e').toList();
        });
      }
    } catch (_) {}
  }

  @override
  void initState() {
    super.initState();
    _load();
    _loadQuickReplies();
    if (_summary == null) _loadSummary();
    _input.addListener(() => setState(() {}));
    _poll = Timer.periodic(const Duration(seconds: 4), (_) => _load(quiet: true));
  }

  @override
  void dispose() {
    _poll?.cancel();
    _input.dispose();
    super.dispose();
  }

  Future<void> _loadQuickReplies() async {
    try {
      final res = await ApiService.get('$_base/messaging-settings');
      final list = ((res['settings'] as Map?)?['quickReplies'] as List? ?? const []).whereType<Map>().map((q) => Map<String, dynamic>.from(q)).toList();
      if (mounted) setState(() => _quickReplies = list);
    } catch (_) {}
  }

  Future<void> _load({bool quiet = false}) async {
    try {
      final res = await ApiService.get('$_base/conversations/${widget.conversationId}/messages?limit=100');
      final list = (res['messages'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
      if (mounted) {
        setState(() {
          _messages = list.reversed.toList();
          _businessParticipantId = (res['businessParticipantId'] as num?)?.toInt();
          _customerTyping = res['customerTyping'] == true;
          _loading = false;
          _error = null;
        });
        // Re-check the 24-hour window when the chat changes (e.g. the customer replied).
        final newest = list.isEmpty ? 0 : (list.first['id'] as num?)?.toInt() ?? 0;
        if (newest != _windowCheckedFor) {
          _windowCheckedFor = newest;
          _loadWindow();
        }
      }
    } catch (e) {
      if (mounted && !quiet) setState(() { _loading = false; _error = e is ApiException ? e.message : 'Check your connection and try again.'; });
    }
  }

  /// Can the business still type freely here? (Customer wrote in the last 24 hours.)
  bool? _windowOpen;
  int _windowCheckedFor = -1;

  Future<void> _loadWindow() async {
    try {
      final res = await ApiService.get('$_base/conversations/${widget.conversationId}/window');
      if (mounted) setState(() => _windowOpen = res['open'] == true);
    } catch (_) {}
  }

  Future<void> _sendTemplate() async {
    final pick = await pickApprovedTemplate(context, _base);
    if (pick == null || !mounted) return;
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/template', pick);
      await _load(quiet: true);
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Template sent.')));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Not sent. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Map<String, dynamic>? _replyTo;
  bool _customerTyping = false;
  late final TypingPinger _typing = TypingPinger('$_base/conversations/${widget.conversationId}/typing');

  Future<void> _shareLocation() async {
    await showShareLocationSheet(context, onSend: (lat, lng, address) async {
      await _send(location: {'latitude': lat, 'longitude': lng, if (address != null && address.isNotEmpty) 'address': address});
    });
  }

  Future<void> _send({Map<String, dynamic>? attachment, Map<String, dynamic>? location}) async {
    final text = _input.text.trim();
    if ((text.isEmpty && attachment == null && location == null) || _sending) return;
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/messages', {
        'content': location == null ? text : '',
        if (attachment != null) 'attachment': attachment,
        if (location != null) 'location': location,
        if (_replyTo != null) 'replyToMessageId': _replyTo!['id'],
      });
      if (location == null) _input.clear();
      _replyTo = null;
      await _load(quiet: true);
    } catch (e) {
      if (e is ApiException && e.statusCode == 409) {
        // 24 hours passed since the customer last wrote.
        if (mounted) setState(() => _windowOpen = false);
      }
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Reply not sent. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _sendForm() async {
    final formId = await pickBusinessForm(context, _base);
    if (formId == null || !mounted) return;
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/form', {'formId': formId});
      await _load(quiet: true);
    } catch (e) {
      if (e is ApiException && e.statusCode == 409 && mounted) setState(() => _windowOpen = false);
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Form not sent. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// Ask the customer to pay by UPI. The money goes straight to our UPI ID.
  Future<void> _requestPayment() async {
    Map? settings;
    try {
      settings = ((await ApiService.get('$_base/payment-settings')) as Map)['settings'] as Map?;
    } catch (_) {}
    if (!mounted) return;
    if (settings == null) {
      settings = await showUpiSettingsDialog(context, widget.businessId);
      if (settings == null || !mounted) return;
    }
    final amount = TextEditingController();
    final note = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Request payment'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          TextField(controller: amount, autofocus: true, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: 'Amount (₹)', prefixText: '₹ ')),
          TextField(controller: note, maxLength: 80, decoration: const InputDecoration(labelText: 'For (optional)', hintText: 'e.g. 2 idli + dosa')),
          Text('Paid to ${settings!['upiId']} — straight to your bank. NeuraTalk never holds the money.',
              style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('Send request')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    final rupees = double.tryParse(amount.text.trim().replaceAll(',', ''));
    if (rupees == null || rupees < 1) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Enter an amount of ₹1 or more.')));
      return;
    }
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/payment-request', {
        'amountPaise': (rupees * 100).round(),
        if (note.text.trim().isNotEmpty) 'note': note.text.trim(),
      });
      await _load(quiet: true);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not send the request.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _settlePayment(Map payment, String status) async {
    try {
      await ApiService.patch('$_base/payment-requests/${payment['requestId']}', {'status': status});
      await _load(quiet: true);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not update the payment.')));
    }
  }

  /// Pick up to 10 catalog items and send them as product cards.
  Future<void> _sendProducts() async {
    List<Map<String, dynamic>> items;
    try {
      final res = await ApiService.get('$_base/catalog');
      items = ((res as Map)['items'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).where((i) => i['isAvailable'] != false).toList();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not load your catalog.')));
      return;
    }
    if (!mounted) return;
    if (items.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Add products in Tools → Catalog first.')));
      return;
    }
    final picked = await showModalBottomSheet<List<int>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      builder: (sheet) {
        final chosen = <int>{};
        return StatefulBuilder(builder: (context, setSheet) => SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.75),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              ListTile(
                title: Text('Send products', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
                subtitle: Text('The customer sees photo and price and can add them to an order. Up to 10.', style: TextStyle(color: AppColors.textSecondary)),
              ),
              Flexible(
                child: ListView(shrinkWrap: true, children: [
                  for (final i in items)
                    CheckboxListTile(
                      value: chosen.contains((i['id'] as num).toInt()),
                      onChanged: (v) => setSheet(() {
                        final id = (i['id'] as num).toInt();
                        if (v == true && chosen.length < 10) {
                          chosen.add(id);
                        } else {
                          chosen.remove(id);
                        }
                      }),
                      title: Text('${i['name']}', style: TextStyle(color: AppColors.ink)),
                      subtitle: Text(productPrice(i['pricePaise']), style: TextStyle(color: AppColors.textSecondary)),
                    ),
                ]),
              ),
              Padding(
                padding: const EdgeInsets.all(12),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: chosen.isEmpty ? null : () => Navigator.pop(sheet, chosen.toList()),
                    child: Text(chosen.isEmpty ? 'Choose products' : 'Send ${chosen.length} ${chosen.length == 1 ? 'product' : 'products'}'),
                  ),
                ),
              ),
            ]),
          ),
        ));
      },
    );
    if (picked == null || picked.isEmpty || !mounted) return;
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/products', {'itemIds': picked});
      await _load(quiet: true);
    } catch (e) {
      if (e is ApiException && e.statusCode == 409 && mounted) setState(() => _windowOpen = false);
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Products not sent. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// Ask the customer to share their location (they get a "Send location" button).
  Future<void> _askLocation() async {
    if (_sending) return;
    final text = _input.text.trim().isEmpty ? 'Please share your location so we can reach you.' : _input.text.trim();
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/messages', {'content': text, 'requestLocation': true});
      _input.clear();
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not send. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// Ask the customer for a delivery address (India): they fill in a short form.
  Future<void> _askAddress() async {
    if (_sending) return;
    final text = _input.text.trim().isEmpty ? 'Please share your delivery address.' : _input.text.trim();
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/messages', {'content': text, 'requestAddress': true});
      _input.clear();
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not send. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _attach() async {
    final picked = await AttachmentPicker.show(context, onLocation: _shareLocation, onAskLocation: _askLocation, onAskAddress: _askAddress);
    for (final (file, name) in picked.take(5)) {
      try {
        setState(() => _sending = true);
        final path = await MediaStore.upload(file, name);
        final size = await file.length();
        if (mounted) setState(() => _sending = false);
        await _send(attachment: {'url': path, 'mimeType': MediaStore.contentTypeFor(name), 'sizeBytes': size, 'title': name});
      } catch (_) {
        if (mounted) {
          setState(() => _sending = false);
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not send that file.')));
        }
      }
    }
  }

  Future<void> _claim() async {
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/claim', {});
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('This chat is now yours.')));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not take this chat.')));
    }
  }

  Future<void> _editLabels() async {
    final chosen = {..._labels};
    final custom = TextEditingController();
    final result = await showModalBottomSheet<List<String>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(sheet).viewInsets.bottom + 20),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('Labels', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text('Only your team sees labels. Up to 5.', style: TextStyle(color: AppColors.textSecondary)),
            const SizedBox(height: 12),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final l in {...kChatLabels, ...chosen})
                FilterChip(
                  label: Text(l),
                  selected: chosen.contains(l),
                  onSelected: (on) => setSheet(() => on && chosen.length < 5 ? chosen.add(l) : chosen.remove(l)),
                ),
            ]),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: TextField(controller: custom, maxLength: 24, decoration: const InputDecoration(labelText: 'New label', counterText: ''))),
              TextButton(
                onPressed: () {
                  final t = custom.text.trim();
                  if (t.isNotEmpty && chosen.length < 5) setSheet(() { chosen.add(t); custom.clear(); });
                },
                child: const Text('Add'),
              ),
            ]),
            const SizedBox(height: 12),
            ElevatedButton(onPressed: () => Navigator.pop(sheet, chosen.toList()), child: const Text('Save')),
          ]),
        ),
      ),
    );
    custom.dispose();
    if (result == null) return;
    try {
      final res = await ApiService.patch('$_base/conversations/${widget.conversationId}/labels', {'labels': result});
      if (mounted) setState(() => _labels = (res['labels'] as List? ?? const []).map((e) => '$e').toList());
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not save labels.')));
    }
  }

  void _customerInfo() {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            NtAvatar(name: _name, avatarUrl: _avatar, size: 88, openOnTap: _avatar != null),
            const SizedBox(height: 12),
            Text(_name, style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w800)),
            if (_phone != null) Text(prettyPhone(_phone), style: TextStyle(color: AppColors.textSecondary)),
            const SizedBox(height: 12),
            if (_labels.isNotEmpty) Wrap(spacing: 6, runSpacing: 6, children: [for (final l in _labels) LabelChip(l)]),
            const SizedBox(height: 8),
            ListTile(
              leading: Icon(Icons.label_outline, color: AppColors.cyan),
              title: const Text('Labels'),
              onTap: () { Navigator.pop(sheet); _editLabels(); },
            ),
            ListTile(
              leading: Icon(Icons.assignment_ind_outlined, color: AppColors.cyan),
              title: const Text('Take this chat'),
              onTap: () { Navigator.pop(sheet); _claim(); },
            ),
            ListTile(
              leading: Icon(Icons.phone_forwarded_outlined, color: AppColors.cyan),
              title: const Text('Ask to call'),
              subtitle: const Text('The customer can allow your calls for 7 days or always'),
              onTap: () { Navigator.pop(sheet); _askToCall(); },
            ),
          ]),
        ),
      ),
    );
  }

  /// Calls the customer as the business (they see the business name). Paid from the
  /// business wallet; the server refuses if the business hasn't paid.
  Future<void> _callCustomer({required bool video}) async {
    final phone = _phone;
    if (phone == null) return;
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final callService = context.read<CallService>();
    try {
      final session = await callService.startCall(calleeIdentifier: phone, callType: video ? 'video' : 'voice', asBusiness: true);
      await navigator.push(MaterialPageRoute(builder: (_) => CallScreen(session: session, callService: callService)));
    } catch (e) {
      final noPermission = e is ApiException && e.code == 'NO_CALL_PERMISSION';
      messenger.showSnackBar(SnackBar(
        content: Text(friendlyCallError(e)),
        action: noPermission ? SnackBarAction(label: 'Ask to call', onPressed: _askToCall) : null,
      ));
    }
  }

  /// Asks the customer to allow calls (WhatsApp call permission request):
  /// they can allow for 7 days, always, or say no. Limited to 1 a day, 2 a week.
  Future<void> _askToCall() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final typed = _input.text.trim();
      await ApiService.post('$_base/conversations/${widget.conversationId}/call-permission', typed.isEmpty ? {} : {'text': typed});
      if (typed.isNotEmpty) _input.clear();
      messenger.showSnackBar(const SnackBar(content: Text('Asked. The customer can allow calls for 7 days or always.')));
      await _load(quiet: true);
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message.isNotEmpty ? e.message : 'Could not ask. Try again.')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not ask. Try again.')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final typed = _input.text;
    final matches = typed.startsWith('/')
        ? _quickReplies.where((q) => '${q['shortcut']}'.startsWith(typed.substring(1).toLowerCase())).take(5).toList()
        : const <Map<String, dynamic>>[];
    final ours = _messages.where((m) => m['deliveryToCustomer'] != null);
    final lastFailed = ours.isNotEmpty && ours.last['deliveryToCustomer'] == 'failed';
    return Scaffold(
      backgroundColor: AppColors.backgroundMid,
      appBar: AppBar(
        titleSpacing: 0,
        title: InkWell(
          onTap: _customerInfo,
          child: Row(children: [
            NtAvatar(name: _name, avatarUrl: _avatar, size: 38),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(_name, overflow: TextOverflow.ellipsis),
                if (_customerTyping)
                  const TypingLabel()
                else if (_phone != null && _phone != _name)
                  Text(prettyPhone(_phone), style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
              ]),
            ),
          ]),
        ),
        actions: [
          if (_phone != null) ...[
            IconButton(tooltip: 'Voice call', icon: const Icon(Icons.call_outlined), onPressed: () => _callCustomer(video: false)),
            IconButton(tooltip: 'Video call', icon: const Icon(Icons.videocam_outlined), onPressed: () => _callCustomer(video: true)),
          ],
          IconButton(tooltip: 'Labels', icon: const Icon(Icons.label_outline), onPressed: _editLabels),
          IconButton(tooltip: 'Take this chat', icon: const Icon(Icons.assignment_ind_outlined), onPressed: _claim),
        ],
      ),
      body: Column(children: [
        if (_labels.isNotEmpty)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
            color: AppColors.surface,
            child: Wrap(spacing: 6, runSpacing: 4, children: [for (final l in _labels) LabelChip(l)]),
          ),
        if (lastFailed)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(10),
            color: AppColors.orange.withValues(alpha: 0.12),
            child: Row(children: [
              Icon(Icons.info_outline, color: AppColors.orange, size: 18),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Not delivered: this number is not on NeuraTalk yet, or they blocked you.',
                    style: TextStyle(color: AppColors.ink, fontSize: 13)),
              ),
              TextButton(
                onPressed: () => Share.share('Chat with us on NeuraTalk — messages and calls in your own language: https://neuratalk.in'),
                child: const Text('Invite'),
              ),
            ]),
          ),
        Expanded(
          child: _loading
              ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
              : _error != null
                  ? NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load this chat", message: _error!, error: true, actionLabel: 'Try again', onAction: _load)
                  : ListView.builder(
                      reverse: true,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      itemCount: _messages.length,
                      itemBuilder: (_, i) {
                        final k = _messages.length - 1 - i;
                        final divider = ntDayDivider(k > 0 ? _messages[k - 1]['createdAt'] : null, _messages[k]['createdAt']);
                        final bubble = _bubble(_messages[k]);
                        return divider == null ? bubble : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [divider, bubble]);
                      },
                    ),
        ),
        if (matches.isNotEmpty)
          Container(
            color: AppColors.surface,
            child: Column(children: [
              for (final q in matches)
                ListTile(
                  dense: true,
                  title: Text('/${q['shortcut']}', style: TextStyle(color: AppColors.cyan, fontWeight: FontWeight.w700)),
                  subtitle: Text('${q['text']}', maxLines: 2, overflow: TextOverflow.ellipsis),
                  onTap: () => _input.text = '${q['text']}',
                ),
            ]),
          ),
        if (_windowOpen == false)
          SafeArea(
            top: false,
            child: Container(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
              decoration: BoxDecoration(color: AppColors.surface, border: Border(top: BorderSide(color: AppColors.border))),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text(
                  '$_name hasn\'t written to you in the last 24 hours. Like WhatsApp Business, you can start again only with a template NeuraTalk approved — they can reply to it, and then you can chat freely.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                ),
                const SizedBox(height: 8),
                FilledButton.icon(
                  onPressed: _sending ? null : _sendTemplate,
                  icon: const Icon(Icons.description_outlined),
                  label: const Text('Send an approved template'),
                ),
              ]),
            ),
          )
        else ...[
        if (_replyTo != null)
          ReplyBar(
            message: _replyTo!,
            fromLabel: _replyTo!['deliveryToCustomer'] != null ? 'yourself' : _name,
            onClose: () => setState(() => _replyTo = null),
          ),
        SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.fromLTRB(4, 8, 8, 8),
            decoration: BoxDecoration(color: AppColors.surface, border: Border(top: BorderSide(color: AppColors.border))),
            child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              IconButton(
                key: const Key('business-plus'),
                tooltip: 'Attach, form, products, payment',
                onPressed: _sending ? null : _plusMenu,
                icon: Icon(Icons.add, color: AppColors.ink, size: 28),
              ),
              Expanded(
                child: Container(decoration: ntComposerField(), child: TextField(
                  controller: _input,
                  minLines: 1,
                  maxLines: 4,
                  maxLength: 8192,
                  onChanged: _typing.onChanged,
                  textCapitalization: TextCapitalization.sentences,
                  style: TextStyle(color: AppColors.ink, fontSize: 16),
                  decoration: ntComposerDecoration('Reply  ·  / for quick replies'),
                )),
              ),
              const SizedBox(width: 6),
              NtSendButton(busy: _sending, onPressed: () => _send()),
            ]),
          ),
        ),
        ],
      ]),
    );
  }

  /// Everything that can be sent besides text, in one sheet (leaves room to type).
  void _plusMenu() {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(22))),
      builder: (sheet) {
        Widget item(IconData icon, String title, String subtitle, VoidCallback run) => ListTile(
              leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(icon, color: AppColors.cyan)),
              title: Text(title, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
              subtitle: Text(subtitle, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              onTap: () {
                Navigator.pop(sheet);
                run();
              },
            );
        return SafeArea(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const SizedBox(height: 8),
            item(Icons.attach_file, 'Photo, file or location', 'From your phone', _attach),
            item(Icons.shopping_bag_outlined, 'Products', 'From your catalog', _sendProducts),
            item(Icons.assignment_outlined, 'Form', 'Ask questions, get answers in the chat', _sendForm),
            item(Icons.currency_rupee, 'Payment request', 'UPI', _requestPayment),
            const SizedBox(height: 8),
          ]),
        );
      },
    );
  }

  Widget _bubble(Map<String, dynamic> m) {
    // Business side = messages delivered to the customer (agents, campaigns, codes).
    final ours = m['deliveryToCustomer'] != null;
    final location = m['messageType'] == 'location' ? ((m['metadata'] as Map?)?['location'] as Map?) : null;
    // A template whose header is a location: the pin above the text (the text still shows).
    final headerLocation = location == null ? ((m['metadata'] as Map?)?['location'] as Map?) : null;
    final quoted = m['replyTo'] is Map ? m['replyTo'] as Map : null;
    // Was the quoted message ours? (Its sender is the business or one of the team.)
    final quotedOurs = quoted != null && _messages.any((x) => x['id'] == quoted['id'] && x['deliveryToCustomer'] != null);
    final original = '${m['content'] ?? ''}';
    final translated = m['translatedContent'] as String?;
    final attachments = (m['attachments'] as List? ?? const []).whereType<Map>().map((a) => Map<String, dynamic>.from(a)).toList();
    final tick = ours ? _ticks[m['deliveryToCustomer']] : null;
    final link = attachments.isEmpty ? firstLinkIn(original) : null;
    final hasText = location == null && (attachments.isEmpty || !RegExp(r'^(📷|🎬|🎤|📄) ').hasMatch(original));
    // What the customer wrote stays on top; the translation has its own card.
    final hasCard = hasText && translated != null && translated.trim().isNotEmpty && translated != original;
    // Which teammate sent it (only the team sees this, like a shared inbox).
    final sentBy = m['sentBy'] is Map ? m['sentBy'] as Map : null;
    final myId = context.read<AuthProvider>().user?['id'];
    final agent = sentBy == null ? null : (sentBy['userId'] == myId ? 'You' : sentBy['name']?.toString());
    return Align(
      alignment: ours ? Alignment.centerRight : Alignment.centerLeft,
      child: GestureDetector(
        onLongPress: () => _messageActions(m, ours),
        child: WithReactions(
        reactions: m['reactions'] as Map?,
        alignEnd: ours,
        onTap: () => _messageActions(m, ours),
        child: Column(crossAxisAlignment: ours ? CrossAxisAlignment.end : CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
        margin: const EdgeInsets.symmetric(vertical: 3),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
        decoration: ntBubbleDecoration(own: ours),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (quoted != null) QuotedMessage(quoted: quoted, fromLabel: quotedOurs ? 'You' : _name),
          if (location != null)
            ChatLocationAttachment(
              geo: 'geo:${location['latitude']},${location['longitude']}',
              title: (location['name'] ?? location['address'])?.toString(),
            ),
          for (final a in attachments)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: (a['type'] == 'image' || '${a['mimeType']}'.startsWith('image/'))
                  ? ChatImageAttachment(objectPath: a['url'] as String, name: original)
                  : (a['type'] == 'video' || '${a['mimeType']}'.startsWith('video/'))
                      ? ChatVideoAttachment(objectPath: a['url'] as String, name: original, size: (a['sizeBytes'] as num?)?.toInt())
                      : (a['type'] == 'voice' || a['type'] == 'audio' || '${a['mimeType']}'.startsWith('audio/'))
                      ? ChatAudioAttachment(objectPath: a['url'] as String)
                      : ChatFileAttachment(
                          objectPath: a['url'] as String,
                          name: original.replaceFirst(RegExp(r'^\S+\s'), ''),
                          size: (a['sizeBytes'] as num?)?.toInt(),
                          mime: a['mimeType'] as String?,
                        ),
            ),
          if ((m['metadata'] as Map?)?['offer'] is Map) OfferBannerView(offer: (m['metadata'] as Map)['offer'] as Map),
          if (headerLocation != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: ChatLocationAttachment(
                geo: 'geo:${headerLocation['latitude']},${headerLocation['longitude']}',
                title: (headerLocation['name'] ?? headerLocation['address'])?.toString(),
              ),
            ),
          if ((m['metadata'] as Map?)?['header'] is String)
            Text('${(m['metadata'] as Map)['header']}', style: TextStyle(color: AppColors.ink, fontSize: 15, fontWeight: FontWeight.w800)),
          if (hasText) Text(original, style: TextStyle(color: AppColors.ink, fontSize: NtType.body, height: 1.35)),
          // The translation, in the same bubble, under the original.
          if (hasCard) NtInlineTranslation(
            label: m['translatedLanguage'] is String ? 'Translated · ${Languages.name(m['translatedLanguage'] as String)}' : 'Translated',
            text: translated,
            own: ours,
            listenLanguage: m['translatedLanguage'] as String?,
          ),
          if ((m['metadata'] as Map?)?['footer'] is String)
            Text('${(m['metadata'] as Map)['footer']}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          if (m['messageType'] == 'product' && (m['metadata'] as Map?)?['products'] is List)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: ProductCardsView(
                products: ((m['metadata'] as Map)['products'] as List).whereType<Map>().map((p) => Map<String, dynamic>.from(p)).toList(),
              ),
            ),
          // Our buttons as the customer sees them (not tappable here).
          if ((m['metadata'] as Map?)?['buttons'] is List)
            MessageButtonsView(buttons: (m['metadata'] as Map)['buttons'] as List, offerEnded: offerHasEnded((m['metadata'] as Map)['offer'] as Map?)),
          if ((m['metadata'] as Map?)?['list'] is Map) MessageListView(list: (m['metadata'] as Map)['list'] as Map),
          if ((m['metadata'] as Map?)?['locationRequest'] == true) const LocationRequestView(),
          if ((m['metadata'] as Map?)?['contact'] is Map) ContactCardView(contact: (m['metadata'] as Map)['contact'] as Map),
          if ((m['metadata'] as Map?)?['contacts'] is List) ContactCardsView(contacts: (m['metadata'] as Map)['contacts'] as List),
          if (((m['metadata'] as Map?)?['carousel'] as Map?)?['cards'] is List)
            MediaCarouselView(cards: ((m['metadata'] as Map)['carousel'] as Map)['cards'] as List),
          if ((m['metadata'] as Map?)?['addressRequest'] is Map)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text('🏠 Asked for a delivery address', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5))),
          if ((m['metadata'] as Map?)?['callPermissionRequest'] == true)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text('📞 Asked to allow calls', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5))),
          if ((m['metadata'] as Map?)?['address'] is Map) AddressCardView(address: (m['metadata'] as Map)['address'] as Map),
          if ((m['metadata'] as Map?)?['payment'] is Map)
            PaymentCardView(
              payment: (m['metadata'] as Map)['payment'] as Map,
              businessView: true,
              onSettle: (s) => _settlePayment((m['metadata'] as Map)['payment'] as Map, s),
            ),
          if ((m['metadata'] as Map?)?['buttonReply'] is Map)
            Text('Tapped a button', style: TextStyle(color: AppColors.textMuted, fontSize: 11, fontStyle: FontStyle.italic)),
          if (link != null) LinkPreviewCard(url: link),
          const SizedBox(height: 4),
          Text(
            [if (ours && agent != null) agent, if (m['editedAt'] != null) 'Edited', _time(m['createdAt']), if (tick != null) tick].join(' · '),
            style: TextStyle(color: tick == 'Not delivered' ? AppColors.orange : AppColors.textMuted, fontSize: 11.5),
          ),
        ]),
      ),
      ]),
      ),
      ),
    );
  }

  /// React as the business, copy, or edit my own reply (15 minutes).
  void _messageActions(Map<String, dynamic> m, bool ours) {
    final id = (m['id'] as num?)?.toInt();
    if (id == null) return;
    final mine = _businessParticipantId == null ? null : ((m['reactions'] as Map?) ?? const {})['$_businessParticipantId']?.toString();
    final sent = DateTime.tryParse('${m['createdAt']}');
    final canEdit = ours && m['messageType'] == 'text' && m['category'] == 'conversational'
        && sent != null && DateTime.now().difference(sent.toLocal()) < const Duration(minutes: 15);
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheet) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          QuickReactionRow(mine: mine, onPick: (emoji) {
            Navigator.pop(sheet);
            _react(id, mine == emoji ? null : emoji);
          }),
          Divider(height: 1, color: AppColors.border),
          if (_windowOpen != false)
            ListTile(
              leading: Icon(Icons.reply, color: AppColors.cyan),
              title: const Text('Reply'),
              onTap: () {
                Navigator.pop(sheet);
                setState(() => _replyTo = m);
              },
            ),
          ListTile(
            leading: Icon(Icons.copy_outlined, color: AppColors.cyan),
            title: const Text('Copy'),
            onTap: () {
              Navigator.pop(sheet);
              Clipboard.setData(ClipboardData(text: '${m['translatedContent'] ?? m['content'] ?? ''}'));
            },
          ),
          if (canEdit)
            ListTile(
              leading: Icon(Icons.edit_outlined, color: AppColors.cyan),
              title: const Text('Edit'),
              onTap: () {
                Navigator.pop(sheet);
                _edit(id, '${m['content'] ?? ''}');
              },
            ),
        ]),
      ),
    );
  }

  Future<void> _react(int messageId, String? emoji) async {
    try {
      await ApiService.post('$_base/conversations/${widget.conversationId}/messages/$messageId/reaction', {'emoji': emoji});
      await _load(quiet: true);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not react. Try again.')));
    }
  }

  Future<void> _edit(int messageId, String current) async {
    final ctrl = TextEditingController(text: current);
    final next = await showDialog<String>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Edit reply'),
        content: TextField(controller: ctrl, autofocus: true, maxLines: 5, minLines: 1),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(d, ctrl.text.trim()), child: const Text('Save')),
        ],
      ),
    );
    ctrl.dispose();
    if (next == null || next.isEmpty || next == current) return;
    try {
      await ApiService.patch('$_base/conversations/${widget.conversationId}/messages/$messageId', {'content': next});
      await _load(quiet: true);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not edit.')));
    }
  }

  String _time(dynamic raw) {
    final dt = DateTime.tryParse('$raw')?.toLocal();
    if (dt == null) return '';
    final h = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
    return '$h:${dt.minute.toString().padLeft(2, '0')} ${dt.hour < 12 ? 'AM' : 'PM'}';
  }
}
