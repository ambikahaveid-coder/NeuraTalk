import 'dart:async';
import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';
import 'package:video_compress/video_compress.dart';
import 'package:video_player/video_player.dart';

import '../providers/auth_provider.dart';
import '../services/api_service.dart';
import '../services/contact_resolver.dart';
import '../services/media_store.dart';
import '../theme/app_theme.dart';
import '../utils/languages.dart';
import '../widgets/chat_bubble.dart';
import '../widgets/nt_ui.dart';
import '../widgets/reactions.dart' show kQuickReactions;
import 'business_messages_screen.dart' show BusinessChatScreen;
import 'channels_screen.dart';
import 'status_extras.dart';

/// Status updates: text, photo, video or voice that lasts 24 hours, seen by
/// the people you chat with (or the ones you pick in Status privacy). Text appears in each viewer's own language.
class UpdatesScreen extends StatefulWidget {
  const UpdatesScreen({super.key});

  @override
  State<UpdatesScreen> createState() => _UpdatesScreenState();
}

class _UpdatesScreenState extends State<UpdatesScreen> {
  List<Map<String, dynamic>> _mine = [];
  List<Map<String, dynamic>> _people = [];
  List<Map<String, dynamic>> _businesses = [];
  int _audience = 0;
  String _privacyMode = 'all';
  bool _loading = true;
  String? _error;
  final _channelsKey = GlobalKey<ChannelsSectionState>();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    unawaitedReload();
    try {
      final res = await ApiService.get('/api/status/feed');
      if (!mounted) return;
      setState(() {
        _mine = ((res['mine'] as List?) ?? const []).cast<Map<String, dynamic>>();
        _people = ((res['people'] as List?) ?? const []).cast<Map<String, dynamic>>();
        _businesses = ((res['businesses'] as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
        _audience = (res['audienceSize'] as num?)?.toInt() ?? 0;
        _privacyMode = res['privacyMode']?.toString() ?? 'all';
        _error = null;
        _loading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = "Couldn't load updates.";
          _loading = false;
        });
      }
    }
  }

  void unawaitedReload() => _channelsKey.currentState?.reload();

