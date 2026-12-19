// Screenshots of the real screens with real-shaped data, for design review.
// Not part of CI: runs only when UI_FIXTURES is set.
//   UI_FIXTURES=<json> PREVIEW_OUT=<dir> [ONLY=a,b] flutter test test/ui_audit --update-goldens
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:neuratalk/providers/auth_provider.dart';
import 'package:neuratalk/providers/group_chat_provider.dart';
import 'package:neuratalk/providers/personal_chat_provider.dart';
import 'package:neuratalk/services/api_service.dart';
import 'package:neuratalk/services/call_service.dart';
import 'package:neuratalk/services/sim_binding.dart';
import 'package:neuratalk/theme/app_theme.dart';
import 'package:neuratalk/screens/main_shell.dart';
import 'package:neuratalk/screens/business_messages_screen.dart';
import 'package:neuratalk/screens/conversation_screen.dart';
import 'package:neuratalk/screens/group_conversation_screen.dart';
import 'package:neuratalk/screens/calls_screen.dart';
import 'package:neuratalk/screens/incoming_call_screen.dart';
import 'package:neuratalk/models/call_session.dart';
import 'package:neuratalk/widgets/call_ui.dart';
import 'package:neuratalk/screens/call_links_screen.dart';
import 'package:neuratalk/widgets/chat_event.dart';
import 'package:neuratalk/services/passkeys.dart';
import 'package:neuratalk/screens/status_extras.dart';
import 'package:neuratalk/screens/updates_screen.dart';
import 'package:neuratalk/screens/settings_screen.dart';
import 'package:neuratalk/screens/ai_hub_screen.dart';
import 'package:neuratalk/screens/wallet_screen.dart';
import 'package:neuratalk/screens/login_screen.dart';
import 'package:neuratalk/screens/onboarding_screen.dart';
import 'package:neuratalk/business/business_shell.dart';
import 'package:neuratalk/business/business_account.dart';
import 'package:neuratalk/business/business_invoices_screen.dart';
import 'package:neuratalk/business/business_catalog_screen.dart';
import 'package:neuratalk/business/business_orders_screen.dart';
import 'package:neuratalk/business/business_credits_screen.dart';
import 'package:neuratalk/business/business_groups_screen.dart';
import 'package:neuratalk/business/business_tools_screen.dart';
import 'package:neuratalk/business/business_profile_screen.dart';
import 'package:neuratalk/business/business_verification_screen.dart';
import 'package:neuratalk/business/business_broadcasts_screen.dart';
import 'package:neuratalk/screens/contacts_screen.dart';
import 'package:neuratalk/screens/group_info_screen.dart';
import 'package:neuratalk/screens/profile_screen.dart';
import 'package:neuratalk/screens/privacy_screen.dart';
import 'package:neuratalk/screens/notifications_settings_screen.dart';
import 'package:neuratalk/screens/linked_devices_screen.dart';
import 'package:neuratalk/screens/translation_settings_screen.dart';
import 'package:neuratalk/screens/language_preferences_screen.dart';
import 'package:neuratalk/screens/face_to_face_screen.dart';
import 'package:neuratalk/screens/transcript_history_screen.dart';
import 'package:neuratalk/screens/create_group_screen.dart';
import 'package:neuratalk/screens/user_discovery_screen.dart';
import 'package:neuratalk/screens/edit_profile_screen.dart';
import 'package:neuratalk/screens/blocked_contacts_screen.dart';
import 'package:neuratalk/screens/calls_settings_screen.dart';
import 'package:neuratalk/screens/voice_clone_screen.dart';
import 'package:neuratalk/screens/communities_screen.dart';
import 'package:neuratalk/screens/assistant_screen.dart';
import 'package:neuratalk/screens/chat_screen.dart';
import 'package:neuratalk/screens/contact_info_screen.dart';
import 'store_assets.dart';

final _fixturesPath = Platform.environment['UI_FIXTURES'];
final _out = Platform.environment['PREVIEW_OUT'] ?? 'build/ui_audit';
// SMALL=1: a small 360x640 dp phone. TEXT_SCALE=1.3: large system text.
final _small = Platform.environment['SMALL'] == '1';
final _textScale = double.tryParse(Platform.environment['TEXT_SCALE'] ?? '') ?? 1.0;
// SIZE=393x873: any phone size in dp (wins over SMALL).
final _sizeDp = (() {
  final m = RegExp(r'^(\d+)x(\d+)$').firstMatch(Platform.environment['SIZE'] ?? '');
  return m == null ? null : Size(double.parse(m[1]!), double.parse(m[2]!));
})();
final _only = (Platform.environment['ONLY'] ?? '').split(',').where((s) => s.isNotEmpty).toSet();

