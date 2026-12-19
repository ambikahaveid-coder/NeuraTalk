import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import '../screens/media_viewer_screen.dart';
import 'package:emoji_picker_flutter/emoji_picker_flutter.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';
import '../utils/languages.dart';
import '../services/speech_service.dart';

/// NeuraTalk design system building blocks, shared by every screen.
///
/// Spacing scale: 4 · 8 · 12 · 16 · 20 · 24 · 32. Radius: 12 (controls),
/// 16 (cards), 20 (sheets/hero), full (chips, avatars).
class NtSpace {
  static const xs = 4.0, s = 8.0, m = 12.0, l = 16.0, xl = 20.0, xxl = 24.0, xxxl = 32.0;
}

/// Type scale (Inter). Use these instead of in-between sizes like 12.5/14.5.
///   micro 11  badges, tiny counters
///   caption 12  timestamps, labels on cards
///   small 13  helper text, chips' secondary text
///   secondary 14  previews, subtitles, list secondary lines
///   body 16  message text, list titles, inputs
///   title 18  section and card titles
///   heading 20  sheet and screen headings
///   display 28  hero numbers and onboarding titles
class NtType {
  static const micro = 11.0, caption = 12.0, small = 13.0, secondary = 14.0, body = 16.0, title = 18.0, heading = 20.0, display = 28.0;
}

/// "🇮🇳 Telugu ⇄ 🇬🇧 English" — the conversation's language pair.
/// [onTapMine] lets the user change their own language (the other person
/// always chooses theirs).
class LanguagePairChip extends StatelessWidget {
  final String? mine;
  final String? theirs;
  final VoidCallback? onTapMine;
  final bool compact;
  final bool onDark;
  const LanguagePairChip({super.key, required this.mine, required this.theirs, this.onTapMine, this.compact = false, this.onDark = false});

  @override
  Widget build(BuildContext context) {
    final a = Languages.of(mine);
    final b = Languages.of(theirs);
    final fg = onDark ? AppColors.onAccent : AppColors.ink;
    final style = TextStyle(color: fg, fontSize: compact ? 12.5 : 14, fontWeight: FontWeight.w600);
    Widget lang(LanguageInfo l) => Row(mainAxisSize: MainAxisSize.min, children: [
          Text(l.flag, style: TextStyle(fontSize: compact ? 13 : 16)),
          const SizedBox(width: 5),
          Text(l.name, style: style),
        ]);
    final content = Row(mainAxisSize: MainAxisSize.min, children: [
      lang(a),
      if (onTapMine != null) Icon(Icons.expand_more, size: compact ? 16 : 18, color: fg.withValues(alpha: 0.7)),
      Padding(
        padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8),
        child: Icon(Icons.swap_horiz, size: compact ? 15 : 18, color: onDark ? const Color(0xFF7CC4FF) : AppColors.cyan),
      ),
      lang(b),
    ]);
    if (compact) return content;
    return Material(
      color: onDark ? const Color(0x1FFFFFFF) : AppColors.surfaceElevated,
      shape: const StadiumBorder(),
      child: InkWell(
        customBorder: const StadiumBorder(),
        onTap: onTapMine,
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7), child: content),
      ),
    );
  }
}

/// Small "● Live translation" status, green when on.
class LiveBadge extends StatelessWidget {
  final bool on;
  final String label;
  final bool onDark;
  const LiveBadge({super.key, this.on = true, this.label = 'Live translation', this.onDark = false});

  @override
  Widget build(BuildContext context) {
    final color = on ? AppColors.green : AppColors.textMuted;
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
      const SizedBox(width: 6),
      Text(on ? label : '$label off',
          style: TextStyle(
              color: onDark ? const Color(0xD9FFFFFF) : AppColors.textSecondary, fontSize: 12, fontWeight: FontWeight.w600)),
    ]);
  }
}

/// Round avatar: photo, else the first letter on a calm per-person colour.
class NtAvatar extends StatelessWidget {
  final String name;
  final String? avatarUrl;
  final double size;
  final bool online;
  /// Tap the photo to see it full screen (zoomable), like a profile photo.
  final bool openOnTap;
  const NtAvatar({super.key, required this.name, this.avatarUrl, this.size = 48, this.online = false, this.openOnTap = false});

  static const _palette = [Color(0xFF2788F5), Color(0xFF16A34A), Color(0xFFEA580C), Color(0xFF7C3AED), Color(0xFF0891B2), Color(0xFFDB2777)];

