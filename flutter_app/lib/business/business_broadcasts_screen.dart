import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';

import '../services/api_service.dart';
import '../services/media_store.dart';
import '../theme/app_theme.dart';
import '../widgets/attachment_picker.dart';
import '../widgets/nt_ui.dart';
import 'business_account.dart';
import 'business_appeals.dart';

/// Broadcasts from the phone: write a message template (NeuraTalk reviews
/// it), then send an approved one to all your customers. Consent, blocks,
/// daily limit and wallet are all checked by the server at send time.
class BusinessBroadcastsScreen extends StatefulWidget {
  const BusinessBroadcastsScreen({super.key, this.initialTab = 0});

  /// 0 = Send, 1 = Templates.
  final int initialTab;

  @override
  State<BusinessBroadcastsScreen> createState() => _BusinessBroadcastsScreenState();
}

class _BusinessBroadcastsScreenState extends State<BusinessBroadcastsScreen> {
  List<Map<String, dynamic>> _broadcasts = [];
  List<Map<String, dynamic>> _templates = [];
  /// {used, max, verified, custom}: 250 templates, 6,000 with the blue tick.
  Map<String, dynamic>? _limit;
  Appeals? _appeals;
  bool _loading = true;
  String? _error;
  bool _sending = false;
  bool _noAccess = false;

