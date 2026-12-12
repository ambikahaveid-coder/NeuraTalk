import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc show Helper;
import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:livekit_client/livekit_client.dart' as lk;
import 'package:livekit_noise_filter/livekit_noise_filter.dart';
import 'package:permission_handler/permission_handler.dart';
import '../theme/app_theme.dart';
import '../models/call_session.dart';
import '../services/call_service.dart';
import '../services/ongoing_call.dart';
import '../services/voice_consent.dart';
import '../services/contact_resolver.dart';
import '../utils/languages.dart';
import '../widgets/nt_ui.dart';

/// Real in-call screen — connects to the LiveKit room for [session] and
/// exposes mute/speaker/hold/video/end controls. There is no CallKit
/// integration; this is a plain in-app screen (see the mobile calling plan
/// for that scope boundary).
class CallScreen extends StatefulWidget {
  final CallSession session;
  final CallService callService;

  const CallScreen({super.key, required this.session, required this.callService});

  @override
  State<CallScreen> createState() => _CallScreenState();
}

class _CallScreenState extends State<CallScreen> {
  late final lk.Room _room;
  lk.EventsListener<lk.RoomEvent>? _listener;

  bool _connecting = true;
  bool _reconnecting = false;
  bool _muted = false;
  final _noiseFilter = LiveKitNoiseFilter();
  bool _speakerOn = true;
  bool _videoOn = false;
  bool _onHold = false;
  String? _error;
  bool _permissionPermanentlyDenied = false;
  DateTime? _connectedAt;
  Timer? _durationTimer;
  Duration _elapsed = Duration.zero;
  lk.VideoTrack? _remoteVideoTrack;
  /// The other person's shared screen, while they share.
  lk.VideoTrack? _remoteScreenTrack;
  bool _sharingScreen = false;

  // Live translated captions from the translator bot's data messages.
  String? _captionOriginal;
  // Languages of the latest caption (from the translator bot), shown as "Telugu ⇄ English".
  String? _captionFromLang;
  String? _captionToLang;
  // A call should feel like a normal phone call: people hear each other's
  // translated voices, no text. The CC button still turns the live transcript
  // on for anyone who wants or needs to read along.
  bool _showCaptions = false;
  // Last few sentences from the other person: what they said + translation.
  // A partial (still-speaking) line is replaced until its final version arrives.
  final List<({String original, String translated, bool partial})> _transcript = [];
  // The language I speak in this call (changed mid-call via participant metadata).
  String? _mySpeakingLang;
  Timer? _captionClearTimer;
  // Speakers whose original voice is muted locally because their translated
  // voice is currently playing for us (mirrors the web client, so a listener
  // doesn't hear the original and the translation on top of each other).
  final Set<String> _suppressedSpeakers = {};
  final Set<String> _readyTranslationSpeakers = {};

  // Outbound-call waiting phase — the caller must not join the LiveKit room
  // (and therefore must not show "Connected") until the callee has actually
  // answered. See server/modules/calls/lifecycle.ts for the status machine.
  bool _waitingForAnswer = false;
  // Outgoing call: the room is joined while it rings (mic muted), so audio
  // starts the moment the other person answers instead of ~2-3 s later.
  bool _preconnected = false;
  bool _preconnectFailed = false;
  String _ringingLabel = 'Calling…';
  Timer? _ringingPollTimer;
  Timer? _ringingTimeoutTimer;
  // Caller-side ringback ("tring-tring") while waiting for the callee. The
  // caller hasn't joined the LiveKit room yet, so it never overlaps call audio.
  final AudioPlayer _ringback = AudioPlayer();

  static const _ringingTimeout = Duration(seconds: 45);

  Future<void> _startRingback() async {
    try {
      await _ringback.setAudioContext(AudioContext(
        android: const AudioContextAndroid(
          usageType: AndroidUsageType.voiceCommunicationSignalling,
          contentType: AndroidContentType.sonification,
          audioFocus: AndroidAudioFocus.gainTransient,
        ),
        iOS: AudioContextIOS(category: AVAudioSessionCategory.playback),
      ));
      await _ringback.setReleaseMode(ReleaseMode.loop);
      await _ringback.play(AssetSource('sounds/ringback.wav'), volume: 0.8);
    } catch (_) {
      // A missing ringback tone must never break the call itself.
    }
  }

  void _stopRingback() {
    unawaited(_ringback.stop().catchError((_) {}));
  }

  // Real P0 bug found from physical-device testing (same class as
  // incoming_call_screen.dart): PopScope(canPop: false) here paired its
  // onPopInvokedWithResult with a plain Navigator.maybePop() call inside
  // _endCall() itself -- since canPop stayed false forever, that pop was
  // permanently swallowed by Flutter's own popDisposition handling, which
  // re-invoked onPopInvokedWithResult, which called _endCall() again,
  // which tried to pop again... a self-triggering loop with no working
  // exit, each cycle firing a real network request. _allowPop flips to
  // true only immediately before this class's own deliberate pop, and
  // _ending makes the network/cleanup side of that a single logical
  // operation no matter how many times something tries to trigger it
  // (button tap, PopScope interception, remote disconnect, ringing
  // timeout/poll result all funnel through the same guarded path).
  bool _allowPop = false;
  bool _ending = false;

