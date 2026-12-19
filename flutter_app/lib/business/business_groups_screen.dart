import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:share_plus/share_plus.dart';

import '../utils/phone_format.dart';
import '../services/api_service.dart';
import '../services/media_store.dart';
import '../theme/app_theme.dart';
import '../screens/business_messages_screen.dart' show formatClockTime;
import '../widgets/chat_attachments.dart';
import '../widgets/nt_ui.dart';
import '../widgets/chat_bubble.dart';
import 'business_account.dart';

/// Business groups (WhatsApp Groups API): a verified business makes a group,
/// shares the invite link and chats with up to 8 customers. People join only
/// with the link (optionally after the business lets them in). Same groups as
/// the web dashboard's Business tools → Groups.
class BusinessGroupsScreen extends StatefulWidget {
  const BusinessGroupsScreen({super.key});

  @override
  State<BusinessGroupsScreen> createState() => _BusinessGroupsScreenState();
}

class _BusinessGroupsScreenState extends State<BusinessGroupsScreen> {
  List<Map<String, dynamic>> _groups = [];
  bool _canCreate = false;
  int _max = 8;
  bool _loading = true;
  String? _error;

  String get _base => context.read<BusinessAccount>().base;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get('$_base/groups');
      if (!mounted) return;
      setState(() {
        _groups = (res['groups'] as List? ?? const []).whereType<Map>().map((g) => Map<String, dynamic>.from(g)).toList();
        _canCreate = res['canCreate'] == true;
        _max = (res['maxParticipants'] as num?)?.toInt() ?? 8;
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() { _loading = false; _error = e is ApiException ? e.message : 'Could not load groups.'; });
    }
  }

  void _open(int id) {
    final account = context.read<BusinessAccount>();
    Navigator.push(context, MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: BusinessGroupChatScreen(groupId: id)),
    )).then((_) => _load());
  }

  Future<void> _create() async {
    final created = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => _NewGroupSheet(base: _base),
    );
    if (created == null || !mounted) return;
    await _load();
    _open((created['id'] as num).toInt());
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Groups')),
      floatingActionButton: _canCreate
          ? FloatingActionButton.extended(onPressed: _create, icon: const Icon(Icons.group_add), label: const Text('New group'))
          : null,
      body: RefreshIndicator(
        onRefresh: _load,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : ListView(padding: const EdgeInsets.only(bottom: 96), children: [
                if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!, style: TextStyle(color: AppColors.red))),
                if (!_canCreate)
                  Container(
                    margin: const EdgeInsets.all(12),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(color: AppColors.cyan.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(12)),
                    child: Row(children: [
                      Icon(Icons.verified_outlined, color: AppColors.cyan),
                      const SizedBox(width: 10),
                      Expanded(child: Text('Groups are for verified businesses. Get the blue tick in Tools → Verified business.', style: TextStyle(color: AppColors.ink))),
                    ]),
                  ),
                if (_groups.isEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(32, 48, 32, 0),
                    child: Column(children: [
                      Icon(Icons.groups_outlined, size: 56, color: AppColors.textMuted),
                      const SizedBox(height: 12),
                      Text('No groups yet', style: TextStyle(color: AppColors.ink, fontSize: 17, fontWeight: FontWeight.w600)),
                      const SizedBox(height: 6),
                      Text('Make a group for your regular customers (up to $_max people). They join with a link.',
                          textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
                    ]),
                  ),
                for (final g in _groups)
                  ListTile(
                    leading: NtAvatar(name: '${g['subject']}', avatarUrl: g['iconUrl'] as String?, size: 48),
                    title: Text('${g['subject']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                    subtitle: Text(
                      '${g['totalParticipantCount']} of $_max people${g['suspended'] == true ? ' · suspended' : ''}',
                      style: TextStyle(color: g['suspended'] == true ? AppColors.red : AppColors.textSecondary),
                    ),
                    trailing: (g['pendingJoinRequests'] as num? ?? 0) > 0
                        ? Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            decoration: BoxDecoration(color: AppColors.cyan, borderRadius: BorderRadius.circular(12)),
                            child: Text('${g['pendingJoinRequests']} waiting', style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600)),
                          )
                        : null,
                    onTap: () => _open((g['id'] as num).toInt()),
                  ),
              ]),
      ),
    );
  }
}

class _NewGroupSheet extends StatefulWidget {
  const _NewGroupSheet({required this.base});
  final String base;
  @override
  State<_NewGroupSheet> createState() => _NewGroupSheetState();
}

