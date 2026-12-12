import 'dart:async';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../theme/app_theme.dart';
import '../services/api_service.dart';
import '../services/call_service.dart';
import 'call_screen.dart';
import 'transcript_history_screen.dart';
import 'face_to_face_screen.dart';
import 'call_links_screen.dart';
import 'transcript_detail_screen.dart';
import '../services/contact_resolver.dart';
import '../widgets/nt_ui.dart';

enum _Show { all, missed, incoming, outgoing }

class CallsScreen extends StatefulWidget {
  const CallsScreen({super.key});

  @override
  State<CallsScreen> createState() => _CallsScreenState();
}

class _CallsScreenState extends State<CallsScreen> {
  _Show _show = _Show.all;
  final _search = TextEditingController();
  String _query = '';
  List<Map<String, dynamic>> _calls = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    ContactResolver.instance.ensureLoaded().then((_) {
      if (mounted) setState(() {});
    });
    _loadCalls();
  }

  // GET /api/calls/history returns { calls: [...] } with direction, outcome
  // and the other person's name/number for each call.
  Future<void> _loadCalls() async {
    try {
      final data = await ApiService.get('/api/calls/history?limit=100');
      final list = data is Map<String, dynamic> ? (data['calls'] as List? ?? const []) : (data as List? ?? const []);
      if (!mounted) return;
      setState(() {
        _calls = list.cast<Map<String, dynamic>>();
        _loading = false;
        _error = null;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'Could not load your calls. Pull down to try again.';
      });
      // This screen is built when the app opens. If that happened without
      // internet, keep trying quietly so the list appears once it's back.
      _retry?.cancel();
      _retry = Timer(const Duration(seconds: 6), () {
        if (mounted && _error != null) _loadCalls();
      });
    }
  }

  Timer? _retry;

  int get _missedCount => _calls.where((c) => c['outcome'] == 'missed').length;

  List<Map<String, dynamic>> get _shown {
    final q = _query.trim().toLowerCase();
    final digits = q.replaceAll(RegExp(r'[^0-9]'), '');
    return _calls.where((c) {
      final ok = switch (_show) {
        _Show.all => true,
        _Show.missed => c['outcome'] == 'missed',
        _Show.incoming => c['direction'] != 'outgoing' && c['outcome'] != 'missed',
        _Show.outgoing => c['direction'] == 'outgoing',
      };
      if (!ok || q.isEmpty) return ok;
      if (_nameOf(c).toLowerCase().contains(q)) return true;
      return digits.length >= 3 && (c['remotePhone']?.toString() ?? '').replaceAll(RegExp(r'[^0-9]'), '').contains(digits);
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Calls'),
        actions: [
          IconButton(
            icon: Icon(Icons.description_outlined, color: AppColors.textSecondary),
            tooltip: 'Call transcripts',
            onPressed: () => Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => const TranscriptHistoryScreen()),
            ),
          ),
          const SizedBox(width: 4),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _loadCalls,
        color: AppColors.cyan,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsets.only(bottom: 96),
          children: [
            if (_calls.isNotEmpty) ...[_searchBox(), _filters()],
            if (_show == _Show.all && _query.trim().isEmpty) _shortcuts(),
            ..._list(),
          ],
        ),
      ),
      // Same round button as on Chats.
      floatingActionButton: FloatingActionButton(
        heroTag: 'new-call',
        tooltip: 'New call',
        onPressed: _showNewCall,
        backgroundColor: AppColors.cyan,
        foregroundColor: AppColors.onAccent,
        shape: const CircleBorder(),
        child: const Icon(Icons.add_call),
      ),
    );
  }

  Widget _searchBox() => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 6),
        child: TextField(
          controller: _search,
          onChanged: (v) => setState(() => _query = v),
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: 'Search calls',
            prefixIcon: Icon(Icons.search, color: AppColors.textSecondary),
            suffixIcon: _query.isEmpty
                ? null
                : IconButton(
                    icon: Icon(Icons.close, color: AppColors.textMuted),
                    tooltip: 'Clear search',
                    onPressed: () => setState(() {
                      _search.clear();
                      _query = '';
                    }),
                  ),
            isDense: true,
            filled: true,
            fillColor: AppColors.surfaceElevated,
            contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide(color: AppColors.cyan, width: 1.5)),
          ),
        ),
      );

  Widget _filters() {
    Widget chip(_Show value, String label, {int count = 0}) {
      final selected = _show == value;
      final fg = selected ? AppColors.onAccent : AppColors.ink;
      return Padding(
        padding: const EdgeInsets.only(right: 8),
        child: Semantics(
          selected: selected,
          button: true,
          child: Material(
            color: selected ? AppColors.cyan : AppColors.surface,
            shape: StadiumBorder(side: BorderSide(color: selected ? AppColors.cyan : AppColors.border)),
            child: InkWell(
              customBorder: const StadiumBorder(),
              onTap: () => setState(() => _show = value),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Text(label, style: TextStyle(color: fg, fontSize: 14.5, fontWeight: selected ? FontWeight.w700 : FontWeight.w600)),
                  if (count > 0) ...[
                    const SizedBox(width: 6),
                    Text('$count', style: TextStyle(color: selected ? fg : AppColors.cyanDark, fontSize: 14, fontWeight: FontWeight.w700)),
                  ],
                ]),
              ),
            ),
          ),
        ),
      );
    }

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
      child: Row(children: [
        chip(_Show.all, 'All'),
        chip(_Show.missed, 'Missed', count: _missedCount),
        chip(_Show.incoming, 'Incoming'),
        chip(_Show.outgoing, 'Outgoing'),
      ]),
    );
  }

  Widget _shortcuts() {
    Widget card({Key? key, required IconData icon, required String title, required String text, required Widget Function() open}) => Expanded(
          child: DecoratedBox(
            decoration: BoxDecoration(gradient: AppColors.aiCardGradient, borderRadius: BorderRadius.circular(20), border: Border.all(color: AppColors.borderBright)),
            child: Material(
              color: Colors.transparent,
              child: InkWell(
                key: key,
                borderRadius: BorderRadius.circular(20),
                onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => open())),
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    CircleAvatar(radius: 20, backgroundColor: AppColors.cyan, child: Icon(icon, color: AppColors.onAccent, size: 21)),
                    const SizedBox(height: 12),
                    Text(title, style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text(text, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                  ]),
                ),
              ),
            ),
          ),
        );

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
      child: IntrinsicHeight(
        child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          card(icon: Icons.record_voice_over, title: 'Face to face', text: 'Talk with someone next to you, each in your own language', open: () => const FaceToFaceScreen()),
          const SizedBox(width: 12),
          card(key: const Key('tile-call-links'), icon: Icons.link, title: 'Call link', text: 'Share a link so anyone can join your call', open: () => const CallLinksScreen()),
        ]),
      ),
    );
  }

  List<Widget> _list() {
    if (_loading) {
      return [
        Padding(
          padding: const EdgeInsets.only(top: 80),
          child: Center(child: CircularProgressIndicator(color: AppColors.cyan)),
        ),
      ];
    }
    if (_error != null && _calls.isEmpty) {
      return [NtEmptyState(icon: Icons.wifi_off, title: "Can't load your calls", message: _error!, actionLabel: 'Try again', onAction: _loadCalls, error: true)];
    }
    final calls = _shown;
    if (calls.isEmpty) {
      return [
        if (_calls.isEmpty)
          NtEmptyState(
            icon: Icons.call_outlined,
            title: 'No calls yet',
            message: 'Call anyone and talk in your own language.',
            actionLabel: 'New call',
            onAction: _showNewCall,
          )
        else
          NtEmptyState(
            icon: _query.trim().isEmpty ? Icons.call_outlined : Icons.search_off,
            title: _query.trim().isNotEmpty
                ? 'No calls found'
                : switch (_show) { _Show.missed => 'No missed calls', _Show.incoming => 'No incoming calls', _ => 'No outgoing calls' },
            message: _query.trim().isNotEmpty ? 'Check the name or number and try again.' : 'They will show up here.',
          ),
      ];
    }
    final out = <Widget>[];
    String? day;
    for (final group in _groupCalls(calls)) {
      final d = _dayLabel(group.first['createdAt']?.toString() ?? '');
      if (d != day) {
        day = d;
        if (d.isNotEmpty) {
          out.add(Padding(
            padding: const EdgeInsets.fromLTRB(16, 18, 16, 4),
            child: Text(d, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, fontWeight: FontWeight.w700)),
          ));
        }
      }
      out.add(_CallTile(
        call: group.first,
        count: group.length,
        onOpen: () {
          final callId = group.first['callId'];
          if (callId == null) return;
          Navigator.push(
            context,
            MaterialPageRoute(builder: (_) => TranscriptDetailScreen(callId: callId.toString(), call: group.first)),
          );
        },
        onCallBack: _targetOf(group.first) == null ? null : (video) => _callBack(group.first, video: video),
      ));
    }
    return out;
  }

  static bool _isGroupCall(Map<String, dynamic> c) => c['joinMethod'] == 'conference';

  static String _nameOf(Map<String, dynamic> c) {
    final phone = c['remotePhone']?.toString();
    // For a group call I started, the "number" is the list of everyone's ids.
    if (_isGroupCall(c) && c['direction'] == 'outgoing') return 'Group call';
    return ContactResolver.instance.nameFor(phone) ?? c['remoteName']?.toString() ?? phone ?? 'Unknown';
  }

  /// Whom to call back: their number, else their NeuraTalk id (people who
  /// signed up without a number). Null when there is no one person to call.
  static String? _targetOf(Map<String, dynamic> c) {
    if (_isGroupCall(c)) return null;
    for (final v in [c['remotePhone'], c['remoteUserId'], if (c['direction'] == 'outgoing') c['calleeIdentifier']]) {
      final t = v?.toString() ?? '';
      if (t.isNotEmpty) return t;
    }
    return null;
  }

  /// Back-to-back calls with the same person, on the same day and of the same
  /// kind (missed or not), shown as one row: "Ravi (4)". The list is newest
  /// first, so each row shows the latest call of its run.
  static List<List<Map<String, dynamic>>> _groupCalls(List<Map<String, dynamic>> calls) {
    String who(Map<String, dynamic> c) =>
        (c['remotePhone'] ?? c['remoteName'] ?? c['calleeIdentifier'] ?? c['callId'] ?? '').toString();
    String day(Map<String, dynamic> c) {
      final dt = DateTime.tryParse(c['createdAt']?.toString() ?? '')?.toLocal();
      return dt == null ? '' : '${dt.year}-${dt.month}-${dt.day}';
    }
    bool missed(Map<String, dynamic> c) => c['outcome']?.toString() == 'missed';

    final groups = <List<Map<String, dynamic>>>[];
    for (final c in calls) {
      final last = groups.isEmpty ? null : groups.last.first;
      if (last != null && who(last) == who(c) && who(c).isNotEmpty && day(last) == day(c) && missed(last) == missed(c)) {
        groups.last.add(c);
      } else {
        groups.add([c]);
      }
    }
    return groups;
  }

  Future<void> _callBack(Map<String, dynamic> call, {required bool video}) async {
    final target = _targetOf(call);
    if (target == null) return;
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final callService = context.read<CallService>();
    try {
      final session = await callService.startCall(
        calleeIdentifier: target,
        callType: video ? 'video' : 'voice',
        remoteName: _nameOf(call),
        remoteAvatarUrl: call['remoteAvatarUrl']?.toString(),
      );
      await navigator.push(MaterialPageRoute(builder: (_) => CallScreen(session: session, callService: callService)));
      if (mounted) _loadCalls();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyCallError(e))));
    }
  }

  void _showNewCall() {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surface,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (_) => const _DialPad(),
    ).then((_) {
      if (mounted) _loadCalls();
    });
  }

  @override
  void dispose() {
    _retry?.cancel();
    _search.dispose();
    super.dispose();
  }
}

