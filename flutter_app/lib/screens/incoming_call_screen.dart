import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_ringtone_player/flutter_ringtone_player.dart';
import '../theme/app_theme.dart';
import '../models/call_session.dart';
import '../services/call_service.dart';
import '../services/callkit_service.dart';
import '../services/api_service.dart';
import '../services/contact_resolver.dart';
import '../widgets/call_ui.dart';
import 'call_screen.dart';

/// Full-screen accept/reject UI, pushed by the top-level incoming-call
/// listener (see main.dart) when the poll loop detects a call. Auto-dismisses
/// if the offer expires (mirrors the ~45s TTL used by the incoming-call queue
/// on the backend, per server/modules/calls/service.ts).
class IncomingCallScreen extends StatefulWidget {
  final CallSession session;
  final CallService callService;

  const IncomingCallScreen({
    super.key,
    required this.session,
    required this.callService,
  });

  @override
  State<IncomingCallScreen> createState() => _IncomingCallScreenState();
}

class _IncomingCallScreenState extends State<IncomingCallScreen> {
  Timer? _expiryTimer;
  Timer? _vibrateTimer;
  Timer? _statusTimer;
  bool _busy = false;
  bool _assistantTalking = false;

  // Real P0 bug found from physical-device testing: this screen used
  // PopScope(canPop: false) with no onPopInvokedWithResult, and every
  // internal dismissal path (_dismiss/_reject/error-path in _accept) called
  // Navigator.maybePop(). Per Flutter's own Navigator.maybePop() source,
  // when canPop is false and there's no override handler, that pop is
  // permanently swallowed -- the route is NEVER actually removed. Reject,
  // remote cancellation, and expiry-timeout all silently failed to close
  // this screen; only Accept worked, because it uses pushReplacement, which
  // doesn't go through the canPop gate at all. _allowPop flips to true only
  // immediately before a deliberate, code-initiated exit, so the OS back
  // button/gesture is still intercepted at all other times.
  bool _allowPop = false;

