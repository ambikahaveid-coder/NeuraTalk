import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../services/api_service.dart';

/// Real user-to-user chat state — wired to server/personal-chat-routes.ts.
/// Separate from the NEURA AI assistant (which uses /api/ai/chat and its
/// own screen/provider); this must never mix with that conversation data.
class PersonalChatProvider extends ChangeNotifier {
  List<Map<String, dynamic>> threads = [];
  bool loadingThreads = false;
  String? threadsError;

  Map<String, dynamic>? activeThread;
  List<Map<String, dynamic>> messages = [];
  bool loadingMessages = false;
  String? messagesError;

  bool peerTyping = false;
  DateTime? peerLastActiveAt;
  bool peerRecentlyActive = false;

  // ---- On-device copy (like WhatsApp): chats open instantly from the last
  // saved state, then refresh from the server in the background.
  static const _threadsCacheKey = 'chat_threads_cache_v1';
  // Starts with the threads key so signing out clears it too.
  static const _businessCacheKey = 'chat_threads_cache_v1_business';

  /// Chats with businesses (their name, logo and verified tick), shown in the
  /// same Chats list as people -- like WhatsApp.
  List<Map<String, dynamic>> businessThreads = [];

  /// Unread messages across personal and business chats (muted chats left
  /// out), for the badge on the Chats tab.
  int get totalUnread {
    int sum = 0;
    for (final t in threads) {
      if (t['isMuted'] == true || t['isArchived'] == true) continue;
      sum += (t['unreadCount'] as num?)?.toInt() ?? 0;
    }
    for (final t in businessThreads) {
      sum += (t['unreadCount'] as num?)?.toInt() ?? 0;
    }
    return sum;
  }

  Future<void> loadBusinessThreads() async {
    if (businessThreads.isEmpty) {
      final prefs = await _prefs();
      try {
        final raw = prefs?.getString(_businessCacheKey);
        if (raw != null) {
          businessThreads = (jsonDecode(raw) as List).cast<Map<String, dynamic>>();
          notifyListeners();
        }
      } catch (_) {}
    }
    try {
      final res = await ApiService.get('/api/messaging/business-threads');
      businessThreads = ((res is Map ? res['threads'] : null) as List? ?? const []).whereType<Map>().map((t) => Map<String, dynamic>.from(t)).toList();
      notifyListeners();
      final prefs = await _prefs();
      await prefs?.setString(_businessCacheKey, jsonEncode(businessThreads));
    } catch (_) {
      // Offline: keep the saved list.
    }
  }
  static String _messagesCacheKey(int threadId) => 'chat_messages_cache_v1_$threadId';
  static const _translationOffKey = 'chat_translation_off_v1';
  static const _maxCachedMessages = 60;
  Set<String> _translationOff = {};
  bool _prefsLoaded = false;