/// "Today" / "Yesterday" / "Monday" / "2 November 2026" above each day's calls.
String _dayLabel(String raw) {
  final dt = DateTime.tryParse(raw)?.toLocal();
  if (dt == null) return '';
  final now = DateTime.now();
  final diff = DateTime(now.year, now.month, now.day).difference(DateTime(dt.year, dt.month, dt.day)).inDays;
  if (diff <= 0) return 'Today';
  if (diff == 1) return 'Yesterday';
  if (diff < 7) return const ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][dt.weekday - 1];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return '${dt.day} ${months[dt.month - 1]}${dt.year == now.year ? '' : ' ${dt.year}'}';
}

class _CallTile extends StatelessWidget {
  final Map<String, dynamic> call;
  final int count;
  final VoidCallback onOpen;
  /// Null when there is no one person to call back.
  final void Function(bool video)? onCallBack;
  const _CallTile({required this.call, this.count = 1, required this.onOpen, required this.onCallBack});

  @override
  Widget build(BuildContext context) {
    final outcome = call['outcome']?.toString() ?? 'answered';
    final outgoing = call['direction'] == 'outgoing';
    final missed = outcome == 'missed';
    final video = call['callType'] == 'video';
    final name = _CallsScreenState._nameOf(call);
    final group = _CallsScreenState._isGroupCall(call);
    final IconData directionIcon = missed ? Icons.call_missed : outgoing ? Icons.call_made : Icons.call_received;
    final Color directionColor = missed || outcome == 'not_answered' ? AppColors.red : AppColors.green;
    final String label = missed
        ? 'Missed'
        : outcome == 'not_answered'
            ? 'No answer'
            : outgoing
                ? 'Outgoing'
                : 'Incoming';
    final duration = _formatDuration(call['durationSeconds']);
    final time = _clock(call['createdAt']?.toString() ?? '');
    return ListTile(
      onTap: onOpen,
      contentPadding: const EdgeInsets.fromLTRB(16, 4, 14, 4),
      leading: group
          ? CircleAvatar(radius: 26, backgroundColor: AppColors.blueTint, child: Icon(Icons.groups, color: AppColors.cyan))
          : NtAvatar(name: name, avatarUrl: call['remoteAvatarUrl']?.toString(), size: 52),
      title: Text(
        count > 1 ? '$name ($count)' : name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: missed ? AppColors.red : AppColors.ink, fontSize: 16.5, fontWeight: FontWeight.w700),
      ),
      subtitle: Row(
        children: [
          Icon(directionIcon, size: 16, color: directionColor, semanticLabel: label),
          const SizedBox(width: 4),
          Flexible(
            child: Text(
              // The arrow already says incoming/outgoing; words only for
              // the outcomes that need attention.
              [if (missed || outcome == 'not_answered') label, time, if (duration != null) duration].join(' · '),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: AppColors.textSecondary, fontSize: 14),
            ),
          ),
        ],
      ),
      trailing: onCallBack == null
          ? null
          : IconButton(
              tooltip: video ? 'Video call back' : 'Call back',
              style: IconButton.styleFrom(backgroundColor: AppColors.blueTint, minimumSize: const Size(44, 44)),
              icon: Icon(video ? Icons.videocam : Icons.call, color: AppColors.cyan, size: 21),
              onPressed: () => onCallBack!(video),
            ),
    );
  }

  static String? _formatDuration(dynamic raw) {
    final seconds = raw is num ? raw.toInt() : int.tryParse(raw?.toString() ?? '');
    if (seconds == null || seconds <= 0) return null;
    final m = seconds ~/ 60, s = seconds % 60;
    if (m >= 60) return '${m ~/ 60} h ${m % 60} min';
    return m > 0 ? '$m min${s > 0 ? ' $s s' : ''}' : '$s s';
  }

  static String _clock(String raw) {
    final dt = DateTime.tryParse(raw)?.toLocal();
    if (dt == null) return '';
    final hour12 = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
    return '$hour12:${dt.minute.toString().padLeft(2, '0')} ${dt.hour < 12 ? 'AM' : 'PM'}';
  }
}