  @override
  void initState() {
    super.initState();
    // Ring like a phone call: the phone's own ringtone (respects silent /
    // vibrate mode) plus a vibration pulse, until this screen closes.
    unawaited(FlutterRingtonePlayer().playRingtone(looping: true).catchError((_) {}));
    unawaited(CallService.ackRinging(widget.session.callId));
    unawaited(HapticFeedback.vibrate());
    _vibrateTimer = Timer.periodic(const Duration(milliseconds: 1600), (_) => HapticFeedback.vibrate());
    // Stop ringing as soon as the caller hangs up (it used to keep ringing
    // until the 45 s expiry). In a group call someone else answering is not
    // a reason to stop ringing for you.
    _statusTimer = Timer.periodic(const Duration(seconds: 2), (_) async {
      try {
        final state = await widget.callService.getCallState(widget.session.callId);
        final status = (state['status'] as String?) ?? 'unknown';
        // My AI assistant is talking to the caller: keep ringing so I can take over.
        final assistantTalking = state['answeredBy'] == 'assistant';
        if (assistantTalking != _assistantTalking && mounted) setState(() => _assistantTalking = assistantTalking);
        final over = {'ended', 'cancelled', 'missed', 'failed', 'completed'}.contains(status) ||
            (!widget.session.isGroup && (status == 'active' || status == 'answered') && !assistantTalking && !_busy);
        if (over && mounted && !_busy) _dismiss();
      } catch (_) {
        // Keep ringing on a network blip; the expiry timer still applies.
      }
    });
    final expiresAt = widget.session.expiresAt;
    if (expiresAt != null) {
      final remaining = expiresAt.difference(DateTime.now());
      if (remaining.isNegative) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _dismiss());
      } else {
        _expiryTimer = Timer(remaining, _dismiss);
      }
    }
  }

  /// Single owner of "actually leave this screen". PopScope's canPop is
  /// backed by a ValueNotifier that only picks up a new widget value inside
  /// didUpdateWidget -- i.e. on the *next rebuild*, not synchronously right
  /// after setState(). Popping in the same call stack as the setState()
  /// that flips _allowPop would still read the stale `false` and get
  /// swallowed again, same as the original bug. Waiting a frame first is
  /// what actually makes canPop's new value visible to the pop request.
  void _stopRinging() {
    _vibrateTimer?.cancel();
    _statusTimer?.cancel();
    unawaited(FlutterRingtonePlayer().stop().catchError((_) {}));
  }

  @override
  void dispose() {
    _stopRinging();
    _expiryTimer?.cancel();
    super.dispose();
  }

  void _exitScreen() {
    _stopRinging();
    _expiryTimer?.cancel();
    if (!mounted) return;
    if (ModalRoute.of(context)?.isCurrent != true) return;
    setState(() => _allowPop = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) Navigator.of(context).pop();
    });
  }

  void _dismiss() {
    widget.callService.clearIncomingCall();
    _exitScreen();
  }

  void _goToCallScreen() {
    widget.callService.clearIncomingCall();
    if (!mounted) return;
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(builder: (_) => CallScreen(session: widget.session, callService: widget.callService)),
    );
  }

  Future<void> _accept() async {
    if (_busy) return;
    _stopRinging();
    setState(() => _busy = true);
    widget.callService.markHandledExternally(widget.session.callId);
    unawaited(CallKitService.endCall(widget.session.callId));
    try {
      await widget.callService.answerCall(widget.session.callId);
      _goToCallScreen();
    } catch (e) {
      // The native CallKit UI and this in-app screen can both be reachable
      // for the same call at once -- if CallKit's own accept already
      // answered it (e.g. the app was foregrounded right as the push
      // arrived), this connect call fails even though the call is genuinely
      // already answered. Check real status before declaring failure rather
      // than showing an error for a call that's actually fine.
      try {
        final status = await widget.callService.getCallStatus(widget.session.callId);
        if (status == 'answered' || status == 'active') {
          _goToCallScreen();
          return;
        }
        // The call is genuinely over (caller gave up, or it was declined
        // elsewhere) -- retrying Answer here can only ever fail again with
        // the same INVALID_CALL_STATE_TRANSITION. Dismiss with a real
        // explanation instead of leaving a dead-end error the user can tap
        // Answer on forever.
        const terminal = {'missed', 'cancelled', 'busy', 'failed', 'ended'};
        if (terminal.contains(status)) {
          widget.callService.clearIncomingCall();
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('This call has ended.')),
            );
          }
          _exitScreen();
          return;
        }
      } catch (_) {
        // Fall through to the error below.
      }
      if (mounted) {
        setState(() => _busy = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(friendlyCallError(e))),
        );
      }
    }
  }

  Future<void> _handToAssistant() async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await ApiService.post('/api/calls/${widget.session.callId}/assistant', {});
      widget.callService.markHandledExternally(widget.session.callId);
      unawaited(CallKitService.endCall(widget.session.callId));
      widget.callService.clearIncomingCall();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Your assistant is taking the call. You\'ll get a summary.')));
      _exitScreen();
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      final off = e is ApiException && e.code == 'ASSISTANT_OFF';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(off ? 'Turn on your AI assistant first (Settings → My AI assistant).' : (e is ApiException ? e.message : 'Could not hand over the call.')),
      ));
    }
  }

  Future<void> _reject() async {
    if (_busy) return;
    setState(() => _busy = true);
    widget.callService.markHandledExternally(widget.session.callId);
    unawaited(CallKitService.endCall(widget.session.callId));
    try {
      await widget.callService.rejectCall(widget.session.callId);
    } catch (_) {
      // Best-effort — dismiss locally regardless.
    }
    widget.callService.clearIncomingCall();
    _exitScreen();
  }

  @override
  Widget build(BuildContext context) {
    final session = widget.session;
    final displayName = ContactResolver.instance.displayNameFor(session.remoteName);
    return PopScope(
      canPop: _allowPop,
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: Scaffold(
          backgroundColor: AppColors.navy,
          body: CallBackdrop(
            child: SafeArea(
              child: Column(
                children: [
                  const SizedBox(height: 14),
                  CallKindLabel(video: session.isVideo, group: session.isGroup),
                  Expanded(
                    child: LayoutBuilder(
                      builder: (_, box) => Center(
                        child: FittedBox(
                          fit: BoxFit.scaleDown,
                          child: SizedBox(
                            width: box.maxWidth,
                            child: Column(mainAxisSize: MainAxisSize.min, children: [
                              CallPulse(child: CallAvatar(name: displayName, avatarUrl: session.remoteAvatarUrl)),
                              const SizedBox(height: 18),
                              Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 24),
                                child: Text(displayName, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(color: AppColors.onAccent, fontSize: 30, fontWeight: FontWeight.w800, letterSpacing: -0.3)),
                              ),
                              const SizedBox(height: 8),
                              Text(session.isGroup ? 'is inviting you to a group call' : 'is calling you…',
                                  style: const TextStyle(color: Color(0xB3FFFFFF), fontSize: 16)),
                              const SizedBox(height: 18),
                              if (_assistantTalking)
                                const CallNote(icon: Icons.support_agent, tint: Color(0xFF4ADE80), text: 'Your AI assistant is talking. Accept to take over')
                              // Only when the server really turned it on for this call.
                              else if (session.translationOn == true)
                                const CallNote(icon: Icons.translate, text: 'AI translates if you speak different languages'),
                            ]),
                          ),
                        ),
                      ),
                    ),
                  ),
                  // Busy? The AI assistant answers, says it is your assistant, and takes the message.
                  if (!session.isGroup && !_assistantTalking)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 24),
                      child: OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: AppColors.onAccent,
                          backgroundColor: const Color(0x1FFFFFFF),
                          side: const BorderSide(color: Color(0x33FFFFFF)),
                          shape: const StadiumBorder(),
                          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 13),
                        ),
                        icon: const Icon(Icons.support_agent, size: 20),
                        label: const Text('Let my assistant answer'),
                        onPressed: _busy ? null : _handToAssistant,
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(48, 0, 48, 36),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        CallButton(key: const Key('call-decline'), icon: Icons.call_end, color: AppColors.red, size: 74, label: 'Decline', onTap: _busy ? null : _reject),
                        CallButton(
                          key: const Key('call-accept'),
                          icon: session.isVideo ? Icons.videocam : Icons.call,
                          color: AppColors.green,
                          size: 74,
                          label: 'Accept',
                          busy: _busy,
                          onTap: _busy ? null : _accept,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
