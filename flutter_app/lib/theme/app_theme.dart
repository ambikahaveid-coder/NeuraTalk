import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// One set of colours for light or dark mode. Token names are the ones the
/// screens already use (see [AppColors]).
class _Palette {
  final Color background, backgroundMid, surface, surfaceElevated, border, borderBright;
  final Color accent, accentDark, blueTint;
  final Color ink, textSecondary, textMuted;
  const _Palette({
    required this.background,
    required this.backgroundMid,
    required this.surface,
    required this.surfaceElevated,
    required this.border,
    required this.borderBright,
    required this.accent,
    required this.accentDark,
    required this.blueTint,
    required this.ink,
    required this.textSecondary,
    required this.textMuted,
  });
}

// NeuraTalk design tokens (Dec 2026 brand): Primary Blue #2788F5, Light Blue
// #B9E0FF, Ice Blue #EAF5FF, Surface Gray #F3F6FA, Slate Gray #7B8CA3,
// Primary Text #26364B, White.
// Contrast on white: ink 12.3:1, textSecondary 6.0:1, textMuted 4.5:1.
// Primary Blue is 3.5:1 -- fine for buttons, icons and large text; small
// blue text should use accentDark (4.8:1).
const _light = _Palette(
  background: Color(0xFFFFFFFF),
  backgroundMid: Color(0xFFF3F6FA),
  surface: Color(0xFFFFFFFF),
  surfaceElevated: Color(0xFFF3F6FA),
  border: Color(0xFFE3EAF2),
  borderBright: Color(0xFFC9D5E3),
  accent: Color(0xFF2788F5),
  accentDark: Color(0xFF1A6FDB),
  blueTint: Color(0xFFEAF5FF),
  ink: Color(0xFF26364B),
  textSecondary: Color(0xFF52647C),
  textMuted: Color(0xFF66788F),
);

// Dark mode is its own night-slate palette (built from Primary Text #26364B),
// not an inverted light theme. Accent is lifted so blue text keeps 6:1+ on
// every dark surface.
const _dark = _Palette(
  background: Color(0xFF0F1724),
  backgroundMid: Color(0xFF131D2C),
  surface: Color(0xFF172233),
  surfaceElevated: Color(0xFF1E2B3F),
  border: Color(0xFF263549),
  borderBright: Color(0xFF35475F),
  accent: Color(0xFF4DA3FF),
  accentDark: Color(0xFF2788F5),
  blueTint: Color(0xFF16314F),
  ink: Color(0xFFEEF4FB),
  textSecondary: Color(0xFFB3C1D3),
  textMuted: Color(0xFF8D9DB2),
);

/// NeuraTalk colours. Most tokens follow light/dark mode (they are getters,
/// so widgets using them can't be `const`); brand colours that look the same
/// in both modes stay `const`.
///
/// `background`/`surface*` are page and card fills, `ink` is the main text
/// colour, `cyan` is the brand accent (NeuraTalk blue). Use `onAccent` for text
/// or icons drawn on an accent/red/green/navy fill.
class AppColors {
  static _Palette _p = _light;
  static bool get isDark => identical(_p, _dark);

  /// Called by [ThemeSync] when the effective brightness changes.
  static void setDark(bool dark) => _p = dark ? _dark : _light;

  static Color get background => _p.background;
  static Color get backgroundMid => _p.backgroundMid;
  static Color get surface => _p.surface;
  static Color get surfaceElevated => _p.surfaceElevated;
  static Color get border => _p.border;
  static Color get borderBright => _p.borderBright;

  /// Brand accent — NeuraTalk blue (buttons, links, selected tabs, icons).
  static Color get cyan => _p.accent;
  static Color get cyanDark => _p.accentDark;
  static Color get teal => _p.accent;
  static Color get blue => _p.accent;
  /// Light brand tint for own chat bubbles, selected chips and rows.
  static Color get blueTint => _p.blueTint;

  /// Main text / icon colour on page and card fills.
  static Color get ink => _p.ink;
  static Color get textPrimary => _p.ink;
  static Color get textSecondary => _p.textSecondary;
  static Color get textMuted => _p.textMuted;

  // Same in both modes.
  static const Color tealLight = Color(0xFF5DB4FF);
  /// Brand tokens that look the same in both modes.
  static const Color primaryBlue = Color(0xFF2788F5);
  static const Color lightBlue = Color(0xFFB9E0FF);
  static const Color iceBlue = Color(0xFFEAF5FF);
  static const Color slate = Color(0xFF7B8CA3);
  /// Night slate — call screen and other always-dark surfaces.
  static const Color navy = Color(0xFF0F1E35);
  static const Color navySoft = Color(0xFF1A2C47);
  static const Color onAccent = Color(0xFFFFFFFF);
  static const Color green = Color(0xFF16A34A);
  static const Color red = Color(0xFFE11D48);
  static const Color orange = Color(0xFFEA580C);
  static const Color purple = Color(0xFF6D4AFF);

