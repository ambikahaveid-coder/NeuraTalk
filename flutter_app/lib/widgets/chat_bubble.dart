import 'package:flutter/material.dart';

import '../theme/app_theme.dart';
import 'nt_ui.dart';

/// One bubble look for every chat (1:1, group, business, private, Neura AI):
/// mine = soft Light Blue on the right, theirs = white with a light lift.
BoxDecoration ntBubbleDecoration({required bool own, Color? borderColor}) => BoxDecoration(
      color: own ? ChatBubbleColors.own : AppColors.surface,
      border: borderColor != null
          ? Border.all(color: borderColor)
          : (own || !AppColors.isDark ? null : Border.all(color: AppColors.border)),
      boxShadow: own || AppColors.isDark ? null : ChatBubbleColors.shadow,
      borderRadius: BorderRadius.only(
        topLeft: const Radius.circular(18),
        topRight: const Radius.circular(18),
        bottomLeft: Radius.circular(own ? 18 : 6),
        bottomRight: Radius.circular(own ? 6 : 18),
      ),
    );

/// The translation, inside the same bubble, under the original text. The
/// original is never replaced: the translation sits in its own tinted panel
/// with a "Translated · <language>" label, so the two never look alike (and
/// it has no left bar, so it doesn't look like a quoted reply either).
class NtInlineTranslation extends StatelessWidget {
  final String label;
  final String text;
  /// Whether the bubble is mine (the panel tint differs on the blue bubble).
  final bool own;
  /// Set to offer "Listen" in that language.
  final String? listenLanguage;
  const NtInlineTranslation({super.key = const Key('translation-card'), required this.label, required this.text, required this.own, this.listenLanguage});

  @override
  Widget build(BuildContext context) {
    final tint = own
        ? (AppColors.isDark ? Colors.white.withValues(alpha: 0.07) : Colors.white.withValues(alpha: 0.6))
        : ChatBubbleColors.translation;
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.fromLTRB(10, 7, 10, 8),
      decoration: BoxDecoration(color: tint, borderRadius: BorderRadius.circular(12)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        // Label and "Listen" share one line, so the card stays short.
        Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.translate, size: 14, color: AppColors.cyanDark),
          const SizedBox(width: 5),
          Flexible(child: Text(label, style: TextStyle(color: AppColors.cyanDark, fontSize: NtType.caption, fontWeight: FontWeight.w500))),
          if (listenLanguage != null) ...[
            const SizedBox(width: 6),
            NtListenButton(text: text, language: listenLanguage!),
          ],
        ]),
        const SizedBox(height: 3),
        Text(text, style: TextStyle(color: AppColors.ink, fontSize: NtType.body, height: 1.35)),
      ]),
    );
  }
}

/// The round blue send button used in every chat.
class NtSendButton extends StatelessWidget {
  final VoidCallback? onPressed;
  final bool busy;
  const NtSendButton({super.key, required this.onPressed, this.busy = false});

  @override
  Widget build(BuildContext context) {
    final enabled = onPressed != null && !busy;
    return Tooltip(
      message: 'Send',
      child: Material(
        color: enabled || busy ? AppColors.cyan : AppColors.borderBright,
        shape: const CircleBorder(),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: enabled ? onPressed : null,
          child: SizedBox(
            width: 46,
            height: 46,
            child: busy
                ? const Padding(padding: EdgeInsets.all(13), child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.onAccent))
                : const Icon(Icons.send_rounded, color: AppColors.onAccent, size: 22, semanticLabel: 'Send'),
          ),
        ),
      ),
    );
  }
}

/// The rounded grey box the message is typed in.
BoxDecoration ntComposerField() => BoxDecoration(color: AppColors.surfaceElevated, borderRadius: BorderRadius.circular(26));

/// Text box inside [ntComposerField]: no second border or fill.
InputDecoration ntComposerDecoration(String hint) => InputDecoration(
      hintText: hint,
      hintMaxLines: 1,
      hintStyle: TextStyle(color: AppColors.textMuted),
      counterText: '',
      border: InputBorder.none,
      enabledBorder: InputBorder.none,
      focusedBorder: InputBorder.none,
      disabledBorder: InputBorder.none,
      filled: false,
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(vertical: 13, horizontal: 16),
    );

/// Time + delivery ticks under a message, the same in every chat:
/// clock = sending, one tick = sent, two grey = delivered, two blue = read.
/// "Not delivered" stays in words because the sender has to act on it.
class NtMessageMeta extends StatelessWidget {
  final String text;
  final String? status;
  const NtMessageMeta({super.key, required this.text, this.status});

  @override
  Widget build(BuildContext context) {
    final failed = status == 'failed';
    final style = TextStyle(color: failed ? AppColors.orange : AppColors.textMuted, fontSize: 11.5);
    final icon = switch (status) {
      'queued' => Icons.schedule,
      'sent' => Icons.done,
      'delivered' || 'read' || 'played' => Icons.done_all,
      _ => null,
    };
    final label = switch (status) {
      'queued' => 'Sending', 'sent' => 'Sent', 'delivered' => 'Delivered', 'read' => 'Read', 'played' => 'Played', _ => null,
    };
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Flexible(child: Text(failed ? '$text · Not delivered' : text, style: style)),
      if (icon != null) ...[
        const SizedBox(width: 3),
        Icon(icon, size: 15, semanticLabel: label,
            color: status == 'read' || status == 'played' ? AppColors.cyan : AppColors.textMuted),
      ],
    ]);
  }
}
