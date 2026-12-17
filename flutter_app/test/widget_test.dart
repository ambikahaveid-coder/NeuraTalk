import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neuratalk/screens/language_preferences_screen.dart';
import 'package:neuratalk/screens/login_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:neuratalk/theme/app_theme.dart';

void main() {
  group('LoginScreen — phone step', () {
    testWidgets('opens directly on the phone number step', (tester) async {
      await tester.pumpWidget(MaterialApp(theme: AppTheme.light, home: const LoginScreen()));

      expect(find.text('Welcome'), findsOneWidget);
      expect(find.text('Continue'), findsOneWidget);
      expect(find.byType(TextField), findsOneWidget);
    });

    testWidgets('rejects a number that is not 10 digits without calling the server', (tester) async {
      await tester.pumpWidget(MaterialApp(theme: AppTheme.light, home: const LoginScreen()));

      await tester.enterText(find.byType(TextField), '12345');
      await tester.tap(find.text('Continue'));
      await tester.pump();

      expect(find.text('Enter a valid 10-digit mobile number'), findsOneWidget);
    });

    testWidgets('asks for a number when the field is empty', (tester) async {
      await tester.pumpWidget(MaterialApp(theme: AppTheme.light, home: const LoginScreen()));

      await tester.tap(find.text('Continue'));
      await tester.pump();

      expect(find.text('Enter your phone number'), findsOneWidget);
    });
  });

  group('LoginScreen — language picker', () {
    testWidgets('picking a language shows it and saves it for after sign-in', (tester) async {
      SharedPreferences.setMockInitialValues({});
      await tester.pumpWidget(MaterialApp(theme: AppTheme.light, home: const LoginScreen()));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('login-language')), findsOneWidget);
      await tester.tap(find.byKey(const Key('login-language')));
      await tester.pumpAndSettle();

      expect(find.text('Your language'), findsOneWidget);
      await tester.ensureVisible(find.byKey(const Key('login-lang-te')));
      await tester.tap(find.byKey(const Key('login-lang-te')));
      await tester.pumpAndSettle();

      expect(find.text('Your language'), findsNothing);
      expect(await LanguagePreferencesScreen.pendingChoice(), 'te');
    });

    testWidgets('a choice saved earlier is shown when the screen opens', (tester) async {
      SharedPreferences.setMockInitialValues({'language_pending_v1': 'hi'});
      await tester.pumpWidget(MaterialApp(theme: AppTheme.light, home: const LoginScreen()));
      await tester.pumpAndSettle();

      final pill = find.byKey(const Key('login-language'));
      expect(find.descendant(of: pill, matching: find.text('Language')), findsNothing);
    });
  });
}
