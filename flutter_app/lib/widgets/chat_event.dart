import 'package:flutter/material.dart';
import './nt_ui.dart';
import '../screens/call_links_screen.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';

/// Events in chats (server/modules/chat/events.ts): make one, answer
/// Going / Maybe / Can't go, see who's coming, join its call.

String _err(Object e, String fallback) => e is ApiException ? e.message : fallback;

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

String _clock(DateTime l) {
  final h = l.hour % 12 == 0 ? 12 : l.hour % 12;
  return '$h:${l.minute.toString().padLeft(2, '0')} ${l.hour < 12 ? 'am' : 'pm'}';
}

String eventTimeLabel(DateTime d) {
  final l = d.toLocal();
  return '${_days[l.weekday - 1]}, ${l.day} ${_months[l.month - 1]} · ${_clock(l)}';
}

/// "Mon, 14 Dec · 7:00 pm – 10:00 pm" (the end date only when it's another day).
String eventRangeLabel(DateTime start, DateTime? end) {
  if (end == null) return eventTimeLabel(start);
  final s = start.toLocal(), e = end.toLocal();
  final sameDay = s.year == e.year && s.month == e.month && s.day == e.day;
  return '${eventTimeLabel(s)} – ${sameDay ? _clock(e) : eventTimeLabel(e)}';
}

/// Create (or, with [existing], change) an event. Returns true when saved.
Future<bool> showEventSheet(BuildContext context, {int? groupId, int? threadId, Map<String, dynamic>? existing}) async {
  final saved = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
    builder: (_) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: _EventForm(groupId: groupId, threadId: threadId, existing: existing),
    ),
  );
  return saved == true;
}

class _EventForm extends StatefulWidget {
  const _EventForm({this.groupId, this.threadId, this.existing});
  final int? groupId;
  final int? threadId;
  final Map<String, dynamic>? existing;

  @override
  State<_EventForm> createState() => _EventFormState();
}

class _EventFormState extends State<_EventForm> {
  late final TextEditingController _title;
  late final TextEditingController _place;
  late final TextEditingController _details;
  late DateTime _start;
  DateTime? _end;
  String? _callType; // null = no call link
  bool _saving = false;
  String? _error;

  bool get _editing => widget.existing != null;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _title = TextEditingController(text: e?['title'] as String? ?? '');
    _place = TextEditingController(text: e?['location'] as String? ?? '');
    _details = TextEditingController(text: e?['description'] as String? ?? '');
    final now = DateTime.now();
    _start = e != null ? DateTime.parse(e['startsAt'] as String).toLocal() : DateTime(now.year, now.month, now.day, now.hour + 1);
    _end = e?['endsAt'] != null ? DateTime.parse(e!['endsAt'] as String).toLocal() : null;
  }

  @override
  void dispose() {
    _title.dispose();
    _place.dispose();
    _details.dispose();
    super.dispose();
  }

  Future<DateTime?> _pick(DateTime initial) async {
    final now = DateTime.now();
    final date = await showDatePicker(
      context: context,
      initialDate: initial.isBefore(now) ? now : initial,
      firstDate: DateTime(now.year, now.month, now.day),
      lastDate: now.add(const Duration(days: 365)),
    );
    if (date == null || !mounted) return null;
    final time = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(initial));
    if (time == null) return null;
    return DateTime(date.year, date.month, date.day, time.hour, time.minute);
  }

  Future<void> _save() async {
    if (_title.text.trim().isEmpty) {
      setState(() => _error = 'Give the event a name.');
      return;
    }
    setState(() { _saving = true; _error = null; });
    final body = <String, dynamic>{
      'title': _title.text.trim(),
      'location': _place.text.trim(),
      'description': _details.text.trim(),
      'startsAt': _start.toUtc().toIso8601String(),
      'endsAt': _end?.toUtc().toIso8601String(),
    };
    try {
      if (_editing) {
        await ApiService.put('/api/chat-events/${widget.existing!['id']}', body);
      } else {
        await ApiService.post('/api/chat-events', {
          ...body,
          if (widget.groupId != null) 'groupId': widget.groupId,
          if (widget.threadId != null) 'threadId': widget.threadId,
          if (_callType != null) 'callType': _callType,
        });
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() { _saving = false; _error = _err(e, 'Could not save the event.'); });
    }
  }

  InputDecoration _dec(String label) => InputDecoration(labelText: label, border: const OutlineInputBorder());

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 20, 20, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(_editing ? 'Change event' : 'New event', style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w600)),
            const SizedBox(height: 16),
            TextField(key: const Key('input-event-title'), controller: _title, maxLength: 80, decoration: _dec('Event name')),
            const SizedBox(height: 4),
            ListTile(
              key: const Key('button-event-start'),
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.event, color: AppColors.cyan),
              title: Text('Starts', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              subtitle: Text(eventTimeLabel(_start), style: TextStyle(color: AppColors.ink, fontSize: 16)),
              onTap: () async {
                final d = await _pick(_start);
                if (d != null) setState(() { _start = d; if (_end != null && !_end!.isAfter(d)) _end = null; });
              },
            ),
            ListTile(
              key: const Key('button-event-end'),
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.schedule, color: AppColors.textMuted),
              title: Text('Ends (optional)', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              subtitle: Text(_end == null ? 'Add end time' : eventTimeLabel(_end!), style: TextStyle(color: AppColors.ink, fontSize: 16)),
              trailing: _end == null ? null : IconButton(tooltip: 'Remove end time', icon: const Icon(Icons.close), onPressed: () => setState(() => _end = null)),
              onTap: () async {
                final d = await _pick(_end ?? _start.add(const Duration(hours: 1)));
                if (d != null) setState(() => _end = d);
              },
            ),
            const SizedBox(height: 8),
            TextField(key: const Key('input-event-place'), controller: _place, maxLength: 200, decoration: _dec('Place (optional)')),
            const SizedBox(height: 4),
            TextField(key: const Key('input-event-details'), controller: _details, maxLength: 1000, maxLines: 3, minLines: 1, decoration: _dec('Details (optional)')),
            if (!_editing) ...[
              const SizedBox(height: 4),
              Text('NeuraTalk call for this event', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              const SizedBox(height: 6),
              Wrap(spacing: 8, children: [
                for (final (value, label) in const [(null, 'No call'), ('voice', 'Voice call'), ('video', 'Video call')])
                  ChoiceChip(
                    key: Key('chip-event-call-${value ?? 'none'}'),
                    label: Text(label),
                    selected: _callType == value,
                    onSelected: (_) => setState(() => _callType = value),
                  ),
              ]),
            ],
            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(_error!, key: const Key('event-error'), style: TextStyle(color: AppColors.red)),
            ],
            const SizedBox(height: 16),
            FilledButton(
              key: const Key('button-save-event'),
              style: FilledButton.styleFrom(backgroundColor: AppColors.cyan, foregroundColor: AppColors.onAccent, minimumSize: const Size.fromHeight(48)),
              onPressed: _saving ? null : _save,
              child: Text(_saving ? 'Saving…' : _editing ? 'Save changes' : 'Send event'),
            ),
          ],
        ),
      ),
    );
  }
}