  Widget _businessTile(Map<String, dynamic> entry) {
    final biz = (entry['business'] as Map?) ?? const {};
    final name = biz['name']?.toString() ?? 'Business';
    final updates = ((entry['updates'] as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
      leading: _ring(seen: entry['allSeen'] == true, count: updates.length, child: NtAvatar(name: name, avatarUrl: biz['logoUrl']?.toString(), size: 48)),
      title: Row(children: [
        Flexible(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600))),
        if (biz['verified'] == true) ...[const SizedBox(width: 4), Icon(Icons.verified, size: 16, color: AppColors.cyan)],
      ]),
      subtitle: Text(_ago(updates.isEmpty ? null : updates.last['createdAt']), style: TextStyle(color: AppColors.textSecondary)),
      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => StatusViewer(
        name: name,
        avatarUrl: biz['logoUrl']?.toString(),
        updates: updates,
        own: false,
        businessId: (biz['id'] as num?)?.toInt(),
      ))).then((_) => _load()),
    );
  }

  static String _ago(Object? raw) {
    final dt = DateTime.tryParse(raw?.toString() ?? '')?.toLocal();
    if (dt == null) return '';
    final diff = DateTime.now().difference(dt);
    if (diff.inMinutes < 1) return 'Just now';
    if (diff.inHours < 1) return '${diff.inMinutes} min ago';
    final h12 = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
    final clock = '$h12:${dt.minute.toString().padLeft(2, '0')} ${dt.hour < 12 ? 'AM' : 'PM'}';
    return dt.day == DateTime.now().day ? 'Today, $clock' : 'Yesterday, $clock';
  }

  Future<void> _newText() async {
    final posted = await Navigator.push<bool>(context, MaterialPageRoute(fullscreenDialog: true, builder: (_) => const TextStatusComposer()));
    if (posted == true) _load();
  }

  Future<void> _newVoice() async {
    final posted = await Navigator.push<bool>(context, MaterialPageRoute(fullscreenDialog: true, builder: (_) => const VoiceStatusComposer()));
    if (posted == true) _load();
  }

  /// One button for every kind of update.
  Future<void> _add() async {
    final kind = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(22))),
      builder: (sheet) {
        Widget item(String value, IconData icon, String title, String subtitle) => ListTile(
              key: Key('status-new-$value'),
              leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(icon, color: AppColors.cyan)),
              title: Text(title, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
              subtitle: Text(subtitle, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              onTap: () => Navigator.pop(sheet, value),
            );
        return SafeArea(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const SizedBox(height: 8),
            item('text', Icons.edit_outlined, 'Text', 'Everyone reads it in their own language'),
            item('voice', Icons.mic_none, 'Voice', 'Up to 1 minute'),
            item('photo', Icons.photo_outlined, 'Photo', 'From your gallery'),
            item('video', Icons.videocam_outlined, 'Video', 'Any length · the first 30 seconds are shared'),
            const SizedBox(height: 8),
          ]),
        );
      },
    );
    if (kind == null || !mounted) return;
    if (kind == 'text') return _newText();
    if (kind == 'voice') return _newVoice();
    return _newMedia(kind);
  }

  Future<void> _openPrivacy() async {
    final changed = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => const StatusPrivacyScreen()));
    if (changed == true) _load();
  }

  String get _audienceNote {
    final people = '$_audience ${_audience == 1 ? 'person' : 'people'}';
    if (_privacyMode == 'only') return 'New updates go only to $people you picked. Tap to change.';
    if (_privacyMode == 'except') return 'New updates go to $people you chat with, hidden from the ones you picked. Tap to change.';
    return _audience == 0
        ? 'Your updates are shown to the people you chat with. Start a chat to share with someone.'
        : 'Shown to the $people you chat with, each in their own language. Tap to change.';
  }

  Future<void> _newMedia(String kind) async {
    bool? posted;
    if (kind == 'video') {
      final picked = await pickStatusVideo(context);
      if (picked == null || !mounted) return;
      final (file, name, secs) = picked;
      posted = await Navigator.push<bool>(context, MaterialPageRoute(fullscreenDialog: true,
          builder: (_) => PhotoStatusComposer(file: file, name: name, video: true, durationSeconds: secs)));
    } else {
      final picked = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85, maxWidth: 2048);
      if (picked == null || !mounted) return;
      posted = await Navigator.push<bool>(context, MaterialPageRoute(fullscreenDialog: true, builder: (_) => PhotoStatusComposer(file: File(picked.path), name: picked.name)));
    }
    if (posted == true) _load();
  }

  void _openMine() {
    if (_mine.isEmpty) {
      _add();
      return;
    }
    final me = context.read<AuthProvider>().user;
    Navigator.push(context, MaterialPageRoute(builder: (_) => StatusViewer(
      name: 'My status',
      avatarUrl: me?['avatarUrl']?.toString(),
      updates: _mine,
      own: true,
    ))).then((_) => _load());
  }

  void _openPerson(Map<String, dynamic> person) {
    final user = (person['user'] as Map?) ?? const {};
    final name = ContactResolver.instance.nameFor(user['phone']?.toString()) ?? user['name']?.toString() ?? 'NeuraTalk user';
    Navigator.push(context, MaterialPageRoute(builder: (_) => StatusViewer(
      name: name,
      avatarUrl: user['avatarUrl']?.toString(),
      updates: ((person['updates'] as List?) ?? const []).cast<Map<String, dynamic>>(),
      own: false,
    ))).then((_) => _load());
  }

  Widget _ring({required Widget child, required bool seen, required int count}) {
    return Container(
      padding: const EdgeInsets.all(2.5),
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(color: count == 0 ? Colors.transparent : (seen ? AppColors.border : AppColors.cyan), width: 2.5),
      ),
      child: child,
    );
  }

  Widget _personTile(Map<String, dynamic> person) {
    final user = (person['user'] as Map?) ?? const {};
    final name = ContactResolver.instance.nameFor(user['phone']?.toString()) ?? user['name']?.toString() ?? 'NeuraTalk user';
    final updates = (person['updates'] as List?) ?? const [];
    final last = updates.isEmpty ? null : updates.last as Map;
    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
      leading: _ring(seen: person['allSeen'] == true, count: updates.length, child: NtAvatar(name: name, avatarUrl: user['avatarUrl']?.toString(), size: 48)),
      title: Text(name, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: Text(_ago(last?['createdAt']), style: TextStyle(color: AppColors.textSecondary)),
      onTap: () => _openPerson(person),
    );
  }

  @override
  Widget build(BuildContext context) {
    final me = context.watch<AuthProvider>().user;
    final unseen = _people.where((p) => p['allSeen'] != true).toList();
    final viewed = _people.where((p) => p['allSeen'] == true).toList();
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Updates'), actions: [
        IconButton(key: const Key('status-privacy'), tooltip: 'Who can see my status', icon: const Icon(Icons.lock_person_outlined), onPressed: _openPrivacy),
      ]),
      floatingActionButton: FloatingActionButton(
        key: const Key('status-add'),
        heroTag: 'status-add',
        tooltip: 'New status',
        onPressed: _add,
        backgroundColor: AppColors.cyan,
        foregroundColor: AppColors.onAccent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        child: const Icon(Icons.add, size: 28),
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        color: AppColors.cyan,
        child: ListView(
          padding: const EdgeInsets.only(bottom: 120),
          children: [
            ListTile(
              contentPadding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
              leading: Stack(clipBehavior: Clip.none, children: [
                _ring(seen: false, count: _mine.length, child: NtAvatar(name: me?['displayName']?.toString() ?? 'Me', avatarUrl: me?['avatarUrl']?.toString(), size: 48)),
                if (_mine.isEmpty)
                  Positioned(
                    right: -2,
                    bottom: -2,
                    child: CircleAvatar(radius: 11, backgroundColor: AppColors.cyan, child: const Icon(Icons.add, size: 16, color: AppColors.onAccent)),
                  ),
              ]),
              title: Text('My status', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
              subtitle: Text(
                _mine.isEmpty ? 'Share an update · it disappears after 24 hours' : '${_mine.length} update${_mine.length == 1 ? '' : 's'} · ${_ago(_mine.last['createdAt'])}',
                style: TextStyle(color: AppColors.textSecondary),
              ),
              onTap: _openMine,
            ),
            InkWell(
              onTap: _openPrivacy,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
                child: Row(children: [
                  Icon(_privacyMode == 'all' ? Icons.people_outline : Icons.lock_outline, size: 16, color: AppColors.textMuted),
                  const SizedBox(width: 8),
                  Expanded(child: Text(_audienceNote, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.3))),
                ]),
              ),
            ),
            if (_loading)
              Padding(padding: const EdgeInsets.only(top: 40), child: Center(child: CircularProgressIndicator(color: AppColors.cyan)))
            else if (_error != null)
              NtEmptyState(icon: Icons.wifi_off, title: _error!, message: 'Pull down to try again.', error: true)
            else if (_people.isEmpty && _businesses.isEmpty)
              const NtEmptyState(icon: Icons.amp_stories_outlined, title: 'No updates yet', message: 'When people you chat with share an update, it shows here.')
            else ...[
              if (unseen.isNotEmpty) const _Header('Recent updates'),
              for (final p in unseen) _personTile(p),
              if (viewed.isNotEmpty) const _Header('Viewed updates'),
              for (final p in viewed) _personTile(p),
              if (_businesses.isNotEmpty) const _Header('Businesses'),
              for (final b in _businesses) _businessTile(b),
            ],
            ChannelsSection(key: _channelsKey),
          ],
        ),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  final String text;
  const _Header(this.text);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
        child: Text(text.toUpperCase(), style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
      );
}

