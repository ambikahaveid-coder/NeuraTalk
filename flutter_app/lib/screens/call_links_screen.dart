import 'package:flutter/material.dart';
import '../widgets/nt_ui.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';
import '../models/call_session.dart';
import '../services/api_service.dart';
import '../services/call_service.dart';
import '../theme/app_theme.dart';
import 'call_screen.dart';

/// Call links (server/modules/calls/call-links.ts): make a link anyone on
/// NeuraTalk can open to join one group call; join a link someone sent.

/// The token inside a pasted call link (or a bare token).
String? callLinkTokenFrom(String input) {
  final s = input.trim();
  final m = RegExp(r'/call/([A-Za-z0-9_-]{12,64})').firstMatch(s);
  return m?.group(1);
}

String _err(Object e, String fallback) => e is ApiException ? e.message : fallback;

/// Joins (or starts) the link's call and opens the call screen.
Future<void> joinCallLink(BuildContext context, String token, {String? name}) async {
  final callService = context.read<CallService>();
  final navigator = Navigator.of(context);
  final messenger = ScaffoldMessenger.of(context);
  try {
    final res = Map<String, dynamic>.from(await CallService.withCallLanguage(
        () => ApiService.post('/api/call-links/$token/join', {'callLanguageAware': true})) as Map);
    final type = res['callType'] == 'video' ? 'video' : 'voice';
    final session = CallSession.fromCreateResponse(res,
        callType: type, remoteName: (res['title'] as String?) ?? name ?? 'Call link', isGroup: true);
    await navigator.push(MaterialPageRoute(builder: (_) => CallScreen(session: session, callService: callService)));
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(_err(e, friendlyCallError(e)))));
  }
}

/// The sheet shown when someone opens a call link.
Future<void> showCallLink(BuildContext context, String token) async {
  await showNtSheet<void>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
    builder: (_) => _CallLinkSheet(token: token),
  );
}

class _CallLinkSheet extends StatefulWidget {
  const _CallLinkSheet({required this.token});
  final String token;

  @override
  State<_CallLinkSheet> createState() => _CallLinkSheetState();
}

class _CallLinkSheetState extends State<_CallLinkSheet> {
  Map<String, dynamic>? _link;
  String? _error;
  bool _joining = false;