class _DialPad extends StatefulWidget {
  const _DialPad();

  @override
  State<_DialPad> createState() => _DialPadState();
}

class _DialPadState extends State<_DialPad> {
  String _digits = ''; // raw digits only, no formatting/country code
  bool _calling = false;
  String? _validationError;

  void _press(String v) {
    if (_calling) return;
    setState(() {
      _digits += v;
      _validationError = null;
    });
  }

  void _delete() {
    if (_calling || _digits.isEmpty) return;
    setState(() {
      _digits = _digits.substring(0, _digits.length - 1);
      _validationError = null;
    });
  }

  void _clear() {
    if (_calling) return;
    setState(() {
      _digits = '';
      _validationError = null;
    });
  }

  /// Formats raw digits as a readable Indian-style number with a +91
  /// prefix once it's at least a national-length number, e.g.
  /// "8143752025" -> "+91 81437 52025". Not a strict E.164 validator —
  /// just a display aid; validation happens separately in [_validate].
  String get _displayNumber {
    if (_digits.isEmpty) return '';
    var d = _digits;
    var prefix = '+91 ';
    if (d.startsWith('91') && d.length > 10) {
      d = d.substring(2);
    } else if (d.startsWith('0') && d.length > 10) {
      d = d.substring(1);
    }
    if (d.length <= 10) {
      if (d.length > 5) return '$prefix${d.substring(0, 5)} ${d.substring(5)}';
      return '$prefix$d';
    }
    return '+$d';
  }