/// Full-screen viewer: one update after another (5 s each, tap to skip).
class StatusViewer extends StatefulWidget {
  final String name;
  final String? avatarUrl;
  final List<Map<String, dynamic>> updates;
  final bool own;
  /// Set for a business's own updates (Business app): delete goes to the
  /// business, and views are shown as a count (customers stay private).
  final String? businessBase;
  /// Set for a business's update seen by a customer: "Message" opens its chat.
  final int? businessId;
  const StatusViewer({super.key, required this.name, required this.avatarUrl, required this.updates, required this.own, this.businessBase, this.businessId});

  @override
  State<StatusViewer> createState() => _StatusViewerState();
}

class _StatusViewerState extends State<StatusViewer> with SingleTickerProviderStateMixin {
  late final AnimationController _progress = AnimationController(vsync: this, duration: const Duration(seconds: 5));
  int _index = 0;
  File? _photo;
  bool _showOriginal = false;

  @override
  void initState() {
    super.initState();
    // Start where the person hasn't watched yet.
    if (!widget.own) {
      final firstUnseen = widget.updates.indexWhere((u) => u['seen'] != true);
      if (firstUnseen > 0) _index = firstUnseen;
    }
    _progress.addStatusListener((s) {
      if (s == AnimationStatus.completed) _next();
    });
    // While a reply is being written the update waits.
    _replyFocus.addListener(() {
      if (!mounted) return;
      setState(() {});
      _replyFocus.hasFocus ? _pause() : _resume();
    });
    _show();
  }

  VideoPlayerController? _video;
  AudioPlayer? _voice;
  bool _voiceReady = false;
  bool _mediaFailed = false;
  final _reply = TextEditingController();
  final _replyFocus = FocusNode();
  bool _sendingReply = false;
  String? _replyKey;

  bool get _canReply => !widget.own && widget.businessId == null;

  void _pause() {
    _progress.stop();
    _video?.pause();
    _voice?.pause();
  }

