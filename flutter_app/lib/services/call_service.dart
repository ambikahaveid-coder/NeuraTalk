import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'api_service.dart';
import '../models/call_session.dart';

/// Owns outbound/inbound call HTTP calls and the incoming-call poll loop.
///
/// Incoming calls are surfaced two ways: a native CallKit push (see
/// callkit_service.dart, works even backgrounded/killed) and this class's
/// own `GET /api/calls/incoming` poll every 4s as a foreground fallback.
class CallService extends ChangeNotifier {
  /// Set by the constructor so top-level handlers that live outside the
  /// widget tree (the CallKit accept/decline event listener in
  /// callkit_service.dart) can reach the single app-wide instance without
  /// a BuildContext.
  static CallService? instance;

  Timer? _pollTimer;
  CallSession? _incomingCall;
  bool _polling = false;
  bool _hasConnectivity = true;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;

  // Calls already actioned via the native CallKit UI -- skips them in the
  // poll loop so it doesn't also pop up the in-app IncomingCallScreen for a
  // call the user already accepted/declined from the lock screen.
  final Set<String> _handledCallIds = {};

  // True for as long as a CallScreen route is on top -- lets the app tell a
  // genuinely new incoming call apart from "already on a call", so a second
  // caller gets a proper call-waiting prompt instead of a duplicate
  // full-screen IncomingCallScreen stacking on top of the active call.
  bool _inActiveCall = false;
  CallSession? _activeCallSession;

  CallService() {
    instance = this;
  }

  CallSession? get incomingCall => _incomingCall;
  bool get hasConnectivity => _hasConnectivity;
  bool get inActiveCall => _inActiveCall;
  CallSession? get activeCallSession => _activeCallSession;

  void markHandledExternally(String callId) => _handledCallIds.add(callId);

  void setActiveCall(CallSession? session) {
    _activeCallSession = session;
    _inActiveCall = session != null;
  }

  void startPolling() {
    if (_polling) return;
    _polling = true;
    _connectivitySub ??= Connectivity().onConnectivityChanged.listen(_onConnectivityChanged);
    // Calls normally arrive by push (instant, see checkNow); this is only a
    // safety net. Every poll is a server/Redis read, so not every 4 s.
    _pollTimer = Timer.periodic(const Duration(seconds: 10), (_) => _pollOnce());
    unawaited(_pollOnce());
  }

  void stopPolling() {
    _polling = false;
    _pollTimer?.cancel();
    _pollTimer = null;
    _connectivitySub?.cancel();
    _connectivitySub = null;
  }

  void _onConnectivityChanged(List<ConnectivityResult> results) {
    final online = results.any((r) => r != ConnectivityResult.none);
    final wasOffline = !_hasConnectivity;
    _hasConnectivity = online;
    // Poll immediately on regaining connectivity rather than waiting up to
    // 4s — this is the moment a missed-call notification is most likely to
    // finally be reachable (e.g. coming back from a tunnel/elevator).
    if (online && wasOffline && _polling) {
      unawaited(_pollOnce());
    }
  }

  Future<void> _pollOnce() async {
    if (_incomingCall != null) return; // already showing one — don't overwrite
    if (!_hasConnectivity) return; // avoid spamming failed requests while offline
    try {
      final res = await ApiService.get('/api/calls/incoming') as Map<String, dynamic>;
      final incoming = res['incoming'];
      if (incoming is Map<String, dynamic>) {
        final id = incoming['callId'] as String?;
        if (id != null && _handledCallIds.contains(id)) return;
        _incomingCall = CallSession.fromIncomingPayload(incoming);
        notifyListeners();
      }
    } catch (_) {
      // Transient network errors shouldn't tear down the poll loop.
    }
  }

  /// Used by the CallKit accept action, which only has callId/callerName/
  /// callType from the push payload (see server/firebase-admin.ts's
  /// sendVoIPPush) -- resolves the queued call's real LiveKit join info
  /// (the same /api/calls/incoming payload the poll loop consumes) and marks
  /// it answered, mirroring IncomingCallScreen._accept(). Returns null if
  /// the call already expired or was handled elsewhere.
  Future<CallSession?> fetchAndAnswerIncoming(String callId) async {
    CallSession? session = _incomingCall?.callId == callId ? _incomingCall : null;
    if (session == null) {
      // Ask for THIS call. The general incoming list is read-once, and the
      // app's own background check (or another device) may already have
      // taken it -- that is why accepting from the lock screen never
      // connected.
      try {
        final res = await ApiService.get('/api/calls/incoming/$callId') as Map<String, dynamic>;
        final incoming = res['incoming'];
        if (incoming is Map<String, dynamic>) session = CallSession.fromIncomingPayload(incoming);
      } on ApiException catch (e) {
        // The server says this call is over (caller hung up, answered
        // elsewhere): stop here. Reading the general list below would take,
        // and lose, some OTHER call that is ringing.
        if (e.code == 'CALL_NOT_RINGING') return null;
      } catch (_) {
        // Older server: fall through.
      }
    }
    if (session == null) {
      final res = await ApiService.get('/api/calls/incoming') as Map<String, dynamic>;
      final incoming = res['incoming'];
      if (incoming is Map<String, dynamic> && incoming['callId'] == callId) {
        session = CallSession.fromIncomingPayload(incoming);
      }
    }
    if (session == null) return null;
    await answerCall(callId);
    if (_incomingCall?.callId == callId) _incomingCall = null;
    notifyListeners();
    return session;
  }