  @override
  void initState() {
    super.initState();
    _room = lk.Room();
    _videoOn = widget.session.isVideo;
    widget.callService.setActiveCall(widget.session);
    // One-time question: translate in your own voice? (never for an
    // incoming call, so answering is never delayed by it)
    if (!widget.session.isIncoming) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final notice = widget.session.translationNotice;
        if (notice != null) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(notice), duration: const Duration(seconds: 6)));
        } else {
          unawaited(VoiceConsent.askIfNeeded(context));
        }
      });
    }
    if (widget.session.isIncoming || widget.session.isGroup) {
      _connect();
    } else {
      _waitForAnswer();
    }
  }

  DateTime _waitStartedAt = DateTime.now();

  Future<void> _waitForAnswer() async {
    _waitStartedAt = DateTime.now();
    setState(() {
      _waitingForAnswer = true;
      _connecting = false;
      _ringingLabel = 'Calling…';
    });
    unawaited(_startRingback());
    unawaited(_connect(preconnect: true));

    _ringingTimeoutTimer = Timer(_ringingTimeout, () {
      if (!mounted || !_waitingForAnswer) return;
      _endWaitingWithMessage('No answer.');
    });

    _ringingPollTimer = Timer.periodic(const Duration(milliseconds: 1500), (_) async {
      if (!mounted) return;
      try {
        final state = await widget.callService.getCallState(widget.session.callId);
        final status = (state['status'] as String?) ?? 'unknown';
        if (!mounted || !_waitingForAnswer) return;
        switch (status) {
          case 'ringing':
            // Like WhatsApp: "Calling…" until their phone really rings.
            final waited = DateTime.now().difference(_waitStartedAt);
            final label = state['calleeRinging'] == true
                ? 'Ringing…'
                : waited > const Duration(seconds: 12)
                    ? "Calling… their phone isn't reachable yet"
                    : 'Calling…';
            if (label != _ringingLabel) setState(() => _ringingLabel = label);
            break;
          case 'answered':
          case 'active':
            _onAnswered();
            break;
          case 'busy':
            _endWaitingWithMessage('Line busy.');
            break;
          case 'missed':
            _endWaitingWithMessage('No answer.');
            break;
          case 'cancelled':
            _endWaitingWithMessage('Call declined.');
            break;
          case 'failed':
            _endWaitingWithMessage('Call could not be connected.');
            break;
        }
      } catch (_) {
        // Transient — keep polling until the timeout fires.
      }
    });
  }

  /// Single owner of the network/cleanup side of ending this call --
  /// idempotent regardless of how many call sites try to trigger it.
  Future<void> _performEndCallNetwork({String? reason}) async {
    if (_ending) return;
    _ending = true;
    _ringingPollTimer?.cancel();
    _ringingTimeoutTimer?.cancel();
    _stopRingback();
    _durationTimer?.cancel();
    unawaited(OngoingCall.stop());
    try {
      await _room.disconnect().timeout(const Duration(seconds: 3), onTimeout: () {});
    } catch (_) {
      // Best-effort -- leaving the call locally must never get stuck here.
    }
    try {
      await widget.callService.endCall(widget.session.callId, reason: reason).timeout(const Duration(seconds: 3), onTimeout: () {});
    } catch (_) {
      // endCall() already swallows its own errors, but guard regardless.
    }
  }

  /// Single owner of "actually leave this screen". PopScope's canPop is
  /// backed by a ValueNotifier that only picks up a new widget value inside
  /// didUpdateWidget -- i.e. on the *next rebuild*, not synchronously right
  /// after setState(). Popping in the same call stack as the setState()
  /// that flips _allowPop would still read the stale `false` and get
  /// swallowed again, same as the original bug. Waiting a frame first is
  /// what actually makes canPop's new value visible to the pop request.
  void _exitScreen() {
    if (!mounted) return;
    if (ModalRoute.of(context)?.isCurrent != true) return;
    setState(() => _allowPop = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) Navigator.of(context).pop();
    });
  }

  /// The other person picked up (seen as them joining the room, or by the
  /// status poll as a fallback). Idempotent.
  void _onAnswered() {
    if (!mounted || !_waitingForAnswer) return;
    _ringingPollTimer?.cancel();
    _ringingTimeoutTimer?.cancel();
    _stopRingback();
    if (_preconnected) {
      if (!_muted) unawaited(_setMicMuted(false));
      setState(() {
        _waitingForAnswer = false;
        _connecting = false;
      });
      _markConnected();
    } else {
      setState(() {
        _waitingForAnswer = false;
        _connecting = true;
      });
      // Still joining in the background: it finishes as a normal connect.
      // If that attempt failed, join now.
      if (_preconnectFailed) {
        _preconnectFailed = false;
        _connect();
      }
    }
  }

  Future<void> _setMicMuted(bool muted) async {
    final local = _room.localParticipant;
    if (local == null) return;
    for (final pub in local.audioTrackPublications) {
      try {
        if (muted) {
          await pub.mute();
        } else {
          await pub.unmute();
        }
      } catch (_) {}
    }
  }

  void _markConnected() {
    if (!mounted || _connectedAt != null) return;
    setState(() {
      _connecting = false;
      _connectedAt = DateTime.now();
    });
    _durationTimer?.cancel();
    _durationTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted || _connectedAt == null) return;
      setState(() => _elapsed = DateTime.now().difference(_connectedAt!));
    });
  }

  void _endWaitingWithMessage(String message) {
    _ringingPollTimer?.cancel();
    _ringingTimeoutTimer?.cancel();
    _stopRingback();
    if (mounted) {
      setState(() {
        _waitingForAnswer = false;
        _error = message;
      });
    }
    unawaited(_performEndCallNetwork());
    Future.delayed(const Duration(seconds: 2), _exitScreen);
  }

  Future<void> _connect({bool preconnect = false}) async {
    if (!widget.session.hasLiveKitDetails) {
      if (preconnect) {
        _preconnectFailed = true;
        return;
      }
      setState(() {
        _connecting = false;
        _error = 'Call service is not available right now.';
      });
      return;
    }

    final micGranted = await Permission.microphone.request();
    if (!micGranted.isGranted) {
      setState(() {
        _connecting = false;
        _error = 'Microphone permission is required to make calls.';
        _permissionPermanentlyDenied = micGranted.isPermanentlyDenied;
      });
      unawaited(_performEndCallNetwork());
      return;
    }
    bool cameraGrantedForVideo = false;
    if (widget.session.isVideo) {
      final cameraStatus = await Permission.camera.request();
      cameraGrantedForVideo = cameraStatus.isGranted;
    }

    // Started here, while the screen is in front and the permissions are
    // granted -- Android refuses to start it from the background.
    await OngoingCall.start(
      video: cameraGrantedForVideo,
      peer: ContactResolver.instance.displayNameFor(widget.session.remoteName),
    );
    if (_ending) {
      unawaited(OngoingCall.stop());
      return;
    }

    try {
      await _room.connect(widget.session.livekitUrl, widget.session.livekitToken);
      if (_ending) {
        // Hung up while we were still joining.
        unawaited(_room.disconnect());
        return;
      }
      _listener = _room.createListener()
        ..on<lk.RoomDisconnectedEvent>(_onRoomDisconnected)
        ..on<lk.RoomReconnectingEvent>((_) {
          if (mounted) setState(() => _reconnecting = true);
        })
        ..on<lk.RoomReconnectedEvent>((_) {
          if (mounted) setState(() => _reconnecting = false);
        })
        ..on<lk.TrackSubscribedEvent>(_onTrackSubscribed)
        ..on<lk.TrackUnsubscribedEvent>(_onTrackUnsubscribed)
        ..on<lk.DataReceivedEvent>(_onDataReceived)
        ..on<lk.ParticipantConnectedEvent>((e) {
          if (_waitingForAnswer && !widget.session.isGroup && !_isBot(e.participant)) _onAnswered();
          _refresh();
        })
        ..on<lk.ParticipantDisconnectedEvent>((_) => _refresh())
        ..on<lk.ParticipantMetadataUpdatedEvent>((_) => _refresh())
        ..on<lk.ActiveSpeakersChangedEvent>((_) => _refresh());

      // Tell the translator we want translated *voice* (not only text), both
      // via metadata (read whenever the bot sets up this speaker) and a data
      // message (applied immediately if the bot is already listening).
      unawaited(_announceTranslationMode());

      // A translated track may already have been subscribed before the
      // listener above was attached.
      for (final participant in _room.remoteParticipants.values) {
        for (final pub in participant.audioTrackPublications) {
          if (!pub.subscribed) continue;
          if (_isTranslationForSomeoneElse(pub.name)) {
            unawaited(pub.disable());
          } else {
            _applyTranslatedTrack(pub.name, subscribed: true);
          }
        }
      }

      // The other participant may have joined and already published video
      // before this side's room.connect() resolved and the listener above
      // was attached -- a TrackSubscribedEvent that already fired before
      // the listener existed is never redelivered, so without this the
      // remote video silently never appears even though the connection and
      // audio work fine. Sync any already-subscribed video track directly
      // off room state rather than relying purely on future events.
      for (final participant in _room.remoteParticipants.values) {
        for (final pub in participant.videoTrackPublications) {
          if (pub.subscribed && pub.track != null) {
            _remoteVideoTrack = pub.track;
            break;
          }
        }
        if (_remoteVideoTrack != null) break;
      }

      // Explicit rather than relying on the SDK/WebRTC defaults -- some
      // Android OEM audio stacks don't apply the standard WebRTC defaults
      // consistently, so asking for these outright is the safer bet for
      // reducing background noise, echo and volume jumps on real devices.
      // Krisp removes background noise (traffic, fans, voices) before the
      // audio leaves the phone, on top of WebRTC's own suppression. If the
      // filter can't start on this device, the call goes on without it.
      try {
        await _room.localParticipant?.setMicrophoneEnabled(
          true,
          audioCaptureOptions: lk.AudioCaptureOptions(
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            processor: _noiseFilter,
          ),
        );
        // LiveKit's own setup turns the filter on explicitly after publishing.
        unawaited(_noiseFilter.setBypass(false).catchError((_) {}));
      } catch (_) {
        await _room.localParticipant?.setMicrophoneEnabled(
          true,
          audioCaptureOptions: const lk.AudioCaptureOptions(
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          ),
        );
      }
      if (widget.session.isVideo && cameraGrantedForVideo) {
        await _room.localParticipant?.setCameraEnabled(true);
      } else if (widget.session.isVideo) {
        _videoOn = false;
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Camera permission denied — continuing as voice only.')),
          );
        }
      }
      await _room.setSpeakerOn(_speakerOn);

      if (!mounted) return;
      if (preconnect && _waitingForAnswer) {
        // Joined while it rings: nobody hears us until they answer.
        await _setMicMuted(true);
        _preconnected = true;
        // They may already be here (joined while we were connecting).
        if (_people.isNotEmpty) _onAnswered();
        return;
      }
      _markConnected();
      // A group call I started where nobody picks up: don't wait forever.
      if (widget.session.isGroup && !widget.session.isIncoming) {
        _ringingTimeoutTimer = Timer(_ringingTimeout, () {
          if (!mounted || _people.isNotEmpty) return;
          setState(() => _error = 'No one answered.');
          unawaited(_performEndCallNetwork());
          Future.delayed(const Duration(seconds: 2), _exitScreen);
        });
      }
    } catch (e) {
      if (preconnect && _waitingForAnswer) {
        // Try again when they answer; don't alarm the caller while it rings.
        _preconnectFailed = true;
        return;
      }
      unawaited(OngoingCall.stop());
      if (!mounted) return;
      setState(() {
        _connecting = false;
        _error = 'Could not connect the call. Please try again.';
      });
    }
  }

  void _refresh() {
    if (mounted) setState(() {});
  }

  /// The other person's AI assistant took the call (server/ai-assistant-voice.ts).
  bool get _assistantOnCall => _room.remoteParticipants.values.any((p) => p.identity.startsWith('assistant-'));

  static bool _isBot(lk.RemoteParticipant p) {
    if (p.identity == 'neuratalk-translator' || p.identity.startsWith('assistant-')) return true;
    return _metaOf(p.metadata)['role'] == 'bot';
  }

  static Map<String, dynamic> _metaOf(String? raw) {
    try {
      final decoded = jsonDecode(raw ?? '');
      if (decoded is Map<String, dynamic>) return decoded;
    } catch (_) {}
    return const {};
  }

  /// Real people in the call besides me (never the translator).
  List<lk.RemoteParticipant> get _people =>
      _room.remoteParticipants.values.where((p) => !_isBot(p)).toList();

  String? get _myLanguage =>
      _mySpeakingLang ?? _metaOf(_room.localParticipant?.metadata)['language']?.toString();

  static String _base(String? code) => (code ?? 'auto').toLowerCase().split(RegExp('[-_]')).first;

  /// Everyone here speaks my language: no translation, they hear each other
  /// directly (the server also skips translation in this case).
  bool get _everyoneSharesMyLanguage {
    final mine = _base(_myLanguage);
    final people = _people;
    if (mine == 'auto' || people.isEmpty) return false;
    return people.every((p) => _base(_metaOf(p.metadata)['language']?.toString()) == mine);
  }

  void _onTrackSubscribed(lk.TrackSubscribedEvent event) {
    if (event.track is lk.VideoTrack && widget.session.isGroup) {
      _refresh();
      return;
    }
    if (event.track is lk.VideoTrack) {
      // Their shared screen is shown over their camera while they share.
      if (event.publication.source == lk.TrackSource.screenShareVideo) {
        setState(() => _remoteScreenTrack = event.track as lk.VideoTrack);
      } else {
        setState(() => _remoteVideoTrack = event.track as lk.VideoTrack);
      }
      return;
    }
    if (_isTranslationForSomeoneElse(event.publication.name)) {
      // The server also restricts these, but a track can be auto-subscribed
      // before that lands -- without this the speaker hears their own words
      // translated back.
      unawaited(event.publication.disable());
      return;
    }
    _applyTranslatedTrack(event.publication.name, subscribed: true);
    // A speaker whose translation is already playing may (re)publish their mic.
    final identity = event.participant.identity;
    if (_suppressedSpeakers.contains(identity)) {
      unawaited(event.publication.disable());
    }
  }

  void _onTrackUnsubscribed(lk.TrackUnsubscribedEvent event) {
    if (widget.session.isGroup) _refresh();
    if (event.track == _remoteVideoTrack) {
      setState(() => _remoteVideoTrack = null);
      return;
    }
    if (event.track == _remoteScreenTrack) {
      setState(() => _remoteScreenTrack = null);
      return;
    }
    _applyTranslatedTrack(event.publication.name, subscribed: false);
  }

  Future<void> _announceTranslationMode() async {
    final local = _room.localParticipant;
    if (local == null) return;
    try {
      Map<String, dynamic> meta = {};
      try {
        final parsed = jsonDecode(local.metadata ?? '');
        if (parsed is Map<String, dynamic>) meta = parsed;
      } catch (_) {}
      meta['translationMode'] = 'voice';
      local.setMetadata(jsonEncode(meta));
      await local.publishData(
        utf8.encode(jsonEncode({'type': 'translation-mode', 'payload': {'translationMode': 'voice'}})),
        reliable: true,
        topic: 'translation-control',
      );
    } catch (_) {
      // Best-effort; the server already defaults app calls to voice mode.
    }
  }

  bool _isTranslationForSomeoneElse(String? trackName) {
    final me = _room.localParticipant?.identity;
    if (trackName == null || me == null || !trackName.startsWith('translated-for-')) return false;
    return !trackName.startsWith('translated-for-${Uri.encodeComponent(me)}-from-');
  }

  /// Track names look like `translated-for-<me>-from-<speaker>` (URL-encoded).
  /// When our translated track for a speaker arrives, mute that speaker's
  /// original voice for us; when it goes away, restore it so the call never
  /// goes silent if translation stops.
  void _applyTranslatedTrack(String? trackName, {required bool subscribed}) {
    final me = _room.localParticipant?.identity;
    if (trackName == null || me == null) return;
    final prefix = 'translated-for-${Uri.encodeComponent(me)}-from-';
    if (!trackName.startsWith(prefix)) return;
    final speaker = Uri.decodeComponent(trackName.substring(prefix.length));
    final participant = _room.remoteParticipants.values
        .where((p) => p.identity == speaker)
        .firstOrNull;
    // A published track is not proof of speech: keep the original voice
    // until the bot confirms translated audio is flowing (tts_ready).
    final suppress = subscribed && _readyTranslationSpeakers.contains(speaker);
    if (suppress) {
      _suppressedSpeakers.add(speaker);
    } else {
      _suppressedSpeakers.remove(speaker);
    }
    if (participant == null) return;
    for (final pub in participant.audioTrackPublications) {
      unawaited(suppress ? pub.disable() : pub.enable());
    }
  }

  void _restoreOriginalVoice(String speaker) {
    _readyTranslationSpeakers.remove(speaker);
    _suppressedSpeakers.remove(speaker);
    final participant = _room.remoteParticipants.values
        .where((p) => p.identity == speaker)
        .firstOrNull;
    participant?.audioTrackPublications.forEach((pub) => unawaited(pub.enable()));
  }

  void _onDataReceived(lk.DataReceivedEvent event) {
    if (event.topic != null && event.topic != 'translation') return;
    try {
      final msg = jsonDecode(utf8.decode(event.data));
      if (msg is! Map || (msg['type'] != 'translation' && msg['type'] != 'translation-fallback')) return;
      final payload = msg['payload'];
      if (payload is! Map) return;
      final type = payload['type'];
      final me = _room.localParticipant?.identity;
      if (payload['targetIdentity'] != null && payload['targetIdentity'] != me) return;

      // Audio routing first: these events may carry no caption text.
      final speaker = payload['sourceIdentity'];
      if (type == 'voice_ready' && speaker == me && mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(
          content: Text('Your voice is ready — they now hear your translated words in your own voice.'),
        ));
        return;
      }
      if (speaker is String && type == 'tts_ready' && !_readyTranslationSpeakers.contains(speaker)) {
        _readyTranslationSpeakers.add(speaker);
        _applyTranslatedTrack('translated-for-${Uri.encodeComponent(me ?? '')}-from-${Uri.encodeComponent(speaker)}', subscribed: true);
      }
      if (speaker is String && type == 'tts_failed') {
        _restoreOriginalVoice(speaker);
        // No translated voice for this speaker: the caption is all the
        // listener gets, so make sure it is visible.
        if (msg['type'] == 'translation-fallback' && !_showCaptions && mounted) {
          setState(() => _showCaptions = true);
        }
      }

      if (type == 'translation.partial' || type == 'translation.ready' || type == 'translation_failed' || type == 'tts_failed' || type == 'tts_ready') {
        final translated = (payload['translatedText'] as String?)?.trim();
        if (translated == null || translated.isEmpty) return;
        final original = (payload['originalText'] as String?)?.trim();
        if (!mounted) return;
        setState(() {
          final isPartial = type == 'translation.partial';
          final line = (original: original ?? '', translated: translated, partial: isPartial);
          if (_transcript.isNotEmpty && _transcript.last.partial) {
            _transcript[_transcript.length - 1] = line;
          } else {
            _transcript.add(line);
          }
          if (_transcript.length > 4) _transcript.removeAt(0);
          _captionOriginal = (original != null && original.isNotEmpty) ? original : _captionOriginal;
          _captionFromLang = (payload['sourceLanguage'] as String?) ?? _captionFromLang;
          _captionToLang = (payload['targetLanguage'] as String?) ?? _captionToLang;
        });
        _captionClearTimer?.cancel();
        _captionClearTimer = Timer(const Duration(seconds: 20), () {
          if (mounted) setState(() { _captionOriginal = null; _transcript.clear(); });
        });
      }
    } catch (_) {
      // Ignore malformed or unrelated data messages.
    }
  }

  Future<void> _switchMyLanguage() async {
    final local = _room.localParticipant;
    if (local == null) return;
    Map<String, dynamic> meta = {};
    try {
      final decoded = jsonDecode(local.metadata ?? '{}');
      if (decoded is Map<String, dynamic>) meta = decoded;
    } catch (_) {}
    final current = _mySpeakingLang ?? meta['language']?.toString();
    const codes = ['en', 'hi', 'te', 'ta', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa', 'ur', 'es', 'fr', 'de', 'ar', 'ja', 'ko', 'zh', 'pt', 'ru'];
    final picked = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.7),
          child: ListView(shrinkWrap: true, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text("I'm speaking…", style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
            ),
            for (final c in codes)
              ListTile(
                leading: Text(Languages.of(c).flag, style: const TextStyle(fontSize: 22)),
                title: Text(Languages.of(c).name),
                subtitle: Text(Languages.of(c).native),
                trailing: Languages.of(current).code == c ? Icon(Icons.check_circle, color: AppColors.cyan) : null,
                onTap: () => Navigator.pop(sheet, c),
              ),
          ]),
        ),
      ),
    );
    if (picked == null || !mounted) return;
    try {
      local.setMetadata(jsonEncode({...meta, 'language': picked}));
      setState(() => _mySpeakingLang = picked);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Now translating what you say from ${Languages.name(picked)}.')));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not change the language. Please try again.')));
    }
  }

  void _onRoomDisconnected(lk.RoomDisconnectedEvent event) {
    // clientInitiated/roomDeleted are the normal outcome of someone tapping
    // End Call, which already reports a reason via _performEndCallNetwork().
    // Anything else here is a real, previously-silent connection failure --
    // report it so a real cause is visible next time this happens, instead
    // of guessing from duration numbers alone. _performEndCallNetwork's own
    // _ending guard makes this safe to call even if a manual End Call tap
    // is already in flight.
    if (event.reason != lk.DisconnectReason.clientInitiated &&
        event.reason != lk.DisconnectReason.roomDeleted) {
      unawaited(_performEndCallNetwork(reason: 'client_disconnect_${event.reason?.name ?? "unknown"}'));
    }
    if (!mounted) return;
    final message = switch (event.reason) {
      lk.DisconnectReason.clientInitiated => null,
      lk.DisconnectReason.participantRemoved => 'You were removed from the call.',
      lk.DisconnectReason.roomDeleted => 'The call has ended.',
      lk.DisconnectReason.reconnectAttemptsExceeded ||
      lk.DisconnectReason.signalingConnectionFailure => 'Connection lost. The call has ended.',
      _ => null,
    };
    if (message != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    }
    _exitScreen();
  }

  Future<void> _toggleMute() async {
    final next = !_muted;
    await _room.localParticipant?.setMicrophoneEnabled(!next);
    if (mounted) setState(() => _muted = next);
  }

  Future<void> _toggleSpeaker() async {
    final next = !_speakerOn;
    await _room.setSpeakerOn(next);
    if (mounted) setState(() => _speakerOn = next);
  }

  Future<void> _toggleVideo() async {
    final next = !_videoOn;
    await _room.localParticipant?.setCameraEnabled(next);
    if (mounted) setState(() => _videoOn = next);
  }

  /// My camera (not my shared screen) for the small self-view.
  lk.VideoTrack? get _localCameraTrack {
    for (final pub in _room.localParticipant?.videoTrackPublications ?? const <lk.LocalTrackPublication<lk.LocalVideoTrack>>[]) {
      if (pub.source == lk.TrackSource.camera && pub.track != null) return pub.track;
    }
    return null;
  }

  /// Share my screen in the call (Android asks the person first, every time).
  Future<void> _toggleScreenShare() async {
    final next = !_sharingScreen;
    final peer = ContactResolver.instance.displayNameFor(widget.session.remoteName);
    try {
      if (next) {
        if (Platform.isAndroid) {
          final agreed = await webrtc.Helper.requestCapturePermission();
          if (!agreed) return;
          // Android 10+: a screen-capture service must run before capture starts.
          await OngoingCall.start(video: _videoOn, peer: peer, screen: true);
        }
        await _room.localParticipant?.setScreenShareEnabled(true, captureScreenAudio: false);
      } else {
        await _room.localParticipant?.setScreenShareEnabled(false);
        if (Platform.isAndroid) await OngoingCall.start(video: _videoOn, peer: peer);
      }
      if (mounted) setState(() => _sharingScreen = next);
      if (next && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('You are sharing your screen. Everything on it is visible to the other person.')));
      }
    } catch (_) {
      if (Platform.isAndroid && next) unawaited(OngoingCall.start(video: _videoOn, peer: peer));
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not share your screen.')));
      }
    }
  }

  Future<void> _switchCamera() async {
    try {
      final devices = await lk.Hardware.instance.videoInputs();
      if (devices.length < 2) return;
      final current = lk.Hardware.instance.selectedVideoInput;
      final next = devices.firstWhere((d) => d.deviceId != current?.deviceId, orElse: () => devices.first);
      await _room.setVideoInputDevice(next);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not switch camera.')),
        );
      }
    }
  }

  Future<void> _toggleHold() async {
    final next = !_onHold;
    try {
      await widget.callService.setHold(widget.session.callId, next);
      await _room.localParticipant?.setMicrophoneEnabled(!next && !_muted);
      if (mounted) setState(() => _onHold = next);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not update hold state')),
        );
      }
    }
  }

  Future<void> _endCall() async {
    await _performEndCallNetwork();
    _exitScreen();
  }

  @override
  void dispose() {
    _durationTimer?.cancel();
    _ringingPollTimer?.cancel();
    _ringingTimeoutTimer?.cancel();
    _ringback.dispose();
    _captionClearTimer?.cancel();
    _readyTranslationSpeakers.clear();
    _suppressedSpeakers.clear();
    _listener?.dispose();
    unawaited(OngoingCall.stop());
    _room.disconnect();
    if (widget.callService.activeCallSession?.callId == widget.session.callId) {
      widget.callService.setActiveCall(null);
    }
    super.dispose();
  }

  String _formatElapsed(Duration d) {
    final minutes = d.inMinutes.remainder(60).toString().padLeft(2, '0');
    final seconds = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return d.inHours > 0 ? '${d.inHours}:$minutes:$seconds' : '$minutes:$seconds';
  }

  @override
  Widget build(BuildContext context) {
    final remoteName = ContactResolver.instance.displayNameFor(widget.session.remoteName);
    final shownRemote = _remoteScreenTrack ?? _remoteVideoTrack;
    final hasRemoteVideo = shownRemote != null;
    final hasLocalVideo = _videoOn && _localCameraTrack != null;
    final fullScreenVideo = hasRemoteVideo && !widget.session.isGroup && _error == null;
    return PopScope(
      canPop: _allowPop,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (_connectedAt != null && _error == null) {
          // A stray back gesture must not hang up a live call.
          ScaffoldMessenger.of(context)
            ..hideCurrentSnackBar()
            ..showSnackBar(const SnackBar(content: Text('The call is still on. Tap the red button to end it.')));
          return;
        }
        await _endCall();
      },
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: Scaffold(
          backgroundColor: AppColors.navy,
          body: Stack(children: [
            if (fullScreenVideo) ...[
              // A shared screen is shown whole (contain); a face fills the screen.
              Positioned.fill(child: lk.VideoTrackRenderer(shownRemote, fit: _remoteScreenTrack != null ? lk.VideoViewFit.contain : lk.VideoViewFit.cover)),
              // Keeps the top bar and buttons readable over bright video.
              const Positioned(top: 0, left: 0, right: 0, height: 140, child: IgnorePointer(child: DecoratedBox(
                decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0x99000000), Color(0x00000000)])),
              ))),
              const Positioned(bottom: 0, left: 0, right: 0, height: 220, child: IgnorePointer(child: DecoratedBox(
                decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [Color(0xB3000000), Color(0x00000000)])),
              ))),
            ],
            SafeArea(
            child: Column(
              children: [
                _topBar(remoteName),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        if (widget.session.isGroup && _error == null && !_connecting)
                          _groupGrid(remoteName)
                        else if (hasRemoteVideo)
                          const SizedBox.shrink() // drawn full screen behind everything
                        else
                          _RemotePlaceholder(
                            name: remoteName,
                            connecting: _connecting,
                            error: _error,
                            statusLabel: _waitingForAnswer ? _ringingLabel : null,
                            showOpenSettings: _permissionPermanentlyDenied,
                          ),
                        if (hasLocalVideo)
                          Positioned(
                            right: 12,
                            bottom: 12,
                            width: 96,
                            height: 132,
                            child: Container(
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(16),
                                border: Border.all(color: AppColors.onAccent, width: 2),
                                boxShadow: const [BoxShadow(color: Color(0x66000000), blurRadius: 12)],
                              ),
                              child: ClipRRect(
                                borderRadius: BorderRadius.circular(14),
                                child: lk.VideoTrackRenderer(
                                  _localCameraTrack!,
                                  fit: lk.VideoViewFit.cover,
                                ),
                              ),
                            ),
                          ),
                        if (_reconnecting)
                          Positioned(
                            top: 12,
                            left: 0,
                            right: 0,
                            child: Center(
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                                decoration: BoxDecoration(color: AppColors.orange, borderRadius: BorderRadius.circular(20)),
                                child: const Text('Reconnecting…',
                                    style: TextStyle(color: AppColors.onAccent, fontSize: 14, fontWeight: FontWeight.w700)),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
                _captionPanel(),
                _ControlBar(
                  muted: _muted,
                  speakerOn: _speakerOn,
                  videoOn: _videoOn,
                  languageLabel: Languages.of(_mySpeakingLang ?? _captionToLang).name,
                  isVideoCall: widget.session.isVideo,
                  enabled: !_connecting && !_waitingForAnswer && _error == null,
                  onMute: _toggleMute,
                  onSpeaker: _toggleSpeaker,
                  onVideo: _toggleVideo,
                  onLanguage: _switchMyLanguage,
                  onEnd: _endCall,
                ),
              ],
            ),
          ),
          ]),
        ),
      ),
    );
  }

  Widget _topBar(String remoteName) {
    final enabled = !_connecting && !_waitingForAnswer && _error == null;
    final quality = _room.localParticipant?.connectionQuality;
    final (qColor, qLabel, qBars) = switch (quality) {
      lk.ConnectionQuality.excellent => (AppColors.green, 'Excellent connection', 3),
      lk.ConnectionQuality.good => (AppColors.green, 'Good connection', 2),
      lk.ConnectionQuality.poor => (AppColors.orange, 'Weak connection', 1),
      lk.ConnectionQuality.lost => (AppColors.red, 'Connection lost', 0),
      _ => (const Color(0x99FFFFFF), 'Checking connection', 0),
    };
    return SizedBox(
      height: 60,
      child: Row(
        children: [
          const SizedBox(width: 52),
          Expanded(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  _connectedAt != null ? _formatElapsed(_elapsed) : (widget.session.isVideo ? 'Video call' : 'Voice call'),
                  style: const TextStyle(color: AppColors.onAccent, fontSize: 17, fontWeight: FontWeight.w700, fontFeatures: [FontFeature.tabularFigures()]),
                ),
                if (_connectedAt != null)
                  Semantics(
                    label: qLabel,
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      for (var i = 1; i <= 3; i++)
                        Container(
                          width: 3,
                          height: 4.0 + i * 3,
                          margin: const EdgeInsets.only(right: 2),
                          decoration: BoxDecoration(color: i <= qBars ? qColor : const Color(0x40FFFFFF), borderRadius: BorderRadius.circular(1)),
                        ),
                      const SizedBox(width: 4),
                      Text(_assistantOnCall ? '🤖 AI assistant answered' : _remoteVideoTrack != null ? remoteName : qLabel, maxLines: 1, overflow: TextOverflow.ellipsis,
                          style: const TextStyle(color: Color(0xB3FFFFFF), fontSize: 12)),
                    ]),
                  ),
              ],
            ),
          ),
          if (!widget.session.isGroup)
            IconButton(
              tooltip: _sharingScreen ? 'Stop sharing screen' : 'Share screen',
              icon: Icon(_sharingScreen ? Icons.stop_screen_share_outlined : Icons.screen_share_outlined,
                  color: _sharingScreen ? AppColors.orange : AppColors.onAccent),
              onPressed: enabled ? _toggleScreenShare : null,
            ),
          IconButton(
            tooltip: _showCaptions ? 'Hide live transcript' : 'Show live transcript',
            icon: Icon(_showCaptions ? Icons.closed_caption : Icons.closed_caption_off_outlined, color: AppColors.onAccent),
            onPressed: () => setState(() => _showCaptions = !_showCaptions),
          ),
          if (widget.session.isVideo && _videoOn)
            IconButton(
              tooltip: 'Switch camera',
              icon: const Icon(Icons.cameraswitch_outlined, color: AppColors.onAccent),
              onPressed: enabled ? _switchCamera : null,
            )
          else
            IconButton(
              tooltip: _onHold ? 'Resume call' : 'Hold call',
              icon: Icon(_onHold ? Icons.play_circle_outline : Icons.pause_circle_outline, color: AppColors.onAccent),
              onPressed: enabled ? _toggleHold : null,
            ),
          const SizedBox(width: 4),
        ],
      ),
    );
  }

  /// Everyone in a group call: video when on, otherwise their initial, with
  /// their language and a ring while they speak.
  Widget _groupGrid(String groupName) {
    final people = _people;
    if (people.isEmpty) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          NtAvatar(name: groupName, size: 96),
          const SizedBox(height: 18),
          Text(groupName, style: const TextStyle(color: AppColors.onAccent, fontSize: 24, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          const Text('Ringing everyone… they join here when they answer',
              textAlign: TextAlign.center, style: TextStyle(color: Color(0xB3FFFFFF), fontSize: 15)),
        ]),
      );
    }
    final cols = people.length <= 1 ? 1 : 2;
    final mine = _base(_myLanguage);
    return GridView.count(
      crossAxisCount: cols,
      mainAxisSpacing: 10,
      crossAxisSpacing: 10,
      childAspectRatio: cols == 1 ? 0.8 : 0.78,
      padding: const EdgeInsets.only(top: 4, bottom: 4),
      children: [
        for (final p in people)
          Builder(builder: (_) {
            final meta = _metaOf(p.metadata);
            final lang = meta['language']?.toString();
            final name = ContactResolver.instance.displayNameFor(p.name.isNotEmpty ? p.name : p.identity);
            final video = p.videoTrackPublications
                .where((pub) => pub.subscribed && pub.track != null && !pub.muted)
                .map((pub) => pub.track as lk.VideoTrack)
                .firstOrNull;
            final translated = _base(lang) != mine && mine != 'auto';
            return AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              decoration: BoxDecoration(
                color: const Color(0x14FFFFFF),
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: p.isSpeaking ? AppColors.green : Colors.transparent, width: 3),
              ),
              clipBehavior: Clip.antiAlias,
              child: Stack(fit: StackFit.expand, children: [
                if (video != null)
                  lk.VideoTrackRenderer(video, fit: lk.VideoViewFit.cover)
                else
                  Center(child: NtAvatar(name: name, size: cols == 1 ? 110 : 72)),
                Positioned(
                  left: 8,
                  right: 8,
                  bottom: 8,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    decoration: BoxDecoration(color: const Color(0x66000000), borderRadius: BorderRadius.circular(12)),
                    child: Row(children: [
                      if (p.isMuted) const Padding(padding: EdgeInsets.only(right: 4), child: Icon(Icons.mic_off, size: 14, color: Colors.white)),
                      Expanded(
                        child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white, fontSize: 13.5, fontWeight: FontWeight.w700)),
                      ),
                      if (lang != null && lang != 'auto')
                        Text('${Languages.of(lang).name}${translated ? ' ⇄' : ''}',
                            style: TextStyle(color: translated ? const Color(0xFF7CC4FF) : const Color(0xCCFFFFFF), fontSize: 12, fontWeight: FontWeight.w600)),
                    ]),
                  ),
                ),
              ]),
            );
          }),
      ],
    );
  }

  /// Language pair and a live transcript: what the other person said, with the
  /// translation large underneath. Newest at the bottom, older lines fade.
  Widget _captionPanel() {
    if (!_showCaptions || _connectedAt == null) return const SizedBox(height: 12);
    if (_everyoneSharesMyLanguage && _transcript.isEmpty) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          const Icon(Icons.record_voice_over, color: Color(0xB3FFFFFF), size: 18),
          const SizedBox(width: 8),
          Flexible(
            child: Text(
              widget.session.isGroup
                  ? 'Everyone speaks ${Languages.name(_myLanguage)} · no translation needed'
                  : 'You both speak ${Languages.name(_myLanguage)} · no translation needed',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Color(0xCCFFFFFF), fontSize: 14, fontWeight: FontWeight.w600),
            ),
          ),
        ]),
      );
    }
    final mine = _mySpeakingLang ?? _captionToLang;
    final theirs = _captionFromLang;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      child: Column(
        children: [
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            if (mine != null && theirs != null)
              LanguagePairChip(mine: theirs, theirs: mine, onDark: true)
            else
              const LiveBadge(onDark: true, label: 'Live translation on'),
          ]),
          const SizedBox(height: 6),
          // IT Rules 2026: synthetic (AI-generated) audio must be clearly labelled.
          Container(
            key: const Key('ai-voice-label'),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(color: const Color(0x26FFFFFF), borderRadius: BorderRadius.circular(12)),
            child: const Text('AI voice · the translated voice you hear is AI-generated',
                textAlign: TextAlign.center, style: TextStyle(color: Color(0xD9FFFFFF), fontSize: 12, fontWeight: FontWeight.w600)),
          ),
          const SizedBox(height: 10),
          if (_transcript.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: Text('The live transcript appears here when the other person speaks.',
                  textAlign: TextAlign.center, style: TextStyle(color: Color(0x99FFFFFF), fontSize: 14)),
            )
          else
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 190),
              child: SingleChildScrollView(
                reverse: true,
                child: Column(children: [
                  for (var i = 0; i < _transcript.length; i++)
                    Opacity(
                      opacity: i == _transcript.length - 1 ? 1 : 0.55,
                      child: Container(
                        width: double.infinity,
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
                        decoration: BoxDecoration(color: const Color(0x14FFFFFF), borderRadius: BorderRadius.circular(14)),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          if (_transcript[i].original.isNotEmpty && _transcript[i].original != _transcript[i].translated)
                            Text(_transcript[i].original, style: const TextStyle(color: Color(0xCCFFFFFF), fontSize: 14, height: 1.3)),
                          const SizedBox(height: 3),
                          Text(
                            _transcript[i].translated + (_transcript[i].partial ? ' …' : ''),
                            style: TextStyle(
                              color: const Color(0xFF7CC4FF),
                              fontSize: i == _transcript.length - 1 ? 19 : 16,
                              height: 1.3,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ]),
                      ),
                    ),
                ]),
              ),
            ),
        ],
      ),
    );
  }
}