  void _resume() {
    if (!mounted || _replyFocus.hasFocus) return;
    // Still loading: it starts by itself when ready.
    if (_current['kind'] == 'voice' && !_voiceReady && !_mediaFailed) return;
    _progress.forward();
    _video?.play();
    if (_voiceReady) _voice?.resume();
  }

  void _toast(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text), duration: const Duration(seconds: 2)));
  }

  Future<void> _sendReply() async {
    final text = _reply.text.trim();
    final u = _current;
    if (text.isEmpty || _sendingReply) return;
    setState(() => _sendingReply = true);
    try {
      // The same id on a retry, so a slow network can't send it twice.
      final key = _replyKey ??= 'status-${u['id']}-${DateTime.now().microsecondsSinceEpoch}';
      await ApiService.post('/api/status/${u['id']}/reply', {'text': text, 'clientMessageId': key});
      _replyKey = null;
      _reply.clear();
      _replyFocus.unfocus();
      _toast('Reply sent to ${widget.name}');
    } catch (e) {
      _toast(e is ApiException && e.message.isNotEmpty ? e.message : 'Could not send. Try again.');
    } finally {
      if (mounted) setState(() => _sendingReply = false);
    }
  }

  Future<void> _react(String emoji) async {
    final u = _current;
    final before = u['myReaction']?.toString();
    final next = before == emoji ? null : emoji;
    setState(() => u['myReaction'] = next);
    _replyFocus.unfocus();
    try {
      await ApiService.post('/api/status/${u['id']}/react', {'emoji': next});
    } catch (e) {
      if (mounted) setState(() => u['myReaction'] = before);
      _toast(e is ApiException && e.message.isNotEmpty ? e.message : 'Could not react. Try again.');
    }
  }

  @override
  void dispose() {
    _progress.dispose();
    _video?.dispose();
    _voice?.dispose();
    _reply.dispose();
    _replyFocus.dispose();
    super.dispose();
  }

  Map<String, dynamic> get _current => widget.updates[_index];

  Future<void> _show() async {
    _progress.stop();
    _progress.value = 0;
    final old = _video;
    setState(() {
      _photo = null;
      _video = null;
      _showOriginal = false;
      _voiceReady = false;
      _mediaFailed = false;
      _replyKey = null;
    });
    unawaited(old?.dispose());
    unawaited(_voice?.stop());
    final u = _current;
    if (!widget.own && u['seen'] != true && u['id'] != null) {
      unawaited(ApiService.post('/api/status/${u['id']}/view', {}).then<void>((_) {
        u['seen'] = true;
      }).catchError((Object _) {}));
    }
    if (u['kind'] == 'photo' && u['mediaUrl'] != null) {
      try {
        final file = await MediaStore.download(u['mediaUrl'].toString(), 'status-${u['id']}.jpg');
        if (!mounted || _current != u) return;
        setState(() => _photo = file);
      } catch (_) {}
    }
    if (u['kind'] == 'voice' && u['mediaUrl'] != null) {
      // The bar runs as long as the voice.
      _progress.duration = Duration(seconds: ((u['durationSeconds'] as num?)?.toInt() ?? 30).clamp(1, 60).toInt());
      try {
        final file = await MediaStore.download(u['mediaUrl'].toString(), 'status-${u['id']}.m4a');
        if (!mounted || _current != u) return;
        final player = _voice ??= AudioPlayer();
        await player.play(DeviceFileSource(file.path));
        if (!mounted || _current != u) return;
        setState(() => _voiceReady = true);
        if (_replyFocus.hasFocus) return _pause();
      } catch (_) {
        if (!mounted || _current != u) return;
        setState(() => _mediaFailed = true);
        _progress.duration = const Duration(seconds: 5);
      }
      if (mounted) _progress.forward(from: 0);
      return;
    }
    if (u['kind'] == 'video' && u['mediaUrl'] != null) {
      try {
        final file = await MediaStore.download(u['mediaUrl'].toString(), 'status-${u['id']}.mp4');
        if (!mounted || _current != u) return;
        final c = VideoPlayerController.file(file);
        await c.initialize();
        if (!mounted || _current != u) {
          await c.dispose();
          return;
        }
        // The bar runs as long as the video (up to 30 s).
        final d = c.value.duration;
        _progress.duration = d > Duration.zero && d <= const Duration(seconds: 31) ? d : const Duration(seconds: 30);
        setState(() => _video = c);
        await c.play();
      } catch (_) {
        _progress.duration = const Duration(seconds: 5);
      }
    } else {
      _progress.duration = const Duration(seconds: 5);
    }
    if (mounted) _progress.forward(from: 0);
  }

  void _next() {
    if (_index < widget.updates.length - 1) {
      setState(() => _index++);
      _show();
    } else {
      Navigator.pop(context);
    }
  }

  void _prev() {
    if (_index > 0) {
      setState(() => _index--);
      _show();
    } else {
      _show();
    }
  }

  Future<void> _viewers() async {
    if (widget.businessBase != null) {
      final n = (_current['viewCount'] as num?)?.toInt() ?? 0;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Seen by $n customer${n == 1 ? '' : 's'}')));
      return;
    }
    _pause();
    List viewers = const [];
    try {
      final res = await ApiService.get('/api/status/${_current['id']}/viewers');
      viewers = (res['viewers'] as List?) ?? const [];
    } catch (_) {}
    if (!mounted) return;
    await showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surface,
      builder: (_) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(
            padding: const EdgeInsets.all(16),
            child: Text('Viewed by ${viewers.length}', style: TextStyle(color: AppColors.ink, fontSize: 17, fontWeight: FontWeight.w700)),
          ),
          if (viewers.isEmpty)
            Padding(padding: const EdgeInsets.only(bottom: 24), child: Text('No views yet', style: TextStyle(color: AppColors.textSecondary)))
          else
            Flexible(
              child: ListView(shrinkWrap: true, children: [
                for (final v in viewers.cast<Map>())
                  ListTile(
                    leading: NtAvatar(name: v['name']?.toString() ?? '', avatarUrl: v['avatarUrl']?.toString(), size: 40),
                    title: Text(ContactResolver.instance.nameFor(v['phone']?.toString()) ?? v['name']?.toString() ?? '', style: TextStyle(color: AppColors.ink)),
                    subtitle: Text(_UpdatesScreenState._ago(v['viewedAt']), style: TextStyle(color: AppColors.textSecondary)),
                    trailing: v['reaction'] == null ? null : Text(v['reaction'].toString(), style: const TextStyle(fontSize: 24)),
                  ),
              ]),
            ),
        ]),
      ),
    );
    _resume();
  }

  Future<void> _delete() async {
    _pause();
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Delete this update?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Delete', style: TextStyle(color: AppColors.red))),
        ],
      ),
    );
    if (ok != true) {
      _resume();
      return;
    }
    try {
      await ApiService.delete('${widget.businessBase ?? '/api'}/status/${_current['id']}');
      if (mounted) Navigator.pop(context);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not delete.')));
    }
  }

  Color _bg(Object? hex) {
    final value = int.tryParse((hex?.toString() ?? '').replaceFirst('#', ''), radix: 16);
    return value == null ? const Color(0xFF1E66F5) : Color(0xFF000000 | value);
  }

  @override
  Widget build(BuildContext context) {
    final u = _current;
    final isVideo = u['kind'] == 'video';
    final isPhoto = u['kind'] == 'photo' || isVideo;
    final isVoice = u['kind'] == 'voice';
    final text = u['text']?.toString();
    final original = u['originalText']?.toString();
    return Scaffold(
      backgroundColor: isPhoto ? Colors.black : _bg(u['background']),
      body: SafeArea(
        child: GestureDetector(
          onTapUp: (d) {
            if (_replyFocus.hasFocus) return _replyFocus.unfocus();
            d.localPosition.dx < MediaQuery.of(context).size.width / 3 ? _prev() : _next();
          },
          onLongPressStart: (_) => _pause(),
          onLongPressEnd: (_) => _resume(),
          child: Stack(children: [
            Positioned.fill(
              child: isVideo
                  ? (_video == null
                      ? const Center(child: CircularProgressIndicator(color: Colors.white))
                      : Center(child: AspectRatio(aspectRatio: _video!.value.aspectRatio, child: VideoPlayer(_video!))))
                  : isPhoto
                  ? (_photo == null
                      ? const Center(child: CircularProgressIndicator(color: Colors.white))
                      : Image.file(_photo!, fit: BoxFit.contain))
                  : isVoice
                  ? _voiceBody(u, _showOriginal && original != null ? original : text)
                  : Center(
                      child: Padding(
                        padding: const EdgeInsets.all(28),
                        child: Text(_showOriginal && original != null ? original : (text ?? ''),
                            textAlign: TextAlign.center,
                            style: const TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w600, height: 1.3)),
                      ),
                    ),
            ),
            // Progress bars, one per update.
            Positioned(
              left: 8,
              right: 8,
              top: 8,
              child: Row(children: [
                for (var i = 0; i < widget.updates.length; i++)
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 2),
                      child: AnimatedBuilder(
                        animation: _progress,
                        builder: (_, __) => LinearProgressIndicator(
                          value: i < _index ? 1 : (i == _index ? _progress.value : 0),
                          minHeight: 3,
                          color: Colors.white,
                          backgroundColor: Colors.white30,
                        ),
                      ),
                    ),
                  ),
              ]),
            ),
            Positioned(
              left: 4,
              right: 4,
              top: 18,
              child: Row(children: [
                IconButton(icon: const Icon(Icons.arrow_back, color: Colors.white), onPressed: () => Navigator.pop(context)),
                DecoratedBox(
                  decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                  child: NtAvatar(name: widget.name, avatarUrl: widget.avatarUrl, size: 36),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(widget.name, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 16)),
                    Text(_UpdatesScreenState._ago(u['createdAt']), style: const TextStyle(color: Colors.white70, fontSize: 12.5)),
                  ]),
                ),
                if (widget.own)
                  IconButton(icon: const Icon(Icons.delete_outline, color: Colors.white), tooltip: 'Delete', onPressed: _delete),
              ]),
            ),
            // Caption, original/translation switch, then reply (or who viewed).
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                if (isPhoto && text != null && text.isNotEmpty)
                  Container(
                    width: double.infinity,
                    color: Colors.black54,
                    padding: const EdgeInsets.all(14),
                    child: Text(_showOriginal && original != null ? original : text, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 16)),
                  ),
                if (original != null && !_replyFocus.hasFocus)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: TextButton.icon(
                      style: TextButton.styleFrom(foregroundColor: Colors.white, backgroundColor: Colors.black26),
                      onPressed: () => setState(() => _showOriginal = !_showOriginal),
                      icon: const Icon(Icons.translate, size: 16),
                      label: Text(_showOriginal ? 'Show translation' : 'Original · ${Languages.name(u['originalLanguage']?.toString())}'),
                    ),
                  ),
                if (widget.own)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12, top: 4),
                    child: TextButton.icon(
                      style: TextButton.styleFrom(foregroundColor: Colors.white),
                      onPressed: _viewers,
                      icon: const Icon(Icons.visibility_outlined),
                      label: Text([
                        '${(u['viewCount'] as num?)?.toInt() ?? 0}',
                        if (((u['reactionCount'] as num?)?.toInt() ?? 0) > 0) '❤️ ${u['reactionCount']}',
                      ].join('   ')),
                    ),
                  ),
                if (_canReply) _replyBar(u),
                if (widget.businessId != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 14),
                    child: SizedBox(
                      width: double.infinity,
                      child: FilledButton.icon(
                        key: const Key('status-message-business'),
                        style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: const Color(0xFF1A6FDB)),
                        onPressed: () async {
                          _pause();
                          await Navigator.push(context, MaterialPageRoute(builder: (_) => BusinessChatScreen(businessId: widget.businessId!, businessName: widget.name)));
                          _resume();
                        },
                        icon: const Icon(Icons.chat_bubble_outline),
                        label: Text('Message ${widget.name}', maxLines: 1, overflow: TextOverflow.ellipsis),
                      ),
                    ),
                  ),
              ]),
            ),
          ]),
        ),
      ),
    );
  }

  /// A voice update: it plays, and what was said is shown to read.
  Widget _voiceBody(Map<String, dynamic> u, String? words) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(28, 90, 28, 140),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 110,
            height: 110,
            decoration: const BoxDecoration(color: Colors.white24, shape: BoxShape.circle),
            child: _voiceReady || _mediaFailed
                ? Icon(_mediaFailed ? Icons.mic_off_outlined : Icons.graphic_eq_rounded, color: Colors.white, size: 54)
                : const Padding(padding: EdgeInsets.all(34), child: CircularProgressIndicator(color: Colors.white)),
          ),
          const SizedBox(height: 18),
          Text(
            _mediaFailed ? "Couldn't play this voice status" : 'Voice · ${(u['durationSeconds'] as num?)?.toInt() ?? 0} s',
            style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600),
          ),
          if (words != null && words.isNotEmpty) ...[
            const SizedBox(height: 22),
            Text(words, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.w600, height: 1.35)),
          ],
        ]),
      ),
    );
  }

  /// Reply (goes to your chat with them) and quick reactions.
  Widget _replyBar(Map<String, dynamic> u) {
    final mine = u['myReaction']?.toString();
    OutlineInputBorder edge(Color c) => OutlineInputBorder(borderRadius: BorderRadius.circular(26), borderSide: BorderSide(color: c));
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        if (_replyFocus.hasFocus)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
              for (final e in kQuickReactions)
                InkWell(
                  customBorder: const CircleBorder(),
                  onTap: () => _react(e),
                  child: Container(
                    width: 48,
                    height: 48,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(shape: BoxShape.circle, color: mine == e ? Colors.white38 : Colors.black26),
                    child: Text(e, style: const TextStyle(fontSize: 26), semanticsLabel: 'React $e'),
                  ),
                ),
            ]),
          ),
        Row(children: [
          Expanded(
            child: TextField(
              key: const Key('status-reply'),
              controller: _reply,
              focusNode: _replyFocus,
              minLines: 1,
              maxLines: 3,
              maxLength: 4000,
              style: const TextStyle(color: Colors.white, fontSize: 16),
              cursorColor: Colors.white,
              textCapitalization: TextCapitalization.sentences,
              onChanged: (_) => setState(() => _replyKey = null),
              decoration: InputDecoration(
                hintText: 'Reply to ${widget.name}…',
                hintMaxLines: 1,
                hintStyle: const TextStyle(color: Colors.white),
                counterText: '',
                filled: true,
                fillColor: Colors.black38,
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
                border: edge(Colors.white38),
                enabledBorder: edge(Colors.white38),
                focusedBorder: edge(Colors.white),
              ),
            ),
          ),
          const SizedBox(width: 8),
          if (_reply.text.trim().isNotEmpty)
            NtSendButton(busy: _sendingReply, onPressed: _sendReply)
          else
            Material(
              color: Colors.black38,
              shape: const CircleBorder(),
              child: InkWell(
                key: const Key('status-like'),
                customBorder: const CircleBorder(),
                onTap: () => _react(mine ?? '❤️'),
                child: SizedBox(
                  width: 46,
                  height: 46,
                  child: mine != null
                      ? Center(child: Text(mine, style: const TextStyle(fontSize: 24), semanticsLabel: 'Your reaction $mine. Tap to remove.'))
                      : const Icon(Icons.favorite_border, color: Colors.white, semanticLabel: 'React with a heart'),
                ),
              ),
            ),
        ]),
      ]),
    );
  }
}

