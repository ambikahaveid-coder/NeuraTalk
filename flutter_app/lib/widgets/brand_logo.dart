import 'package:flutter/material.dart';
import '../app_variant.dart';
import '../theme/app_theme.dart';

/// The NeuraTalk mark: blue ribbon "N" over two silver pills with voice bars
/// (assets/brand/logo_mark.svg rendered to PNG; source in docs/brand/).
class NeuraMark extends StatelessWidget {
  final double height;
  const NeuraMark({super.key, this.height = 40});

  @override
  Widget build(BuildContext context) {
    // The artwork is square.
    return Image.asset(
      'assets/brand/logo_mark.png',
      height: height,
      width: height,
      fit: BoxFit.contain,
      filterQuality: FilterQuality.medium,
      semanticLabel: 'NeuraTalk',
    );
  }
}

/// Mark + "NeuraTalk" wordmark, optionally with "BUSINESS" under it (Business app only).
/// Use [onDark] on navy backgrounds so "Neura" turns white.
class NeuraLogo extends StatelessWidget {
  final double size;
  final bool onDark;
  final bool tagline;
  final bool vertical;
  const NeuraLogo({super.key, this.size = 28, this.onDark = false, this.tagline = false, this.vertical = false});

  @override
  Widget build(BuildContext context) {
    final word = Text.rich(
      TextSpan(children: [
        TextSpan(text: 'Neura', style: TextStyle(color: onDark ? AppColors.onAccent : AppColors.ink)),
        TextSpan(text: 'Talk', style: TextStyle(color: AppColors.cyan)),
      ]),
      style: TextStyle(fontSize: size, fontWeight: FontWeight.w800, letterSpacing: -0.5, height: 1.1),
    );
    final text = Column(
      crossAxisAlignment: vertical ? CrossAxisAlignment.center : CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        word,
        // Only the Business app gets a word under the name; the main app's
        // name stands alone (a slogan there read like an advert).
        if (tagline && isBusinessApp) ...[
          SizedBox(height: size * 0.18),
          Text(
            'BUSINESS',
            style: TextStyle(
              color: onDark ? AppColors.onAccent.withValues(alpha: 0.75) : AppColors.textSecondary,
              fontSize: (size * 0.32).clamp(9, 16).toDouble(),
              fontWeight: FontWeight.w600,
              letterSpacing: size * 0.12,
            ),
          ),
        ],
      ],
    );
    if (vertical) {
      return Column(mainAxisSize: MainAxisSize.min, children: [NeuraMark(height: size * 2.6), SizedBox(height: size * 0.5), text]);
    }
    return Row(mainAxisSize: MainAxisSize.min, children: [NeuraMark(height: size * 1.15), SizedBox(width: size * 0.3), text]);
  }
}

/// Full-screen brand splash shown while the saved session is checked.
class BrandSplash extends StatelessWidget {
  const BrandSplash({super.key});

  @override
  Widget build(BuildContext context) {
    // Light: white fading to Ice Blue. Dark: night slate. Matches the Android
    // launch splash so there is no colour jump when Flutter takes over.
    final dark = AppColors.isDark;
    return Scaffold(
      backgroundColor: AppColors.background,
      body: DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: dark ? [AppColors.background, AppColors.backgroundMid] : const [Colors.white, AppColors.iceBlue],
          ),
        ),
        child: SafeArea(
          child: Column(
            children: [
              const Spacer(flex: 3),
              Center(child: NeuraLogo(size: 40, onDark: dark, tagline: true, vertical: true)),
              const Spacer(flex: 3),
              Text(
                'Talk · Translate · Call · Work\nwith AI',
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.5, fontWeight: FontWeight.w500),
              ),
              const SizedBox(height: 28),
              SizedBox(
                width: 120,
                child: LinearProgressIndicator(
                  minHeight: 3,
                  color: AppColors.cyan,
                  backgroundColor: AppColors.border,
                  borderRadius: const BorderRadius.all(Radius.circular(2)),
                ),
              ),
              const SizedBox(height: 40),
            ],
          ),
        ),
      ),
    );
  }
}
