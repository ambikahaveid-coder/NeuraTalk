import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';
import '../utils/languages.dart';
import 'brand_logo.dart';
import 'nt_ui.dart';

/// Shared look of the call screens (incoming, ringing, in call). They are
/// always dark, whatever the phone's theme, like any phone call screen.
/// Everything here only draws what it is given: the call itself lives in
/// CallScreen / IncomingCallScreen.

const _soft = Color(0xB3FFFFFF);
const _accentOnDark = Color(0xFF7CC4FF);

/// One caption: what the other person said and its translation.
typedef CallLine = ({String original, String translated, bool partial});

enum CallQuality { excellent, good, poor, lost, unknown }

/// Night slate with a soft blue light behind the person.
class CallBackdrop extends StatelessWidget {
  final Widget child;
  const CallBackdrop({super.key, required this.child});

  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: const BoxDecoration(
          gradient: RadialGradient(center: Alignment(0, -0.4), radius: 1.05, colors: [Color(0xFF1F4F87), AppColors.navy]),
        ),
        child: child,
      );
}

/// Logo mark + "NeuraTalk voice call".
class CallKindLabel extends StatelessWidget {
  final bool video;
  final bool group;
  const CallKindLabel({super.key, required this.video, this.group = false});

  @override
  Widget build(BuildContext context) => Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        const NeuraMark(height: 22),
        const SizedBox(width: 8),
        Flexible(
          child: Text('NeuraTalk ${group ? 'group ' : ''}${video ? 'video' : 'voice'} call',
              maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: _soft, fontSize: 14, fontWeight: FontWeight.w600)),
        ),
      ]);
}

/// The person: their photo, else their first letter, inside a brand-blue ring.
class CallAvatar extends StatelessWidget {
  final String name;
  final String? avatarUrl;
  final double size;
  const CallAvatar({super.key, required this.name, this.avatarUrl, this.size = 132});

  @override
  Widget build(BuildContext context) {
    final t = name.trim();
    final letter = t.isNotEmpty && RegExp(r'\p{L}', unicode: true).hasMatch(t.characters.first) ? t.characters.first.toUpperCase() : null;
    final fallback = letter != null
        ? Text(letter, style: TextStyle(color: AppColors.onAccent, fontSize: size * 0.4, fontWeight: FontWeight.w700))
        : Icon(Icons.person, color: AppColors.onAccent, size: size * 0.48);
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: const BoxDecoration(gradient: AppColors.brandGradient, shape: BoxShape.circle),
      child: Container(
        width: size,
        height: size,
        alignment: Alignment.center,
        clipBehavior: Clip.antiAlias,
        decoration: const BoxDecoration(color: AppColors.navySoft, shape: BoxShape.circle),
        child: avatarUrl == null || avatarUrl!.isEmpty
            ? fallback
            : CachedNetworkImage(
                imageUrl: '${ApiService.baseUrl}$avatarUrl',
                width: size,
                height: size,
                fit: BoxFit.cover,
                placeholder: (_, __) => Center(child: fallback),
                errorWidget: (_, __, ___) => Center(child: fallback),
              ),
      ),
    );
  }
}

/// Soft expanding rings behind the avatar while a call is ringing.
class CallPulse extends StatefulWidget {
  final double size;
  final Widget child;
  const CallPulse({super.key, required this.child, this.size = 140});

  @override
  State<CallPulse> createState() => _CallPulseState();
}

class _CallPulseState extends State<CallPulse> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1800))..repeat();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final room = widget.size + 80;
    return SizedBox(
      width: room,
      height: room,
      child: AnimatedBuilder(
        animation: _c,
        child: widget.child,
        builder: (_, child) => Stack(alignment: Alignment.center, children: [
          for (final offset in const [0.0, 0.5])
            Builder(builder: (_) {
              final t = (_c.value + offset) % 1;
              return Container(
                width: widget.size + 80 * t,
                height: widget.size + 80 * t,
                decoration: BoxDecoration(shape: BoxShape.circle, color: AppColors.tealLight.withValues(alpha: 0.2 * (1 - t))),
              );
            }),
          child!,
        ]),
      ),
    );
  }
}

/// Small rounded note ("AI translation is on", "On hold"…).
class CallNote extends StatelessWidget {
  final IconData icon;
  final String text;
  final Color? tint;
  const CallNote({super.key, required this.icon, required this.text, this.tint});

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(color: const Color(0x1FFFFFFF), borderRadius: BorderRadius.circular(20)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 16, color: tint ?? _accentOnDark),
          const SizedBox(width: 8),
          Flexible(
            child: Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.onAccent, fontSize: 13.5, fontWeight: FontWeight.w600)),
          ),
        ]),
      );
}

