import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';

import 'api_service.dart';
import '../theme/app_theme.dart';

/// SIM binding (DoT directions to messaging / calling apps): the app reports
/// whether the SIM of the NeuraTalk number is still in this phone, at start,
/// when it comes back to the front, and at least every 24 hours. The server
/// decides what happens (nothing / a banner / sending and calls paused).
class SimBinding extends ChangeNotifier {
  SimBinding._();
  static final SimBinding instance = SimBinding._();

  static const _channel = MethodChannel('neuratalk/sim');

  String status = 'ok';
  String action = 'none';
  String message = '';
  bool grandfathered = false;
  bool permission = true;
  DateTime? _lastCheck;
  int _checkHours = 24;
  Timer? _timer;
  bool _checking = false;

  bool get needsAttention => action != 'none';
  bool get blocked => action == 'block';

  /// Called once after sign-in; re-checks on a timer and on resume (see [onResume]).
  void start() {
    unawaited(check());
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(hours: 1), (_) {
      if (_lastCheck == null || DateTime.now().difference(_lastCheck!) > Duration(hours: _checkHours ~/ 2)) unawaited(check());
    });
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }

  void onResume() {
    if (_lastCheck == null || DateTime.now().difference(_lastCheck!) > const Duration(hours: 6)) unawaited(check());
  }

  Future<void> check() async {
    if (_checking) return;
    _checking = true;
    try {
      Map<String, dynamic> report;
      if (!kIsWeb && Platform.isAndroid) {
        final info = Map<String, dynamic>.from(await _channel.invokeMethod('info') as Map);
        report = {
          'platform': 'android',
          'simReady': info['simReady'] == true,
          'operators': List<String>.from(info['operators'] as List? ?? const []),
          'numbers': List<String>.from(info['numbers'] as List? ?? const []),
          'permission': info['permission'] == true,
        };
        permission = info['permission'] == true;
      } else {
        report = {'platform': kIsWeb ? 'web' : (Platform.isIOS ? 'ios' : 'other'), 'simReady': false, 'operators': <String>[], 'numbers': <String>[], 'permission': false};
      }
      final res = await ApiService.post('/api/me/sim-check', report);
      status = '${res['status'] ?? 'ok'}';
      action = '${res['action'] ?? 'none'}';
      message = '${res['message'] ?? ''}';
      grandfathered = res['grandfathered'] == true;
      _checkHours = (res['checkAgainInHours'] as num?)?.toInt() ?? 24;
      _lastCheck = DateTime.now();
      notifyListeners();
    } catch (_) {
      // Offline or an old server: try again later, never lock the person out from here.
    } finally {
      _checking = false;
    }
  }

  /// Ask for "Phone" access (to read which SIM is in), then check again.
  Future<void> allowPhoneAccess() async {
    final r = await Permission.phone.request();
    if (r.isPermanentlyDenied) await openAppSettings();
    await check();
  }
}

/// Shown at the top of the app when the SIM check needs the person's attention.
class SimBindingBanner extends StatelessWidget {
  const SimBindingBanner({super.key, required this.onSignInAgain});
  final VoidCallback onSignInAgain;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: SimBinding.instance,
      builder: (context, _) {
        final s = SimBinding.instance;
        if (!s.needsAttention) return const SizedBox.shrink();
        // NeuraTalk's own red / amber tints (not Material's default containers).
        final bg = (s.blocked ? AppColors.red : AppColors.orange).withValues(alpha: AppColors.isDark ? 0.18 : 0.10);
        final fg = s.blocked ? AppColors.red : AppColors.ink;
        return Material(
          key: const Key('sim-banner'),
          color: bg,
          child: SafeArea(
            bottom: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 8, 6),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(s.blocked ? Icons.sim_card_alert : Icons.sim_card_outlined, color: fg),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      s.blocked ? '${s.message} Until then you can read chats but not send messages or call.' : s.message,
                      style: TextStyle(color: fg, fontWeight: FontWeight.w600),
                    ),
                  ),
                ]),
                TextButtonTheme(
                  data: TextButtonThemeData(style: TextButton.styleFrom(foregroundColor: fg, textStyle: const TextStyle(fontFamily: 'Inter', fontWeight: FontWeight.w600))),
                  child: Wrap(spacing: 4, children: [
                  if (!s.permission) TextButton(onPressed: s.allowPhoneAccess, child: const Text('Allow phone access')),
                  TextButton(onPressed: s.check, child: const Text('Check again')),
                  if (s.status == 'number_mismatch' || s.status == 'sim_changed') TextButton(onPressed: onSignInAgain, child: const Text('Sign in again')),
                  ]),
                ),
              ]),
            ),
          ),
        );
      },
    );
  }
}