  /// Forces an immediate poll outside the regular 4s cadence — used on app
  /// resume so a call that arrived while backgrounded surfaces right away.
  void pollNow() {
    if (!_polling) return;
    unawaited(_pollOnce());
  }

  void clearIncomingCall() {
    _incomingCall = null;
    notifyListeners();
  }

  /// Opens the call-language picker; true when the person saved one.
  /// Set by main.dart (the service has no BuildContext of its own).
  static Future<bool> Function()? onCallLanguageRequired;

  /// Sends a call-start request. If the server answers CALL_LANGUAGE_REQUIRED
  /// (the person's only language is chat-only, e.g. Odia), asks them to pick
  /// a call language and tries once more. Cancelled -> the original error.
  static Future<T> withCallLanguage<T>(Future<T> Function() send) async {
    try {
      return await send();
    } on ApiException catch (e) {
      if (e.code != 'CALL_LANGUAGE_REQUIRED') rethrow;
      final ask = onCallLanguageRequired;
      if (ask == null || !await ask()) rethrow;
      return await send();
    }
  }

  Future<CallSession> startCall({
    required String calleeIdentifier,
    required String callType,
    String myLanguage = 'auto',
    String theirLanguage = 'auto',
    bool asBusiness = false,
    // Shown on the call screen; without a name it shows what was dialled.
    String? remoteName,
    String? remoteAvatarUrl,
  }) async {
    final connectivity = await Connectivity().checkConnectivity();
    if (connectivity.every((r) => r == ConnectivityResult.none)) {
      throw const CallServiceException('No network connection. Check your Wi-Fi or mobile data and try again.');
    }
    final res = await withCallLanguage(() => ApiService.post('/api/calls/create', {
      'calleeIdentifier': calleeIdentifier,
      'callType': callType,
      'myLanguage': myLanguage,
      'theirLanguage': theirLanguage,
      if (asBusiness) 'asBusiness': true,
      // This app can ask for a call language (CALL_LANGUAGE_REQUIRED).
      'callLanguageAware': true,
    }));
    return CallSession.fromCreateResponse(res, callType: callType, remoteName: remoteName ?? calleeIdentifier, remoteAvatarUrl: remoteAvatarUrl);
  }

  Future<CallSession> startConferenceCall({
    required List<String> participantIds,
    String? title,
    String hostLanguage = 'auto',
  }) async {
    final res = await withCallLanguage(() => ApiService.post('/api/calls/conference', {
      'hostLanguage': hostLanguage,
      'participantIds': participantIds,
      if (title != null) 'title': title,
      'callLanguageAware': true,
    }));
    return CallSession.fromCreateResponse(res, callType: 'voice', remoteName: title ?? 'Group call', isGroup: true);
  }

  /// Voice or video call to everyone in a group chat (server checks membership).
  Future<CallSession> startGroupCall({required int groupId, required String groupName, bool video = false}) async {
    final res = await withCallLanguage(() => ApiService.post('/api/group-chats/$groupId/call', {
          'callType': video ? 'video' : 'voice',
          'callLanguageAware': true,
        }));
    return CallSession.fromCreateResponse(res, callType: video ? 'video' : 'voice', remoteName: groupName, isGroup: true);
  }

  /// Polls the real call record so the caller can show Calling/Ringing/
  /// Busy/Declined/No-answer instead of joining the LiveKit room blind —
  /// server/modules/calls/lifecycle.ts is the source of truth for these
  /// status strings.
  Future<String> getCallStatus(String callId) async {
    final res = await ApiService.get('/api/calls/$callId') as Map<String, dynamic>;
    return (res['status'] as String?) ?? 'unknown';
  }

  /// Status plus whether the callee's phone is actually ringing (and if the AI assistant took it).
  Future<Map<String, dynamic>> getCallState(String callId) async {
    return Map<String, dynamic>.from(await ApiService.get('/api/calls/$callId') as Map);
  }