  String get _base => context.read<BusinessAccount>().base;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final b = await ApiService.get('$_base/broadcasts');
      final t = await ApiService.get('$_base/broadcast-templates');
      _appeals = await Appeals.load(_base);
      if (!mounted) return;
      setState(() {
        _broadcasts = ((b['broadcasts'] as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
        _templates = ((t['templates'] as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
        _limit = t['limit'] is Map ? Map<String, dynamic>.from(t['limit'] as Map) : null;
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _noAccess = e is ApiException && e.statusCode == 403;
          _error = _noAccess ? 'Broadcast tools are off for you' : "Couldn't load broadcasts.";
        });
      }
    }
  }

  /// Same as "Turn on" on the website: gives me the business tools
  /// (customers, templates, broadcasts). Only an owner/admin may do it.
  Future<void> _turnOn() async {
    setState(() => _loading = true);
    try {
      final g = await ApiService.get('$_base/rbac/grantable-permissions');
      await ApiService.post('$_base/rbac/grant-business-access', {'permissions': g['permissions']});
      _noAccess = false;
      await _load();
    } catch (e) {
      if (!mounted) return;
      setState(() => _loading = false);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(e is ApiException && e.statusCode == 403
            ? 'Only the business owner or an admin can turn this on. Ask them.'
            : 'Could not turn it on. Try again.'),
      ));
    }
  }

  static String _category(Object? c) => c == 'marketing' ? 'Offer' : 'Update';

  static Widget _card({required Widget child}) => Container(
        margin: const EdgeInsets.fromLTRB(16, 10, 16, 0),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
        child: child,
      );

  static Widget _tag(String text, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
        child: Text(text, style: TextStyle(color: color, fontSize: 12.5, fontWeight: FontWeight.w700)),
      );

  static (String, Color) _templateStatus(Map<String, dynamic> t) {
    switch (t['status']) {
      case 'approved':
        return ('Approved', AppColors.green);
      case 'pending_approval':
      case 'submitted':
        return ('NeuraTalk is reviewing', AppColors.orange);
      case 'rejected':
        return ('Not approved', AppColors.red);
      default:
        return (t['rejectionReason'] != null ? 'Not approved' : 'Draft', AppColors.textSecondary);
    }
  }

  Future<void> _newTemplate() async {
    final created = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(
      value: context.read<BusinessAccount>(),
      child: const _NewTemplateScreen(),
    )));
    if (created == true) _load();
  }

  static String _when(Object? iso) {
    final t = DateTime.tryParse(iso?.toString() ?? '')?.toLocal();
    if (t == null) return '';
    return DateFormat('d MMM, h:mm a').format(t);
  }

  /// Date + time picker for a scheduled broadcast (5 minutes to 30 days ahead).
  Future<DateTime?> _pickTime() async {
    final now = DateTime.now();
    final day = await showDatePicker(context: context, firstDate: now, lastDate: now.add(const Duration(days: 30)), initialDate: now);
    if (day == null || !mounted) return null;
    final time = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(now.add(const Duration(hours: 1))));
    if (time == null || !mounted) return null;
    final at = DateTime(day.year, day.month, day.day, time.hour, time.minute);
    if (at.isBefore(now.add(const Duration(minutes: 5)))) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Pick a time at least 5 minutes from now.')));
      return null;
    }
    return at;
  }

  Future<void> _send(Map<String, dynamic> template) async {
    final choice = await showDialog<String>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Send to all your customers?'),
        content: Text(
          '"${template['content']}"\n\nIt goes to your customers on NeuraTalk, in each one\'s language. '
          '${template['category'] == 'marketing' ? 'Only people who agreed to receive offers get it. ' : ''}'
          'Each delivered message is charged to your wallet.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
          OutlinedButton(onPressed: () => Navigator.pop(d, 'schedule'), child: const Text('Schedule')),
          FilledButton(onPressed: () => Navigator.pop(d, 'now'), child: const Text('Send now')),
        ],
      ),
    );
    if (choice == null || !mounted) return;
    DateTime? at;
    if (choice == 'schedule') {
      at = await _pickTime();
      if (at == null) return;
    }
    setState(() => _sending = true);
    try {
      final res = await ApiService.post('$_base/broadcasts', {
        'versionId': template['versionId'],
        if (at != null) 'scheduledAt': at.toUtc().toIso8601String(),
      });
      if (!mounted) return;
      final status = res['status']?.toString();
      final text = status == 'waiting_for_approval'
          ? (res['message']?.toString() ?? 'Waiting for another admin to approve.')
          : status == 'scheduled'
              ? 'Scheduled for ${_when(res['scheduledAt'])}.'
              : 'Sent to ${res['sent'] ?? 0} customers${(res['skipped'] ?? 0) > 0 ? ', ${res['skipped']} skipped (no consent, blocked, limit or wallet)' : ''}.';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
      _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not send. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Widget _broadcastTile(Map<String, dynamic> b) {
    final report = (b['report'] as Map?) ?? const {};
    num n(Object? v) => v is num ? v : 0;
    final delivery = (report['delivery'] as Map?) ?? const {};
    final sent = n(report['sent']);
    final delivered = n((delivery['delivered'] is Map) ? (delivery['delivered'] as Map)['count'] : delivery['delivered']);
    final read = n((delivery['read'] is Map) ? (delivery['read'] as Map)['count'] : delivery['read']);
    final status = b['status']?.toString() ?? '';
    final approval = (b['approval'] as Map?) ?? const {};
    final approvalStatus = approval['status']?.toString();
    final mine = approval['requestedByMe'] == true;
    String line;
    Widget? action;
    final cancel = TextButton(onPressed: _sending ? null : () => _decide(b, 'cancel'), child: const Text('Cancel'));
    final later = b['scheduledAt'] != null ? ' · for ${_when(b['scheduledAt'])}' : '';
    if (status == 'completed' || status == 'running') {
      line = 'Sent $sent · delivered $delivered · read $read';
    } else if (status == 'scheduled') {
      line = 'Scheduled for ${_when(b['scheduledAt'])}';
      action = cancel;
    } else if (status == 'cancelled') {
      line = 'Cancelled';
    } else if (status == 'draft' && approvalStatus == 'pending') {
      line = (mine ? 'Waiting for another admin to approve' : 'Waiting for your approval') + later;
      action = mine
          ? cancel
          : FilledButton(onPressed: _sending ? null : () => _decide(b, 'approve'), child: const Text('Approve'));
    } else if (status == 'draft' && approvalStatus == 'approved') {
      line = 'Approved — not sent yet';
      action = FilledButton(onPressed: _sending ? null : () => _decide(b, 'send'), child: const Text('Send now'));
    } else if (approvalStatus == 'rejected') {
      line = 'Not approved${approval['reason'] != null ? ': ${approval['reason']}' : ''}';
    } else if (status == 'failed') {
      line = 'Failed${b['failureReason'] != null ? ': ${b['failureReason']}' : ''}';
    } else {
      line = status.replaceAll('_', ' ');
    }
    return ListTile(
      trailing: action,
      leading: CircleAvatar(
        backgroundColor: AppColors.cyan.withValues(alpha: 0.12),
        child: Icon(b['category'] == 'marketing' ? Icons.local_offer_outlined : Icons.notifications_active_outlined, color: AppColors.cyan),
      ),
      title: Text(b['name']?.toString() ?? 'Broadcast', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: Text(line, style: TextStyle(color: AppColors.textSecondary)),
    );
  }

  Future<void> _decide(Map<String, dynamic> b, String step) async {
    setState(() => _sending = true);
    try {
      final res = await ApiService.post('$_base/broadcasts/${b['id']}/$step', {});
      if (!mounted) return;
      final status = res['status']?.toString();
      final text = step == 'cancel'
          ? 'Broadcast cancelled.'
          : status == 'scheduled'
              ? 'Approved. It goes out ${_when(res['scheduledAt'])}.'
              : 'Sent to ${res['sent'] ?? 0} customers.';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
      _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not send. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  bool get _full => _limit != null && ((_limit!['used'] as num?) ?? 0) >= ((_limit!['max'] as num?) ?? 1 << 30);

  String _count(Object? n) {
    final v = (n as num?)?.toInt() ?? 0;
    return v >= 1000 ? '${v ~/ 1000},${(v % 1000).toString().padLeft(3, '0')}' : '$v';
  }

  /// Delete a template (WhatsApp: frees a slot, its name is free again after 30 days).
  Future<void> _deleteTemplate(Map<String, dynamic> t) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete this template?'),
        content: const Text("It can't be sent any more and frees a template slot. Messages already sent stay as they are. You can't use its name again for 30 days."),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: TextStyle(color: AppColors.red))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await ApiService.delete('$_base/broadcast-templates/${t['templateId']}');
      await _load();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Template deleted')));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : "Couldn't delete. Try again.")));
    }
  }

  @override
  Widget build(BuildContext context) {
    final approved = _templates.where((t) => t['status'] == 'approved').toList();
    return DefaultTabController(
      length: 2,
      initialIndex: widget.initialTab,
      child: Scaffold(
        backgroundColor: AppColors.background,
        appBar: AppBar(
          title: const Text('Broadcasts'),
          bottom: const TabBar(tabs: [Tab(text: 'Send'), Tab(text: 'Templates')]),
        ),
        body: _loading
            ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
            : _noAccess
                ? ListView(padding: const EdgeInsets.all(24), children: [
                    const SizedBox(height: 40),
                    NtEmptyState(
                      icon: Icons.campaign_outlined,
                      title: _error!,
                      message: 'Turn on business tools to write templates and send offers to your customers. '
                          'NeuraTalk reviews every template before it can be sent.',
                    ),
                    const SizedBox(height: 16),
                    Center(child: FilledButton(onPressed: _turnOn, child: const Text('Turn on business tools'))),
                  ])
            : _error != null
                ? NtEmptyState(icon: Icons.campaign_outlined, title: _error!, message: 'Pull down to try again.', error: true)
                : TabBarView(children: [
                    RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                          child: Text('SEND AN APPROVED TEMPLATE', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
                        ),
                        if (approved.isEmpty)
                          Padding(
                            padding: const EdgeInsets.all(16),
                            child: Text('No approved templates yet. Write one in the Templates tab — NeuraTalk usually reviews it within a day.',
                                style: TextStyle(color: AppColors.textSecondary)),
                          ),
                        for (final t in approved)
                          _card(child: Row(children: [
                            Expanded(
                              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                _tag(_category(t['category']), AppColors.cyanDark),
                                const SizedBox(height: 8),
                                Text(t['content']?.toString() ?? '', maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 15.5, height: 1.4)),
                              ]),
                            ),
                            const SizedBox(width: 12),
                            FilledButton(onPressed: _sending ? null : () => _send(t), child: const Text('Send')),
                          ])),
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 20, 16, 4),
                          child: Text('RECENT BROADCASTS', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
                        ),
                        if (_broadcasts.isEmpty)
                          Padding(padding: const EdgeInsets.all(16), child: Text('None yet.', style: TextStyle(color: AppColors.textSecondary))),
                        for (final b in _broadcasts) _broadcastTile(b),
                      ]),
                    ),
                    RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(padding: const EdgeInsets.only(bottom: 96), children: [
                        if (_limit != null)
                          Padding(
                            key: const ValueKey('template-limit'),
                            padding: const EdgeInsets.fromLTRB(16, 14, 16, 2),
                            child: Text(
                              _full
                                  ? 'All ${_count(_limit!['max'])} templates used. Delete one you no longer use${_limit!['verified'] == true || _limit!['custom'] == true ? '' : ', or get the blue tick to keep up to 6,000'}.'
                                  : '${_count(_limit!['used'])} of ${_count(_limit!['max'])} templates',
                              style: TextStyle(color: _full ? AppColors.red : AppColors.textMuted, fontSize: 13, fontWeight: _full ? FontWeight.w600 : FontWeight.w500),
                            ),
                          ),
                        if (_templates.isEmpty)
                          const NtEmptyState(icon: Icons.description_outlined, title: 'No templates yet', message: 'Write an offer or an order update. NeuraTalk checks it before you can send it.'),
                        for (final t in _templates)
                          Builder(builder: (_) {
                            final (label, color) = _templateStatus(t);
                            final versionId = (t['versionId'] as num?)?.toInt();
                            final reason = t['rejectionReason']?.toString();
                            return _card(
                              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                Expanded(
                                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                    Wrap(spacing: 6, runSpacing: 4, children: [_tag(_category(t['category']), AppColors.cyanDark), _tag(label, color)]),
                                    const SizedBox(height: 8),
                                    Text(t['content']?.toString() ?? '', maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 15.5, height: 1.4)),
                                    if (reason != null && reason.isNotEmpty) ...[
                                      const SizedBox(height: 4),
                                      Text(reason, style: const TextStyle(color: AppColors.red, fontSize: 13.5)),
                                    ],
                                    if (versionId != null)
                                      AppealControl(base: _base, appeals: _appeals, kind: 'template', targetId: versionId, what: 'NeuraTalk rejected this template', onChanged: _load),
                                  ]),
                                ),
                                IconButton(tooltip: 'Delete template', icon: Icon(Icons.delete_outline, color: AppColors.textMuted), onPressed: () => _deleteTemplate(t)),
                              ]),
                            );
                          }),
                      ]),
                    ),
                  ]),
        floatingActionButton: _loading || _error != null ? null : FloatingActionButton.extended(
          heroTag: 'new-template',
          onPressed: _full
              ? () => ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('All template slots are used. Delete one you no longer use first.')))
              : _newTemplate,
          backgroundColor: AppColors.cyan,
          foregroundColor: AppColors.onAccent,
          icon: const Icon(Icons.add),
          label: const Text('New template'),
        ),
      ),
    );
  }
}

