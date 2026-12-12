import 'dart:async';
import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import '../services/api_service.dart';
import '../services/contact_resolver.dart';
import '../services/media_store.dart';
import '../theme/app_theme.dart';
import '../widgets/nt_ui.dart';

/// Who sees my status updates: everyone I chat with, all except some, or only
/// some. Applies to new updates; ones already posted keep their audience.
class StatusPrivacyScreen extends StatefulWidget {
  const StatusPrivacyScreen({super.key});
  @override
  State<StatusPrivacyScreen> createState() => _StatusPrivacyScreenState();
}

class _StatusPrivacyScreenState extends State<StatusPrivacyScreen> {
  bool _loading = true;
  bool _saving = false;
  String? _error;
  String _mode = 'all';
  Set<int> _except = {};
  Set<int> _only = {};
  List<Map<String, dynamic>> _people = [];
  String _query = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  static Set<int> _ids(Object? raw) => ((raw as List?) ?? const []).whereType<num>().map((n) => n.toInt()).toSet();

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await ApiService.get('/api/status/privacy');
      if (!mounted) return;
      setState(() {
        _mode = res['mode']?.toString() ?? 'all';
        _except = _ids(res['exceptIds']);
        _only = _ids(res['onlyIds']);
        _people = ((res['people'] as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList()
          ..sort((a, b) => _nameOf(a).toLowerCase().compareTo(_nameOf(b).toLowerCase()));
        _loading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = 'Check your internet and try again.';
        });
      }
    }
  }

  static String _nameOf(Map p) => ContactResolver.instance.nameFor(p['phone']?.toString()) ?? p['name']?.toString() ?? 'NeuraTalk user';

  Set<int> get _picked => _mode == 'only' ? _only : _except;

  Future<void> _save() async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      await ApiService.put('/api/status/privacy', {'mode': _mode, if (_mode != 'all') 'userIds': _picked.toList()});
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException && e.message.isNotEmpty ? e.message : 'Could not save. Try again.')));
    }
  }

  Widget _choice(String mode, String title, String subtitle) {
    final on = _mode == mode;
    return ListTile(
      key: Key('status-privacy-$mode'),
      leading: Icon(on ? Icons.radio_button_checked : Icons.radio_button_off, color: on ? AppColors.cyan : AppColors.textMuted),
      title: Text(title, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: Text(subtitle, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
      selected: on,
      onTap: () => setState(() => _mode = mode),
    );
  }

  @override
  Widget build(BuildContext context) {
    final shown = _people.where((p) => _nameOf(p).toLowerCase().contains(_query.toLowerCase())).toList();
    final canSave = !_loading && _error == null && !_saving && (_mode != 'only' || _only.isNotEmpty);
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Status privacy')),
      body: _loading
          ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
          : _error != null
              ? NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load this", message: _error!, error: true, actionLabel: 'Try again', onAction: _load)
              : ListView(children: [
                  const NtSectionHeader('Who can see my updates'),
                  _choice('all', 'Everyone I chat with', '${_people.length} ${_people.length == 1 ? 'person' : 'people'}'),
                  _choice('except', 'Everyone except…', _except.isEmpty ? 'Hide from people you pick' : 'Hidden from ${_except.length}'),
                  _choice('only', 'Only share with…', _only.isEmpty ? 'Only people you pick' : '${_only.length} picked'),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                    child: Text('This is for new updates. Ones you already shared keep their audience. Blocked people never see your updates.',
                        style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.35)),
                  ),
                  if (_mode != 'all') ...[
                    Divider(height: 1, color: AppColors.border),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                      child: TextField(
                        decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Search people', isDense: true),
                        onChanged: (v) => setState(() => _query = v),
                      ),
                    ),
                    if (shown.isEmpty)
                      Padding(
                        padding: const EdgeInsets.all(24),
                        child: Text(_people.isEmpty ? 'People you chat with show here.' : 'Nobody with that name.',
                            textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
                      ),
                    for (final p in shown) _personRow(p),
                  ],
                  const SizedBox(height: 24),
                ]),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
          child: FilledButton(
            key: const Key('status-privacy-save'),
            onPressed: canSave ? _save : null,
            child: Text(_saving ? 'Saving…' : (_mode == 'only' && _only.isEmpty ? 'Pick at least one person' : 'Save')),
          ),
        ),
      ),
    );
  }

  Widget _personRow(Map<String, dynamic> p) {
    final id = (p['id'] as num).toInt();
    final on = _picked.contains(id);
    final only = _mode == 'only';
    return CheckboxListTile(
      value: on,
      onChanged: (v) => setState(() => v == true ? _picked.add(id) : _picked.remove(id)),
      secondary: NtAvatar(name: _nameOf(p), avatarUrl: p['avatarUrl']?.toString(), size: 42),
      title: Text(_nameOf(p), style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: on ? Text(only ? 'Can see' : "Can't see", style: TextStyle(color: only ? AppColors.cyanDark : AppColors.red, fontSize: 13)) : null,
    );
  }
}