  /// Tell the server this phone is ringing, so the caller sees "Ringing…" (works
  /// from the background push handler too, where the app's session isn't loaded yet).
  static Future<void> ackRinging(String callId) async {
    if (callId.isEmpty) return;
    try {
      if (!ApiService.isLoggedIn) await ApiService.init();
      if (!ApiService.isLoggedIn) return;
      await ApiService.post('/api/calls/$callId/ringing', {});
    } catch (_) {
      // Best effort: the call still rings without it.
    }
  }

  Future<void> answerCall(String callId) async {
    await ApiService.post('/api/calls/$callId/connect', {});
  }

  Future<void> rejectCall(String callId) async {
    await ApiService.post('/api/calls/$callId/reject', {});
  }

  // Service-level idempotency guard: CallScreen already guards its own
  // repeated triggers locally, but endCall() is also reachable from
  // main.dart's call-waiting flow -- a separate call site with no shared
  // state. Without this, two independent triggers for the same callId
  // (e.g. a manual End Call tap racing a room-disconnect event) still fire
  // two real /end requests. Keyed by callId, not a single bool, since
  // multiple different calls can legitimately end around the same time.
  final Set<String> _endingCallIds = {};

  Future<void> endCall(String callId, {String? reason}) async {
    if (_endingCallIds.contains(callId)) return;
    _endingCallIds.add(callId);
    try {
      await ApiService.post('/api/calls/$callId/end', reason != null ? {'reason': reason} : {});
    } catch (_) {
      // Best-effort — the LiveKit room disconnect already happened locally.
    } finally {
      // Cleared (not left forever) so a genuinely new call reusing an old
      // callId pattern, or a legitimate retry after a real failure, isn't
      // permanently blocked -- this guards against near-simultaneous
      // duplicate triggers, not all future calls to end this callId ever.
      _endingCallIds.remove(callId);
    }
  }

  Future<void> setHold(String callId, bool onHold) async {
    if (onHold) {
      await ApiService.post('/api/calls/$callId/hold', {});
    } else {
      await ApiService.delete('/api/calls/$callId/hold');
    }
  }

  @override
  void dispose() {
    stopPolling();
    super.dispose();
  }
}

class CallServiceException implements Exception {
  final String message;
  const CallServiceException(this.message);

  @override
  String toString() => message;
}

/// Maps a call-start failure to real user-facing copy. Previously only
/// calls_screen.dart had this mapping -- conversation_screen.dart (the most
/// commonly used call-start path, from inside a chat) and teams_screen.dart
/// showed the raw backend error `message` directly instead, which meant a
/// server-side error code like "CONCURRENT_CALL_RESTRICTED" (see
/// smart-router.ts) was shown to the user verbatim rather than translated
/// into something a real user could understand.
String friendlyCallError(Object e) {
  if (e is CallServiceException) return e.message;
  if (e is! ApiException) return 'Could not start the call. Please try again.';

  switch (e.code) {
    case 'LIVEKIT_UNAVAILABLE':
      return 'Calling is temporarily unavailable. Please try again shortly.';
    case 'PSTN_NOT_CONFIGURED':
      return 'Calling mobile numbers is not available right now.';
    case 'BLOCKED':
      return "This call can't be completed.";
    case 'CALL_LANGUAGE_REQUIRED':
      return e.message.isNotEmpty ? e.message : "Choose the language you'll speak on calls in Settings › Call language.";
    case 'NO_MINUTES':
      return 'You have no AI call minutes left. Calls without translation are free.';
    case 'SUBSCRIPTION_EXPIRED':
      return 'Your plan has ended. Calls without translation are still free.';
    case 'NO_SUBSCRIPTION':
      return 'You need a plan to make calls. Choose one in Settings › Plan.';
    // Business calls (like WhatsApp): the customer must allow calls first.
    case 'NO_CALL_PERMISSION':
    case 'CALL_LIMIT_REACHED':
      return e.message.isNotEmpty ? e.message : "This customer hasn't allowed calls from your business yet.";
  }
  // Any other billing refusal: the server's own sentence explains it.
  if (e.statusCode == 402 && e.message.isNotEmpty) return e.message;

  final reason = e.message.toUpperCase();
  if (reason.contains('BALANCE') || reason.contains('SUBSCRIPTION') || reason.contains('CREDIT_LIMIT') || reason.contains('PAYMENT_REQUIRED')) {
    return 'Insufficient balance or subscription to place this call.';
  }
  if (reason.contains('CONCURRENT_CALL') || reason.contains('RESTRICTED')) {
    return "You're already on a call, or your last call is still wrapping up. Please try again in a moment.";
  }

  return 'Could not start the call. Please try again.';
}