class _RemotePlaceholder extends StatelessWidget {
  final String name;
  final bool connecting;
  final String? error;
  final String? statusLabel;
  final bool showOpenSettings;
  const _RemotePlaceholder({required this.name, required this.connecting, this.error, this.statusLabel, this.showOpenSettings = false});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.all(5),
            decoration: const BoxDecoration(gradient: AppColors.brandGradient, shape: BoxShape.circle),
            child: Container(
              width: 120,
              height: 120,
              decoration: const BoxDecoration(color: AppColors.navySoft, shape: BoxShape.circle),
              alignment: Alignment.center,
              child: Text(
                name.isNotEmpty && !name.startsWith('+') ? name.characters.first.toUpperCase() : '?',
                style: const TextStyle(color: AppColors.onAccent, fontSize: 46, fontWeight: FontWeight.w700),
              ),
            ),
          ),
          const SizedBox(height: 20),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 24),
            child: Text(name, textAlign: TextAlign.center, maxLines: 2,
                style: const TextStyle(color: AppColors.onAccent, fontSize: 26, fontWeight: FontWeight.w700)),
          ),
          const SizedBox(height: 8),
          if (error != null) ...[
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 32),
              child: Text(error!, style: const TextStyle(color: Color(0xFFFF8FA3), fontSize: 15), textAlign: TextAlign.center),
            ),
            if (showOpenSettings) ...[
              const SizedBox(height: 12),
              TextButton(onPressed: openAppSettings, child: const Text('Open settings', style: TextStyle(color: AppColors.tealLight))),
            ],
          ] else
            Text(statusLabel ?? (connecting ? 'Connecting…' : 'Connected'), style: const TextStyle(color: Color(0xB3FFFFFF), fontSize: 16)),
        ],
      ),
    );
  }
}