class _NewGroupSheetState extends State<_NewGroupSheet> {
  final _subject = TextEditingController();
  final _description = TextEditingController();
  bool _approval = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _subject.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _create() async {
    setState(() { _busy = true; _error = null; });
    try {
      final res = await ApiService.post('${widget.base}/groups', {
        'subject': _subject.text.trim(),
        if (_description.text.trim().isNotEmpty) 'description': _description.text.trim(),
        'joinApprovalMode': _approval ? 'approval_required' : 'auto_approve',
      });
      if (mounted) Navigator.pop(context, Map<String, dynamic>.from(res['group'] as Map));
    } catch (e) {
      if (mounted) setState(() { _busy = false; _error = e is ApiException ? e.message : 'Could not create. Try again.'; });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(context).viewInsets.bottom + 20),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('New group', style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w600)),
        const SizedBox(height: 12),
        TextField(controller: _subject, autofocus: true, maxLength: 128, onChanged: (_) => setState(() {}), decoration: const InputDecoration(labelText: 'Group name', hintText: 'VIP customers')),
        TextField(controller: _description, maxLength: 2048, maxLines: 3, minLines: 1, decoration: const InputDecoration(labelText: 'Description (optional)')),
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          value: _approval,
          onChanged: (v) => setState(() => _approval = v),
          title: const Text('Approve new members'),
          subtitle: const Text('People who open the link ask to join; you let them in.'),
        ),
        Text('Up to 8 customers. You can\'t add people yourself: they join with the group\'s invite link.', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: AppColors.red))),
        const SizedBox(height: 16),
        FilledButton(onPressed: _busy || _subject.text.trim().isEmpty ? null : _create, child: Text(_busy ? 'Creating…' : 'Create group')),
      ]),
    );
  }
}

/// One business group: the chat (the business posts as itself) and its info.
class BusinessGroupChatScreen extends StatefulWidget {
  const BusinessGroupChatScreen({super.key, required this.groupId});
  final int groupId;
  @override
  State<BusinessGroupChatScreen> createState() => _BusinessGroupChatScreenState();
}

class _BusinessGroupChatScreenState extends State<BusinessGroupChatScreen> {
  static const _nameColours = [Color(0xFFE11D48), Color(0xFF0284C7), Color(0xFFD97706), Color(0xFF7C3AED), Color(0xFF047857), Color(0xFFC026D3), Color(0xFF0E7490), Color(0xFFEA580C)];
  final _input = TextEditingController();
  final _scroll = ScrollController();
  Map<String, dynamic>? _group;
  List<Map<String, dynamic>> _messages = [];
  bool _sending = false;
  Timer? _poll;

  String get _base => '${context.read<BusinessAccount>().base}/groups/${widget.groupId}';

