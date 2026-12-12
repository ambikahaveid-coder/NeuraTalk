import 'package:flutter/material.dart';
import 'package:passkeys/authenticator.dart';
import 'package:passkeys/types.dart';
import '../theme/app_theme.dart';
import 'api_service.dart';

/// Passkeys (server/modules/auth/passkeys.ts): sign in with fingerprint, face
/// or screen lock instead of an SMS code. Android uses Credential Manager; the
/// passkey is saved in the phone's Google Password Manager.
class PasskeyService {
  PasskeyService._();
  static final instance = PasskeyService._();
  final _auth = PasskeyAuthenticator();

  Future<bool> available() async {
    try {
      return await _auth.canAuthenticate();
    } catch (_) {
      return false;
    }
  }

  /// Signs in. Returns the server's answer: {token, user} or {twoStepRequired, ticket}.
  Future<Map<String, dynamic>> signIn() async {
    final opt = await ApiService.post('/api/auth/passkey/options', {});
    final options = Map<String, dynamic>.from(opt['options'] as Map);
    final AuthenticateResponseType response;
    try {
      response = await _auth.authenticate(AuthenticateRequestType.fromJson(options, preferImmediatelyAvailableCredentials: false));
    } on PasskeyAuthCancelledException {
      throw ApiException('Passkey sign-in was cancelled.', 400);
    } on DomainNotAssociatedException {
      throw ApiException('Passkeys are not switched on for this app yet. Sign in with your number.', 503);
    } on NoCredentialsAvailableException {
      throw ApiException('No NeuraTalk passkey on this phone yet. Sign in with your number, then add one in Settings → Passkeys.', 404);
    } catch (e) {
      throw ApiException('Passkey sign-in did not work on this phone. Sign in with your number.', 400);
    }
    return await ApiService.post('/api/auth/passkey/verify', {'flowId': opt['flowId'], 'response': response.toJson()});
  }

  /// Makes a passkey for the signed-in account on this phone.
  Future<Map<String, dynamic>> add() async {
    final opt = await ApiService.post('/api/passkeys/register/options', {});
    final options = Map<String, dynamic>.from(opt['options'] as Map);
    final RegisterResponseType response;
    try {
      response = await _auth.register(RegisterRequestType.fromJson(options));
    } on PasskeyAuthCancelledException {
      throw ApiException('Passkey was not made.', 400);
    } on ExcludeCredentialsCanNotBeRegisteredException {
      throw ApiException('This phone already has a NeuraTalk passkey for your account.', 409);
    } catch (e) {
      throw ApiException('This phone could not make a passkey. Make sure a screen lock is set and you are signed in to Google.', 400);
    }
    return await ApiService.post('/api/passkeys/register/verify', {'flowId': opt['flowId'], 'response': response.toJson()});
  }
}

/// Settings → Passkeys: add one on this phone, see and remove them.
class PasskeysScreen extends StatefulWidget {
  const PasskeysScreen({super.key});

  @override
  State<PasskeysScreen> createState() => _PasskeysScreenState();
}

class _PasskeysScreenState extends State<PasskeysScreen> {
  List<Map<String, dynamic>> _keys = [];
  bool _loading = true;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get('/api/passkeys') as Map;
      if (!mounted) return;
      setState(() {
        _keys = (res['passkeys'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() { _loading = false; _error = e is ApiException ? e.message : 'Could not load your passkeys.'; });
    }
  }

  void _toast(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _add() async {
    setState(() => _busy = true);
    try {
      await PasskeyService.instance.add();
      _toast('Passkey added. Next time, sign in with it instead of a code.');
      await _load();
    } catch (e) {
      _toast(e is ApiException ? e.message : 'Passkey was not made.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _remove(Map<String, dynamic> k) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove passkey?'),
        content: Text('"${k['name']}" will stop working. You can still sign in with your phone number.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(key: const Key('button-confirm-remove-passkey'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Remove')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ApiService.delete('/api/passkeys/${k['id']}');
      await _load();
    } catch (e) {
      _toast(e is ApiException ? e.message : 'Could not remove it.');
    }
  }

  String _day(String? iso) {
    final d = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
    if (d == null) return 'never';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${d.day} ${months[d.month - 1]} ${d.year}';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Passkeys')),
      body: RefreshIndicator(
        onRefresh: _load,
        color: AppColors.cyan,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 32),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
              child: Row(children: [
                CircleAvatar(radius: 26, backgroundColor: AppColors.cyan.withValues(alpha: 0.12), child: Icon(Icons.fingerprint, color: AppColors.cyan, size: 30)),
                const SizedBox(width: 14),
                Expanded(
                  child: Text(
                    'Sign in with your fingerprint, face or screen lock instead of waiting for an SMS code. '
                    'The passkey stays on your phone; NeuraTalk never sees your fingerprint.',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 14, height: 1.4),
                  ),
                ),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: FilledButton.icon(
                key: const Key('button-add-passkey'),
                style: FilledButton.styleFrom(backgroundColor: AppColors.cyan, foregroundColor: AppColors.onAccent, minimumSize: const Size.fromHeight(48)),
                onPressed: _busy ? null : _add,
                icon: const Icon(Icons.add),
                label: Text(_busy ? 'Making passkey…' : 'Add a passkey'),
              ),
            ),
            if (_loading)
              Padding(padding: const EdgeInsets.only(top: 40), child: Center(child: CircularProgressIndicator(color: AppColors.cyan)))
            else if (_error != null)
              Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)))
            else if (_keys.isEmpty)
              Padding(
                padding: const EdgeInsets.all(24),
                child: Text('No passkeys yet.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
              )
            else
              for (final k in _keys)
                ListTile(
                  key: Key('passkey-${k['id']}'),
                  leading: Icon(Icons.key, color: AppColors.textSecondary),
                  title: Text('${k['name']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                  subtitle: Text(
                    'Added ${_day(k['createdAt'] as String?)} · last used ${_day(k['lastUsedAt'] as String?)}${k['syncs'] == true ? ' · synced' : ''}',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                  ),
                  trailing: IconButton(
                    key: Key('button-remove-passkey-${k['id']}'),
                    tooltip: 'Remove',
                    icon: const Icon(Icons.delete_outline, color: AppColors.red),
                    onPressed: () => _remove(k),
                  ),
                ),
          ],
        ),
      ),
    );
  }
}
