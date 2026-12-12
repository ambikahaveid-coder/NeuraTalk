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

/// The translation, in its own Ice Blue card under the original message --
/// the original is never replaced.
class NtTranslationCard extends StatelessWidget {
  final String label;
  final String text;
  /// Set to offer "Listen" in that language.
  final String? listenLanguage;
  final double maxWidthFactor;
  const NtTranslationCard({super.key, required this.label, required this.text, this.listenLanguage, this.maxWidthFactor = 0.8});

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('translation-card'),
      margin: const EdgeInsets.only(bottom: 4),
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
      constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * maxWidthFactor),
      decoration: BoxDecoration(
        color: ChatBubbleColors.translation,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.isDark ? AppColors.border : AppColors.lightBlue.withValues(alpha: 0.55)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Row(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 22,
            height: 22,
            decoration: BoxDecoration(color: AppColors.cyan, borderRadius: BorderRadius.circular(6)),
            child: const Icon(Icons.translate, size: 14, color: AppColors.onAccent),
          ),
          const SizedBox(width: 8),
          Flexible(child: Text(label, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontWeight: FontWeight.w600))),
        ]),
        const SizedBox(height: 6),
        Text(text, style: TextStyle(color: AppColors.ink, fontSize: 16, height: 1.35)),
        if (listenLanguage != null) ...[
          const SizedBox(height: 4),
          NtListenButton(text: text, language: listenLanguage!),
        ],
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