  /// Logo ribbon gradient (sky → Primary Blue → deep blue).
  static const LinearGradient brandGradient = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [Color(0xFF5DB4FF), Color(0xFF2788F5), Color(0xFF1667D8)],
  );

  /// Flat Ice Blue fill for the Neura AI card and highlights. Kept as a
  /// "gradient" of one colour so every card stays flat without a fade.
  static LinearGradient get aiCardGradient => isDark
      ? const LinearGradient(colors: [Color(0xFF172A40), Color(0xFF172A40)])
      : const LinearGradient(colors: [Color(0xFFEAF5FF), Color(0xFFEAF5FF)]);
}

/// The user's Appearance choice (Light / Dark / System), saved on the device.
class ThemeController extends ChangeNotifier {
  static const _key = 'appearance_v1';
  ThemeMode _mode = ThemeMode.system;
  ThemeMode get mode => _mode;

  Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      _mode = switch (prefs.getString(_key)) { 'light' => ThemeMode.light, 'dark' => ThemeMode.dark, _ => ThemeMode.system };
      notifyListeners();
    } catch (_) {}
  }

  Future<void> setMode(ThemeMode mode) async {
    _mode = mode;
    notifyListeners();
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_key, mode.name);
    } catch (_) {}
  }
}

/// Keeps [AppColors] in step with the theme MaterialApp is showing, and
/// rebuilds every screen when light/dark changes (screens read AppColors
/// directly, so they don't rebuild on a Theme change by themselves).
class ThemeSync extends StatefulWidget {
  final Widget child;
  const ThemeSync({super.key, required this.child});

  @override
  State<ThemeSync> createState() => _ThemeSyncState();
}

class _ThemeSyncState extends State<ThemeSync> {
  bool? _dark;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final dark = Theme.of(context).brightness == Brightness.dark;
    if (_dark == dark) return;
    final changed = _dark != null;
    _dark = dark;
    AppColors.setDark(dark);
    if (changed) {
      void rebuild(Element e) {
        e.markNeedsBuild();
        e.visitChildren(rebuild);
      }
      (context as Element).visitChildren(rebuild);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Android 15+ draws every app edge to edge and Android 16 removed the
    // opt-out, so the phone's own buttons/gesture bar sat on top of anything
    // at the bottom of a screen (the chat message box was hidden). Keep all
    // screens -- and their bottom sheets -- above it, with the strip behind
    // the buttons in the app's background colour. SafeArea also removes this
    // padding for everything below, so nothing gets padded twice.
    final dark = Theme.of(context).brightness == Brightness.dark;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle(
        systemNavigationBarColor: Colors.transparent,
        systemNavigationBarDividerColor: Colors.transparent,
        systemNavigationBarContrastEnforced: false,
        systemNavigationBarIconBrightness: dark ? Brightness.light : Brightness.dark,
      ),
      child: ColoredBox(
        color: Theme.of(context).scaffoldBackgroundColor,
        child: SafeArea(top: false, left: false, right: false, child: widget.child),
      ),
    );
  }
}

class AppTheme {
  static ThemeData get light => _build(_light, Brightness.light);
  static ThemeData get dark => _build(_dark, Brightness.dark);

