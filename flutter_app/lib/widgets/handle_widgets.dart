import 'dart:async';

import 'package:flutter/material.dart';

import '../services/api_service.dart';
import '../theme/app_theme.dart';

/// "Username" row in Edit profile: shows your @username; tap to set, change or remove it.
class UsernameField extends StatefulWidget {
  const UsernameField({super.key});

  @override
  State<UsernameField> createState() => _UsernameFieldState();
}

class _UsernameFieldState extends State<UsernameField> {
  String? _handle;
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    ApiService.get('/api/me/handle').then((r) {
      if (mounted) setState(() { _handle = r['handle'] as String?; _loaded = true; });
    }).catchError((_) { if (mounted) setState(() => _loaded = true); });
  }

  Future<void> _edit() async {
    final result = await showDialog<_HandleResult>(context: context, builder: (_) => _HandleDialog(current: _handle));
    if (result != null && mounted) setState(() => _handle = result.handle);
  }

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      borderRadius: BorderRadius.circular(14),
      child: ListTile(
        key: const Key('tile-username'),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        leading: Icon(Icons.alternate_email, color: AppColors.cyan),
        title: Text(_handle == null ? 'Username' : '@$_handle', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
        subtitle: Text(
          !_loaded ? 'Loading…' : _handle == null ? 'Let people find you without your number' : 'People can find you by this name',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
        ),
        trailing: Icon(Icons.chevron_right, color: AppColors.textMuted),
        onTap: _loaded ? _edit : null,
      ),
    );
  }
}

class _HandleResult {
  final String? handle;
  const _HandleResult(this.handle);
}

class _HandleDialog extends StatefulWidget {
  const _HandleDialog({this.current});
  final String? current;

  @override
  State<_HandleDialog> createState() => _HandleDialogState();
}

class _HandleDialogState extends State<_HandleDialog> {
  late final TextEditingController _c = TextEditingController(text: widget.current ?? '');
  Timer? _debounce;
  String? _status;
  bool _ok = false;
  bool _saving = false;

  @override
  void dispose() {
    _debounce?.cancel();
    _c.dispose();
    super.dispose();
  }

  void _changed(String v) {
    _debounce?.cancel();
    setState(() { _ok = false; _status = null; });
    final h = v.trim().replaceFirst(RegExp(r'^@+'), '').toLowerCase();
    if (h.isEmpty || h == widget.current) return;
    _debounce = Timer(const Duration(milliseconds: 400), () async {
      try {
        final r = await ApiService.get('/api/handles/check?h=${Uri.encodeQueryComponent(h)}');
        if (!mounted || _c.text.trim().replaceFirst(RegExp(r'^@+'), '').toLowerCase() != h) return;
        setState(() { _ok = r['available'] == true; _status = _ok ? '@$h is available' : (r['reason'] as String? ?? 'Not available'); });
      } catch (_) {}
    });
  }

  Future<void> _save({bool remove = false}) async {
    setState(() => _saving = true);
    try {
      final r = await ApiService.put('/api/me/handle', {'handle': remove ? null : _c.text.trim()});
      if (mounted) Navigator.pop(context, _HandleResult(r['handle'] as String?));
    } on ApiException catch (e) {
      if (mounted) setState(() { _saving = false; _ok = false; _status = e.message; });
    } catch (_) {
      if (mounted) setState(() { _saving = false; _status = "Couldn't save. Try again."; });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Username'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        TextField(
          key: const Key('input-username'),
          controller: _c,
          autofocus: true,
          onChanged: _changed,
          decoration: const InputDecoration(prefixText: '@', hintText: 'kiran.k'),
        ),
        const SizedBox(height: 8),
        if (_status != null)
          Text(_status!, key: const Key('username-status'), style: TextStyle(color: _ok ? AppColors.green : AppColors.red, fontSize: 13)),
        const SizedBox(height: 6),
        Text('3–30 letters, numbers, dots or underscores. Anyone with your username can message you; your number stays hidden until you share it.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
      ]),
      actions: [
        if (widget.current != null)
          TextButton(onPressed: _saving ? null : () => _save(remove: true), style: TextButton.styleFrom(foregroundColor: AppColors.red), child: const Text('Remove')),
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(key: const Key('button-save-username'), onPressed: _saving || !_ok ? null : _save, child: const Text('Save')),
      ],
    );
  }
}

/// Contacts search starting with "@": find that exact person and message them.
class FindByHandleTile extends StatefulWidget {
  const FindByHandleTile({super.key, required this.query, required this.onMessage});
  final String query;
  final void Function(int userId) onMessage;

  @override
  State<FindByHandleTile> createState() => _FindByHandleTileState();
}

class _FindByHandleTileState extends State<FindByHandleTile> {
  Map<String, dynamic>? _user;
  String? _error;
  bool _busy = false;
  String _searched = '';

  String get _h => widget.query.trim().replaceFirst(RegExp(r'^@+'), '').toLowerCase();

  Future<void> _find() async {
    setState(() { _busy = true; _error = null; _user = null; _searched = _h; });
    try {
      final r = await ApiService.get('/api/handles/${Uri.encodeComponent(_h)}');
      if (mounted) setState(() => _user = Map<String, dynamic>.from(r['user'] as Map));
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = "Couldn't search. Check your internet.");
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final u = _searched == _h ? _user : null;
    if (u != null) {
      return ListTile(
        key: const Key('handle-result'),
        leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Text((u['name'] as String? ?? '?').characters.first.toUpperCase())),
        title: Text(u['name'] as String? ?? 'NeuraTalk user', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
        subtitle: Text('@${u['handle']}', style: TextStyle(color: AppColors.textSecondary)),
        trailing: FilledButton(key: const Key('button-message-handle'), onPressed: () => widget.onMessage(u['id'] as int), child: const Text('Message')),
      );
    }
    return ListTile(
      key: const Key('find-handle'),
      leading: _busy ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2)) : Icon(Icons.alternate_email, color: AppColors.cyan),
      title: Text('Find @$_h', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: Text(_searched == _h && _error != null ? _error! : 'Search everyone on NeuraTalk by exact username',
          style: TextStyle(color: _searched == _h && _error != null ? AppColors.red : AppColors.textSecondary, fontSize: 13)),
      onTap: _h.length < 3 || _busy ? null : _find,
    );
  }
}
