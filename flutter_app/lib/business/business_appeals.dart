import 'package:flutter/material.dart';

import '../services/api_service.dart';
import '../theme/app_theme.dart';

/// "Request review" (like WhatsApp's Request review) for a rejected template or a
/// NeuraTalk notice (warning, pause, lock, disable). Same server as the web
/// dashboard: GET/POST/DELETE {base}/appeals. Each decision can be reviewed once.
class Appeals {
  Appeals(this.raw);
  final Map<String, dynamic> raw;

  static Future<Appeals?> load(String base) async {
    try {
      final res = await ApiService.get('$base/appeals');
      return Appeals(Map<String, dynamic>.from(res));
    } catch (_) {
      return null;
    }
  }

  Map<String, dynamic>? appealFor(String kind, int targetId) {
    for (final a in (raw['appeals'] as List? ?? const []).whereType<Map>()) {
      if (a['kind'] == kind && (a['targetId'] as num?)?.toInt() == targetId) return Map<String, dynamic>.from(a);
    }
    return null;
  }

  bool canAppeal(String kind, int targetId) {
    final list = ((raw['appealable'] as Map?)?[kind == 'policy' ? 'policy' : 'templates'] as List?) ?? const [];
    return list.any((x) => (x as num?)?.toInt() == targetId);
  }
}

class AppealControl extends StatelessWidget {
  const AppealControl({super.key, required this.base, required this.appeals, required this.kind, required this.targetId, required this.what, required this.onChanged});
  final String base;
  final Appeals? appeals;
  final String kind;
  final int targetId;
  final String what;
  final VoidCallback onChanged;

  static const _status = {
    'pending': ('Review requested · waiting for NeuraTalk', Icons.schedule),
    'approved': ('Review approved', Icons.check_circle_outline),
    'rejected': ('Reviewed · decision stays', Icons.cancel_outlined),
    'withdrawn': ('Review request withdrawn', Icons.cancel_outlined),
  };

  Future<void> _ask(BuildContext context) async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => _AppealSheet(base: base, kind: kind, targetId: targetId, what: what),
    );
    if (sent == true) {
      onChanged();
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Review requested. NeuraTalk will tell you the decision.')));
      }
    }
  }

  Future<void> _withdraw(BuildContext context, int id) async {
    try {
      await ApiService.delete('$base/appeals/$id');
      onChanged();
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Try again.')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final a = appeals?.appealFor(kind, targetId);
    if (a != null) {
      final status = a['status']?.toString() ?? 'pending';
      final (text, icon) = _status[status] ?? _status['pending']!;
      final color = status == 'approved' ? AppColors.green : status == 'rejected' ? AppColors.red : status == 'pending' ? AppColors.orange : AppColors.textMuted;
      return Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 4, children: [
          Icon(icon, size: 15, color: color),
          Text(text, style: TextStyle(color: color, fontSize: 12.5, fontWeight: FontWeight.w600)),
          if (a['decisionNote'] != null) Text('— “${a['decisionNote']}”', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
          if (status == 'pending')
            TextButton(
              style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 6), minimumSize: const Size(0, 28), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
              onPressed: () => _withdraw(context, (a['id'] as num).toInt()),
              child: const Text('Withdraw', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
            ),
        ]),
      );
    }
    if (appeals == null || !appeals!.canAppeal(kind, targetId)) return const SizedBox.shrink();
    return Align(
      alignment: Alignment.centerLeft,
      child: OutlinedButton.icon(
        style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact),
        onPressed: () => _ask(context),
        icon: const Icon(Icons.gavel_outlined, size: 16),
        label: const Text('Request review'),
      ),
    );
  }
}

class _AppealSheet extends StatefulWidget {
  const _AppealSheet({required this.base, required this.kind, required this.targetId, required this.what});
  final String base;
  final String kind;
  final int targetId;
  final String what;
  @override
  State<_AppealSheet> createState() => _AppealSheetState();
}

class _AppealSheetState extends State<_AppealSheet> {
  final _text = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() { _busy = true; _error = null; });
    try {
      await ApiService.post('${widget.base}/appeals', {'kind': widget.kind, 'targetId': widget.targetId, 'message': _text.text.trim()});
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() { _busy = false; _error = e is ApiException ? e.message : 'Could not send. Try again.'; });
    }
  }

  @override
  Widget build(BuildContext context) {
    final n = _text.text.trim().length;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(context).viewInsets.bottom + 20),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Request a review', style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w800)),
        const SizedBox(height: 6),
        Text('${widget.what}. Tell NeuraTalk why the decision is wrong, or what you changed. A person reviews it and you get a notification. Each decision can be reviewed once.',
            style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 12),
        TextField(
          controller: _text,
          autofocus: true,
          minLines: 4,
          maxLines: 8,
          maxLength: 2000,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(
            labelText: 'Why should NeuraTalk look again?',
            hintText: widget.kind == 'template' ? 'This is an order update customers asked for, not an offer.' : 'These customers opted in at our shop; we stopped the offer that caused reports.',
            helperText: 'At least 20 characters',
          ),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(_error!, style: TextStyle(color: AppColors.red))),
        const SizedBox(height: 12),
        FilledButton(onPressed: _busy || n < 20 ? null : _send, child: Text(_busy ? 'Sending…' : 'Send for review')),
      ]),
    );
  }
}