  /// True if this looks like a phone number (digits only) rather than a
  /// username/identifier — usernames go through search, not the dial pad.
  String? _validate() {
    if (_digits.isEmpty) return 'Enter a number to call.';
    if (_digits.length < 6) return 'Invalid phone number.';
    if (_digits.length > 15) return 'Invalid phone number.';
    return null;
  }

  Future<void> _call({required bool video}) async {
    if (_calling) return;
    final error = _validate();
    if (error != null) {
      setState(() => _validationError = error);
      return;
    }
    setState(() {
      _calling = true;
      _validationError = null;
    });

    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final callService = context.read<CallService>();

    try {
      final session = await callService.startCall(
        calleeIdentifier: _digits,
        callType: video ? 'video' : 'voice',
      );
      navigator.pop();
      navigator.push(MaterialPageRoute(
        builder: (_) => CallScreen(session: session, callService: callService),
      ));
    } catch (e) {
      if (!mounted) return;
      setState(() => _calling = false);
      messenger.showSnackBar(SnackBar(content: Text(friendlyCallError(e))));
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      // Scrolls on phones too short for the whole pad.
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 12, 24, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                IconButton(
                  icon: Icon(Icons.close, color: AppColors.textMuted),
                  tooltip: 'Close',
                  onPressed: _calling ? null : () => Navigator.of(context).maybePop(),
                ),
                Expanded(
                  child: Text(
                    'New call',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: AppColors.ink, fontSize: 17, fontWeight: FontWeight.w700),
                  ),
                ),
                const SizedBox(width: 48), // balances the close icon so the title stays centered
              ],
            ),
            const SizedBox(height: 8),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Flexible(
                  child: Text(
                    _digits.isEmpty ? 'Enter number' : _displayNumber,
                    style: TextStyle(color: _digits.isEmpty ? AppColors.textMuted : AppColors.ink, fontSize: 28, fontWeight: FontWeight.w700),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
            if (_validationError != null) ...[
              const SizedBox(height: 6),
              Text(_validationError!, style: const TextStyle(color: AppColors.red, fontSize: 14)),
            ],
            const SizedBox(height: 20),
            for (final row in const [['1','2','3'],['4','5','6'],['7','8','9'],['','0','<']])
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  for (final d in row)
                    if (d.isEmpty)
                      const SizedBox(width: 88, height: 84)
                    else if (d == '<')
                      SizedBox(
                        width: 88,
                        height: 84,
                        child: _digits.isEmpty
                            ? null
                            : Center(
                                child: Semantics(
                                  button: true,
                                  label: 'Delete',
                                  child: InkWell(
                                    customBorder: const CircleBorder(),
                                    onTap: _delete,
                                    onLongPress: _clear,
                                    child: Padding(padding: const EdgeInsets.all(20), child: Icon(Icons.backspace_outlined, color: AppColors.textSecondary, size: 26)),
                                  ),
                                ),
                              ),
                      )
                    else
                      _DialButton(digit: d, onTap: () => _press(d)),
                ],
              ),
            const SizedBox(height: 20),
            if (_calling)
              Padding(
                padding: EdgeInsets.all(18),
                child: SizedBox(width: 32, height: 32, child: CircularProgressIndicator(strokeWidth: 3, color: AppColors.cyan)),
              )
            else
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  _CallButton(icon: Icons.call, label: 'Voice', color: AppColors.green, onTap: () => _call(video: false)),
                  _CallButton(icon: Icons.videocam, label: 'Video', color: AppColors.cyan, onTap: () => _call(video: true)),
                ],
              ),
            const SizedBox(height: 4),
          ],
        ),
      ),
    );
  }
}

class _CallButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback onTap;
  const _CallButton({required this.icon, required this.label, required this.color, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Material(
          color: color,
          shape: const CircleBorder(),
          child: InkWell(
            customBorder: const CircleBorder(),
            onTap: onTap,
            child: Padding(padding: const EdgeInsets.all(18), child: Icon(icon, color: AppColors.onAccent, size: 30)),
          ),
        ),
        const SizedBox(height: 6),
        Text(label, style: TextStyle(color: AppColors.textSecondary, fontSize: 14, fontWeight: FontWeight.w600)),
      ],
    );
  }
}

class _DialButton extends StatelessWidget {
  final String digit;
  final VoidCallback onTap;
  const _DialButton({required this.digit, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 8),
      child: Material(
        color: AppColors.surfaceElevated,
        shape: const CircleBorder(),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(
            width: 72,
            height: 72,
            child: Center(child: Text(digit, style: TextStyle(color: AppColors.ink, fontSize: 26, fontWeight: FontWeight.w500))),
          ),
        ),
      ),
    );
  }
}