/// Big round button with its name under it (Mute, Accept, End…).
class CallButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final Color? color;
  final double size;
  final bool busy;
  final VoidCallback? onTap;
  const CallButton({super.key, required this.icon, required this.label, required this.onTap, this.active = false, this.color, this.size = 58, this.busy = false});

  @override
  Widget build(BuildContext context) {
    final bg = color ?? (active ? AppColors.onAccent : const Color(0x26FFFFFF));
    final fg = active && color == null ? AppColors.navy : AppColors.onAccent;
    return Semantics(
      button: true,
      enabled: onTap != null,
      toggled: color == null ? active : null,
      child: Opacity(
        opacity: onTap == null && !busy ? 0.45 : 1,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Material(
            color: bg,
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onTap,
              child: SizedBox(
                width: size,
                height: size,
                child: busy
                    ? Padding(padding: EdgeInsets.all(size * 0.32), child: const CircularProgressIndicator(strokeWidth: 3, color: AppColors.onAccent))
                    : Icon(icon, color: fg, size: size * 0.45),
              ),
            ),
          ),
          const SizedBox(height: 8),
          SizedBox(
            width: size + 24,
            child: Text(label, textAlign: TextAlign.center, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Color(0xE6FFFFFF), fontSize: 13, fontWeight: FontWeight.w600)),
          ),
        ]),
      ),
    );
  }
}