  @override
  void initState() {
    super.initState();
    ApiService.get('/api/call-links/${widget.token}').then((res) {
      if (mounted) setState(() => _link = Map<String, dynamic>.from((res as Map)['link'] as Map));
    }).catchError((Object e) {
      if (mounted) setState(() => _error = _err(e, "This call link isn't valid."));
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = _link;
    final video = l?['callType'] == 'video';
    final name = (l?['title'] as String?) ?? (l?['createdBy'] != null ? "${l!['createdBy']}'s call" : 'NeuraTalk call');
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CircleAvatar(
              radius: 30,
              backgroundColor: AppColors.cyan.withValues(alpha: 0.12),
              child: Icon(video ? Icons.videocam : Icons.call, color: AppColors.cyan, size: 30),
            ),
            const SizedBox(height: 14),
            if (_error != null)
              Text(_error!, key: const Key('call-link-error'), textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary, fontSize: 15))
            else if (l == null)
              Padding(padding: const EdgeInsets.all(12), child: CircularProgressIndicator(color: AppColors.cyan))
            else ...[
              Text(name, key: const Key('call-link-name'), style: TextStyle(color: AppColors.ink, fontSize: 19, fontWeight: FontWeight.w600)),
              const SizedBox(height: 4),
              Text(
                l['usable'] == true
                    ? '${video ? 'Video call' : 'Voice call'}${l['inCall'] == true ? ' · going on now' : ''}'
                    : (l['message'] as String? ?? "This call link can't be used."),
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.textSecondary, fontSize: 14),
              ),
              const SizedBox(height: 18),
              if (l['usable'] == true)
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    key: const Key('button-join-call-link'),
                    style: FilledButton.styleFrom(backgroundColor: AppColors.cyan, foregroundColor: AppColors.onAccent),
                    onPressed: _joining
                        ? null
                        : () async {
                            setState(() => _joining = true);
                            final nav = Navigator.of(context);
                            final root = Navigator.of(context, rootNavigator: true).context;
                            nav.pop();
                            await joinCallLink(root, widget.token, name: name);
                          },
                    icon: Icon(video ? Icons.videocam : Icons.call),
                    label: Text(l['inCall'] == true ? 'Join call' : 'Start call'),
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Calls tab → "Call links": make, share, turn off, and join my links.
class CallLinksScreen extends StatefulWidget {
  const CallLinksScreen({super.key});

  @override
  State<CallLinksScreen> createState() => _CallLinksScreenState();
}

class _CallLinksScreenState extends State<CallLinksScreen> {
  List<Map<String, dynamic>> _links = [];
  bool _loading = true;
  bool _creating = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get('/api/me/call-links') as Map;
      if (!mounted) return;
      setState(() {
        _links = (res['links'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() { _loading = false; _error = _err(e, 'Could not load your call links.'); });
    }
  }

  Future<void> _create(String type) async {
    setState(() => _creating = true);
    try {
      final res = await ApiService.post('/api/call-links', {'callType': type}) as Map;
      final link = Map<String, dynamic>.from(res['link'] as Map);
      await _load();
      if (mounted) _share(link);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_err(e, 'Could not make a link.'))));
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  void _share(Map<String, dynamic> link) {
    final video = link['callType'] == 'video';
    Share.share('Join my NeuraTalk ${video ? 'video' : 'voice'} call: ${link['url']}');
  }

  Future<void> _turnOff(Map<String, dynamic> link) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Turn off this link?'),
        content: const Text('People with this link won\'t be able to join any more.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(key: const Key('button-confirm-turn-off'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Turn off')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ApiService.post('/api/call-links/${link['token']}/turn-off', {});
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_err(e, 'Could not turn it off.'))));
    }
  }

  String _shortDate(String? iso) {
    final d = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
    if (d == null) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${d.day} ${months[d.month - 1]}';
  }

  Widget _tile(Map<String, dynamic> l) {
    final video = l['callType'] == 'video';
    final usable = l['usable'] == true;
    final status = !usable
        ? (l['turnedOff'] == true ? 'Turned off' : 'Expired')
        : l['inCall'] == true
            ? 'Call going on now'
            : 'Works until ${_shortDate(l['expiresAt'] as String?)}';
    return ListTile(
      key: Key('call-link-${l['token']}'),
      leading: CircleAvatar(
        backgroundColor: (usable ? AppColors.cyan : AppColors.textMuted).withValues(alpha: 0.12),
        child: Icon(video ? Icons.videocam : Icons.call, color: usable ? AppColors.cyan : AppColors.textMuted),
      ),
      title: Text('${video ? 'Video' : 'Voice'} call link', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: Text('$status\n${l['url']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
      isThreeLine: true,
      onTap: usable ? () => joinCallLink(context, l['token'] as String) : null,
      trailing: usable
          ? PopupMenuButton<String>(
              key: Key('menu-call-link-${l['token']}'),
              onSelected: (v) async {
                if (v == 'join') await joinCallLink(context, l['token'] as String);
                if (v == 'share') _share(l);
                if (v == 'copy') {
                  await Clipboard.setData(ClipboardData(text: l['url'] as String));
                  if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Link copied')));
                }
                if (v == 'off') await _turnOff(l);
              },
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'join', child: Text('Join call')),
                PopupMenuItem(value: 'share', child: Text('Share link')),
                PopupMenuItem(value: 'copy', child: Text('Copy link')),
                PopupMenuItem(value: 'off', child: Text('Turn off link')),
              ],
            )
          : null,
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Call links')),
      body: RefreshIndicator(
        onRefresh: _load,
        color: AppColors.cyan,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: Text(
                'Anyone on NeuraTalk with the link can join. Each person speaks and hears their own language. Links work for 30 days.',
                style: TextStyle(color: AppColors.textSecondary, fontSize: 14),
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              child: Row(
                children: [
                  Expanded(
                    child: FilledButton.icon(
                      key: const Key('button-new-voice-link'),
                      style: FilledButton.styleFrom(backgroundColor: AppColors.cyan, foregroundColor: AppColors.onAccent),
                      onPressed: _creating ? null : () => _create('voice'),
                      icon: const Icon(Icons.call),
                      label: const Text('Voice link'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: FilledButton.icon(
                      key: const Key('button-new-video-link'),
                      style: FilledButton.styleFrom(backgroundColor: AppColors.cyan, foregroundColor: AppColors.onAccent),
                      onPressed: _creating ? null : () => _create('video'),
                      icon: const Icon(Icons.videocam),
                      label: const Text('Video link'),
                    ),
                  ),
                ],
              ),
            ),
            if (_loading)
              Padding(padding: const EdgeInsets.only(top: 48), child: Center(child: CircularProgressIndicator(color: AppColors.cyan)))
            else if (_error != null)
              Padding(padding: const EdgeInsets.all(32), child: Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)))
            else if (_links.isEmpty)
              Padding(
                padding: const EdgeInsets.all(32),
                child: Text('No call links yet.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
              )
            else
              for (final l in _links) _tile(l),
          ],
        ),
      ),
    );
  }
}