  @override
  Widget build(BuildContext context) {
    final trimmed = name.trim();
    final letter = trimmed.isNotEmpty && RegExp(r'\p{L}', unicode: true).hasMatch(trimmed.characters.first)
        ? trimmed.characters.first.toUpperCase()
        : null;
    final color = _palette[trimmed.hashCode.abs() % _palette.length];
    final avatar = SizedBox(
      width: size,
      height: size,
      child: Stack(children: [
        CircleAvatar(
          radius: size / 2,
          backgroundColor: color.withValues(alpha: AppColors.isDark ? 0.28 : 0.14),
          // The letter shows while the photo loads, offline, or if it fails.
          child: letter != null
              ? Text(letter, style: TextStyle(color: color, fontSize: size * 0.4, fontWeight: FontWeight.w600))
              : Icon(Icons.person, color: color, size: size * 0.5),
        ),
        if (avatarUrl != null)
          ClipOval(
            child: CachedNetworkImage(
              imageUrl: '${ApiService.baseUrl}$avatarUrl',
              width: size,
              height: size,
              fit: BoxFit.cover,
              fadeInDuration: const Duration(milliseconds: 120),
              placeholder: (_, __) => const SizedBox.shrink(),
              errorWidget: (_, __, ___) => const SizedBox.shrink(),
            ),
          ),
        if (online)
          Positioned(
            right: 0,
            bottom: 0,
            child: Container(
              width: size * 0.28,
              height: size * 0.28,
              decoration: BoxDecoration(color: AppColors.green, shape: BoxShape.circle, border: Border.all(color: AppColors.background, width: 2)),
            ),
          ),
      ]),
    );
    if (!openOnTap || avatarUrl == null) return avatar;
    return Semantics(
      button: true,
      label: 'View photo of $trimmed',
      child: GestureDetector(
        onTap: () => Navigator.push(context, MaterialPageRoute(
          builder: (_) => MediaViewerScreen(objectPath: avatarUrl!, name: 'photo.jpg', title: trimmed),
        )),
        child: avatar,
      ),
    );
  }
}

/// Friendly empty / error / permission state with one clear next step.
class NtEmptyState extends StatelessWidget {
  final IconData icon;
  final String title;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;
  final bool error;
  const NtEmptyState({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
    this.actionLabel,
    this.onAction,
    this.error = false,
  });

  @override
  Widget build(BuildContext context) {
    final tint = error ? AppColors.red : AppColors.cyan;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(NtSpace.xxxl),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 72,
            height: 72,
            decoration: BoxDecoration(color: tint.withValues(alpha: 0.12), shape: BoxShape.circle),
            child: Icon(icon, color: tint, size: 34),
          ),
          const SizedBox(height: NtSpace.xl),
          Text(title, textAlign: TextAlign.center, style: TextStyle(color: AppColors.ink, fontSize: 19, fontWeight: FontWeight.w600)),
          const SizedBox(height: NtSpace.s),
          Text(message, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.45)),
          if (actionLabel != null && onAction != null) ...[
            const SizedBox(height: NtSpace.xxl),
            SizedBox(width: 240, child: ElevatedButton(onPressed: onAction, child: Text(actionLabel!))),
          ],
        ]),
      ),
    );
  }
}

/// Section title with an optional trailing action ("View all").
class NtSectionHeader extends StatelessWidget {
  final String title;
  final String? action;
  final VoidCallback? onAction;
  /// Set [inset] when the header sits inside an already padded list.
  final bool inset;
  const NtSectionHeader(this.title, {super.key, this.action, this.onAction, this.inset = false});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(inset ? NtSpace.xs : NtSpace.xl, NtSpace.xxl, NtSpace.s, NtSpace.s),
      child: Row(children: [
        Expanded(child: Text(title, style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w600))),
        if (action != null) TextButton(onPressed: onAction, child: Text(action!)),
      ]),
    );
  }
}

/// Settings card: surface, hairline border, radius 14. Wrap ListTiles in it.
class NtCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry? padding;
  const NtCard({super.key, required this.child, this.padding});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: padding,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.border),
      ),
      child: child,
    );
  }
}

