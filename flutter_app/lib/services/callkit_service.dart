import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_callkit_incoming/entities/entities.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';
import '../main.dart' show navigatorKey;
import '../screens/call_screen.dart';
import 'api_service.dart';
import 'call_service.dart';

/// Native OS-level incoming-call UI (a full-screen ringing activity + system
/// ringtone on Android, CallKit on iOS) so a call rings and shows a
/// lock-screen Accept/Decline UI even when the app is backgrounded or fully
/// killed. The in-app poll loop in [CallService] only ever worked while the
/// Flutter engine was alive (see its doc comment) -- this fills that gap.
/// Triggered by the FCM data push server/firebase-admin.ts's sendVoIPPush
/// sends on call creation (wired in push_service.dart and the background
/// handler registered in main.dart).
class CallKitService {
  static bool _listening = false;
  /// Accept tapped while the app was closed: the app is still starting (no
  /// call service, navigator or session yet). Joined by [resumePendingAccept]
  /// once the app is ready -- it used to be silently dropped, so calls only
  /// worked while the app was open.
  static String? _pendingAcceptedCallId;
  static bool _resuming = false;

  /// Call once the app is signed in and on screen (startup and every resume).
  static Future<void> resumePendingAccept() async {
    if (_resuming) return;
    _resuming = true;
    try {
      var callId = _pendingAcceptedCallId;
      if (callId == null) {
        // Cold start: the accept event may have fired before our listener;
        // the plugin still knows which ringing call was accepted.
        try {
          final active = await FlutterCallkitIncoming.activeCalls();
          if (active is List) {
            for (final call in active) {
              if (call is Map && call['isAccepted'] == true && call['id'] is String) {
                callId = call['id'] as String;
                break;
              }
            }
          }
        } catch (_) {}
      }
      if (callId == null) return;
      _pendingAcceptedCallId = null;
      await _joinAccepted(callId);
    } finally {
      _resuming = false;
    }
  }

  static Future<void> _joinAccepted(String callId) async {
    final callService = CallService.instance;
    final navigator = navigatorKey.currentState;
    if (callService == null || navigator == null || !ApiService.isLoggedIn) {
      _pendingAcceptedCallId = callId;
      return;
    }
    callService.markHandledExternally(callId);
    try {
      final session = await callService.fetchAndAnswerIncoming(callId);
      if (session != null) {
        navigator.push(MaterialPageRoute(builder: (_) => CallScreen(session: session, callService: callService)));
      } else {
        await FlutterCallkitIncoming.endCall(callId);
        _tellCallEnded();
      }
    } catch (_) {
      // The caller hung up or it was answered elsewhere (the server refuses
      // to connect an ended call: 409 CALL_ENDED). Never join; say so.
      await FlutterCallkitIncoming.endCall(callId);
      _tellCallEnded();
    }
  }

  static void _tellCallEnded() {
    final ctx = navigatorKey.currentContext;
    if (ctx == null || !ctx.mounted) return;
    ScaffoldMessenger.maybeOf(ctx)?.showSnackBar(
      const SnackBar(content: Text('This call has ended.')),
    );
  }

  static Future<void> showIncomingCall({
    required String callId,
    required String callerName,
    required String callType,
  }) async {
    final params = CallKitParams(
      id: callId,
      nameCaller: callerName,
      appName: 'NeuraTalk',
      handle: callerName,
      type: callType == 'video' ? 1 : 0,
      duration: 45000,
      textAccept: 'Accept',
      textDecline: 'Decline',
      missedCallNotification: const NotificationParams(
        showNotification: true,
        isShowCallback: false,
        subtitle: 'Missed call',
      ),
      android: const AndroidParams(
        isCustomNotification: true,
        isShowLogo: false,
        ringtonePath: 'system_ringtone_default',
        backgroundColor: '#0A0E1A',
        actionColor: '#22C55E',
        incomingCallNotificationChannelName: 'Incoming Calls',
        isShowFullLockedScreen: true,
      ),
      ios: const IOSParams(
        iconName: 'CallKitLogo',
        handleType: 'generic',
        supportsVideo: true,
        ringtonePath: 'system_ringtone_default',
      ),
    );
    await FlutterCallkitIncoming.showCallkitIncoming(params);
    unawaited(CallService.ackRinging(callId));
  }

  static Future<void> endCall(String callId) async {
    await FlutterCallkitIncoming.endCall(callId);
  }

  /// Android 13+ requires runtime notification permission for the incoming
  /// call channel; Android 14+ additionally gates full-screen-intent (the
  /// lock-screen ringing UI) behind its own permission. Both are no-ops on
  /// iOS/older Android. Best-effort -- if denied, calls fall back to a plain
  /// heads-up notification instead of the full ringing screen.
  static Future<void> requestPermissions() async {
    try {
      await FlutterCallkitIncoming.requestNotificationPermission({
        'title': 'Incoming call permission',
        'rationaleMessagePermission': 'NeuraTalk needs notification access to show incoming calls.',
      });
      final canFullScreen = await FlutterCallkitIncoming.canUseFullScreenIntent();
      if (canFullScreen == false) {
        await FlutterCallkitIncoming.requestFullIntentPermission();
      }
    } catch (_) {
      // Best-effort permission priming -- not fatal if the platform/version
      // doesn't support one of these calls.
    }
  }

  /// Wires Accept/Decline actions from the native UI back into the real
  /// backend endpoints. Must be started once, early in main() (before
  /// runApp), so it also catches the event that resumes/cold-starts the app
  /// when the user taps Accept on the lock screen.
  static void startListening() {
    if (_listening) return;
    _listening = true;
    FlutterCallkitIncoming.onEvent.listen((event) async {
      if (event == null) return;
      final data = Map<String, dynamic>.from(event.body as Map? ?? {});
      final callId = data['id'] as String?;
      if (callId == null) return;
      final callService = CallService.instance;

      switch (event.event) {
        case Event.actionCallAccept:
          await _joinAccepted(callId);
          break;
        case Event.actionCallDecline:
          // A deliberate user action (swipe/tap Decline) -- genuinely reject
          // the call server-side.
          callService?.markHandledExternally(callId);
          if (callService != null) {
            unawaited(callService.rejectCall(callId));
            callService.clearIncomingCall();
          }
          break;
        case Event.actionCallTimeout:
          // Real bug, root-caused from a physical-device failure: this fires
          // when CallKit's own LOCAL ring timer (45s, set in
          // showIncomingCall above) expires -- it is not authoritative that
          // the call is actually over, only that this device stopped
          // ringing locally. That local timer runs the same ~45s duration
          // as the backend's own incoming-call TTL, so a genuine
          // last-moment Accept tap can race against it and lose: this
          // handler used to call rejectCall() here too, marking the call
          // MISSED server-side a few hundred ms before the real Accept
          // request landed, which then failed with
          // INVALID_CALL_STATE_TRANSITION:missed->answered on a call the
          // user was actively answering. "No longer ringing on this
          // device" must not equal "this call is over" -- that
          // determination belongs to the caller's own giving-up action
          // (call_screen.dart's _endWaitingWithMessage, which calls the
          // real /end endpoint) or an explicit Decline. Just stop showing
          // the local incoming-call state; don't touch server call state.
          callService?.clearIncomingCall();
          break;
        default:
          break;
      }
    });
  }
}