class _ButtonDraft {
  String type = 'quick_reply';
  String? fixedId;
  final title = TextEditingController();
  final value = TextEditingController();
}

class _NewTemplateScreen extends StatefulWidget {
  const _NewTemplateScreen();
  @override
  State<_NewTemplateScreen> createState() => _NewTemplateScreenState();
}

class _NewTemplateScreenState extends State<_NewTemplateScreen> {
  final _name = TextEditingController();
  final _content = TextEditingController(text: 'Hi {{name}}, ');
  final _header = TextEditingController();
  final _footer = TextEditingController();
  String _category = 'marketing';

  /// Fill the form from one of NeuraTalk's ready-made templates.
  Future<void> _useLibrary() async {
    List<Map<String, dynamic>> library;
    try {
      final res = await ApiService.get('${context.read<BusinessAccount>().base}/template-library');
      library = ((res['templates'] as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't load ready templates.")));
      return;
    }
    if (!mounted) return;
    final pick = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      builder: (sheet) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.7,
        builder: (_, controller) => ListView(controller: controller, padding: const EdgeInsets.all(16), children: [
          Text('Ready templates', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text('Pick one, change anything, then send it for review.', style: TextStyle(color: AppColors.textSecondary)),
          const SizedBox(height: 8),
          for (final t in library)
            Card(
              color: AppColors.background,
              child: ListTile(
                title: Text('${t['name']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                subtitle: Text('${t['category'] == 'marketing' ? 'Offer' : 'Update'} · ${t['content']}', maxLines: 3, overflow: TextOverflow.ellipsis),
                onTap: () => Navigator.pop(sheet, t),
              ),
            ),
        ]),
      ),
    );
    if (pick == null || !mounted) return;
    setState(() {
      _name.text = '${pick['name']}';
      _category = pick['category'] == 'utility' ? 'utility' : 'marketing';
      _content.text = '${pick['content']}';
      _header.text = pick['header']?.toString() ?? '';
      _footer.text = pick['footer']?.toString() ?? '';
      _buttons
        ..clear()
        ..addAll(((pick['buttons'] as List?) ?? const []).whereType<Map>().map((b) {
          final d = _ButtonDraft()..type = '${b['type']}';
          d.title.text = '${b['title']}';
          d.value.text = '${b['url'] ?? b['phone'] ?? b['code'] ?? ''}';
          d.fixedId = b['id']?.toString();
          return d;
        }));
    });
  }
  bool _saving = false;
  // Optional photo / video / PDF, uploaded to NeuraTalk and reviewed with the text.
  String? _mediaPath;
  String? _mediaName;
  bool _uploading = false;
  // Up to 10 buttons: quick reply / website / call / copy code.
  final List<_ButtonDraft> _buttons = [];

  List<Map<String, dynamic>>? _buttonsPayload() {
    if (_buttons.isEmpty) return null;
    var n = 0;
    return [
      for (final b in _buttons)
        if (b.title.text.trim().isNotEmpty)
          {
            'type': b.type,
            'title': b.title.text.trim(),
            // Library buttons keep their id ("stop" turns offers off when tapped).
            if (b.type == 'quick_reply') 'id': b.fixedId ?? 'btn_${++n}',
            if (b.type == 'url') 'url': b.value.text.trim(),
            if (b.type == 'call') 'phone': b.value.text.trim(),
            if (b.type == 'copy_code') 'code': b.value.text.replaceAll(RegExp(r'\s'), ''),
          },
    ];
  }

  Widget _buttonEditor(_ButtonDraft b) {
    return Card(
      color: AppColors.surface,
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 4, 8),
        child: Column(children: [
          Row(children: [
            Expanded(
              child: DropdownButton<String>(
                value: b.type,
                isExpanded: true,
                underline: const SizedBox.shrink(),
                items: const [
                  DropdownMenuItem(value: 'quick_reply', child: Text('Quick reply (customer taps to answer)')),
                  DropdownMenuItem(value: 'url', child: Text('Visit website')),
                  DropdownMenuItem(value: 'call', child: Text('Call phone number')),
                  DropdownMenuItem(value: 'copy_code', child: Text('Copy a code (coupon)')),
                ],
                onChanged: (v) => setState(() => b.type = v ?? b.type),
              ),
            ),
            IconButton(tooltip: 'Remove button', icon: const Icon(Icons.close), onPressed: () => setState(() => _buttons.remove(b))),
          ]),
          TextField(controller: b.title, maxLength: 25, decoration: const InputDecoration(labelText: 'Button text', hintText: 'Yes, I want it', isDense: true)),
          if (b.type != 'quick_reply')
            TextField(
              controller: b.value,
              maxLength: b.type == 'copy_code' ? 20 : null,
              keyboardType: b.type == 'url' ? TextInputType.url : b.type == 'copy_code' ? TextInputType.text : TextInputType.phone,
              decoration: InputDecoration(
                labelText: b.type == 'url' ? 'Website (https://…)' : b.type == 'copy_code' ? 'Code (no spaces)' : 'Phone number',
                hintText: b.type == 'url' ? 'https://yourshop.in/offer' : b.type == 'copy_code' ? 'DIWALI20' : '+91 98xxxxxxxx',
                isDense: true,
              ),
            ),
        ]),
      ),
    );
  }