Future<void> _loadFonts() async {
  Future<void> family(String name, List<String> files) async {
    final loader = FontLoader(name);
    for (final f in files) {
      final bytes = File(f).readAsBytesSync();
      loader.addFont(Future.value(ByteData.view(Uint8List.fromList(bytes).buffer)));
    }
    await loader.load();
  }
  const fonts = 'assets/fonts';
  final fontDir = Platform.environment['UI_FONTS'] ?? '';
  final indic = ['$fontDir/NotoSansTelugu-Regular.ttf', '$fontDir/NotoSansDevanagari-Regular.ttf'].where((f) => File(f).existsSync()).toList();
  final emoji = ['C:/Windows/Fonts/seguiemj.ttf'].where((f) => File(f).existsSync()).toList();
  await family('Inter', [
    '$fonts/Inter-Regular.ttf', '$fonts/Inter-Medium.ttf', '$fonts/Inter-SemiBold.ttf', '$fonts/Inter-Bold.ttf', '$fonts/Inter-ExtraBold.ttf',
    ...indic, ...emoji,
  ]);
  final emojiFont = '$fontDir/NotoEmoji.ttf';
  if (File(emojiFont).existsSync()) await family('NotoEmoji', [emojiFont]);
  for (final f in indic) {
    await family(f.contains('Telugu') ? 'NotoTelugu' : 'NotoDeva', [f]);
  }
  await family('MaterialIcons', ['C:/flutter/bin/cache/artifacts/material_fonts/materialicons-regular.otf']);
  await family('Roboto', ['C:/flutter/bin/cache/artifacts/material_fonts/roboto-regular.ttf', ...indic, ...emoji]);
}

/// Text styles inherit these fallbacks through DefaultTextStyle, so Telugu and
/// Hindi render in screenshots the way the phone's system fonts render them.
ThemeData withIndicFallback(ThemeData t) {
  const fb = ['NotoTelugu', 'NotoDeva', 'NotoEmoji'];
  TextStyle? f(TextStyle? x) => x?.copyWith(fontFamilyFallback: fb);
  return t.copyWith(
    textTheme: t.textTheme.apply(fontFamilyFallback: fb),
    primaryTextTheme: t.primaryTextTheme.apply(fontFamilyFallback: fb),
    listTileTheme: t.listTileTheme.copyWith(titleTextStyle: f(t.listTileTheme.titleTextStyle), subtitleTextStyle: f(t.listTileTheme.subtitleTextStyle)),
    // The test engine draws FAB shadows as a black ring; phones draw a soft shadow.
    floatingActionButtonTheme: t.floatingActionButtonTheme.copyWith(elevation: 0, focusElevation: 0, hoverElevation: 0, highlightElevation: 0),
  );
}

http.Client _client(Map<String, dynamic> data) => MockClient((req) async {
      final key = req.url.path + (req.url.hasQuery ? '?${req.url.query}' : '');
      final body = data[key] ?? data[req.url.path];
      if (body != null) return http.Response(jsonEncode(body), 200, headers: {'content-type': 'application/json; charset=utf-8'});
      if (req.method != 'GET') return http.Response('{"success":true}', 200, headers: {'content-type': 'application/json'});
      // Unknown list endpoints: empty, like a new account.
      return http.Response('{"success":true}', 200, headers: {'content-type': 'application/json'});
    });

Future<void> _shot(WidgetTester tester, String name, Widget screen, Map<String, dynamic> data, Map<String, dynamic> me,
    {bool dark = false, int settleMs = 1500, String? caption}) async {
  if (_only.isNotEmpty && !_only.contains(name)) return;
  await http.runWithClient(() async {
    // Store screenshots: 1080x1920 (16:9), the phone screen under a heading.
    tester.view.physicalSize = caption != null
        ? const Size(1080, 1920)
        : _sizeDp != null
            ? _sizeDp! * 2.625
            : _small ? const Size(945, 1680) : const Size(1080, 2340);
    tester.view.devicePixelRatio = 2.625;
    final auth = AuthProvider();
    await tester.runAsync(() async {
      await ApiService.saveToken('ui-audit');
      await auth.completeWebLogin('ui-audit', me);
    });
    await tester.pumpWidget(MultiProvider(
      providers: [
        ChangeNotifierProvider.value(value: auth),
        ChangeNotifierProvider(create: (_) => CallService(), lazy: false),
        ChangeNotifierProvider(create: (_) => PersonalChatProvider()),
        ChangeNotifierProvider(create: (_) => GroupChatProvider()),
        ChangeNotifierProvider(create: (_) => ThemeController()),
      ],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: withIndicFallback(AppTheme.light),
        darkTheme: withIndicFallback(AppTheme.dark),
        themeMode: dark ? ThemeMode.dark : ThemeMode.light,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(_textScale)),
          child: ThemeSync(child: caption == null ? child! : StoreFrame(caption: caption, child: child!)),
        ),
        home: screen,
      ),
    ));
    for (var i = 0; i < 6; i++) {
      await tester.runAsync(() => Future.delayed(Duration(milliseconds: settleMs ~/ 6)));
      await tester.pump(const Duration(milliseconds: 200));
    }
    await expectLater(find.byType(MaterialApp), matchesGoldenFile(caption == null ? '$_out/${name}_${dark ? 'dark' : 'light'}.png' : '$_out/store_$name.png'));
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }, () => _client(data));
}