/// Read-only "how it works" card for behaviour that is always on.
class NtInfoCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String body;
  final Color? color;
  const NtInfoCard({super.key, required this.icon, required this.title, required this.body, this.color});

  @override
  Widget build(BuildContext context) {
    final tint = color ?? AppColors.cyan;
    return NtCard(
      padding: const EdgeInsets.all(NtSpace.l),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          width: 38,
          height: 38,
          decoration: BoxDecoration(color: tint.withValues(alpha: AppColors.isDark ? 0.22 : 0.12), borderRadius: BorderRadius.circular(10)),
          child: Icon(icon, color: tint, size: 20),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600, fontSize: 16)),
            const SizedBox(height: 4),
            Text(body, style: TextStyle(color: AppColors.textSecondary, fontSize: 14, height: 1.45)),
          ]),
        ),
      ]),
    );
  }
}

/// 🔊 Reads a message aloud in [language] (the translated version when there is one).
class NtListenButton extends StatelessWidget {
  final String text;
  final String language;
  const NtListenButton({super.key, required this.text, required this.language});

  @override
  Widget build(BuildContext context) {
    // Odia/Italian/Dutch can't be read aloud yet: no button, the text stays.
    if (!Languages.canSpeak(language)) return const SizedBox.shrink();
    return ListenableBuilder(
      listenable: SpeechService.instance,
      builder: (_, __) {
        final speech = SpeechService.instance;
        final active = speech.activeKey == SpeechService.keyFor(text, language);
        return InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => speech.toggle(text, language),
          child: Padding(
            padding: const EdgeInsets.all(2),
            child: active && speech.loading
                ? SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.cyan))
                : Icon(active ? Icons.stop_circle_outlined : Icons.volume_up_outlined, size: 18, color: AppColors.cyan,
                    semanticLabel: active ? 'Stop' : 'Listen in ${Languages.name(language)}'),
          ),
        );
      },
    );
  }
}

/// A bottom menu that grows to fit its options (up to 90% of the screen) and
/// scrolls when there are more -- so on small phones or with large system
/// text no option is ever hidden below the edge. For sheets whose content is
/// a Column / shrink-wrapped list (not ones with their own Expanded list).
Future<T?> showNtSheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  Color? backgroundColor,
  ShapeBorder? shape,
  bool showDragHandle = false,
  bool isDismissible = true,
  bool useRootNavigator = false,
}) {
  return showModalBottomSheet<T>(
    context: context,
    backgroundColor: backgroundColor,
    shape: shape,
    showDragHandle: showDragHandle,
    isDismissible: isDismissible,
    useRootNavigator: useRootNavigator,
    isScrollControlled: true,
    constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.9),
    builder: (sheetContext) => SingleChildScrollView(child: builder(sheetContext)),
  );
}

/// One tile of an attach / share grid (Gallery, Camera, Document ...): the
/// same calm blue for every tile, so the sheet reads as one set.
class NtSheetTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const NtSheetTile({super.key, required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(16),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(color: AppColors.blueTint, borderRadius: BorderRadius.circular(18)),
            child: Icon(icon, color: AppColors.cyan, size: 26),
          ),
          const SizedBox(height: 8),
          Text(label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              // A one-word label under an icon: grows with phone text, but at
              // most 1.6x so the square grid cell never overflows.
              textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.6),
              style: TextStyle(color: AppColors.ink, fontSize: NtType.small, fontWeight: FontWeight.w500)),
        ]),
      ),
    );
  }
}

/// "Listen" row for a message's long-press menu (null when there is nothing
/// to read, or the language can't be read aloud yet).
Widget? ntListenMenuTile(BuildContext sheetContext, String text, String language) {
  if (text.trim().isEmpty || !Languages.canSpeak(language)) return null;
  return ListTile(
    leading: Icon(Icons.volume_up_outlined, color: AppColors.cyan),
    title: Text('Listen', style: TextStyle(color: AppColors.ink)),
    subtitle: Text(Languages.name(language), style: TextStyle(color: AppColors.textSecondary)),
    onTap: () {
      Navigator.pop(sheetContext);
      SpeechService.instance.toggle(text, language);
    },
  );
}

/// What "Listen" reads for a message: my own text as I wrote it; someone
/// else's in my language when it was translated.
({String text, String language}) ntListenTarget(Map<String, dynamic> m, {required bool isOwn, required String myLanguage}) {
  final original = m['originalContent']?.toString() ?? '';
  final originalLang = m['originalLanguage']?.toString() ?? myLanguage;
  if (isOwn) return (text: original, language: originalLang);
  final shown = m['displayContent']?.toString() ?? original;
  final translated = shown != original && m['originalLanguage'] != null;
  return (text: shown, language: translated ? (m['displayLanguage']?.toString() ?? myLanguage) : originalLang);
}