class TextStatusComposer extends StatefulWidget {
  /// Where the update is posted (a business posts to its own address).
  final String endpoint;
  const TextStatusComposer({super.key, this.endpoint = '/api/status'});
  @override
  State<TextStatusComposer> createState() => _TextStatusComposerState();
}

class _TextStatusComposerState extends State<TextStatusComposer> {
  static const _colors = ['#1E66F5', '#7C3AED', '#16A34A', '#EA580C', '#DB2777', '#0F172A'];
  final _ctrl = TextEditingController();
  int _color = 0;
  bool _posting = false;

  Future<void> _post() async {
    final text = _ctrl.text.trim();
    if (text.isEmpty || _posting) return;
    setState(() => _posting = true);
    try {
      await ApiService.post(widget.endpoint, {'kind': 'text', 'text': text, 'background': _colors[_color]});
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() => _posting = false);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException && e.message.isNotEmpty ? e.message : 'Could not post. Try again.')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = Color(0xFF000000 | int.parse(_colors[_color].substring(1), radix: 16));
    return Scaffold(
      backgroundColor: bg,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        foregroundColor: Colors.white,
        iconTheme: const IconThemeData(color: Colors.white),
        actions: [
          IconButton(
            tooltip: 'Change colour',
            icon: const Icon(Icons.palette_outlined, color: Colors.white),
            onPressed: () => setState(() => _color = (_color + 1) % _colors.length),
          ),
        ],
      ),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: TextField(
            controller: _ctrl,
            autofocus: true,
            maxLength: 700,
            maxLines: null,
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w600),
            cursorColor: Colors.white,
            decoration: const InputDecoration(
              hintText: 'Type a status',
              hintStyle: TextStyle(color: Colors.white54),
              border: InputBorder.none,
              enabledBorder: InputBorder.none,
              focusedBorder: InputBorder.none,
              filled: false,
              counterStyle: TextStyle(color: Colors.white54),
            ),
          ),
        ),
      ),
      floatingActionButton: FloatingActionButton(
        tooltip: 'Post',
        onPressed: _post,
        backgroundColor: Colors.white,
        foregroundColor: bg,
        child: _posting ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: bg)) : const Icon(Icons.send),
      ),
    );
  }
}