/// Small icon + name button for the less used controls.
class _PillButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final String? hint;
  final VoidCallback? onTap;
  const _PillButton({super.key, required this.icon, required this.label, required this.onTap, this.active = false, this.hint});

  @override
  Widget build(BuildContext context) {
    final fg = active ? AppColors.navy : AppColors.onAccent;
    return Semantics(
      button: true,
      toggled: active,
      enabled: onTap != null,
      hint: hint,
      child: Opacity(
        opacity: onTap == null ? 0.45 : 1,
        child: Material(
          color: active ? AppColors.onAccent : const Color(0x1FFFFFFF),
          shape: const StadiumBorder(),
          child: InkWell(
            customBorder: const StadiumBorder(),
            onTap: onTap,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 11),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(icon, size: 18, color: fg),
                  const SizedBox(width: 6),
                  Text(label, style: TextStyle(color: fg, fontSize: 13, fontWeight: FontWeight.w600)),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The whole in-call screen, drawn from plain values so it can be checked
/// without a real call.
class CallView extends StatelessWidget {
  final String name;
  final String? avatarUrl;
  final bool isVideo;
  final bool isGroup;

  /// Null until the call is connected.
  final String? elapsed;

  /// "Calling…", "Ringing…", "Connecting…" before that.
  final String status;
  final bool ringing;
  final String? error;
  final VoidCallback? onOpenSettings;
  final CallQuality quality;
  final bool reconnecting;
  final bool onHold;
  final bool assistantAnswered;

  final String? myLanguage;
  final String? theirLanguage;

  /// Null when not known.
  final bool? translationOn;

  /// The translated (AI) voice is playing for me right now.
  final bool aiVoice;
  final bool everyoneSharesMyLanguage;

  final bool captionsOn;
  final List<CallLine> lines;

  final bool muted;
  final bool speakerOn;
  final bool videoOn;
  final bool sharingScreen;

  /// Their camera or shared screen, full screen. Null for voice.
  final Widget? remoteVideo;
  final Widget? selfVideo;
  final Widget? groupGrid;

  // A null action is drawn disabled.
  final VoidCallback? onMute, onSpeaker, onVideo, onLanguage, onHoldTap, onShareScreen, onFlipCamera;
  final VoidCallback onCaptions;
  final VoidCallback onEnd;

  const CallView({
    super.key,
    required this.name,
    this.avatarUrl,
    required this.isVideo,
    this.isGroup = false,
    this.elapsed,
    this.status = '',
    this.ringing = false,
    this.error,
    this.onOpenSettings,
    this.quality = CallQuality.unknown,
    this.reconnecting = false,
    this.onHold = false,
    this.assistantAnswered = false,
    this.myLanguage,
    this.theirLanguage,
    this.translationOn,
    this.aiVoice = false,
    this.everyoneSharesMyLanguage = false,
    this.captionsOn = false,
    this.lines = const [],
    this.muted = false,
    this.speakerOn = true,
    this.videoOn = false,
    this.sharingScreen = false,
    this.remoteVideo,
    this.selfVideo,
    this.groupGrid,
    this.onMute,
    this.onSpeaker,
    this.onVideo,
    this.onLanguage,
    this.onHoldTap,
    this.onShareScreen,
    this.onFlipCamera,
    required this.onCaptions,
    required this.onEnd,
  });

  bool get _connected => elapsed != null && error == null;

  static bool _known(String? lang) => lang != null && lang.isNotEmpty && !lang.toLowerCase().startsWith('auto');

  @override
  Widget build(BuildContext context) {
    final overVideo = remoteVideo != null;
    return Stack(fit: StackFit.expand, children: [
      if (overVideo) ...[
        Positioned.fill(child: remoteVideo!),
        // Keeps the top bar and buttons readable over bright video.
        const Positioned(top: 0, left: 0, right: 0, height: 140, child: _Shade(top: true)),
        const Positioned(bottom: 0, left: 0, right: 0, height: 260, child: _Shade(top: false)),
      ] else
        const Positioned.fill(child: CallBackdrop(child: SizedBox.expand())),
      SafeArea(
        child: Column(children: [
          const SizedBox(height: 14),
          // The name moves to the top once faces (or the group) fill the screen.
          if (overVideo || groupGrid != null) _titleBar() else CallKindLabel(video: isVideo, group: isGroup),
          const SizedBox(height: 10),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Stack(fit: StackFit.expand, children: [
                if (groupGrid != null) groupGrid! else if (!overVideo) _person(),
                if (selfVideo != null)
                  Positioned(
                    right: 4,
                    bottom: 12,
                    width: 96,
                    height: 132,
                    child: Container(
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(18),
                        border: Border.all(color: AppColors.onAccent, width: 2),
                        boxShadow: const [BoxShadow(color: Color(0x66000000), blurRadius: 12)],
                      ),
                      child: ClipRRect(borderRadius: BorderRadius.circular(16), child: selfVideo),
                    ),
                  ),
                if (reconnecting)
                  Align(
                    alignment: Alignment.topCenter,
                    child: Container(
                      margin: const EdgeInsets.only(top: 8),
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
                      decoration: BoxDecoration(color: AppColors.orange, borderRadius: BorderRadius.circular(20)),
                      child: const Text('Reconnecting…', style: TextStyle(color: AppColors.onAccent, fontSize: 14, fontWeight: FontWeight.w700)),
                    ),
                  ),
              ]),
            ),
          ),
          if (captionsOn && _connected) _captions((MediaQuery.sizeOf(context).height * 0.2).clamp(80, 180).toDouble()),
          _controls(),
        ]),
      ),
    ]);
  }

  Widget _titleBar() => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 20),
        child: Column(children: [
          Text(name, maxLines: 1, overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: AppColors.onAccent, fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 3),
          _timerRow(fontSize: 14),
        ]),
      );

  /// "04:12 ▂▄▆": time and connection strength, or what is happening.
  Widget _timerRow({double fontSize = 17}) {
    if (!_connected) {
      return Text(status, textAlign: TextAlign.center, style: TextStyle(color: _soft, fontSize: fontSize, fontWeight: FontWeight.w500));
    }
    final (color, label, bars) = switch (quality) {
      CallQuality.excellent => (const Color(0xFF4ADE80), 'Excellent connection', 3),
      CallQuality.good => (const Color(0xFF4ADE80), 'Good connection', 2),
      CallQuality.poor => (const Color(0xFFFB923C), 'Weak connection', 1),
      CallQuality.lost => (const Color(0xFFFF8FA3), 'Connection lost', 0),
      CallQuality.unknown => (_soft, 'Checking connection', 0),
    };
    return FittedBox(fit: BoxFit.scaleDown, child: Row(mainAxisSize: MainAxisSize.min, children: [
      Text(elapsed!, style: TextStyle(color: AppColors.onAccent, fontSize: fontSize, fontWeight: FontWeight.w600, fontFeatures: const [FontFeature.tabularFigures()])),
      const SizedBox(width: 10),
      Semantics(
        label: label,
        child: Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end, children: [
          for (var i = 1; i <= 3; i++)
            Container(
              width: 3.5,
              height: 4.0 + i * 3,
              margin: const EdgeInsets.only(right: 2),
              decoration: BoxDecoration(color: i <= bars ? color : const Color(0x40FFFFFF), borderRadius: BorderRadius.circular(1)),
            ),
        ]),
      ),
      // Bars alone are easy to miss when it matters.
      if (quality == CallQuality.poor || quality == CallQuality.lost) ...[
        const SizedBox(width: 6),
        Text(label, style: TextStyle(color: color, fontSize: 13, fontWeight: FontWeight.w600)),
      ],
    ]));
  }

  Widget _person() => LayoutBuilder(builder: (_, box) {
        // With captions open there is little room: smaller photo, then scale.
        final small = box.maxHeight < 300;
        final avatar = CallAvatar(name: name, avatarUrl: avatarUrl, size: small ? 72 : 132);
        final pair = _connected && !isGroup && _known(myLanguage) && _known(theirLanguage);
        return Center(
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: SizedBox(
              width: box.maxWidth,
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                if (ringing && error == null && !small) CallPulse(child: avatar) else avatar,
                SizedBox(height: small ? 12 : 22),
                Text(name, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: AppColors.onAccent, fontSize: small ? 21 : 28, fontWeight: FontWeight.w800, letterSpacing: -0.3)),
                const SizedBox(height: 8),
                if (error != null) ...[
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Text(error!, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFFFFA3B3), fontSize: 15.5, height: 1.4)),
                  ),
                  if (onOpenSettings != null) ...[
                    const SizedBox(height: 14),
                    OutlinedButton(
                      style: OutlinedButton.styleFrom(foregroundColor: AppColors.onAccent, side: const BorderSide(color: Color(0x66FFFFFF))),
                      onPressed: onOpenSettings,
                      child: const Text('Open settings'),
                    ),
                  ],
                ] else
                  _timerRow(),
                if (onHold) ...[
                  const SizedBox(height: 14),
                  const CallNote(icon: Icons.pause, text: 'On hold'),
                ],
                if (assistantAnswered && _connected) ...[
                  const SizedBox(height: 14),
                  const CallNote(icon: Icons.support_agent, text: 'Their AI assistant answered'),
                ],
                // The captions panel shows the languages itself.
                if (pair && !captionsOn) ...[
                  const SizedBox(height: 18),
                  if (everyoneSharesMyLanguage)
                    CallNote(icon: Icons.record_voice_over, text: 'You both speak ${Languages.name(myLanguage)}')
                  else ...[
                    FittedBox(fit: BoxFit.scaleDown, child: LanguagePairChip(mine: theirLanguage, theirs: myLanguage, onDark: true)),
                    const SizedBox(height: 10),
                    Text(
                      translationOn == false
                          ? 'No translation on this call'
                          // IT Rules 2026: say when the voice heard is AI-generated.
                          : aiVoice
                              ? 'You hear an AI-generated translated voice'
                              : 'AI translation is on',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: _soft, fontSize: 13.5, fontWeight: FontWeight.w500),
                    ),
                  ],
                ],
              ]),
            ),
          ),
        );
      });

  /// What the other person said, with the translation large underneath.
  /// Newest at the bottom, older lines fade.
  Widget _captions(double maxHeight) {
    if (everyoneSharesMyLanguage && lines.isEmpty) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: CallNote(
          icon: Icons.record_voice_over,
          text: '${isGroup ? 'Everyone speaks' : 'You both speak'} ${Languages.name(myLanguage)} · no translation needed',
        ),
      );
    }
    if (translationOn == false && lines.isEmpty) {
      return const Padding(
        padding: EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: CallNote(icon: Icons.closed_caption_off_outlined, text: 'No translation on this call, so there are no captions'),
      );
    }
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 10),
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(color: const Color(0xD91A2C47), borderRadius: BorderRadius.circular(24), border: Border.all(color: const Color(0x1AFFFFFF))),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        if (_known(myLanguage) && _known(theirLanguage)) ...[
          FittedBox(fit: BoxFit.scaleDown, child: LanguagePairChip(mine: theirLanguage, theirs: myLanguage, onDark: true, compact: true)),
          const SizedBox(height: 6),
        ],
        // IT Rules 2026: synthetic (AI-generated) audio must be clearly labelled.
        const Text('AI voice · the translated voice you hear is AI-generated',
            key: Key('ai-voice-label'),
            textAlign: TextAlign.center,
            style: TextStyle(color: _soft, fontSize: 12, fontWeight: FontWeight.w500)),
        const SizedBox(height: 10),
        if (lines.isEmpty)
          const Padding(
            padding: EdgeInsets.only(bottom: 4),
            child: Text('Captions appear here when the other person speaks.',
                textAlign: TextAlign.center, style: TextStyle(color: _soft, fontSize: 14)),
          )
        else
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: maxHeight),
            child: SingleChildScrollView(
              reverse: true,
              child: Column(children: [for (var i = 0; i < lines.length; i++) _line(lines[i], latest: i == lines.length - 1)]),
            ),
          ),
      ]),
    );
  }

  Widget _line(CallLine l, {required bool latest}) => Opacity(
        opacity: latest ? 1 : 0.6,
        child: Container(
          width: double.infinity,
          margin: const EdgeInsets.only(top: 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (l.original.isNotEmpty && l.original != l.translated) ...[
              Text(l.original, style: const TextStyle(color: Color(0xCCFFFFFF), fontSize: 14, height: 1.35)),
              const SizedBox(height: 2),
            ],
            Text(l.translated + (l.partial ? ' …' : ''),
                style: TextStyle(color: _accentOnDark, fontSize: latest ? 18 : 15.5, height: 1.35, fontWeight: FontWeight.w700)),
          ]),
        ),
      );

  Widget _controls() {
    final cameraMode = isVideo && videoOn;
    final pills = <Widget>[
      _PillButton(key: const Key('call-captions'), icon: captionsOn ? Icons.closed_caption : Icons.closed_caption_off_outlined, label: 'Captions', active: captionsOn, onTap: onCaptions),
      if (isVideo) _PillButton(icon: speakerOn ? Icons.volume_up : Icons.hearing, label: 'Speaker', active: speakerOn, onTap: onSpeaker),
      if (cameraMode)
        _PillButton(icon: Icons.cameraswitch_outlined, label: 'Flip', onTap: onFlipCamera)
      else
        _PillButton(icon: onHold ? Icons.play_arrow : Icons.pause, label: onHold ? 'Resume' : 'Hold', active: onHold, onTap: onHoldTap),
      if (!isGroup)
        _PillButton(
            icon: sharingScreen ? Icons.stop_screen_share_outlined : Icons.screen_share_outlined,
            label: sharingScreen ? 'Stop sharing' : 'Share',
            hint: 'Share screen',
            active: sharingScreen,
            onTap: onShareScreen),
    ];
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 12),
      padding: const EdgeInsets.fromLTRB(0, 14, 0, 14),
      decoration: BoxDecoration(
        color: remoteVideo != null ? const Color(0xB30F1E35) : const Color(0xCC1A2C47),
        borderRadius: BorderRadius.circular(32),
        border: Border.all(color: const Color(0x1AFFFFFF)),
      ),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        LayoutBuilder(
          builder: (_, box) => SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            child: ConstrainedBox(
              constraints: BoxConstraints(minWidth: (box.maxWidth - 20).clamp(0, double.infinity)),
              child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                for (var i = 0; i < pills.length; i++) Padding(padding: EdgeInsets.only(left: i == 0 ? 0 : 6), child: pills[i]),
              ]),
            ),
          ),
        ),
        const SizedBox(height: 16),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          for (final button in [
          CallButton(key: const Key('call-mute'), icon: muted ? Icons.mic_off : Icons.mic, label: muted ? 'Unmute' : 'Mute', active: muted, onTap: onMute),
          if (isVideo)
            CallButton(icon: videoOn ? Icons.videocam : Icons.videocam_off, label: 'Camera', active: !videoOn, onTap: onVideo)
          else
            CallButton(icon: speakerOn ? Icons.volume_up : Icons.hearing, label: 'Speaker', active: speakerOn, onTap: onSpeaker),
          CallButton(icon: Icons.translate, label: _known(myLanguage) ? Languages.name(myLanguage) : 'Language', onTap: onLanguage),
          CallButton(key: const Key('call-end'), icon: Icons.call_end, label: 'End', color: AppColors.red, onTap: onEnd),
          ]) Expanded(child: Center(child: button)),
        ]),
      ]),
    );
  }
}

class _Shade extends StatelessWidget {
  final bool top;
  const _Shade({required this.top});

  @override
  Widget build(BuildContext context) => IgnorePointer(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: top ? Alignment.topCenter : Alignment.bottomCenter,
              end: top ? Alignment.bottomCenter : Alignment.topCenter,
              colors: const [Color(0xB3000000), Color(0x00000000)],
            ),
          ),
        ),
      );
}