void main() {
  if (_fixturesPath == null) {
    test('ui audit skipped (set UI_FIXTURES)', () {});
    return;
  }
  final fx = jsonDecode(File(_fixturesPath!).readAsStringSync()) as Map<String, dynamic>;
  final kiran = Map<String, dynamic>.from(fx['kiran'] as Map);
  final biz = Map<String, dynamic>.from(fx['business'] as Map);
  final ids = Map<String, dynamic>.from(fx['ids'] as Map);
  final kiranMe = Map<String, dynamic>.from(kiran['/api/auth/me'] as Map);
  final bizMe = Map<String, dynamic>.from(biz['/api/auth/me'] as Map);
  final thread1 = Map<String, dynamic>.from((kiran['/api/personal-chats/${ids['thread1']}'] as Map)['thread'] as Map);

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    SharedPreferences.setMockInitialValues({'onboarding_done': true, 'voice_learning_asked_v2': true, 'language_chosen_v1': true, 'call_readiness_asked_v1': true});
    const storage = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
    final store = <String, String>{};
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('flutter_ringtone_player'), (_) async => null);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(storage, (call) async {
      final args = (call.arguments as Map?) ?? {};
      switch (call.method) {
        case 'write': store[args['key'] as String] = args['value'] as String; return null;
        case 'read': return store[args['key']];
        case 'delete': store.remove(args['key']); return null;
        case 'readAll': return store;
        case 'containsKey': return store.containsKey(args['key']);
        default: return null;
      }
    });
    await _loadFonts();
  });

  final screens = <String, (Widget, Map<String, dynamic>, Map<String, dynamic>)>{
    'chats': (const MainShell(), kiran, kiranMe),
    'sim_banner': (Builder(builder: (_) {
      SimBinding.instance
        ..status = 'sim_changed'
        ..action = 'block'
        ..permission = true
        ..message = "Your SIM changed. Put your NeuraTalk number's SIM back in, or sign in again to link the new one.";
      return Scaffold(body: Column(children: [SimBindingBanner(onSignInAgain: () {}), const Expanded(child: CallsScreen())]));
    }), kiran, kiranMe),
    'conversation': (ConversationScreen(thread: thread1), kiran, kiranMe),
    'group': (GroupConversationScreen(groupId: ids['groupId'] as int), kiran, kiranMe),
    'customer_business': (BusinessChatScreen(businessId: ids['orgId'] as int), kiran, kiranMe),
    'business_chat': (ChangeNotifierProvider<BusinessAccount>(create: (_) => BusinessAccount(ids['orgId'] as int), child: BusinessConversationScreen(businessId: ids['orgId'] as int, conversationId: 1)), biz, bizMe),
    'calls': (const Scaffold(body: CallsScreen()), kiran, kiranMe),
    'updates': (const Scaffold(body: UpdatesScreen()), kiran, kiranMe),
    'settings': (const SettingsScreen(), kiran, kiranMe),
    'ai_hub': (const AiHubScreen(), kiran, kiranMe),
    'wallet': (const WalletScreen(), kiran, kiranMe),
    'login': (const LoginScreen(), kiran, kiranMe),
    'onboarding': (const OnboardingScreen(), kiran, kiranMe),
    'business': (const BusinessShell(), biz, bizMe),
    // Screens reached from menus and settings.
    'contacts': (const ContactsScreen(), kiran, kiranMe),
    'group_info': (GroupInfoScreen(groupId: ids['groupId'] as int), kiran, kiranMe),
    'profile': (const ProfileScreen(), kiran, kiranMe),
    'edit_profile': (const EditProfileScreen(), kiran, kiranMe),
    'privacy': (const PrivacyScreen(), kiran, kiranMe),
    'notifications': (const NotificationsSettingsScreen(), kiran, kiranMe),
    'linked_devices': (const LinkedDevicesScreen(), kiran, kiranMe),
    'translation_settings': (const TranslationSettingsScreen(), kiran, kiranMe),
    'contact_info': (ContactInfoScreen(threadId: ids['thread1'] as int, name: 'Sushma', phone: '+919876500002', avatarUrl: null,
        language: 'en', presence: 'Online', muted: false, blockedByMe: false, disappearingSeconds: null, messages: const []), kiran, kiranMe),
    'ai_chat': (const ChatScreen(), kiran, kiranMe),
    'chat_language': (const LanguagePreferencesScreen(), kiran, kiranMe),
    'call_language': (const LanguagePreferencesScreen(forCalls: true), kiran, kiranMe),
    'face_to_face': (const FaceToFaceScreen(), kiran, kiranMe),
    'transcripts': (const TranscriptHistoryScreen(), kiran, kiranMe),
    'create_group': (const CreateGroupScreen(), kiran, kiranMe),
    'find_people': (const UserDiscoveryScreen(), kiran, kiranMe),
    'blocked': (const BlockedContactsScreen(), kiran, kiranMe),
    'calls_settings': (const CallsSettingsScreen(), kiran, kiranMe),
    'own_voice': (const VoiceCloneScreen(), kiran, kiranMe),
    'communities': (const CommunitiesScreen(), kiran, kiranMe),
    'assistant': (const AssistantScreen(), kiran, kiranMe),
  };
  // Status: who can see, voice recorder, someone's update with reply and reactions, a voice update.
  {
    Map<String, dynamic> update(int id, String kind, Map<String, dynamic> extra) => {
          'id': id, 'kind': kind, 'background': '#7C3AED', 'createdAt': DateTime.now().toUtc().toIso8601String(), 'seen': false, 'myReaction': null, ...extra,
        };
    final privacy = {...kiran, '/api/status/privacy': {'mode': 'except', 'exceptIds': [7], 'onlyIds': [], 'people': [
      {'id': 7, 'name': 'Sushma', 'phone': null, 'avatarUrl': null},
      {'id': 6, 'name': 'Ravi', 'phone': null, 'avatarUrl': null},
      {'id': 8, 'name': 'Asha', 'phone': null, 'avatarUrl': null},
    ]}};
    screens['status_privacy'] = (const StatusPrivacyScreen(), privacy, kiranMe);
    screens['status_voice'] = (const VoiceStatusComposer(), kiran, kiranMe);
    screens['status_view'] = (StatusViewer(name: 'Sushma', avatarUrl: null, own: false, updates: [
      update(1, 'text', {'text': 'What a beautiful sunset today', 'originalText': 'Aaj ka sunset bahut sundar hai', 'originalLanguage': 'hi', 'myReaction': '❤️'}),
    ]), kiran, kiranMe);
    screens['status_view_voice'] = (StatusViewer(name: 'Ravi', avatarUrl: null, own: false, updates: [
      update(2, 'voice', {'text': 'I reached home. Talk to you tomorrow.', 'durationSeconds': 12, 'mediaUrl': '/objects/uploads/none'}),
    ]), kiran, kiranMe);
  }
  // Batch 4: call links list and a group event card with answers and a call.
  {
    final soon = DateTime.now().toUtc().add(const Duration(days: 2));
    String iso(DateTime d) => d.toIso8601String();
    final linksData = {
      ...kiran,
      '/api/me/call-links': {'success': true, 'links': [
        {'id': 3, 'token': 'QPhy5ZLywjdQ5mrB', 'url': 'https://neuratalk.in/call/QPhy5ZLywjdQ5mrB', 'callType': 'video', 'title': 'Team sync', 'usable': true, 'inCall': true, 'turnedOff': false, 'expiresAt': iso(soon.add(const Duration(days: 28)))},
        {'id': 2, 'token': 'UXPkg3f0zfmmPe55', 'url': 'https://neuratalk.in/call/UXPkg3f0zfmmPe55', 'callType': 'voice', 'title': null, 'usable': true, 'inCall': false, 'turnedOff': false, 'expiresAt': iso(soon.add(const Duration(days: 20)))},
        {'id': 1, 'token': 'I5BKiFtDJTNxJQ4V', 'url': 'https://neuratalk.in/call/I5BKiFtDJTNxJQ4V', 'callType': 'voice', 'title': null, 'usable': false, 'inCall': false, 'turnedOff': true, 'expiresAt': iso(soon)},
      ]},
      '/api/chat-events/9': {'event': {
        'id': 9, 'title': 'Diwali dinner', 'description': 'Bring sweets! We start with the puja at 7.', 'location': "Asha's terrace, Banjara Hills",
        'startsAt': iso(soon), 'endsAt': iso(soon.add(const Duration(hours: 3))),
        'callLink': {'url': 'https://neuratalk.in/call/UXPkg3f0zfmmPe55', 'token': 'UXPkg3f0zfmmPe55', 'callType': 'video'},
        'createdBy': {'id': 1, 'name': 'Asha'}, 'mine': false, 'canEdit': false, 'canCancel': true, 'canceled': false, 'past': false,
        'myResponse': 'going', 'counts': {'going': 6, 'maybe': 2, 'not_going': 1},
        'going': [{'userId': 1, 'name': 'Asha'}], 'maybe': [],
      }},
    };
    screens['call_links'] = (const CallLinksScreen(), linksData, kiranMe);
    screens['passkeys'] = (const PasskeysScreen(), {
      ...kiran,
      '/api/passkeys': {'success': true, 'max': 10, 'passkeys': [
        {'id': 2, 'name': 'Pixel 8 (Google Password Manager)', 'createdAt': '2026-12-01T10:00:00+05:30', 'lastUsedAt': '2026-12-12T09:15:00+05:30', 'syncs': true},
        {'id': 1, 'name': 'Chrome on Windows', 'createdAt': '2026-11-20T18:30:00+05:30', 'lastUsedAt': null, 'syncs': false},
      ]},
    }, kiranMe);
    screens['event_card'] = (Scaffold(body: Center(child: Builder(builder: (_) => Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16)),
      child: const EventCard(eventId: 9, fallbackText: 'Event: Diwali dinner'),
    )))), linksData, kiranMe);
  }
  // Call screens drawn from sample values: no call is placed.
  {
    CallSession ringing({bool video = false}) => CallSession(
        callId: 'preview', livekitUrl: '', livekitToken: 'x.${base64Url.encode(utf8.encode(jsonEncode({'metadata': jsonEncode({'language': 'en', 'translationMode': 'voice'})})))}.x',
        callType: video ? 'video' : 'voice', remoteName: 'Ravi Kumar', isIncoming: true);
    CallView call({bool video = false, bool captions = false, String? elapsed = '04:12', String status = '', bool ringingNow = false, String? error, Widget? remoteVideo, Widget? group}) => CallView(
          name: group != null ? 'Family' : 'Ravi Kumar', isVideo: video, isGroup: group != null, elapsed: elapsed, status: status, ringing: ringingNow, error: error,
          quality: CallQuality.excellent, myLanguage: elapsed == null ? null : 'en', theirLanguage: elapsed == null ? null : 'te', translationOn: true, aiVoice: true,
          captionsOn: captions, videoOn: video, remoteVideo: remoteVideo, selfVideo: remoteVideo == null ? null : const ColoredBox(color: Color(0xFF8AA4C2)), groupGrid: group,
          lines: captions ? const [(original: 'Main kal aaunga.', translated: 'I will come tomorrow.', partial: false), (original: 'Aap kitne baje free hain?', translated: 'What time are you free?', partial: true)] : const [],
          onMute: elapsed == null ? null : () {}, onSpeaker: elapsed == null ? null : () {}, onVideo: () {}, onLanguage: elapsed == null ? null : () {}, onHoldTap: elapsed == null ? null : () {},
          onShareScreen: elapsed == null ? null : () {}, onFlipCamera: () {}, onCaptions: () {}, onEnd: () {},
        );
    Widget dark(Widget w) => Scaffold(backgroundColor: AppColors.navy, body: w);
    screens['call_incoming'] = (IncomingCallScreen(session: ringing(), callService: CallService()), kiran, kiranMe);
    screens['call_ringing'] = (dark(call(elapsed: null, status: 'Ringing…', ringingNow: true)), kiran, kiranMe);
    screens['call_voice'] = (dark(call()), kiran, kiranMe);
    screens['call_captions'] = (dark(call(captions: true)), kiran, kiranMe);
    screens['call_video'] = (dark(call(video: true, remoteVideo: const ColoredBox(color: Color(0xFFCBD5E1)))), kiran, kiranMe);
    Widget person(String n, Color c) => Container(decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(20)), child: Center(child: CallAvatar(name: n, size: 68)));
    screens['call_group'] = (dark(call(group: GridView.count(crossAxisCount: 2, mainAxisSpacing: 10, crossAxisSpacing: 10, childAspectRatio: 0.78, children: [for (final n in ['Ravi', 'Sushma', 'Lakshmi']) person(n, const Color(0x14FFFFFF))]))), kiran, kiranMe);
    screens['call_error'] = (dark(call(elapsed: null, error: 'Microphone permission is required to make calls.')), kiran, kiranMe);
  }
  // Business groups (Tools → Groups): list, chat, info, with real-shaped data.
  {
    final org = ids['orgId'] as int;
    final base = '/api/business/$org/groups';
    final people = [
      {'userId': 11, 'name': 'Ravi Kumar', 'phone': '+919812300011', 'avatarUrl': null},
      {'userId': 12, 'name': 'Sarah Thomas', 'phone': '+919812300012', 'avatarUrl': null},
      {'userId': 13, 'name': 'Lakshmi', 'phone': '+919812300013', 'avatarUrl': null},
    ];
    final group = {
      'id': 77, 'subject': 'Saree club', 'description': 'New arrivals first. Ask anything about sizes and colours.', 'iconUrl': null,
      'joinApprovalMode': 'approval_required', 'suspended': false, 'totalParticipantCount': 3, 'maxParticipants': 8,
      'participants': people,
      'joinRequests': [{'id': 5, 'userId': 14, 'name': 'Anjali', 'phone': '+919812300014'}],
      'inviteLink': {'url': 'https://neuratalk.in/g/h86ra2T4WdsyZ67V', 'code': 'h86ra2T4WdsyZ67V', 'joins': 3},
    };
    final now = DateTime.now().toUtc();
    String at(int m) => now.subtract(Duration(minutes: m)).toIso8601String();
    final groupData = {
      ...biz,
      base: {'success': true, 'canCreate': true, 'maxParticipants': 8, 'groups': [
        {'id': 77, 'subject': 'Saree club', 'totalParticipantCount': 3, 'pendingJoinRequests': 1, 'suspended': false},
        {'id': 78, 'subject': 'Wholesale buyers', 'totalParticipantCount': 8, 'pendingJoinRequests': 0, 'suspended': false},
        {'id': 79, 'subject': 'Diwali offers', 'totalParticipantCount': 2, 'pendingJoinRequests': 0, 'suspended': true},
      ]},
      '$base/77': {'success': true, 'group': group},
      '$base/77/messages': {'success': true, 'messages': [
        {'id': 1, 'senderId': 99, 'sender': {'isBusiness': true}, 'originalContent': 'Welcome to the Saree club! New silk arrives on Friday.', 'sentByAgent': {'id': 1, 'name': 'Priya'}, 'createdAt': at(50)},
        {'id': 2, 'senderId': 11, 'sender': {'username': 'Ravi Kumar'}, 'displayContent': 'Any new silk sarees in red?', 'originalContent': 'x', 'createdAt': at(30)},
        {'id': 3, 'senderId': 12, 'sender': {'username': 'Sarah Thomas'}, 'displayContent': 'Do you have size 42 blouses?', 'originalContent': 'x', 'createdAt': at(20)},
        {'id': 4, 'senderId': 99, 'sender': {'isBusiness': true}, 'originalContent': 'Yes! Red Kanchipuram silk and size 42 both in stock.', 'sentByAgent': {'id': 2, 'name': 'Kiran'}, 'createdAt': at(5)},
      ]},
    };
    final account = BusinessAccount(org);
    Widget withAccount(Widget w) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: w);
    screens['bgroups'] = (withAccount(const BusinessGroupsScreen()), groupData, bizMe);
    screens['bgroup_chat'] = (withAccount(const BusinessGroupChatScreen(groupId: 77)), groupData, bizMe);
    screens['bgroup_info'] = (withAccount(const BusinessGroupInfoScreen(groupId: 77)), groupData, bizMe);
  }
  // Business tools with a locked account, an overturned notice and a pending review request.
  {
    final org = ids['orgId'] as int;
    final base = '/api/business/$org';
    final now = DateTime.now().toUtc();
    final lockedData = {
      ...biz,
      '$base/messaging/health': {'success': true, 'health': {
        'quality': 'medium', 'tier': 2000, 'effectiveLimit': 0, 'pinned': false, 'usedLast24h': 0, 'reachedLast7d': 41,
        'negative': {'blocks': 3, 'optOuts': 2, 'reports': 4}, 'negativeRatePercent': 9.7, 'nextTier': 10000, 'strikes': 3,
        'advice': 'NeuraTalk locked your account.',
        'restriction': {'reason': 'Offers kept going to customers who said stop.', 'since': now.toIso8601String(), 'level': 'locked', 'until': null, 'actionId': 31},
        'notices': [
          {'id': 31, 'action': 'locked', 'reason': 'Offers kept going to customers who said stop.', 'createdAt': now.toIso8601String()},
          {'id': 30, 'action': 'restricted', 'reason': 'Too many reports on the Diwali offer.', 'createdAt': now.subtract(const Duration(days: 9)).toIso8601String(), 'expiresAt': now.subtract(const Duration(days: 6)).toIso8601String(), 'overturnedAt': now.subtract(const Duration(days: 5)).toIso8601String()},
          {'id': 29, 'action': 'warning', 'reason': 'Customers report too many offers.', 'createdAt': now.subtract(const Duration(days: 20)).toIso8601String()},
        ],
        'prices': {'marketingPaise': 10, 'utilityPaise': 10, 'otpPaise': 15},
      }},
      '$base/appeals': {'success': true, 'appeals': [
        {'id': 7, 'kind': 'policy', 'targetId': 31, 'message': 'Opt-ins are real.', 'status': 'pending', 'decisionNote': null},
        {'id': 6, 'kind': 'policy', 'targetId': 30, 'message': 'Offer was asked for.', 'status': 'approved', 'decisionNote': 'Checked, removed.'},
      ], 'appealable': {'policy': [29], 'templates': []}, 'rejectedTemplates': []},
    };
    final account = BusinessAccount(org)..business = {'id': org, 'name': 'Sri Lakshmi Sarees', 'verified': true};
    screens['btools_locked'] = (ChangeNotifierProvider<BusinessAccount>.value(value: account, child: const Scaffold(body: BusinessToolsScreen())), lockedData, bizMe);
  }
  // Name waiting for review, blue tick checklist, templates at the limit.
  {
    final org = ids['orgId'] as int;
    final base = '/api/business/$org';
    final now = DateTime.now().toUtc().toIso8601String();
    final data = {
      ...biz,
      '$base/verification': {'success': true, 'status': 'not_requested', 'name': 'Sri Lakshmi Sarees', 'legalName': null, 'request': null,
        'eligibility': {'eligible': false, 'daysOnNeuraTalk': 12, 'items': [
          {'id': 'profile', 'label': 'Profile has a logo and a description', 'ok': true, 'help': 'Add them in Business profile.'},
          {'id': 'name', 'label': 'No name change waiting for review', 'ok': false, 'help': 'Wait for NeuraTalk to review your new name, or withdraw it.'},
          {'id': 'standing', 'label': 'Account in good standing', 'ok': true, 'help': ''},
          {'id': 'two_step', 'label': 'Two-step verification is on for your login', 'ok': false, 'help': 'Turn it on in NeuraTalk: Settings → Account → Two-step verification.'},
        ]},
        'requirements': {'businessDocTypes': [{'id': 'gst', 'label': 'GST registration certificate'}], 'fileKinds': [], 'formats': 'PDF, JPG or PNG', 'maxFileMb': 5, 'maxFiles': 6}},
      '$base/broadcasts': {'success': true, 'broadcasts': []},
      '$base/broadcast-templates': {'success': true, 'limit': {'used': 250, 'max': 250, 'verified': false, 'custom': false, 'standard': 250}, 'templates': [
        {'templateId': 1, 'versionId': 1, 'name': 'Diwali offer', 'category': 'marketing', 'status': 'approved', 'content': 'Hi {{name}}, 20% off all silk sarees till Sunday!', 'buttons': []},
        {'templateId': 2, 'versionId': 2, 'name': 'Order ready', 'category': 'utility', 'status': 'pending', 'content': 'Hi {{name}}, your order {{order}} is packed.', 'buttons': []},
      ]},
      '$base/appeals': {'success': true, 'appeals': [], 'appealable': {'policy': [], 'templates': []}, 'rejectedTemplates': []},
      '$base/tax-details': {'success': true, 'details': {'gstin': '37AAGCS1234K1Z3', 'legalName': 'Sri Lakshmi Sarees Pvt Ltd', 'address': '4-12 Main Road, Guntur 522001', 'stateCode': '37'},
        'states': {'36': 'Telangana', '37': 'Andhra Pradesh', '29': 'Karnataka'}},
      '$base/invoices': {'success': true, 'invoices': [
        {'id': 2, 'number': 'NT/2627/00042', 'type': 'tax_invoice', 'date': now, 'totalPaise': 118000, 'taxPaise': 18000, 'taxablePaise': 100000},
        {'id': 1, 'number': 'NT/2627/00007', 'type': 'tax_invoice', 'date': '2026-10-02T06:30:00Z', 'totalPaise': 59000, 'taxPaise': 9000, 'taxablePaise': 50000},
      ]},
    };
    final account = BusinessAccount(org)..business = {'id': org, 'name': 'Sri Lakshmi Sarees', 'category': 'Clothing & fashion', 'description': 'Silk sarees since 1990',
      'nameReview': {'id': 3, 'oldName': 'Sri Lakshmi Sarees', 'newName': 'Lakshmi Silks Guntur', 'status': 'pending', 'submittedAt': now, 'decidedAt': null, 'reason': null}};
    Widget withAccount(Widget w) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: w);
    screens['bprofile_pending'] = (withAccount(const BusinessProfileScreen()), data, bizMe);
    screens['bverify_checklist'] = (withAccount(const BusinessVerificationScreen()), data, bizMe);
    screens['btemplates_full'] = (withAccount(const BusinessBroadcastsScreen(initialTab: 1)), data, bizMe);
    screens['binvoices'] = (withAccount(const BusinessInvoicesScreen()), data, bizMe);
  }
  // Business: customers waiting for a reply, orders, catalog, wallet, statistics, settings.
  {
    final org = ids['orgId'] as int;
    final base = '/api/business/$org';
    final now = DateTime.now().toUtc();
    String at(int m) => now.subtract(Duration(minutes: m)).toIso8601String();
    Map<String, dynamic> chat(int id, String name, String text, int ago, {int waiting = 0, List<String> labels = const [], String? to}) => {
          'id': id, 'conversationId': id, 'customerId': id, 'customerName': name, 'customerPhone': '+91981230001$id', 'labels': labels, 'status': 'open',
          'assignedToUsername': to, 'waitingReplies': waiting, 'lastMessage': {'content': text, 'createdAt': at(ago)}, 'createdAt': at(ago),
        };
    final data = {
      ...biz,
      '$base/conversations?assignment=all': {'success': true, 'conversations': [
        chat(1, 'Ravi Kumar', 'Do you have red silk sarees?', 4, waiting: 2, labels: ['New customer']),
        chat(2, 'Sarah Thomas', 'Can I pick it up today?', 38, waiting: 1, to: 'Priya'),
        chat(3, 'Lakshmi', 'Thank you! Your order is ready.', 130, labels: ['Paid', 'VIP'], to: 'Kiran'),
        chat(4, 'Anjali', 'We are open till 9 pm.', 1600),
      ]},
      '$base/orders': {'success': true, 'counts': {'placed': 1, 'accepted': 1}, 'orders': [
        {'id': 1042, 'customerName': 'Ravi Kumar', 'status': 'placed', 'createdAt': at(12), 'totalPaise': 180000, 'note': 'Please gift wrap', 'nextStatuses': ['accepted', 'cancelled'],
          'items': [{'name': 'Kaju Barfi (500 g)', 'quantity': 4, 'pricePaise': 45000}]},
        {'id': 1041, 'customerName': 'Lakshmi', 'status': 'accepted', 'createdAt': at(90), 'totalPaise': 18000, 'nextStatuses': ['ready', 'cancelled'],
          'items': [{'name': 'Mixture (250 g)', 'quantity': 2, 'pricePaise': 9000}]},
      ]},
      '$base/credits': {'success': true, 'balancePaise': 245050, 'daysLeft': 18, 'spent30dPaise': 408000, 'isLow': false,
        'rates': {'marketingPaise': 10, 'utilityPaise': 10, 'otpPaise': 15}, 'payment': {'ready': true, 'upiId': 'x@upi', 'payeeName': 'NeuraTalk'},
        'packs': [{'id': 1, 'name': 'Starter', 'pricePaise': 100000, 'creditPaise': 100000, 'bonusPaise': 0}, {'id': 2, 'name': 'Growth', 'pricePaise': 500000, 'creditPaise': 525000, 'bonusPaise': 25000}],
        'customAmount': {'minPaise': 50000}, 'plans': [], 'requests': [], 'usage': [{'category': 'marketing', 'messages': 3200, 'amountPaise': 32000}]},
    };
    final account = BusinessAccount(org)..business = {'id': org, 'name': 'Sri Lakshmi Sarees', 'verified': true, 'category': 'Clothing & fashion', 'city': 'Guntur', 'link': 'https://neuratalk.in/b/sri-lakshmi'};
    Widget withAccount(Widget w) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: w);
    screens['binbox'] = (withAccount(BusinessInboxScreen(businessId: org)), data, bizMe);
    screens['btools'] = (withAccount(const BusinessToolsScreen()), data, bizMe);
    screens['borders'] = (withAccount(const BusinessOrdersScreen()), data, bizMe);
    screens['bcatalog'] = (withAccount(const BusinessCatalogScreen()), data, bizMe);
    screens['bwallet'] = (withAccount(const BusinessCreditsScreen()), data, bizMe);
    screens['bstats'] = (withAccount(const BusinessStatsScreen()), data, bizMe);
    screens['bsettings'] = (withAccount(const BusinessSettingsScreen()), data, bizMe);
  }
  if (Platform.environment['STORE'] == '1') {
    final account = BusinessAccount(ids['orgId'] as int);
    Widget withAccount(Widget w) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: w);
    final conv = ((biz['/api/business/${ids['orgId']}/conversations'] as Map)['conversations'] as List).first as Map<String, dynamic>;
    final store = <String, (Widget, Map<String, dynamic>, Map<String, dynamic>, String)>{
      '1_chat': (ConversationScreen(thread: thread1), kiran, kiranMe, 'Write in Telugu.\nThey read it in English.'),
      '2_chats': (const MainShell(), kiran, kiranMe, 'Every chat translated\nas it arrives'),
      '3_group': (GroupConversationScreen(groupId: ids['groupId'] as int), kiran, kiranMe, 'Groups where everyone\nreads their own language'),
      '4_calls': (const Scaffold(body: CallsScreen()), kiran, kiranMe, 'Voice and video calls,\nfree without translation'),
      '5_plan': (const WalletScreen(), kiran, kiranMe, '5 free AI translation minutes.\nNo card needed.'),
      'b1_inbox': (const BusinessShell(), biz, bizMe, 'Every customer chat\nin one inbox'),
      'b2_chat': (withAccount(BusinessConversationScreen(businessId: ids['orgId'] as int, conversationId: conv['id'] as int, summary: conv)), biz, bizMe, 'Reply in English.\nCustomers read Telugu.'),
      'b3_catalog': (withAccount(const BusinessCatalogScreen()), biz, bizMe, 'Share your catalog\nand take orders in chat'),
    };
    for (final e in store.entries) {
      testWidgets('store ${e.key}', (tester) async {
        final (w, data, me, caption) = e.value;
        await _shot(tester, e.key, w, data, me, caption: caption);
      });
    }
    registerStoreGraphics(_out);
    return;
  }
  for (final entry in screens.entries) {
    for (final dark in [false, true]) {
      testWidgets('${entry.key} ${dark ? 'dark' : 'light'}', (tester) async {
        final (w, data, me) = entry.value;
        await _shot(tester, entry.key, w, data, me, dark: dark);
      });
    }
  }
}