/// The event inside a chat bubble: details, answers, and the call button.
class EventCard extends StatefulWidget {
  const EventCard({super.key, required this.eventId, required this.fallbackText});
  final int eventId;
  final String fallbackText;

  @override
  State<EventCard> createState() => _EventCardState();
}

class _EventCardState extends State<EventCard> {
  Map<String, dynamic>? _event;
  bool _busy = false;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get('/api/chat-events/${widget.eventId}') as Map;
      if (mounted) setState(() => _event = Map<String, dynamic>.from(res['event'] as Map));
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  Future<void> _answer(String response) async {
    if (_busy) return;
    final current = _event?['myResponse'];
    setState(() => _busy = true);
    try {
      final res = await ApiService.put('/api/chat-events/${widget.eventId}/rsvp', {'response': current == response ? 'none' : response}) as Map;
      if (mounted) setState(() => _event = Map<String, dynamic>.from(res['event'] as Map));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_err(e, 'Could not save your answer.'))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _cancel() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel this event?'),
        content: const Text('Everyone in the chat will see it was canceled.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep')),
          TextButton(key: const Key('button-confirm-cancel-event'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Cancel event')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      final res = await ApiService.post('/api/chat-events/${widget.eventId}/cancel', {}) as Map;
      if (mounted) setState(() => _event = Map<String, dynamic>.from(res['event'] as Map));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_err(e, 'Could not cancel.'))));
    }
  }

  void _showPeople() {
    final e = _event!;
    final going = (e['going'] as List? ?? const []).cast<Map>();
    final maybe = (e['maybe'] as List? ?? const []).cast<Map>();
    showNtSheet<void>(
      context: context,
      backgroundColor: AppColors.surface,
      showDragHandle: true,
      builder: (_) => SafeArea(
        child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), children: [
          Text('Going (${going.length})', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
          for (final p in going) ListTile(dense: true, leading: const Icon(Icons.check_circle_outline), title: Text('${p['name']}')),
          if (maybe.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text('Maybe (${maybe.length})', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
            for (final p in maybe) ListTile(dense: true, leading: const Icon(Icons.help_outline), title: Text('${p['name']}')),
          ],
        ]),
      ),
    );
  }

  Widget _choice(String value, String label, IconData icon) {
    final selected = _event?['myResponse'] == value;
    return Expanded(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 2),
        child: OutlinedButton.icon(
          key: Key('button-rsvp-$value-${widget.eventId}'),
          style: OutlinedButton.styleFrom(
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 8),
            backgroundColor: selected ? AppColors.cyan.withValues(alpha: 0.15) : null,
            foregroundColor: selected ? AppColors.cyan : AppColors.textSecondary,
            side: BorderSide(color: selected ? AppColors.cyan : AppColors.border),
          ),
          onPressed: _busy ? null : () => _answer(value),
          icon: Icon(icon, size: 16),
          label: FittedBox(child: Text(label)),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final e = _event;
    if (e == null || _failed) {
      return Text(widget.fallbackText, style: TextStyle(color: AppColors.textPrimary, fontSize: 16, height: 1.35));
    }
    final canceled = e['canceled'] == true;
    final past = e['past'] == true;
    final counts = Map<String, dynamic>.from(e['counts'] as Map? ?? const {});
    final call = e['callLink'] as Map?;
    final titleStyle = TextStyle(
      color: AppColors.ink, fontSize: 17, fontWeight: FontWeight.w600,
      decoration: canceled ? TextDecoration.lineThrough : null,
    );
    return ConstrainedBox(
      key: Key('event-card-${widget.eventId}'),
      constraints: const BoxConstraints(minWidth: 240, maxWidth: 300),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(children: [
            Icon(Icons.event, color: canceled ? AppColors.textMuted : AppColors.cyan, size: 20),
            const SizedBox(width: 6),
            Text(canceled ? 'Canceled event' : past ? 'Past event' : 'Event',
                style: TextStyle(color: canceled ? AppColors.red : AppColors.textSecondary, fontSize: 12.5, fontWeight: FontWeight.w600)),
            const Spacer(),
            if (e['canEdit'] == true || e['canCancel'] == true)
              PopupMenuButton<String>(
                key: Key('menu-event-${widget.eventId}'),
                padding: EdgeInsets.zero,
                iconSize: 20,
                onSelected: (v) async {
                  if (v == 'edit' && await showEventSheet(context, existing: e)) await _load();
                  if (v == 'cancel') await _cancel();
                },
                itemBuilder: (_) => [
                  if (e['canEdit'] == true && !past) const PopupMenuItem(value: 'edit', child: Text('Change event')),
                  if (e['canCancel'] == true) const PopupMenuItem(value: 'cancel', child: Text('Cancel event')),
                ],
              ),
          ]),
          const SizedBox(height: 4),
          Text('${e['title']}', style: titleStyle),
          const SizedBox(height: 4),
          Text(
            eventRangeLabel(DateTime.parse(e['startsAt'] as String), e['endsAt'] != null ? DateTime.parse(e['endsAt'] as String) : null),
            style: TextStyle(color: AppColors.textSecondary, fontSize: 14),
          ),
          if ((e['location'] as String?)?.isNotEmpty == true) ...[
            const SizedBox(height: 2),
            Row(children: [
              Icon(Icons.place_outlined, size: 15, color: AppColors.textMuted),
              const SizedBox(width: 4),
              Flexible(child: Text('${e['location']}', style: TextStyle(color: AppColors.textSecondary, fontSize: 14))),
            ]),
          ],
          if ((e['description'] as String?)?.isNotEmpty == true) ...[
            const SizedBox(height: 6),
            Text('${e['description']}', style: TextStyle(color: AppColors.textPrimary, fontSize: 14.5, height: 1.35)),
          ],
          if (call != null && !canceled && !past) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: Key('button-event-call-${widget.eventId}'),
              onPressed: () => joinCallLink(context, call['token'] as String, name: e['title'] as String?),
              icon: Icon(call['callType'] == 'video' ? Icons.videocam : Icons.call, size: 18),
              label: const Text('Join call'),
            ),
          ],
          const SizedBox(height: 8),
          InkWell(
            key: Key('event-people-${widget.eventId}'),
            onTap: _showPeople,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Text(
                '${counts['going'] ?? 0} going${(counts['maybe'] ?? 0) > 0 ? ' · ${counts['maybe']} maybe' : ''}',
                style: TextStyle(color: AppColors.cyan, fontSize: 13.5, fontWeight: FontWeight.w600),
              ),
            ),
          ),
          if (!canceled && !past) ...[
            const SizedBox(height: 6),
            Row(children: [
              _choice('going', 'Going', Icons.check),
              _choice('maybe', 'Maybe', Icons.help_outline),
              _choice('not_going', "Can't go", Icons.close),
            ]),
          ],
        ],
      ),
    );
  }
}