  static ThemeData _build(_Palette p, Brightness brightness) {
    final isDark = brightness == Brightness.dark;
    // Small blue text (links, text buttons) uses the deeper blue on light
    // backgrounds so it reads at 4.8:1.
    final link = isDark ? p.accent : p.accentDark;
    TextStyle t(double size, FontWeight weight, Color color) =>
        TextStyle(fontFamily: 'Inter', fontSize: size, fontWeight: weight, color: color);
    return ThemeData(
      brightness: brightness,
      scaffoldBackgroundColor: p.background,
      primaryColor: p.accent,
      colorScheme: ColorScheme.fromSeed(
        seedColor: p.accent,
        brightness: brightness,
        primary: p.accent,
        onPrimary: AppColors.onAccent,
        secondary: p.accent,
        onSecondary: AppColors.onAccent,
        // Soft blue: tonal buttons and selected segments.
        secondaryContainer: p.blueTint,
        onSecondaryContainer: isDark ? p.ink : p.accentDark,
        surface: p.surface,
        onSurface: p.ink,
        error: AppColors.red,
        outline: p.border,
      ),
      fontFamily: 'Inter',
      appBarTheme: AppBarTheme(
        backgroundColor: p.background,
        foregroundColor: p.ink,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 1,
        centerTitle: false,
        systemOverlayStyle: isDark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
        // Calm medium weight, like WhatsApp/Arattai page titles (not bold).
        titleTextStyle: t(22, FontWeight.w500, p.ink),
        iconTheme: IconThemeData(color: p.ink, size: 26),
      ),
      dividerTheme: DividerThemeData(color: p.border, thickness: 1),
      // Flat cards everywhere, same as NtCard: no shadow, a light border.
      cardTheme: CardThemeData(
        color: p.surface,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        margin: const EdgeInsets.symmetric(vertical: 4),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: p.border)),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: p.surface,
        surfaceTintColor: Colors.transparent,
        titleTextStyle: t(20, FontWeight.w600, p.ink),
        contentTextStyle: t(16, FontWeight.w400, p.textSecondary),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: p.surface,
        surfaceTintColor: Colors.transparent,
        dragHandleColor: p.borderBright,
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: p.surface,
        surfaceTintColor: Colors.transparent,
        textStyle: t(16, FontWeight.w400, p.ink),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: isDark ? p.surfaceElevated : p.ink,
        contentTextStyle: t(15, FontWeight.w400, isDark ? p.ink : AppColors.onAccent),
        behavior: SnackBarBehavior.floating,
      ),
      listTileTheme: ListTileThemeData(
        iconColor: p.textSecondary,
        textColor: p.ink,
        titleTextStyle: t(17, FontWeight.w500, p.ink),
        subtitleTextStyle: t(15, FontWeight.w400, p.textSecondary),
      ),
      // Slightly larger than Material defaults for readability (elderly users).
      textTheme: TextTheme(
        headlineLarge: t(32, FontWeight.w600, p.ink),
        headlineMedium: t(24, FontWeight.w600, p.ink),
        titleLarge: t(20, FontWeight.w600, p.ink),
        titleMedium: t(17, FontWeight.w500, p.ink),
        bodyLarge: t(17, FontWeight.w400, p.ink),
        bodyMedium: t(15, FontWeight.w400, p.textSecondary),
        bodySmall: t(13, FontWeight.w400, p.textMuted),
        labelLarge: t(16, FontWeight.w600, p.ink),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: p.surfaceElevated,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.border)),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.border)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.accent, width: 2)),
        hintStyle: t(16, FontWeight.w400, p.textMuted),
        labelStyle: t(16, FontWeight.w400, p.textSecondary),
        prefixIconColor: p.textMuted,
        suffixIconColor: p.textMuted,
        contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: p.accent,
          foregroundColor: AppColors.onAccent,
          disabledBackgroundColor: p.surfaceElevated,
          disabledForegroundColor: p.textMuted,
          minimumSize: const Size(double.infinity, 56),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          textStyle: const TextStyle(fontFamily: 'Inter', fontSize: 17, fontWeight: FontWeight.w600),
          elevation: 0,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: link,
          side: BorderSide(color: p.borderBright),
          textStyle: const TextStyle(fontFamily: 'Inter', fontSize: 16, fontWeight: FontWeight.w600),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: link,
          textStyle: const TextStyle(fontFamily: 'Inter', fontSize: 16, fontWeight: FontWeight.w600),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: ButtonStyle(
          textStyle: WidgetStatePropertyAll(const TextStyle(fontFamily: 'Inter', fontSize: 16, fontWeight: FontWeight.w600)),
          minimumSize: const WidgetStatePropertyAll(Size(64, 46)),
        ),
      ),
      floatingActionButtonTheme: FloatingActionButtonThemeData(
        backgroundColor: p.accent,
        foregroundColor: AppColors.onAccent,
        elevation: 2,
        // Rounded square, the Android standard WhatsApp and Arattai use.
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        extendedTextStyle: const TextStyle(fontFamily: 'Inter', fontSize: 16, fontWeight: FontWeight.w600),
      ),
      tabBarTheme: TabBarThemeData(
        labelColor: link,
        unselectedLabelColor: p.textSecondary,
        indicatorColor: p.accent,
        dividerColor: p.border,
        labelStyle: const TextStyle(fontFamily: 'Inter', fontSize: 15.5, fontWeight: FontWeight.w600),
        unselectedLabelStyle: const TextStyle(fontFamily: 'Inter', fontSize: 15.5, fontWeight: FontWeight.w600),
      ),
      // Same pills as the filters on Chats and Calls.
      chipTheme: ChipThemeData(
        backgroundColor: p.surface,
        selectedColor: p.accent,
        checkmarkColor: AppColors.onAccent,
        side: WidgetStateBorderSide.resolveWith((s) => BorderSide(color: s.contains(WidgetState.selected) ? p.accent : p.border)),
        shape: const StadiumBorder(),
        labelStyle: TextStyle(
          fontFamily: 'Inter',
          fontSize: 14.5,
          fontWeight: FontWeight.w600,
          color: WidgetStateColor.resolveWith((s) => s.contains(WidgetState.selected) ? AppColors.onAccent : p.ink),
        ),
        showCheckmark: false,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? AppColors.onAccent : p.textMuted),
        trackColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? p.accent : p.surfaceElevated),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(color: p.accent),
      useMaterial3: true,
    );
  }
}

/// Chat bubble fills shared by 1:1, group and business chats.
class ChatBubbleColors {
  /// My messages: soft Light Blue (dark: deep blue).
  static Color get own => AppColors.isDark ? const Color(0xFF1B3A5E) : const Color(0xFFD6EBFF);
  /// The translation card under a message: Ice Blue.
  static Color get translation => AppColors.isDark ? const Color(0xFF16314F) : AppColors.iceBlue;
  /// Soft lift for the other person's white bubbles (light mode only).
  static const List<BoxShadow> shadow = [BoxShadow(color: Color(0x14274B7A), blurRadius: 10, offset: Offset(0, 2))];
}