/// Record up to a minute, listen, share. People hear the voice and can read
/// what was said in their own language.
class VoiceStatusComposer extends StatefulWidget {
  const VoiceStatusComposer({super.key});
  @override
  State<VoiceStatusComposer> createState() => _VoiceStatusComposerState();
}

class _VoiceStatusComposerState extends State<VoiceStatusComposer> {
  static const _max = 60;
  static const _colors = ['#1E66F5', '#7C3AED', '#16A34A', '#EA580C', '#DB2777', '#0F172A'];
  final _recorder = AudioRecorder();
  AudioPlayer? _player;
  Timer? _tick;
  DateTime? _startedAt;
  File? _file;
  int _seconds = 0;
  int _color = 0;
  bool _busy = false; // starting or stopping
  bool _playing = false;
  double? _upload;

  bool get _recording => _startedAt != null;

  @override
  void dispose() {
    _tick?.cancel();
    _recorder.dispose();
    _player?.dispose();
    super.dispose();
  }

  void _say(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _start() async {
    if (_busy || _recording) return;
    _busy = true;
    try {
      if (!await _recorder.hasPermission()) {
        _say('Allow the microphone to record a voice status.');
        return;
      }
      final dir = await getTemporaryDirectory();
      await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc), path: '${dir.path}/voice_status_${DateTime.now().microsecondsSinceEpoch}.m4a');
      if (!mounted) return;
      setState(() {
        _file = null;
        _seconds = 0;
        _startedAt = DateTime.now();
      });
      _tick = Timer.periodic(const Duration(milliseconds: 250), (_) {
        final s = DateTime.now().difference(_startedAt ?? DateTime.now()).inSeconds;
        if (s != _seconds && mounted) setState(() => _seconds = s.clamp(0, _max).toInt());
        if (s >= _max) _stop();
      });
    } catch (_) {
      _say('Could not start recording. Try again.');
    } finally {
      _busy = false;
    }
  }

  Future<void> _stop() async {
    if (_busy || !_recording) return;
    _busy = true;
    _tick?.cancel();
    final ms = DateTime.now().difference(_startedAt!).inMilliseconds;
    try {
      final path = await _recorder.stop();
      if (!mounted) return;
      setState(() {
        _startedAt = null;
        _seconds = (ms / 1000).round().clamp(1, _max).toInt();
        _file = path == null || ms < 700 ? null : File(path);
      });
      if (_file == null) _say('Too short. Tap the mic and speak.');
    } catch (_) {
      if (mounted) setState(() => _startedAt = null);
      _say('Recording stopped. Try again.');
    } finally {
      _busy = false;
    }
  }

  Future<void> _togglePlay() async {
    final file = _file;
    if (file == null) return;
    if (_player == null) {
      _player = AudioPlayer();
      _player!.onPlayerComplete.listen((_) {
        if (mounted) setState(() => _playing = false);
      });
    }
    try {
      if (_playing) {
        await _player!.stop();
      } else {
        await _player!.play(DeviceFileSource(file.path));
      }
      if (mounted) setState(() => _playing = !_playing);
    } catch (_) {
      _say("Couldn't play the recording.");
    }
  }

  Future<void> _again() async {
    await _player?.stop();
    if (!mounted) return;
    setState(() {
      _playing = false;
      _file = null;
      _seconds = 0;
    });
  }

  Future<void> _post() async {
    final file = _file;
    if (file == null || _upload != null) return;
    setState(() => _upload = 0);
    try {
      await _player?.stop();
      if (mounted) setState(() => _playing = false);
      final path = await MediaStore.upload(file, 'voice-status.m4a', onProgress: (p) {
        if (mounted) setState(() => _upload = p);
      });
      await ApiService.post('/api/status', {'kind': 'voice', 'mediaUrl': path, 'durationSeconds': _seconds, 'background': _colors[_color]});
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => _upload = null);
      _say(e is ApiException && e.message.isNotEmpty ? e.message : 'Could not post. Try again.');
    }
  }

  static String _clock(int s) => '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final bg = Color(0xFF000000 | int.parse(_colors[_color].substring(1), radix: 16));
    final ready = _file != null && !_recording;
    final hint = _recording
        ? 'Recording… tap to stop (up to 1 minute)'
        : ready
            ? 'Listen, then share. People can also read it in their language.'
            : 'Tap the mic and speak in your language';
    return Scaffold(
      backgroundColor: bg,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        foregroundColor: Colors.white,
        iconTheme: const IconThemeData(color: Colors.white),
        title: const Text('Voice status', style: TextStyle(color: Colors.white)),
        actions: [
          IconButton(
            tooltip: 'Change colour',
            icon: const Icon(Icons.palette_outlined, color: Colors.white),
            onPressed: () => setState(() => _color = (_color + 1) % _colors.length),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
            Text(_clock(_seconds), style: const TextStyle(color: Colors.white, fontSize: 56, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 32),
              child: Text(hint, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 16, height: 1.4)),
            ),
            const SizedBox(height: 40),
            Semantics(
              button: true,
              label: _recording ? 'Stop recording' : ready ? (_playing ? 'Stop' : 'Listen') : 'Record',
              child: Material(
                color: Colors.white,
                shape: const CircleBorder(),
                child: InkWell(
                  key: const Key('voice-status-main'),
                  customBorder: const CircleBorder(),
                  onTap: _upload != null ? null : (_recording ? _stop : (ready ? _togglePlay : _start)),
                  child: SizedBox(
                    width: 96,
                    height: 96,
                    child: Icon(
                      _recording || (ready && _playing) ? Icons.stop_rounded : ready ? Icons.play_arrow_rounded : Icons.mic_rounded,
                      size: 48,
                      color: _recording ? AppColors.red : bg,
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 28),
            if (ready)
              TextButton.icon(
                style: TextButton.styleFrom(foregroundColor: Colors.white),
                onPressed: _upload != null ? null : _again,
                icon: const Icon(Icons.refresh),
                label: const Text('Record again'),
              ),
          ]),
        ),
      ),
      floatingActionButton: ready
          ? FloatingActionButton(
              tooltip: 'Post',
              onPressed: _post,
              backgroundColor: Colors.white,
              foregroundColor: bg,
              child: _upload != null ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: bg)) : const Icon(Icons.send),
            )
          : null,
    );
  }
}