  @override
  void initState() {
    super.initState();
    _input.addListener(() => setState(() {}));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadInfo();
      _loadMessages();
      _poll = Timer.periodic(const Duration(seconds: 4), (_) => _loadMessages());
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _loadInfo() async {
    try {
      final res = await ApiService.get(_base);
      if (mounted) setState(() => _group = Map<String, dynamic>.from(res['group'] as Map));
    } on ApiException catch (e) {
      if (e.statusCode == 404 && mounted) Navigator.pop(context);
    } catch (_) {}
  }

  Future<void> _loadMessages() async {
    try {
      final res = await ApiService.get('$_base/messages');
      if (!mounted) return;
      final next = (res['messages'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
      final grew = next.length != _messages.length;
      setState(() => _messages = next);
      if (grew) {
        _loadInfo();
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
        });
      }
    } catch (_) {}
  }

  Future<void> _send(Map<String, dynamic> body) async {
    setState(() => _sending = true);
    try {
      await ApiService.post('$_base/messages', body);
      _input.clear();
      await _loadMessages();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Not sent. Try again.')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _attach() async {
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surface,
      builder: (sheet) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
        ListTile(leading: const Icon(Icons.photo_outlined), title: const Text('Photo'), onTap: () => Navigator.pop(sheet, 'photo')),
        ListTile(leading: const Icon(Icons.videocam_outlined), title: const Text('Video'), onTap: () => Navigator.pop(sheet, 'video')),
        ListTile(leading: const Icon(Icons.description_outlined), title: const Text('Document'), onTap: () => Navigator.pop(sheet, 'document')),
      ])),
    );
    if (choice == null) return;
    File? file;
    String? name;
    String mime = 'application/octet-stream';
    if (choice == 'photo' || choice == 'video') {
      final x = choice == 'photo'
          ? await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85, maxWidth: 2400)
          : await ImagePicker().pickVideo(source: ImageSource.gallery);
      if (x == null) return;
      file = File(x.path);
      name = x.name;
      mime = choice == 'photo' ? 'image/jpeg' : 'video/mp4';
    } else {
      final r = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: const ['pdf', 'doc', 'docx', 'xls', 'xlsx']);
      final path = r?.files.single.path;
      if (path == null) return;
      file = File(path);
      name = r!.files.single.name;
      mime = name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream';
    }
    final size = await file.length();
    if (size > 16 * 1024 * 1024) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Keep it under 16 MB.')));
      return;
    }
    setState(() => _sending = true);
    try {
      final path = await MediaStore.upload(file, name);
      await _send({'attachmentUrl': path, 'attachmentMime': mime, 'attachmentTitle': name, 'attachmentSize': size, if (_input.text.trim().isNotEmpty) 'content': _input.text.trim()});
    } catch (_) {
      if (mounted) {
        setState(() => _sending = false);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Upload failed. Try again.')));
      }
    }
  }

  void _openInfo() {
    final account = context.read<BusinessAccount>();
    Navigator.push(context, MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: BusinessGroupInfoScreen(groupId: widget.groupId)),
    )).then((deleted) {
      if (deleted == true && mounted) {
        Navigator.pop(context);
      } else {
        _loadInfo();
      }
    });
  }

  Widget _bubble(Map<String, dynamic> m) {
    final sender = m['sender'] as Map?;
    final mine = sender?['isBusiness'] == true;
    final senderId = (m['senderId'] as num?)?.toInt() ?? 0;
    final url = m['attachmentUrl'] as String?;
    final mime = m['attachmentMime']?.toString() ?? '';
    final text = m['originalContent']?.toString() ?? m['displayContent']?.toString() ?? '';
    final shown = m['displayContent']?.toString() ?? text;
    final hasText = url == null || (text.isNotEmpty && text != m['attachmentTitle']);
    final hasCard = !mine && hasText && shown.trim().isNotEmpty && shown != text;
    final agent = (m['sentByAgent'] as Map?)?['name'];
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Column(crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
        margin: const EdgeInsets.symmetric(vertical: 3),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
        decoration: ntBubbleDecoration(own: mine),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (!mine)
            Text('${sender?['username'] ?? 'Member'}', style: TextStyle(color: _nameColours[senderId % _nameColours.length], fontSize: 12.5, fontWeight: FontWeight.w600)),
          if (url != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: mime.startsWith('image/')
                  ? ChatImageAttachment(objectPath: url, name: '${m['attachmentTitle'] ?? 'Photo'}')
                  : ChatFileAttachment(objectPath: url, name: '${m['attachmentTitle'] ?? 'File'}', mime: mime),
            ),
          if (hasText) Text(text, style: TextStyle(color: AppColors.ink, fontSize: NtType.body, height: 1.35)),
          // The translation, in the same bubble, under the original.
          if (hasCard) NtInlineTranslation(label: 'Translated', text: shown, own: mine),
          const SizedBox(height: 2),
          Text([if (mine && agent != null) '$agent', formatClockTime(m['createdAt'])].join(' · '), style: TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
        ]),
      ),
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final g = _group;
    final people = (g?['participants'] as List? ?? const []).whereType<Map>().toList();
    final waiting = (g?['joinRequests'] as List? ?? const []).length;
    final suspended = g?['suspended'] == true;
    return Scaffold(
      backgroundColor: AppColors.backgroundMid,
      appBar: AppBar(
        titleSpacing: 0,
        title: InkWell(
          onTap: _openInfo,
          child: Row(children: [
            NtAvatar(name: '${g?['subject'] ?? 'Group'}', avatarUrl: g?['iconUrl'] as String?, size: 38),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text('${g?['subject'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis),
                Text(
                  people.isEmpty ? 'Only you · share the invite link' : 'You, ${people.map((p) => p['name']).join(', ')}',
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 12),
                ),
              ]),
            ),
          ]),
        ),
        actions: [
          if (waiting > 0) TextButton(onPressed: _openInfo, child: Text('$waiting waiting')),
          IconButton(tooltip: 'Group info', icon: const Icon(Icons.info_outline), onPressed: _openInfo),
        ],
      ),
      body: Column(children: [
        if (suspended)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(10),
            color: AppColors.red.withValues(alpha: 0.1),
            child: Text('NeuraTalk suspended this group. Nobody can post until it\'s cleared.', style: TextStyle(color: AppColors.red)),
          ),
        Expanded(
          child: _messages.isEmpty
              ? Center(child: Text('No messages yet. Say hello to your group.', style: TextStyle(color: AppColors.textMuted)))
              : ListView.builder(
                  controller: _scroll,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  itemCount: _messages.length,
                  itemBuilder: (_, i) => _bubble(_messages[i]),
                ),
        ),
        SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.fromLTRB(6, 6, 6, 6),
            color: AppColors.background,
            child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              IconButton(tooltip: 'Attach', icon: Icon(Icons.add, color: AppColors.ink, size: 28), onPressed: _sending || suspended ? null : _attach),
              Expanded(
                child: Container(decoration: ntComposerField(), child: TextField(
                  controller: _input,
                  enabled: !suspended,
                  minLines: 1,
                  maxLines: 5,
                  textCapitalization: TextCapitalization.sentences,
                  style: TextStyle(color: AppColors.ink, fontSize: 16),
                  decoration: ntComposerDecoration(suspended ? 'This group is suspended' : 'Message…'),
                )),
              ),
              const SizedBox(width: 6),
              NtSendButton(
                busy: _sending,
                onPressed: suspended || _input.text.trim().isEmpty ? null : () => _send({'content': _input.text.trim()}),
              ),
            ]),
          ),
        ),
      ]),
    );
  }
}