/// True for a message that is just 1-3 emojis (shown big, without a bubble).
bool isEmojiOnly(String text) {
  final t = text.replaceAll(RegExp(r'\s'), '');
  if (t.isEmpty) return false;
  final clusters = t.characters.toList();
  if (clusters.length > 3) return false;
  final emoji = RegExp(r'^(\p{Extended_Pictographic}|\p{Regional_Indicator})', unicode: true);
  return clusters.every((c) => emoji.hasMatch(c) && !RegExp(r'^[0-9#*]').hasMatch(c));
}

/// Emoji keyboard styled to match the app in light and dark.
Config ntEmojiConfig() => Config(
      height: 300,
      emojiViewConfig: EmojiViewConfig(
        columns: 8,
        emojiSizeMax: 30,
        backgroundColor: AppColors.background,
        recentsLimit: 32,
        verticalSpacing: 2,
        horizontalSpacing: 2,
        gridPadding: const EdgeInsets.symmetric(horizontal: 8),
        noRecents: Text('Emojis you use will show up here', style: TextStyle(color: AppColors.textMuted, fontSize: 14)),
      ),
      skinToneConfig: SkinToneConfig(dialogBackgroundColor: AppColors.surface, indicatorColor: AppColors.textMuted),
      categoryViewConfig: CategoryViewConfig(
        backgroundColor: AppColors.background,
        indicatorColor: AppColors.cyan,
        iconColor: AppColors.textMuted,
        iconColorSelected: AppColors.cyan,
        backspaceColor: AppColors.cyan,
        dividerColor: AppColors.border,
      ),
      bottomActionBarConfig: BottomActionBarConfig(
        backgroundColor: AppColors.background,
        buttonColor: AppColors.background,
        buttonIconColor: AppColors.textMuted,
      ),
      searchViewConfig: SearchViewConfig(
        backgroundColor: AppColors.background,
        buttonIconColor: AppColors.textMuted,
        hintText: 'Search emoji',
      ),
    );

/// Compact, pill-shaped search fields (44 px, like WhatsApp) instead of the
/// tall form-field style. Spread into a search field's InputDecoration.
class NtSearch {
  static const padding = EdgeInsets.symmetric(vertical: 10);
  static OutlineInputBorder border(Color color, [double width = 1]) =>
      OutlineInputBorder(borderRadius: BorderRadius.circular(22), borderSide: BorderSide(color: color, width: width));
  static const iconBox = BoxConstraints(minWidth: 42, minHeight: 40);
}

/// "Today" / "Yesterday" / weekday / date divider between chat messages
/// from different days (like any messaging app). Returns null when
/// [current] is on the same day as [previous].
Widget? ntDayDivider(dynamic previous, dynamic current) {
  final cur = DateTime.tryParse('${current ?? ''}')?.toLocal();
  if (cur == null) return null;
  final prev = DateTime.tryParse('${previous ?? ''}')?.toLocal();
  if (prev != null && prev.year == cur.year && prev.month == cur.month && prev.day == cur.day) return null;
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(cur.year, cur.month, cur.day);
  final diff = today.difference(day).inDays;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  final label = diff == 0
      ? 'Today'
      : diff == 1
          ? 'Yesterday'
          : diff < 7
              ? weekdays[cur.weekday - 1]
              : '${cur.day} ${months[cur.month - 1]}${cur.year == now.year ? '' : ' ${cur.year}'}';
  return Padding(
    padding: const EdgeInsets.symmetric(vertical: 10),
    child: Center(
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
        decoration: BoxDecoration(color: AppColors.surfaceElevated, borderRadius: BorderRadius.circular(10)),
        child: Text(label, style: TextStyle(color: AppColors.textSecondary, fontSize: 12, fontWeight: FontWeight.w600)),
      ),
    ),
  );
}
/// The bottom tab bar style shared by the customer and business apps, so the
/// two always look the same: brand-blue selected tab on a soft blue pill.
NavigationBarThemeData ntNavigationBarTheme() {
  final selected = AppColors.cyan;
  final unselected = AppColors.textSecondary;
  return NavigationBarThemeData(
    backgroundColor: AppColors.background,
    indicatorColor: AppColors.blueTint,
    surfaceTintColor: Colors.transparent,
    elevation: 0,
    height: 70,
    labelTextStyle: WidgetStateProperty.resolveWith(
      (states) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 12,
        fontWeight: states.contains(WidgetState.selected) ? FontWeight.w600 : FontWeight.w500,
        color: states.contains(WidgetState.selected) ? selected : unselected,
      ),
    ),
    iconTheme: WidgetStateProperty.resolveWith(
      (states) => IconThemeData(size: 24, color: states.contains(WidgetState.selected) ? selected : unselected),
    ),
  );
}