/// The status a chat message answers, shown above the reply.
class StatusReplyQuote extends StatelessWidget {
  final Map quote;
  final int? myUserId;
  const StatusReplyQuote({super.key, required this.quote, this.myUserId});

  @override
  Widget build(BuildContext context) {
    final text = quote['text']?.toString() ?? '';
    final (icon, label) = switch (quote['kind']?.toString()) {
      'photo' => (Icons.photo_outlined, 'Photo'),
      'video' => (Icons.videocam_outlined, 'Video'),
      'voice' => (Icons.mic_none, 'Voice'),
      _ => (Icons.amp_stories_outlined, ''),
    };
    final mine = myUserId != null && quote['ownerId'] == myUserId;
    return Container(
      key: const Key('status-reply-quote'),
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: AppColors.ink.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(8),
        border: Border(left: BorderSide(color: AppColors.cyan, width: 3)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Text(mine ? 'Your status' : 'Status',
            style: TextStyle(color: AppColors.isDark ? AppColors.cyan : AppColors.cyanDark, fontSize: 12, fontWeight: FontWeight.w700)),
        const SizedBox(height: 2),
        Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 15, color: AppColors.textSecondary),
          const SizedBox(width: 5),
          Flexible(
            child: Text(text.isEmpty ? label : text, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          ),
        ]),
      ]),
    );
  }
}