  Future<void> _pickMedia() async {
    final picked = await AttachmentPicker.show(context);
    if (picked.isEmpty || !mounted) return;
    final (file, name) = picked.first;
    final mime = MediaStore.contentTypeFor(name);
    if (!(mime.startsWith('image/') || mime.startsWith('video/') || mime == 'application/pdf')) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Use a photo, an MP4 video or a PDF.')));
      return;
    }
    setState(() => _uploading = true);
    try {
      final path = await MediaStore.upload(file, name);
      if (mounted) setState(() { _mediaPath = path; _mediaName = name; });
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Upload failed. Try again.')));
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _save() async {
    if (_saving || _uploading) return;
    setState(() => _saving = true);
    try {
      await ApiService.post('${context.read<BusinessAccount>().base}/broadcast-templates', {
        'name': _name.text.trim().isEmpty ? 'Message' : _name.text.trim(),
        'category': _category,
        'content': _content.text.trim(),
        if (_header.text.trim().isNotEmpty) 'header': _header.text.trim(),
        if (_footer.text.trim().isNotEmpty) 'footer': _footer.text.trim(),
        if (_mediaPath != null) 'mediaUrl': _mediaPath,
        if (_buttonsPayload() != null) 'buttons': _buttonsPayload(),
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Sent to NeuraTalk for review.')));
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() => _saving = false);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not save.')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('New template')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        OutlinedButton.icon(
          onPressed: _useLibrary,
          icon: const Icon(Icons.auto_awesome_outlined),
          label: const Text('Start from a ready template'),
        ),
        const SizedBox(height: 8),
        TextField(controller: _name, maxLength: 60, decoration: const InputDecoration(labelText: 'Name (only you see it)', hintText: 'Diwali offer')),
        const SizedBox(height: 8),
        Text('Type', style: TextStyle(color: AppColors.textSecondary)),
        RadioGroup<String>(
          groupValue: _category,
          onChanged: (v) => setState(() => _category = v ?? _category),
          child: const Column(children: [
            RadioListTile<String>(
              value: 'marketing',
              title: Text('Offer or promotion'), subtitle: Text('Only customers who said yes to offers receive it'),
            ),
            RadioListTile<String>(
              value: 'utility',
              title: Text('Order or account update'), subtitle: Text('Must not contain offers — NeuraTalk checks this'),
            ),
          ]),
        ),
        const SizedBox(height: 8),
        TextField(controller: _header, maxLength: 60, decoration: const InputDecoration(labelText: 'Heading (optional, bold)', hintText: 'Festival special 🎉')),
        TextField(
          controller: _content,
          minLines: 4,
          maxLines: 8,
          maxLength: 1024,
          decoration: const InputDecoration(labelText: 'Message', helperText: '{{name}} becomes each customer\'s name. Each customer reads it in their own language.'),
        ),
        TextField(controller: _footer, maxLength: 60, decoration: const InputDecoration(labelText: 'Footer (optional, small)', hintText: 'Reply STOP to stop offers')),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: _uploading ? null : _pickMedia,
          icon: _uploading
              ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
              : Icon(_mediaPath == null ? Icons.attach_file : Icons.check_circle, color: _mediaPath == null ? null : AppColors.green),
          label: Text(_mediaPath == null ? 'Add a photo, video or PDF (optional)' : _mediaName ?? 'File added'),
        ),
        if (_mediaPath != null)
          TextButton(onPressed: () => setState(() { _mediaPath = null; _mediaName = null; }), child: const Text('Remove the file')),
        const SizedBox(height: 12),
        Text('BUTTONS (OPTIONAL, UP TO 10)', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
        const SizedBox(height: 6),
        for (final b in _buttons) _buttonEditor(b),
        if (_buttons.length < 10)
          OutlinedButton.icon(
            onPressed: () => setState(() => _buttons.add(_ButtonDraft())),
            icon: const Icon(Icons.add),
            label: const Text('Add a button'),
          ),
        const SizedBox(height: 16),
        FilledButton(onPressed: _saving || _uploading ? null : _save, child: Text(_saving ? 'Sending…' : 'Send to NeuraTalk for review')),
      ]),
    );
  }
}
