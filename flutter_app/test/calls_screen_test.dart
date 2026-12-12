import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:neuratalk/screens/calls_screen.dart';
import 'package:neuratalk/services/call_service.dart';
import 'package:neuratalk/theme/app_theme.dart';
import 'package:provider/provider.dart';

Map<String, dynamic> _call(String id, {String? name, String? phone, int? userId, String direction = 'incoming', String outcome = 'answered', String join = 'app_to_app', String? callee}) => {
      'callId': id, 'callType': 'voice', 'joinMethod': join, 'direction': direction, 'outcome': outcome, 'calleeIdentifier': callee,
      'remoteName': name, 'remotePhone': phone, 'remoteUserId': userId, 'createdAt': DateTime.now().toIso8601String(), 'durationSeconds': outcome == 'answered' ? 65 : null,
    };

void main() {
  Future<void> open(WidgetTester tester, Future<void> Function() body) => http.runWithClient(() async {
        tester.view.physicalSize = const Size(411, 900);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(ChangeNotifierProvider(
          create: (_) => CallService(),
          child: MaterialApp(theme: AppTheme.light, home: const CallsScreen()),
        ));
        for (var i = 0; i < 4; i++) {
          await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 100)));
          await tester.pump();
        }
        await body();
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 1));
      }, () => MockClient((req) async => http.Response(jsonEncode({'calls': [
            _call('1', name: 'Ravi', phone: '+919812300011', direction: 'outgoing'),
            _call('2', name: 'Sushma', userId: 7, outcome: 'missed'),
            _call('3', phone: '5,7', callee: '5,7', direction: 'outgoing', join: 'conference'),
          ]}), 200, headers: {'content-type': 'application/json'})));

  testWidgets('filters, search, group calls and call-back buttons', (tester) => open(tester, () async {
        expect(find.text('Today'), findsOneWidget);
        expect(find.text('Group call'), findsOneWidget, reason: 'not the list of user ids');
        // Ravi by number and Sushma by NeuraTalk id; a group has nobody to call back.
        expect(find.byTooltip('Call back'), findsNWidgets(2));

        await tester.tap(find.text('Missed'));
        await tester.pump();
        expect(find.text('Sushma'), findsOneWidget);
        expect(find.text('Ravi'), findsNothing);
        await tester.tap(find.text('Incoming'));
        await tester.pump();
        expect(find.text('No incoming calls'), findsOneWidget);
        await tester.tap(find.text('All'));
        await tester.enterText(find.byType(TextField), '98123');
        await tester.pump();
        expect(find.text('Ravi'), findsOneWidget);
        expect(find.text('Sushma'), findsNothing);
      }));

  // DIALPAD_OUT=<png> also saves a picture of the dial pad.
  testWidgets('dial pad types and deletes', (tester) => open(tester, () async {
        await tester.tap(find.byType(FloatingActionButton));
        await tester.pumpAndSettle();
        for (final d in ['9', '8', '1', '2']) {
          await tester.tap(find.text(d).last);
        }
        await tester.pump();
        expect(find.text('+91 9812'), findsOneWidget);
        final out = Platform.environment['DIALPAD_OUT'];
        if (out != null) await expectLater(find.byType(MaterialApp), matchesGoldenFile(out));
        await tester.tap(find.bySemanticsLabel('Delete'));
        await tester.pump();
        expect(find.text('+91 981'), findsOneWidget);
        await tester.tap(find.byIcon(Icons.call).last);
        await tester.pump();
        expect(find.text('Invalid phone number.'), findsOneWidget);
      }));
}