class _ControlBar extends StatelessWidget {
  final bool muted;
  final bool speakerOn;
  final bool videoOn;
  final bool isVideoCall;
  final bool enabled;
  final String languageLabel;
  final VoidCallback onMute;
  final VoidCallback onSpeaker;
  final VoidCallback onVideo;
  final VoidCallback onLanguage;
  final VoidCallback onEnd;

  const _ControlBar({
    required this.muted,
    required this.speakerOn,
    required this.videoOn,
    required this.isVideoCall,
    required this.enabled,
    required this.languageLabel,
    required this.onMute,
    required this.onSpeaker,
    required this.onVideo,
    required this.onLanguage,
    required this.onEnd,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 16),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceEvenly,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _CallControlButton(icon: muted ? Icons.mic_off : Icons.mic, label: muted ? 'Unmute' : 'Mute', active: muted, onTap: enabled ? onMute : null),
          if (isVideoCall)
            _CallControlButton(
                icon: videoOn ? Icons.videocam : Icons.videocam_off, label: 'Camera', active: !videoOn, onTap: enabled ? onVideo : null)
          else
            _CallControlButton(
                icon: speakerOn ? Icons.volume_up : Icons.hearing, label: 'Speaker', active: speakerOn, onTap: enabled ? onSpeaker : null),
          _CallControlButton(icon: Icons.translate, label: languageLabel, active: false, onTap: enabled ? onLanguage : null),
          _CallControlButton(icon: Icons.call_end, label: 'End', active: false, danger: true, onTap: onEnd),
        ],
      ),
    );
  }
}

class _CallControlButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final bool danger;
  final VoidCallback? onTap;
  const _CallControlButton({required this.icon, required this.label, required this.active, required this.onTap, this.danger = false});

  @override
  Widget build(BuildContext context) {
    final Color bg = danger ? AppColors.red : (active ? AppColors.onAccent : const Color(0x26FFFFFF));
    final Color fg = active && !danger ? AppColors.navy : AppColors.onAccent;
    return Opacity(
      opacity: onTap == null ? 0.45 : 1,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Material(
            color: bg,
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onTap,
              child: SizedBox(width: 60, height: 60, child: Icon(icon, color: fg, size: 26, semanticLabel: label)),
            ),
          ),
          const SizedBox(height: 8),
          Text(label, style: const TextStyle(color: Color(0xD9FFFFFF), fontSize: 13, fontWeight: FontWeight.w500)),
        ],
      ),
    );
  }
}