/// Group info for the business: photo, name, description, join approval,
/// invite link (copy, share, QR, reset), join requests, people, delete.
class BusinessGroupInfoScreen extends StatefulWidget {
  const BusinessGroupInfoScreen({super.key, required this.groupId});
  final int groupId;
  @override
  State<BusinessGroupInfoScreen> createState() => _BusinessGroupInfoScreenState();
}

class _BusinessGroupInfoScreenState extends State<BusinessGroupInfoScreen> {
  Map<String, dynamic>? _g;
  bool _busy = false;

  String get _base => '${context.read<BusinessAccount>().base}/groups/${widget.groupId}';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get(_base);
      if (mounted) setState(() => _g = Map<String, dynamic>.from(res['group'] as Map));
    } catch (_) {}
  }

  Future<void> _act(Future<dynamic> Function() fn, [String? done]) async {
    setState(() => _busy = true);
    try {
      await fn();
      if (done != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(done)));
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Didn\'t work. Try again.')));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _confirm(String title, String body, String action) async =>
      await showDialog<bool>(
        context: context,
        builder: (d) => AlertDialog(
          title: Text(title),
          content: Text(body),
          actions: [
            TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
            TextButton(onPressed: () => Navigator.pop(d, true), child: Text(action, style: TextStyle(color: AppColors.red))),
          ],
        ),
      ) ==
      true;

  Future<void> _editText(String field, String label, int max, {bool multiline = false}) async {
    final c = TextEditingController(text: '${_g?[field] ?? ''}');
    final value = await showDialog<String>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(label),
        content: TextField(controller: c, autofocus: true, maxLength: max, maxLines: multiline ? 4 : 1),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(d, c.text.trim()), child: const Text('Save')),
        ],
      ),
    );
    c.dispose();
    if (value == null) return;
    await _act(() => ApiService.patch(_base, {field: value}), 'Saved');
  }

  Future<void> _delete(String subject) async {
    final path = _base;
    if (!await _confirm('Delete "$subject"?', 'Everyone is removed and the link stops working. This can\'t be undone.', 'Delete')) return;
    try {
      await ApiService.delete(path);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not delete.')));
    }
  }

  Future<void> _changePhoto() async {
    final x = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85, maxWidth: 1024);
    if (x == null) return;
    final file = File(x.path);
    if (await file.length() > 5 * 1024 * 1024) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Photo up to 5 MB.')));
      return;
    }
    await _act(() async {
      final path = await MediaStore.upload(file, x.name);
      await ApiService.patch(_base, {'iconUrl': path});
    }, 'Group photo changed');
  }

  @override
  Widget build(BuildContext context) {
    final g = _g;
    if (g == null) return Scaffold(appBar: AppBar(title: const Text('Group info')), body: const Center(child: CircularProgressIndicator()));
    final link = g['inviteLink'] as Map?;
    final url = link?['url']?.toString();
    final people = (g['participants'] as List? ?? const []).whereType<Map>().toList();
    final requests = (g['joinRequests'] as List? ?? const []).whereType<Map>().toList();
    final max = (g['maxParticipants'] as num?)?.toInt() ?? 8;
    final full = people.length >= max;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Group info')),
      body: AbsorbPointer(
        absorbing: _busy,
        child: ListView(padding: const EdgeInsets.only(bottom: 40), children: [
          const SizedBox(height: 16),
          Center(child: NtAvatar(name: '${g['subject']}', avatarUrl: g['iconUrl'] as String?, size: 96)),
          Center(child: TextButton.icon(onPressed: _changePhoto, icon: const Icon(Icons.photo_camera_outlined), label: const Text('Change photo'))),
          ListTile(
            title: Text('${g['subject']}', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w600)),
            subtitle: Text('Group · ${people.length} of $max people'),
            trailing: const Icon(Icons.edit_outlined),
            onTap: () => _editText('subject', 'Group name', 128),
          ),
          ListTile(
            title: Text((g['description'] ?? '').toString().isEmpty ? 'Add a description' : '${g['description']}', style: TextStyle(color: AppColors.ink)),
            trailing: const Icon(Icons.edit_outlined),
            onTap: () => _editText('description', 'Description', 2048, multiline: true),
          ),
          SwitchListTile(
            value: g['joinApprovalMode'] == 'approval_required',
            onChanged: (v) => _act(() => ApiService.patch(_base, {'joinApprovalMode': v ? 'approval_required' : 'auto_approve'})),
            title: const Text('Approve new members'),
            subtitle: const Text('People who open the link ask to join first'),
          ),
          Divider(color: AppColors.border),
          ListTile(leading: Icon(Icons.link, color: AppColors.cyan), title: const Text('Invite link'), subtitle: Text(url ?? 'No link', maxLines: 1, overflow: TextOverflow.ellipsis)),
          if (url != null) ...[
            Center(child: Container(color: Colors.white, padding: const EdgeInsets.all(8), child: QrImageView(data: url, size: 160))),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Wrap(spacing: 8, alignment: WrapAlignment.center, children: [
                OutlinedButton.icon(
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: url));
                    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Link copied')));
                  },
                  icon: const Icon(Icons.copy),
                  label: const Text('Copy'),
                ),
                OutlinedButton.icon(onPressed: () => Share.share('Join our group "${g['subject']}" on NeuraTalk: $url'), icon: const Icon(Icons.share), label: const Text('Share')),
                OutlinedButton.icon(
                  onPressed: () async {
                    if (await _confirm('Reset the invite link?', 'The current link stops working. Share the new one.', 'Reset')) {
                      await _act(() => ApiService.post('$_base/invite-link', {}), 'New link ready');
                    }
                  },
                  icon: const Icon(Icons.refresh),
                  label: const Text('Reset'),
                ),
              ]),
            ),
          ],
          if (requests.isNotEmpty) ...[
            Divider(color: AppColors.border),
            Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text('Waiting to join (${requests.length})', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600))),
            if (full) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text('The group is full ($max). Remove someone to let more in.', style: TextStyle(color: AppColors.red, fontSize: 12.5))),
            for (final r in requests)
              ListTile(
                leading: NtAvatar(name: '${r['name']}', size: 40),
                title: Text('${r['name']}'),
                subtitle: Text(prettyPhone(r['phone'])),
                trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                  IconButton(tooltip: 'Let in', icon: Icon(Icons.check_circle, color: full ? AppColors.textMuted : AppColors.green), onPressed: full ? null : () => _act(() => ApiService.post('$_base/join-requests', {'requestIds': [r['id']]}), '${r['name']} joined')),
                  IconButton(tooltip: 'Decline', icon: Icon(Icons.cancel_outlined, color: AppColors.red), onPressed: () => _act(() => ApiService.delete('$_base/join-requests', body: {'requestIds': [r['id']]}))),
                ]),
              ),
          ],
          Divider(color: AppColors.border),
          Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text('${people.length} of $max people', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600))),
          if (people.isEmpty) Padding(padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8), child: Text('Nobody yet. Share the link.', style: TextStyle(color: AppColors.textSecondary))),
          for (final p in people)
            ListTile(
              leading: NtAvatar(name: '${p['name']}', avatarUrl: p['avatarUrl'] as String?, size: 40),
              title: Text('${p['name']}'),
              subtitle: Text('${p['phone'] ?? ''}'),
              trailing: IconButton(
                tooltip: 'Remove',
                icon: Icon(Icons.person_remove_outlined, color: AppColors.red),
                onPressed: () async {
                  if (await _confirm('Remove ${p['name']}?', 'They leave the group and can\'t come back with the invite link.', 'Remove')) {
                    await _act(() => ApiService.delete('$_base/participants', body: {'userIds': [p['userId']]}), '${p['name']} removed');
                  }
                },
              ),
            ),
          Divider(color: AppColors.border),
          ListTile(
            leading: Icon(Icons.delete_outline, color: AppColors.red),
            title: Text('Delete group', style: TextStyle(color: AppColors.red)),
            onTap: () => _delete('${g['subject']}'),
          ),
        ]),
      ),
    );
  }
}
