import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neuratalk/models/call_session.dart';
import 'package:neuratalk/widgets/call_ui.dart';

CallSession _session(Map<String, dynamic>? metadata) => CallSession(
      callId: 'c1',
      livekitUrl: 'wss://x',
      livekitToken: metadata == null ? 'not-a-token' : 'h.${base64Url.encode(utf8.encode(jsonEncode({'metadata': jsonEncode(metadata)}))).replaceAll('=', '')}.s',
      callType: 'voice',
      remoteName: 'Ravi',
    );

void main() {
  test('translationOn follows what the server put in the room pass', () {
    expect(_session({'language': 'te', 'translationMode': 'voice'}).translationOn, isTrue);
    expect(_session({'language': 'te', 'translationMode': 'off'}).translationOn, isFalse);
    expect(_session({'language': 'te'}).translationOn, isNull);
    expect(_session(null).translationOn, isNull);
  });

  Future<List<String>> show(WidgetTester tester, {
    Size size = const Size(320, 568),
    double textScale = 1,
    bool connected = true,
    bool video = false,
    bool captions = false,
    bool? translationOn = true,
    bool aiVoice = false,
    String? error,
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final taps = <String>[];
    VoidCallback? on(String n) => connected ? () => taps.add(n) : null;
    await tester.pumpWidget(MaterialApp(
      builder: (c, w) => MediaQuery(data: MediaQuery.of(c).copyWith(textScaler: TextScaler.linear(textScale)), child: w!),
      home: Scaffold(
        body: CallView(
          name: 'Venkata Subrahmanyam Ravi Kumar Chowdary',
          isVideo: video,
          videoOn: video,
          elapsed: connected ? '1:04:12' : null,
          status: 'Ringing…',
          ringing: !connected,
          error: error,
          myLanguage: connected ? 'en' : null,
          theirLanguage: connected ? 'te' : null,
          translationOn: translationOn,
          aiVoice: aiVoice,
          captionsOn: captions,
          lines: captions ? [for (var i = 0; i < 4; i++) (original: 'Nenu repu vastanu. ' * 4, translated: 'I will come tomorrow. ' * 4, partial: i == 3)] : const [],
          remoteVideo: video ? const ColoredBox(color: Colors.grey) : null,
          selfVideo: video ? const ColoredBox(color: Colors.blue) : null,
          onMute: on('mute'), onSpeaker: on('speaker'), onVideo: on('camera'), onLanguage: on('language'),
          onHoldTap: on('hold'), onShareScreen: on('share'), onFlipCamera: on('flip'),
          onCaptions: () => taps.add('captions'), onEnd: () => taps.add('end'),
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 50));
    expect(tester.takeException(), isNull);
    return taps;
  }

  testWidgets('voice call: every button does its own job', (tester) async {
    final taps = await show(tester, size: const Size(411, 890));
    for (final label in ['Mute', 'Speaker', 'English', 'End']) {
      await tester.tap(find.descendant(of: find.widgetWithText(CallButton, label), matching: find.byType(InkWell)));
    }
    for (final label in ['Captions', 'Hold', 'Share']) {
      await tester.tap(find.text(label));
    }
    expect(taps, ['mute', 'speaker', 'language', 'end', 'captions', 'hold', 'share']);
  });

  testWidgets('video call: camera, flip and speaker', (tester) async {
    final taps = await show(tester, size: const Size(411, 890), video: true);
    await tester.tap(find.descendant(of: find.widgetWithText(CallButton, 'Camera'), matching: find.byType(InkWell)));
    await tester.tap(find.text('Flip'));
    await tester.tap(find.text('Speaker'));
    expect(taps, ['camera', 'flip', 'speaker']);
    expect(find.text('Hold'), findsNothing);
  });

  testWidgets('while ringing only End and Captions work', (tester) async {
    final taps = await show(tester, connected: false);
    expect(find.text('Ringing…'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.mic), warnIfMissed: false);
    await tester.tap(find.byIcon(Icons.translate), warnIfMissed: false);
    await tester.tap(find.byIcon(Icons.call_end));
    expect(taps, ['end']);
  });

  testWidgets('says the truth about translation', (tester) async {
    await show(tester, translationOn: false);
    expect(find.text('No translation on this call'), findsOneWidget);
    await show(tester);
    expect(find.text('AI translation is on'), findsOneWidget);
    await show(tester, aiVoice: true);
    expect(find.text('You hear an AI-generated translated voice'), findsOneWidget);
    await show(tester, captions: true);
    expect(find.byKey(const Key('ai-voice-label')), findsOneWidget);
  });

  testWidgets('fits small phones and large text without overflow', (tester) async {
    for (final scale in [1.0, 1.3]) {
      for (final video in [false, true]) {
        for (final captions in [false, true]) {
          await show(tester, textScale: scale, video: video, captions: captions);
        }
      }
      await show(tester, textScale: scale, connected: false, error: 'Microphone permission is required to make calls.');
    }
  });
}