class PhotoStatusComposer extends StatefulWidget {
  final File file;
  final String name;
  final String endpoint;
  /// A video (up to 30 seconds) instead of a photo.
  final bool video;
  final int? durationSeconds;
  const PhotoStatusComposer({super.key, required this.file, required this.name, this.endpoint = '/api/status', this.video = false, this.durationSeconds});
  @override
  State<PhotoStatusComposer> createState() => _PhotoStatusComposerState();
}

/// Pick a video for a status, like WhatsApp: any length; the first 30 seconds
/// are kept and the video is made small (about 3–6 MB) on the phone, so it
/// uploads fast and plays at once for everyone.
Future<(File, String, int)?> pickStatusVideo(BuildContext context) async {
  final picked = await ImagePicker().pickVideo(source: ImageSource.gallery);
  if (picked == null || !context.mounted) return null;
  final progress = ValueNotifier<double>(0);
  final sub = VideoCompress.compressProgress$.subscribe((p) => progress.value = (p / 100).clamp(0, 1).toDouble());
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => PopScope(
      canPop: false,
      child: AlertDialog(
        content: ValueListenableBuilder<double>(
          valueListenable: progress,
          builder: (_, v, __) => Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('Preparing your video…', style: TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 14),
            LinearProgressIndicator(value: v > 0 ? v : null, color: AppColors.cyan),
            const SizedBox(height: 8),
            Text(v > 0 ? '${(v * 100).round()}%' : 'Keeping the first 30 seconds', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
          ]),
        ),
      ),
    ),
  );
  try {
    final original = File(picked.path);
    final probe = VideoPlayerController.file(original);
    await probe.initialize();
    final total = probe.value.duration.inMilliseconds / 1000;
    await probe.dispose();
    final keep = total > 30 ? 30 : total.ceil();
    final info = await VideoCompress.compressVideo(
      picked.path,
      quality: VideoQuality.Res960x540Quality,
      deleteOrigin: false,
      includeAudio: true,
      startTime: 0,
      duration: total > 30 ? 30 : null,
    );
    final out = info?.file;
    if (out == null || !await out.exists() || await out.length() == 0) throw Exception('compress failed');
    if (await out.length() > 60 * 1024 * 1024) throw Exception('too big');
    return (out, 'status-${DateTime.now().millisecondsSinceEpoch}.mp4', keep.clamp(1, 30).toInt());
  } catch (_) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't prepare that video. Try another one.")));
    return null;
  } finally {
    sub.unsubscribe();
    if (context.mounted) Navigator.of(context, rootNavigator: true).pop();
  }
}