  Future<SharedPreferences?> _prefs() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!_prefsLoaded) {
        _prefsLoaded = true;
        _translationOff = (prefs.getStringList(_translationOffKey) ?? const []).toSet();
      }
      return prefs;
    } catch (_) {
      return null; // a broken store must never break chat
    }
  }

  Future<void> _saveThreads() async {
    final prefs = await _prefs();
    try {
      await prefs?.setString(_threadsCacheKey, jsonEncode(threads));
    } catch (_) {}
  }

  Future<void> _saveMessages(int threadId) async {
    final prefs = await _prefs();
    try {
      final keep = messages.where((m) => m['_pending'] != true && m['deliveryStatus'] != 'sending' && m['deliveryStatus'] != 'failed').toList();
      final tail = keep.length > _maxCachedMessages ? keep.sublist(keep.length - _maxCachedMessages) : keep;
      await prefs?.setString(_messagesCacheKey(threadId), jsonEncode({'thread': activeThread, 'messages': tail}));
    } catch (_) {}
  }

  /// Signed out: forget the previous person's chats held in memory.
  void reset() {
    threads = [];
    businessThreads = [];
    messages = [];
    activeThread = null;
    _translationOff = {};
    _prefsLoaded = false;
    notifyListeners();
  }

  /// Translation for this chat: on unless the user turned it off here.
  bool isTranslationOn(int threadId) => !_translationOff.contains('$threadId');

  Future<void> setTranslationOn(int threadId, bool on) async {
    on ? _translationOff.remove('$threadId') : _translationOff.add('$threadId');
    notifyListeners();
    final prefs = await _prefs();
    try {
      await prefs?.setStringList(_translationOffKey, _translationOff.toList());
    } catch (_) {}
  }

  StreamSubscription<String>? _sseSub;
  http.Client? _sseClient;
  Timer? _presenceTimer;
  Timer? _typingStopTimer;
  bool _iAmTyping = false;

  Future<void> loadThreads() async {
    // Screens start loading from initState; never notify listeners while a frame is building.
    await Future<void>.microtask(() {});
    if (threads.isEmpty) {
      final prefs = await _prefs();
      try {
        final raw = prefs?.getString(_threadsCacheKey);
        if (raw != null) threads = (jsonDecode(raw) as List).cast<Map<String, dynamic>>();
      } catch (_) {}
    }
    // Only show a spinner when there is nothing saved to show yet.
    loadingThreads = threads.isEmpty;
    threadsError = null;
    notifyListeners();
    try {
      unawaited(loadBusinessThreads());
      final res = await ApiService.get('/api/personal-chats') as Map<String, dynamic>;
      threads = (res['threads'] as List).cast<Map<String, dynamic>>();
      unawaited(_saveThreads());
    } catch (e) {
      // Offline with saved chats: keep showing them instead of an error.
      if (threads.isEmpty) threadsError = 'Could not load conversations.';
    } finally {
      loadingThreads = false;
      notifyListeners();
    }
  }

  Future<Map<String, dynamic>?> startThread({int? userId, String? identifier}) async {
    try {
      final res = await ApiService.post('/api/personal-chats', {
        if (userId != null) 'userId': userId,
        if (identifier != null) 'identifier': identifier,
      });
      return res['thread'] as Map<String, dynamic>?;
    } on ApiException {
      rethrow;
    }
  }

  Future<void> openThread(int threadId) async {
    // Screens start loading from initState; never notify listeners while a frame is building.
    await Future<void>.microtask(() {});
    messagesError = null;
    messages = [];
    peerTyping = false;
    peerLastActiveAt = null;
    // Open instantly from the saved copy, then refresh.
    final prefs = await _prefs();
    try {
      final raw = prefs?.getString(_messagesCacheKey(threadId));
      if (raw != null) {
        final saved = jsonDecode(raw) as Map<String, dynamic>;
        activeThread = (saved['thread'] as Map?)?.cast<String, dynamic>() ?? activeThread;
        messages = (saved['messages'] as List).cast<Map<String, dynamic>>();
      }
    } catch (_) {}
    loadingMessages = messages.isEmpty;
    notifyListeners();

    try {
      final res = await ApiService.get('/api/personal-chats/$threadId') as Map<String, dynamic>;
      activeThread = res['thread'] as Map<String, dynamic>?;
      messages = (res['messages'] as List).cast<Map<String, dynamic>>();
      unawaited(_saveMessages(threadId));
      unawaited(markSeen(threadId));
      _startPresencePolling(threadId);
    } catch (e) {
      if (messages.isEmpty) messagesError = 'Could not load this conversation.';
    } finally {
      loadingMessages = false;
      notifyListeners();
    }
  }

  /// Re-fetches the active thread's messages without the loadingMessages/
  /// wipe-then-reload cycle openThread() does -- used for SSE-driven
  /// refreshes (a new message or a read-receipt landing while the thread is
  /// already open) so the screen doesn't blank out and show a full-screen
  /// spinner on every incoming message.
  Future<void> _refreshActiveThreadSilently(int threadId) async {
    try {
      final res = await ApiService.get('/api/personal-chats/$threadId') as Map<String, dynamic>;
      if (activeThread == null || activeThread!['id'].toString() != threadId.toString()) return;
      activeThread = res['thread'] as Map<String, dynamic>?;
      messages = (res['messages'] as List).cast<Map<String, dynamic>>();
      notifyListeners();
      unawaited(_saveMessages(threadId));
      unawaited(markSeen(threadId));
    } catch (_) {
      // Best-effort -- keep showing the last known-good messages.
    }
  }

  void closeThread() {
    activeThread = null;
    messages = [];
    _presenceTimer?.cancel();
    _presenceTimer = null;
    if (_iAmTyping) {
      _iAmTyping = false;
    }
  }

  Future<void> sendMessage(
    int threadId,
    String content, {
    String messageType = 'text',
    String? attachmentUrl,
    String? attachmentTitle,
    int? attachmentSize,
    String? attachmentMime,
    int? replyToId,
    // viewOnce / poll / contact for the WhatsApp-style message kinds.
    Map<String, dynamic>? extra,
  }) async {
    final clientMessageId = '${DateTime.now().microsecondsSinceEpoch}';
    final isViewOnce = extra?['viewOnce'] == true;
    final optimistic = {
      'id': clientMessageId,
      'clientMessageId': clientMessageId,
      'threadId': threadId,
      'isOwn': true,
      'displayContent': content,
      'originalContent': content,
      'messageType': messageType,
      // A view-once photo is never shown to its sender, not even while sending.
      'attachmentUrl': isViewOnce ? null : attachmentUrl,
      'viewOnce': isViewOnce,
      '_extra': extra,
      'attachmentTitle': attachmentTitle,
      'attachmentSize': attachmentSize,
      'attachmentMime': attachmentMime,
      'replyToId': replyToId,
      'deliveryStatus': 'sending',
      'createdAt': DateTime.now().toIso8601String(),
    };
    messages = [...messages, optimistic];
    notifyListeners();

    try {
      final res = await ApiService.post('/api/personal-chats/$threadId/messages', {
        'content': content,
        'clientMessageId': clientMessageId,
        'messageType': messageType,
        if (attachmentUrl != null) 'attachmentUrl': attachmentUrl,
        if (attachmentTitle != null) 'attachmentTitle': attachmentTitle,
        if (attachmentSize != null) 'attachmentSize': attachmentSize,
        if (attachmentMime != null) 'attachmentMime': attachmentMime,
        if (replyToId != null) 'replyToId': replyToId,
        ...?extra,
      });
      final saved = res['message'] as Map<String, dynamic>;
      final idx = messages.indexWhere((m) => m['clientMessageId'] == clientMessageId);
      if (idx != -1) {
        messages[idx] = saved;
      } else {
        messages.add(saved);
      }
    } catch (e) {
      final idx = messages.indexWhere((m) => m['clientMessageId'] == clientMessageId);
      if (idx != -1) {
        messages[idx] = {...messages[idx], 'deliveryStatus': 'failed'};
      }
    } finally {
      notifyListeners();
    }
  }

  Future<void> retryMessage(int threadId, Map<String, dynamic> failedMessage) async {
    final idx = messages.indexWhere((m) => m['clientMessageId'] == failedMessage['clientMessageId']);
    if (idx != -1) {
      messages[idx] = {...messages[idx], 'deliveryStatus': 'sending'};
      notifyListeners();
    }
    try {
      final res = await ApiService.post('/api/personal-chats/$threadId/messages', {
        'content': failedMessage['originalContent'],
        'clientMessageId': failedMessage['clientMessageId'],
        'messageType': failedMessage['messageType'] ?? 'text',
        if (failedMessage['attachmentUrl'] != null) 'attachmentUrl': failedMessage['attachmentUrl'],
        if (failedMessage['attachmentTitle'] != null) 'attachmentTitle': failedMessage['attachmentTitle'],
        if (failedMessage['attachmentSize'] != null) 'attachmentSize': failedMessage['attachmentSize'],
        if (failedMessage['attachmentMime'] != null) 'attachmentMime': failedMessage['attachmentMime'],
        ...?((failedMessage['_extra'] as Map?)?.cast<String, dynamic>()),
      });
      final saved = res['message'] as Map<String, dynamic>;
      final i2 = messages.indexWhere((m) => m['clientMessageId'] == failedMessage['clientMessageId']);
      if (i2 != -1) messages[i2] = saved;
    } catch (_) {
      final i2 = messages.indexWhere((m) => m['clientMessageId'] == failedMessage['clientMessageId']);
      if (i2 != -1) messages[i2] = {...messages[i2], 'deliveryStatus': 'failed'};
    } finally {
      notifyListeners();
    }
  }

  Future<void> markSeen(int threadId) async {
    try {
      await ApiService.post('/api/personal-chats/$threadId/seen', {});
    } catch (_) {}
  }

  /// Delete for everyone -- server clears the content; only the sender may
  /// call this (server enforces it too).
  Future<void> deleteMessage(int threadId, int messageId) async {
    final idx = messages.indexWhere((m) => m['id'] == messageId);
    try {
      await ApiService.delete('/api/personal-chats/$threadId/messages/$messageId');
      if (idx != -1) {
        messages[idx] = {
          ...messages[idx],
          'isDeleted': true,
          'displayContent': 'This message was deleted',
          'originalContent': '',
          'attachmentUrl': null,
          'showingTranslated': false,
        };
        notifyListeners();
      }
    } catch (_) {
      rethrow;
    }
  }

  /// One reaction per person per message; null removes mine. Shown at once,
  /// then replaced by the server's copy (which has both people's reactions).
  Future<void> reactToMessage(int threadId, int messageId, String? emoji, {required String myUserId}) async {
    final idx = messages.indexWhere((m) => m['id'] == messageId);
    Map<String, dynamic>? before;
    if (idx != -1) {
      before = messages[idx];
      final reactions = Map<String, dynamic>.from((before['reactions'] as Map?) ?? const {});
      if (emoji == null) {
        reactions.remove(myUserId);
      } else {
        reactions[myUserId] = emoji;
      }
      messages[idx] = {...before, 'reactions': reactions};
      notifyListeners();
    }
    try {
      final res = await ApiService.post('/api/personal-chats/$threadId/messages/$messageId/reaction', {'emoji': emoji});
      final updated = res['message'] as Map<String, dynamic>?;
      final i = messages.indexWhere((m) => m['id'] == messageId);
      if (updated != null && i != -1) {
        messages[i] = {...messages[i], 'reactions': updated['reactions'] ?? const {}};
        notifyListeners();
      }
    } catch (_) {
      final i = messages.indexWhere((m) => m['id'] == messageId);
      if (before != null && i != -1) {
        messages[i] = before;
        notifyListeners();
      }
      rethrow;
    }
  }

  /// Edits my own text message (allowed for 15 minutes after sending).
  Future<void> editMessage(int threadId, int messageId, String content) async {
    final res = await ApiService.patch('/api/personal-chats/$threadId/messages/$messageId', {'content': content});
    final updated = res['message'] as Map<String, dynamic>?;
    final i = messages.indexWhere((m) => m['id'] == messageId);
    if (updated != null && i != -1) {
      messages[i] = {...messages[i], ...updated};
      notifyListeners();
    }
  }

  /// Clears this thread from the caller's own view only -- the other
  /// participant's messages are untouched.
  Future<void> clearChat(int threadId) async {
    await ApiService.post('/api/personal-chats/$threadId/clear', {});
    messages = [];
    notifyListeners();
  }

  /// Pin/archive/mute are per-viewer (server/personal-chat-routes.ts's
  /// PATCH .../state) -- updates the local thread list optimistically so
  /// the list re-sorts/re-filters immediately.
  Future<void> updateThreadState(int threadId, {bool? pinned, bool? archived, bool? muted, bool? favorite}) async {
    await ApiService.patch('/api/personal-chats/$threadId/state', {
      if (pinned != null) 'pinned': pinned,
      if (archived != null) 'archived': archived,
      if (muted != null) 'muted': muted,
      if (favorite != null) 'favorite': favorite,
    });
    final idx = threads.indexWhere((t) => t['id'] == threadId);
    if (idx != -1) {
      threads[idx] = {
        ...threads[idx],
        if (pinned != null) 'isPinned': pinned,
        if (archived != null) 'isArchived': archived,
        if (muted != null) 'isMuted': muted,
        if (favorite != null) 'isFavorite': favorite,
      };
      notifyListeners();
    }
  }

  /// Disappearing messages -- shared per-thread, not per-viewer.
  Future<void> setDisappearing(int threadId, int seconds) async {
    await ApiService.patch('/api/personal-chats/$threadId/disappearing', {'seconds': seconds});
    if (activeThread != null && activeThread!['id'] == threadId) {
      activeThread = {...activeThread!, 'disappearingSeconds': seconds == 0 ? null : seconds};
      notifyListeners();
    }
  }

  /// Debounced typing: call on every keystroke. Sends isTyping=true at most
  /// once per burst, and auto-sends isTyping=false after 3s of silence
  /// (matches the server's own 8s TTL with margin to spare).
  void onTextChanged(int threadId, String text) {
    _typingStopTimer?.cancel();
    if (text.trim().isEmpty) {
      if (_iAmTyping) {
        _iAmTyping = false;
        unawaited(_setTyping(threadId, false));
      }
      return;
    }
    if (!_iAmTyping) {
      _iAmTyping = true;
      unawaited(_setTyping(threadId, true));
    }
    _typingStopTimer = Timer(const Duration(seconds: 3), () {
      _iAmTyping = false;
      unawaited(_setTyping(threadId, false));
    });
  }

  Future<void> _setTyping(int threadId, bool isTyping) async {
    try {
      await ApiService.post('/api/personal-chats/$threadId/typing', {'isTyping': isTyping});
    } catch (_) {}
  }

  void _startPresencePolling(int threadId) {
    _presenceTimer?.cancel();
    _refreshPresence(threadId);
    _presenceTimer = Timer.periodic(const Duration(seconds: 8), (_) => _refreshPresence(threadId));
  }

  Future<void> _refreshPresence(int threadId) async {
    try {
      final res = await ApiService.get('/api/personal-chats/$threadId/presence') as Map<String, dynamic>;
      peerTyping = res['isTyping'] == true;
      peerRecentlyActive = res['isRecentlyActive'] == true;
      final raw = res['lastActiveAt'] as String?;
      peerLastActiveAt = raw != null ? DateTime.tryParse(raw) : null;
      notifyListeners();
    } catch (_) {}
  }

  // --- SSE realtime updates ---------------------------------------------

  void connectStream() {
    if (_sseSub != null) return;
    _openSse();
  }

  void _openSse() {
    if (!ApiService.isLoggedIn) return;
    final client = http.Client();
    _sseClient = client;
    final request = http.Request('GET', Uri.parse('${ApiService.baseUrl}/api/personal-chats/stream'));
    request.headers['Authorization'] = 'Bearer ${ApiService.token}';
    request.headers['Accept'] = 'text/event-stream';

    client.send(request).then((streamed) {
      if (streamed.statusCode != 200) {
        _scheduleReconnect();
        return;
      }
      String buffer = '';
      _sseSub = streamed.stream.transform(utf8.decoder).listen(
        (chunk) {
          buffer += chunk;
          while (buffer.contains('\n\n')) {
            final idx = buffer.indexOf('\n\n');
            final rawEvent = buffer.substring(0, idx);
            buffer = buffer.substring(idx + 2);
            _handleSseEvent(rawEvent);
          }
        },
        onError: (_) => _scheduleReconnect(),
        onDone: () => _scheduleReconnect(),
        cancelOnError: true,
      );
    }).catchError((_) {
      _scheduleReconnect();
    });
  }

  void _handleSseEvent(String rawEvent) {
    final line = rawEvent.split('\n').firstWhere((l) => l.startsWith('data:'), orElse: () => '');
    if (line.isEmpty) return;
    Map<String, dynamic> payload;
    try {
      payload = jsonDecode(line.substring(5).trim()) as Map<String, dynamic>;
    } catch (_) {
      return;
    }

    final type = payload['type'] as String?;
    switch (type) {
      case 'message_created':
        final threadId = payload['threadId'];
        if (activeThread != null && activeThread!['id'].toString() == threadId.toString()) {
          // Peer's message landed while we're viewing this thread — refresh
          // silently rather than guessing the shape from the event, but
          // without wiping the list and flashing a full-screen spinner.
          _refreshActiveThreadSilently(threadId is int ? threadId : int.parse(threadId.toString()));
        }
        loadThreads();
        break;
      case 'typing':
        if (activeThread != null && activeThread!['id'].toString() == payload['threadId'].toString()) {
          final senderId = payload['senderUserId'];
          if (senderId != null && senderId.toString() != _selfIdHint) {
            peerTyping = payload['isTyping'] == true;
            notifyListeners();
          }
        }
        break;
      case 'messages_seen':
      case 'messages_delivered':
        if (activeThread != null && activeThread!['id'].toString() == payload['threadId'].toString()) {
          final threadId = payload['threadId'];
          _refreshActiveThreadSilently(threadId is int ? threadId : int.parse(threadId.toString()));
        }
        break;
      case 'thread_created':
      case 'thread_updated':
        loadThreads();
        break;
      // A business wrote to this person: refresh the business chats.
      case 'business.message':
        loadBusinessThreads();
        break;
    }
  }

  /// Set by the caller (main_shell) so the typing event self-check above can
  /// ignore our own typing echoes without needing AuthProvider injected here.
  String? _selfIdHint;
  void setSelfId(String? id) => _selfIdHint = id;

  void _scheduleReconnect() {
    _sseSub?.cancel();
    _sseSub = null;
    _sseClient?.close();
    _sseClient = null;
    if (!ApiService.isLoggedIn) return;
    Future.delayed(const Duration(seconds: 4), () {
      if (_sseSub == null) _openSse();
    });
  }

  void disconnectStream() {
    _sseSub?.cancel();
    _sseSub = null;
    _sseClient?.close();
    _sseClient = null;
    _presenceTimer?.cancel();
    _presenceTimer = null;
  }

  @override
  void dispose() {
    disconnectStream();
    _typingStopTimer?.cancel();
    super.dispose();
  }
}