/// Rounded search box used above lists (Chats, Calls, Customers).
class NtSearchField extends StatelessWidget {
  final TextEditingController controller;
  final String hint;
  final ValueChanged<String> onChanged;
  const NtSearchField({super.key, required this.controller, required this.hint, required this.onChanged});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 6),
        child: TextField(
          controller: controller,
          onChanged: onChanged,
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: hint,
            prefixIcon: Icon(Icons.search, color: AppColors.textSecondary),
            suffixIcon: ValueListenableBuilder(
              valueListenable: controller,
              builder: (_, value, __) => value.text.isEmpty
                  ? const SizedBox.shrink()
                  : IconButton(
                      icon: Icon(Icons.close, color: AppColors.textMuted),
                      tooltip: 'Clear search',
                      onPressed: () {
                        controller.clear();
                        onChanged('');
                      },
                    ),
            ),
            isDense: true,
            filled: true,
            fillColor: AppColors.surfaceElevated,
            contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide(color: AppColors.cyan, width: 1.5)),
          ),
        ),
      );
}

/// Filter pill: blue when chosen, with an optional count.
class NtFilterPill extends StatelessWidget {
  final String label;
  final bool selected;
  final int count;
  final IconData? icon;
  final VoidCallback onTap;
  const NtFilterPill({super.key, required this.label, required this.selected, required this.onTap, this.count = 0, this.icon});

  @override
  Widget build(BuildContext context) {
    // Selected = light tint + blue text (as WhatsApp/Arattai), not a solid block.
    final fg = selected ? (AppColors.isDark ? AppColors.cyan : AppColors.cyanDark) : AppColors.textSecondary;
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: Semantics(
        selected: selected,
        button: true,
        child: Material(
          color: selected ? AppColors.blueTint : AppColors.surface,
          shape: StadiumBorder(side: BorderSide(color: selected ? AppColors.blueTint : AppColors.border)),
          child: InkWell(
            customBorder: const StadiumBorder(),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                if (icon != null) ...[Icon(icon, size: 17, color: selected ? fg : AppColors.textSecondary), const SizedBox(width: 6)],
                Text(label, style: TextStyle(color: fg, fontSize: 14, fontWeight: selected ? FontWeight.w600 : FontWeight.w500)),
                if (count > 0) ...[
                  const SizedBox(width: 6),
                  Text(count > 99 ? '99+' : '$count', style: TextStyle(color: selected ? fg : AppColors.cyanDark, fontSize: 14, fontWeight: FontWeight.w500)),
                ],
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// "Your business" above a group of rows: quiet grey, sentence case.
class NtGroupLabel extends StatelessWidget {
  final String title;
  const NtGroupLabel(this.title, {super.key});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 20, 20, 6),
        child: Semantics(
          header: true,
          child: Text(title, style: TextStyle(color: AppColors.textSecondary, fontSize: 14, fontWeight: FontWeight.w500)),
        ),
      );
}

/// Menu row: plain grey line icon, title and one quiet line (Me, Neura AI, business Tools).
class NtMenuRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;
  final VoidCallback? onTap;
  final bool danger;
  const NtMenuRow({super.key, required this.icon, required this.title, this.subtitle, this.onTap, this.danger = false});

  @override
  Widget build(BuildContext context) {
    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
      minLeadingWidth: 40,
      leading: Icon(icon, color: danger ? AppColors.red : AppColors.textSecondary, size: 24),
      title: Text(title, style: TextStyle(color: danger ? AppColors.red : AppColors.ink, fontSize: 16, fontWeight: FontWeight.w500)),
      subtitle: subtitle == null ? null : Text(subtitle!, style: TextStyle(color: AppColors.textSecondary, fontSize: 14)),
      onTap: onTap,
    );
  }
}