class _PhotoStatusComposerState extends State<PhotoStatusComposer> {
  final _caption = TextEditingController();
  double? _progress;
  VideoPlayerController? _preview;

  @override
  void initState() {
    super.initState();
    if (widget.video) {
      _preview = VideoPlayerController.file(widget.file)
        ..setLooping(true)
        ..initialize().then((_) {
          if (mounted) setState(() {});
          _preview?.play();
        });
    }
  }

  @override
  void dispose() {
    _preview?.dispose();
    super.dispose();
  }

  Future<void> _post() async {
    if (_progress != null) return;
    setState(() => _progress = 0);
    try {
      final path = await MediaStore.upload(widget.file, widget.name, onProgress: (p) {
        if (mounted) setState(() => _progress = p);
      });
      await ApiService.post(widget.endpoint, {
        'kind': widget.video ? 'video' : 'photo',
        'mediaUrl': path,
        if (widget.video && widget.durationSeconds != null) 'durationSeconds': widget.durationSeconds,
        if (_caption.text.trim().isNotEmpty) 'text': _caption.text.trim(),
      });
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() => _progress = null);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException && e.message.isNotEmpty ? e.message : 'Could not post. Try again.')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white, iconTheme: const IconThemeData(color: Colors.white)),
      body: Column(children: [
        Expanded(
          child: !widget.video
              ? Image.file(widget.file, fit: BoxFit.contain)
              : (_preview?.value.isInitialized ?? false)
                  ? Center(child: AspectRatio(aspectRatio: _preview!.value.aspectRatio, child: VideoPlayer(_preview!)))
                  : const Center(child: CircularProgressIndicator(color: Colors.white)),
        ),
        if (_progress != null) LinearProgressIndicator(value: _progress! > 0 ? _progress : null, color: AppColors.cyan),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
            child: Row(children: [
              Expanded(
                child: TextField(
                  controller: _caption,
                  maxLength: 700,
                  style: const TextStyle(color: Colors.white),
                  decoration: const InputDecoration(
                    hintText: 'Add a caption',
                    hintStyle: TextStyle(color: Colors.white54),
                    counterText: '',
                    filled: true,
                    fillColor: Colors.white12,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              FloatingActionButton.small(heroTag: 'post-photo', onPressed: _post, backgroundColor: AppColors.cyan, child: const Icon(Icons.send, color: AppColors.onAccent)),
            ]),
          ),
        ),
      ]),
    );
  }
}
