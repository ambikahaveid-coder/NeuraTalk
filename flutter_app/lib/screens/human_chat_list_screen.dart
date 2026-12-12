import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../theme/app_theme.dart';
import '../widgets/nt_ui.dart';
import '../widgets/brand_logo.dart';
import '../providers/personal_chat_provider.dart';
import '../providers/group_chat_provider.dart';
import '../providers/auth_provider.dart';
import 'conversation_screen.dart';
import 'group_conversation_screen.dart';
import 'user_discovery_screen.dart';
import 'chat_screen.dart';
import 'group_chat_list_screen.dart';
import 'business_messages_screen.dart';
import 'contacts_screen.dart';
import 'communities_screen.dart';
import 'linked_devices_screen.dart';
import '../services/contact_resolver.dart';
import '../widgets/chat_lock.dart';
import '../widgets/chat_wallpaper.dart';
import 'chat_parity_screens.dart';

enum _Filter { all, unread, favourites, groups }

/// Chats home: people, businesses and groups in one list, with the
/// All / Unread / Favourites / Groups filters and the Neura AI shortcut.
/// Personal chats: server/personal-chat-routes.ts; groups: server/group-chats.ts;
/// Neura AI: `/api/conversations` (ChatScreen). Kinds are never mixed inside
/// one conversation -- each row opens its own screen.
class HumanChatListScreen extends StatefulWidget {
  const HumanChatListScreen({super.key, this.title = 'Chats'});

  /// "Chats" in NeuraTalk; "Personal chats" in the business app.
  final String title;

  @override
  State<HumanChatListScreen> createState() => _HumanChatListScreenState();
}

class _HumanChatListScreenState extends State<HumanChatListScreen> {
  bool _showArchived = false;
  bool _showLocked = false;
  String _query = '';
  _Filter _filter = _Filter.all;
  final _search = TextEditingController();

  bool get _personalApp => widget.title == 'Chats';
  bool get _mainList => !_showArchived && !_showLocked;

  void _onLock() {
    if (!mounted) return;
    // Leaving the app closes the locked folder.
    if (_showLocked && !ChatLock.instance.unlocked) _showLocked = false;
    setState(() {});
  }

  @override
  void dispose() {
    ChatLock.instance.removeListener(_onLock);
    _search.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    final provider = context.read<PersonalChatProvider>();
    provider.loadThreads();
    provider.setSelfId(context.read<AuthProvider>().user?['id']?.toString());
    provider.connectStream();
    context.read<GroupChatProvider>().loadGroups();
    ChatLock.instance.addListener(_onLock);
    ChatLock.instance.load();
    // Show saved contact names (as Calls does) once contacts are read.
    ContactResolver.instance.ensureLoaded().then((_) {
      if (mounted) setState(() {});
    });
  }

  String _formatTime(dynamic raw) {
    if (raw == null) return '';
    try {
      final dt = DateTime.parse(raw.toString()).toLocal();
      final now = DateTime.now();
      final diff = DateTime(now.year, now.month, now.day).difference(DateTime(dt.year, dt.month, dt.day)).inDays;
      if (diff == 0) {
        final hour12 = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
        return '$hour12:${dt.minute.toString().padLeft(2, '0')} ${dt.hour < 12 ? 'am' : 'pm'}';
      }
      if (diff == 1) return 'Yesterday';
      if (diff < 7) return const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][dt.weekday - 1];
      return '${dt.day}/${dt.month}/${dt.year % 100}';
    } catch (_) {
      return '';
    }
  }

  String _peerName(Map<String, dynamic> t) {
    final peer = (t['peer'] as Map?) ?? const {};
    return ContactResolver.instance.nameFor(peer['phone']?.toString()) ?? peer['displayName']?.toString() ?? 'Unknown user';
  }

  bool _matches(String text) => _query.trim().isEmpty || text.toLowerCase().contains(_query.trim().toLowerCase());

  static DateTime _timeOf(Map<String, dynamic> t) {
    final Object? raw = switch (t['_kind']) {
      'b' => (t['lastMessage'] as Map?)?['createdAt'],
      'g' => (t['lastMessage'] as Map?)?['createdAt'] ?? t['createdAt'],
      _ => t['lastMessageAt'],
    };
    return DateTime.tryParse(raw?.toString() ?? '') ?? DateTime(1970);
  }

  static int _unreadOf(Map<String, dynamic> t) => (t['unreadCount'] as num?)?.toInt() ?? 0;

  /// Rows for the current folder, filter and search: pinned first, then newest.
  List<Map<String, dynamic>> _visibleItems(PersonalChatProvider provider, GroupChatProvider groups) {
    final personal = provider.threads.where((t) {
      final locked = ChatLock.instance.isLocked('p:${t['id']}');
      if (locked != _showLocked) return false;
      if (!_showLocked && (t['isArchived'] == true) != _showArchived) return false;
      final peer = (t['peer'] as Map?) ?? const {};
      return _matches('${_peerName(t)} ${peer['displayName'] ?? ''} ${peer['phone'] ?? ''} ${t['lastMessagePreview'] ?? ''}');
    }).map((t) => {...t, '_kind': 'p'});

    final items = <Map<String, dynamic>>[...personal];
    if (_mainList) {
      items.addAll(provider.businessThreads
          .where((b) => _matches('${b['businessName'] ?? ''} ${(b['lastMessage'] as Map?)?['content'] ?? ''}'))
          .map((b) => {...b, '_kind': 'b'}));
      items.addAll(groups.groups
          .where((g) => !ChatLock.instance.isLocked('g:${g['id']}'))
          .where((g) => _matches('${g['name'] ?? ''} ${(g['lastMessage'] as Map?)?['preview'] ?? ''}'))
          .map((g) => {...g, '_kind': 'g'}));
    }

    final filtered = items.where((t) => switch (_filter) {
          _Filter.all => true,
          _Filter.unread => _unreadOf(t) > 0,
          _Filter.favourites => t['_kind'] == 'p' && t['isFavorite'] == true,
          _Filter.groups => t['_kind'] == 'g',
        }).toList();
    filtered.sort((a, b) {
      final aPinned = a['isPinned'] == true;
      final bPinned = b['isPinned'] == true;
      if (aPinned != bPinned) return aPinned ? -1 : 1;
      return _timeOf(b).compareTo(_timeOf(a));
    });
    return filtered;
  }

  int _unreadChats(PersonalChatProvider provider) =>
      provider.threads.where((t) => t['isArchived'] != true && !ChatLock.instance.isLocked('p:${t['id']}') && _unreadOf(t) > 0).length +
      provider.businessThreads.where((b) => _unreadOf(b) > 0).length;

  void _showThreadActions(Map<String, dynamic> thread) {
    final threadId = thread['id'] as int;
    final isPinned = thread['isPinned'] == true;
    final isArchived = thread['isArchived'] == true;
    final isMuted = thread['isMuted'] == true;
    final isFavorite = thread['isFavorite'] == true;
    final provider = context.read<PersonalChatProvider>();
    Future<void> run(Future<void> Function() action) async {
      try {
        await action();
      } catch (_) {
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't update this chat. Check your connection and try again.")));
      }
    }

    Widget item(IconData icon, String label, VoidCallback onTap) => ListTile(
          leading: Icon(icon, color: AppColors.cyan),
          title: Text(label, style: TextStyle(color: AppColors.ink)),
          onTap: onTap,
        );

    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            item(isFavorite ? Icons.star : Icons.star_outline, isFavorite ? 'Remove from Favourites' : 'Add to Favourites', () {
              Navigator.pop(sheetContext);
              run(() => provider.updateThreadState(threadId, favorite: !isFavorite));
            }),
            item(isPinned ? Icons.push_pin : Icons.push_pin_outlined, isPinned ? 'Unpin' : 'Pin', () {
              Navigator.pop(sheetContext);
              run(() => provider.updateThreadState(threadId, pinned: !isPinned));
            }),
            item(isMuted ? Icons.notifications_off : Icons.notifications_off_outlined, isMuted ? 'Unmute' : 'Mute', () {
              Navigator.pop(sheetContext);
              run(() => provider.updateThreadState(threadId, muted: !isMuted));
            }),
            item(ChatLock.instance.isLocked('p:$threadId') ? Icons.lock_open : Icons.lock_outline,
                ChatLock.instance.isLocked('p:$threadId') ? 'Unlock chat' : 'Lock chat', () {
              Navigator.pop(sheetContext);
              final key = 'p:$threadId';
              ChatLock.instance.isLocked(key) ? ChatLock.instance.unlockChat(context, key) : ChatLock.instance.lock(context, key);
            }),
            item(isArchived ? Icons.unarchive_outlined : Icons.archive_outlined, isArchived ? 'Unarchive' : 'Archive', () {
              Navigator.pop(sheetContext);
              run(() => provider.updateThreadState(threadId, archived: !isArchived));
            }),
          ],
        ),
      ),
    );
  }

  void _openNeuraAi([String? prompt]) =>
      Navigator.push(context, MaterialPageRoute(builder: (_) => ChatScreen(initialPrompt: prompt)));

  Future<void> _refresh() async {
    await Future.wait([
      context.read<PersonalChatProvider>().loadThreads(),
      context.read<GroupChatProvider>().loadGroups(),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<PersonalChatProvider>();
    final groups = context.watch<GroupChatProvider>();
    final visible = _visibleItems(provider, groups);
    final hasAnything = provider.threads.isNotEmpty || provider.businessThreads.isNotEmpty || groups.groups.isNotEmpty;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        titleSpacing: _mainList ? 16 : null,
        title: _mainList && _personalApp
            ? Semantics(header: true, label: 'NeuraTalk', child: const ExcludeSemantics(child: NeuraLogo(size: 22)))
            : Text(_showLocked ? 'Locked chats' : _showArchived ? 'Archived' : widget.title),
        leading: _mainList
            ? null
            : IconButton(icon: const Icon(Icons.arrow_back), onPressed: () => setState(() { _showArchived = false; _showLocked = false; })),
        actions: [
          if (_mainList) ...[
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: Material(
                color: AppColors.blueTint,
                borderRadius: BorderRadius.circular(14),
                child: InkWell(
                  borderRadius: BorderRadius.circular(14),
                  onTap: _openNeuraAi,
                  child: Tooltip(
                    message: 'Neura AI',
                    child: SizedBox(width: 44, height: 44, child: Icon(Icons.auto_awesome, color: AppColors.cyan, size: 24)),
                  ),
                ),
              ),
            ),
            IconButton(
              icon: Icon(Icons.qr_code_scanner, color: AppColors.ink),
              tooltip: 'Scan QR code to use NeuraTalk on a computer',
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const LinkedDevicesScreen())),
            ),
            _menu(),
          ],
        ],
      ),
      floatingActionButton: _mainList
          ? FloatingActionButton(
              heroTag: 'new-chat',
              tooltip: 'New chat',
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const UserDiscoveryScreen())),
              backgroundColor: AppColors.cyan,
              foregroundColor: AppColors.onAccent,
              elevation: 0,
              highlightElevation: 0,
              shape: const CircleBorder(),
              child: const Icon(Icons.add_comment_outlined),
            )
          : null,
      body: RefreshIndicator(
        onRefresh: _refresh,
        color: AppColors.cyan,
        child: provider.loadingThreads && provider.threads.isEmpty
            ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
            : provider.threadsError != null
                ? ListView(children: [
                    NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load your chats", message: provider.threadsError!, error: true,
                        actionLabel: 'Try again', onAction: provider.loadThreads),
                  ])
                : ListView(
                    padding: const EdgeInsets.only(bottom: 96),
                    children: [
                      if (_mainList || _query.isNotEmpty) _searchBox(),
                      if (_mainList && _query.trim().isNotEmpty && _personalApp) _askNeuraRow(),
                      if (_mainList && _query.isEmpty) _filterChips(provider),
                      if (_mainList && _personalApp && _query.isEmpty && _filter == _Filter.all) _NeuraAiCard(onTap: _openNeuraAi),
                      if (_mainList && ChatLock.instance.count > 0 && _query.isEmpty && _filter == _Filter.all)
                        ListTile(
                          leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(Icons.lock_outline, color: AppColors.cyan)),
                          title: Text('Locked chats', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
                          subtitle: Text('Open with your secret code', style: TextStyle(color: AppColors.textSecondary)),
                          onTap: () async {
                            if (await ChatLock.instance.verify(context) && mounted) setState(() => _showLocked = true);
                          },
                        ),
                      if (!hasAnything && _mainList && _query.isEmpty)
                        _firstRunEmpty()
                      else if (visible.isEmpty)
                        _filterEmpty(),
                      for (final t in visible)
                        switch (t['_kind']) {
                          'b' => _businessTile(t),
                          'g' => _groupTile(t),
                          _ => _threadTile(t),
                        },
                    ],
                  ),
      ),
    );
  }

  Widget _menu() => PopupMenuButton<String>(
        tooltip: 'More',
        icon: Icon(Icons.more_vert, color: AppColors.ink),
        onSelected: (v) {
          if (v == 'contacts') {
            Navigator.push(context, MaterialPageRoute(builder: (_) => const ContactsScreen()));
          } else if (v == 'groups') {
            Navigator.push(context, MaterialPageRoute(builder: (_) => const GroupChatListScreen()));
          } else if (v == 'business') {
            Navigator.push(context, MaterialPageRoute(builder: (_) => const BusinessMessagesScreen()));
          } else if (v == 'communities') {
            Navigator.push(context, MaterialPageRoute(builder: (_) => const CommunitiesScreen()));
          } else if (v == 'archived') {
            setState(() => _showArchived = true);
          } else if (v == 'broadcast') {
            Navigator.push(context, MaterialPageRoute(builder: (_) => const BroadcastListsScreen()));
          } else if (v == 'join') {
            askForGroupLink(context);
          } else if (v == 'wallpaper') {
            Navigator.push(context, MaterialPageRoute(builder: (_) => const WallpaperPickerScreen(chatKey: 'default', title: 'Wallpaper for all chats')));
          }
        },
        itemBuilder: (_) => const [
          PopupMenuItem(value: 'groups', child: ListTile(leading: Icon(Icons.groups_outlined), title: Text('New group & all groups'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'business', child: ListTile(leading: Icon(Icons.storefront_outlined), title: Text('Business messages'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'broadcast', child: ListTile(leading: Icon(Icons.campaign_outlined), title: Text('Broadcast lists'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'join', child: ListTile(leading: Icon(Icons.link), title: Text('Join group with link'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'contacts', child: ListTile(leading: Icon(Icons.contacts_outlined), title: Text('Contacts'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'communities', child: ListTile(leading: Icon(Icons.groups_2_outlined), title: Text('Communities'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'wallpaper', child: ListTile(leading: Icon(Icons.wallpaper_outlined), title: Text('Wallpaper'), contentPadding: EdgeInsets.zero)),
          PopupMenuItem(value: 'archived', child: ListTile(leading: Icon(Icons.archive_outlined), title: Text('Archived chats'), contentPadding: EdgeInsets.zero)),
        ],
      );

  Widget _searchBox() => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 6),
        child: TextField(
          controller: _search,
          onChanged: (v) => setState(() => _query = v),
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: _personalApp && _mainList ? 'Ask Neura AI or Search' : 'Search chats',
            prefixIcon: Icon(Icons.search, color: AppColors.textSecondary),
            suffixIcon: _query.isEmpty
                ? null
                : IconButton(
                    icon: Icon(Icons.close, color: AppColors.textMuted),
                    tooltip: 'Clear search',
                    onPressed: () => setState(() {
                      _search.clear();
                      _query = '';
                    }),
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

  /// Typing in the search box also offers to ask Neura AI the same words.
  Widget _askNeuraRow() => ListTile(
        key: const Key('ask-neura-ai'),
        leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(Icons.auto_awesome, color: AppColors.cyan, size: 20)),
        title: Text('Ask Neura AI', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
        subtitle: Text('"${_query.trim()}"', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary)),
        trailing: Icon(Icons.arrow_forward, color: AppColors.cyan),
        onTap: () => _openNeuraAi(_query.trim()),
      );

  Widget _filterChips(PersonalChatProvider provider) {
    final unread = _unreadChats(provider);
    Widget chip(_Filter f, String label, {IconData? icon, int? count}) {
      final selected = _filter == f;
      final fg = selected ? AppColors.onAccent : AppColors.ink;
      return Padding(
        padding: const EdgeInsets.only(right: 8),
        child: Semantics(
          selected: selected,
          button: true,
          child: Material(
            color: selected ? AppColors.cyan : AppColors.surface,
            shape: StadiumBorder(side: BorderSide(color: selected ? AppColors.cyan : AppColors.border)),
            child: InkWell(
              customBorder: const StadiumBorder(),
              onTap: () => setState(() => _filter = f),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  if (icon != null) ...[Icon(icon, size: 17, color: selected ? fg : AppColors.textSecondary), const SizedBox(width: 6)],
                  Text(label, style: TextStyle(color: fg, fontSize: 14.5, fontWeight: selected ? FontWeight.w700 : FontWeight.w600)),
                  if (count != null && count > 0) ...[
                    const SizedBox(width: 6),
                    Text(count > 99 ? '99+' : '$count', style: TextStyle(color: selected ? fg : AppColors.cyanDark, fontSize: 14, fontWeight: FontWeight.w700)),
                  ],
                ]),
              ),
            ),
          ),
        ),
      );
    }

    return SizedBox(
      height: 52,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
        children: [
          chip(_Filter.all, 'All'),
          chip(_Filter.unread, 'Unread', count: unread),
          chip(_Filter.favourites, 'Favourites', icon: Icons.star_rounded),
          chip(_Filter.groups, 'Groups', icon: Icons.groups_rounded),
        ],
      ),
    );
  }

  Widget _filterEmpty() {
    final (IconData icon, String title, String message) = _query.trim().isNotEmpty
        ? (Icons.search_off, 'No chats match "${_query.trim()}"', 'Try another name or word.')
        : _showLocked
            ? (Icons.lock_outline, 'No locked chats', 'Long-press a chat and choose Lock chat.')
            : _showArchived
                ? (Icons.archive_outlined, 'No archived chats', 'Chats you archive appear here.')
                : switch (_filter) {
                    _Filter.unread => (Icons.mark_chat_read_outlined, 'All caught up', 'No unread chats.'),
                    _Filter.favourites => (Icons.star_outline, 'No favourites yet', 'Long-press a chat and choose Add to Favourites.'),
                    _Filter.groups => (Icons.groups_outlined, 'No groups yet', 'Create a group from the menu, or join one with a link.'),
                    _Filter.all => (Icons.forum_outlined, 'No chats', ''),
                  };
    return Padding(
      padding: const EdgeInsets.fromLTRB(32, 40, 32, 24),
      child: Column(children: [
        Icon(icon, size: 40, color: AppColors.textMuted),
        const SizedBox(height: 12),
        Text(title, textAlign: TextAlign.center, style: TextStyle(color: AppColors.ink, fontSize: 16.5, fontWeight: FontWeight.w700)),
        if (message.isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(message, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary, fontSize: 14.5)),
        ],
      ]),
    );
  }

  Widget _firstRunEmpty() => Padding(
        padding: const EdgeInsets.fromLTRB(32, 48, 32, 24),
        child: Column(
          children: [
            Container(
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(color: AppColors.blueTint, shape: BoxShape.circle),
              child: Icon(Icons.forum_outlined, color: AppColors.cyan, size: 40),
            ),
            const SizedBox(height: 20),
            Text('No conversations yet', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Text('Find someone on NeuraTalk to start chatting', textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary, fontSize: 15)),
            const SizedBox(height: 24),
            ElevatedButton.icon(
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const UserDiscoveryScreen())),
              icon: const Icon(Icons.person_add_alt_1),
              label: const Text('Find people'),
            ),
          ],
        ),
      );

  Widget _unreadBadge(int unread, {bool muted = false}) => Container(
        constraints: const BoxConstraints(minWidth: 22),
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
        decoration: BoxDecoration(color: muted ? AppColors.textMuted : AppColors.cyan, borderRadius: BorderRadius.circular(11)),
        child: Text(unread > 99 ? '99+' : '$unread', textAlign: TextAlign.center, style: const TextStyle(color: AppColors.onAccent, fontSize: 11.5, fontWeight: FontWeight.w700)),
      );

  /// One chat row: avatar, name + time, preview + badge.
  Widget _row({
    required Widget avatar,
    required Widget name,
    required String time,
    required Widget preview,
    required int unread,
    bool muted = false,
    List<Widget> nameExtras = const [],
    required VoidCallback onTap,
    VoidCallback? onLongPress,
  }) {
    return InkWell(
      onTap: onTap,
      onLongPress: onLongPress,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
        child: Row(children: [
          avatar,
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(child: Row(children: [Flexible(child: name), ...nameExtras])),
                const SizedBox(width: 8),
                Text(time, style: TextStyle(color: unread > 0 ? AppColors.cyanDark : AppColors.textMuted, fontSize: 12.5, fontWeight: unread > 0 ? FontWeight.w600 : FontWeight.w400)),
              ]),
              const SizedBox(height: 4),
              Row(children: [
                Expanded(child: preview),
                if (unread > 0) ...[const SizedBox(width: 8), _unreadBadge(unread, muted: muted)],
              ]),
            ]),
          ),
        ]),
      ),
    );
  }

  Text _nameText(String name, int unread) => Text(name,
      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 16.5, fontWeight: unread > 0 ? FontWeight.w700 : FontWeight.w600));

  Text _previewText(String text, int unread) => Text(text,
      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: unread > 0 ? AppColors.textPrimary : AppColors.textSecondary, fontSize: 14.5));

  /// A business chat: its logo, name and verified tick (never a bare number).
  Widget _businessTile(Map<String, dynamic> t) {
    final last = (t['lastMessage'] as Map?) ?? const {};
    final unread = _unreadOf(t);
    final name = t['businessName']?.toString() ?? 'Business';
    final preview = '${last['fromBusiness'] == false ? 'You: ' : ''}${last['content'] ?? ''}';
    return _row(
      avatar: NtAvatar(name: name, avatarUrl: t['logoUrl'] as String?, size: 52),
      name: _nameText(name, unread),
      nameExtras: [
        if (t['verified'] == true)
          Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.verified, size: 16, color: AppColors.cyan, semanticLabel: 'Verified business')),
      ],
      time: _formatTime(last['createdAt']),
      unread: unread,
      preview: Row(children: [
        Icon(Icons.storefront_outlined, size: 14, color: AppColors.textMuted, semanticLabel: t['blocked'] == true ? 'Business, blocked' : 'Business'),
        const SizedBox(width: 4),
        Expanded(child: _previewText(t['blocked'] == true ? 'Blocked' : preview, unread)),
      ]),
      onTap: () async {
        await Navigator.push(context, MaterialPageRoute(
          builder: (_) => BusinessChatScreen(businessId: (t['businessId'] as num).toInt(), businessName: name),
        ));
        if (mounted) context.read<PersonalChatProvider>().loadBusinessThreads();
      },
    );
  }

  Widget _groupTile(Map<String, dynamic> g) {
    final biz = g['business'] as Map?;
    final name = biz?['name']?.toString() ?? g['name']?.toString() ?? 'Group';
    final last = (g['lastMessage'] as Map?) ?? const {};
    final preview = last.isEmpty ? 'Group created' : '${last['isMine'] == true ? 'You: ' : ''}${last['preview'] ?? ''}';
    final photo = (biz?['logoUrl'] ?? g['avatarUrl'] ?? g['photoUrl']) as String?;
    return _row(
      avatar: photo == null
          ? CircleAvatar(
              radius: 26,
              backgroundColor: AppColors.blueTint,
              child: Icon(Icons.groups_rounded, color: AppColors.cyan, size: 26, semanticLabel: 'Group'),
            )
          : NtAvatar(name: name, avatarUrl: photo, size: 52),
      name: _nameText(name, 0),
      nameExtras: [
        if (biz?['verified'] == true)
          Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.verified, size: 16, color: AppColors.cyan, semanticLabel: 'Verified business')),
      ],
      time: _formatTime(last['createdAt']),
      unread: 0,
      preview: _previewText(preview, 0),
      onTap: () async {
        await Navigator.push(context, MaterialPageRoute(builder: (_) => GroupConversationScreen(groupId: g['id'] as int)));
        if (mounted) context.read<GroupChatProvider>().loadGroups();
      },
    );
  }

  static bool _isTranslatedPair(Map<String, dynamic> thread) {
    String base(Object? v) => (v?.toString() ?? '').toLowerCase().split(RegExp(r'[-_]')).first;
    final mine = base(thread['viewerLanguage']);
    final theirs = base(thread['peerLanguage']);
    return mine.isNotEmpty && theirs.isNotEmpty && mine != theirs;
  }

  /// Sent / delivered / read ticks on your own last message (server decides,
  /// honouring both people's read-receipt setting).
  Widget? _tick(Object? tick) => switch (tick) {
        'read' => Icon(Icons.done_all, size: 17, color: AppColors.cyan, semanticLabel: 'Read'),
        'delivered' => Icon(Icons.done_all, size: 17, color: AppColors.textMuted, semanticLabel: 'Delivered'),
        'sent' => Icon(Icons.done, size: 17, color: AppColors.textMuted, semanticLabel: 'Sent'),
        _ => null,
      };

  Widget _threadTile(Map<String, dynamic> thread) {
    final peer = (thread['peer'] as Map<String, dynamic>?) ?? const {};
    final unread = _unreadOf(thread);
    final isMuted = thread['isMuted'] == true;
    final name = _peerName(thread);
    final tick = _tick(thread['lastMessageTick']);
    return _row(
      avatar: NtAvatar(name: name, avatarUrl: peer['avatarUrl'] as String?, size: 52, online: thread['peerOnline'] == true),
      name: _nameText(name, unread),
      nameExtras: [
        if (thread['isFavorite'] == true) Padding(padding: const EdgeInsets.only(left: 5), child: Icon(Icons.star_rounded, size: 15, color: AppColors.orange, semanticLabel: 'Favourite')),
        if (thread['isPinned'] == true) Padding(padding: const EdgeInsets.only(left: 5), child: Icon(Icons.push_pin, size: 14, color: AppColors.textMuted, semanticLabel: 'Pinned')),
        if (isMuted) Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.notifications_off, size: 14, color: AppColors.textMuted, semanticLabel: 'Muted')),
      ],
      time: _formatTime(thread['lastMessageAt']),
      unread: unread,
      muted: isMuted,
      // The language pair lives in the chat itself; here a small translate
      // mark only says "this chat is translated" when the languages differ.
      preview: Row(children: [
        if (tick != null) Padding(padding: const EdgeInsets.only(right: 4), child: tick),
        if (_isTranslatedPair(thread))
          Padding(padding: const EdgeInsets.only(right: 4), child: Icon(Icons.translate, size: 15, color: AppColors.cyan, semanticLabel: 'Translated chat')),
        Expanded(child: _previewText(thread['lastMessagePreview']?.toString() ?? 'Say hello 👋', unread)),
      ]),
      onTap: () async {
        await Navigator.push(context, MaterialPageRoute(builder: (_) => ConversationScreen(thread: thread)));
        if (mounted) context.read<PersonalChatProvider>().loadThreads();
      },
      onLongPress: () => _showThreadActions(thread),
    );
  }
}

/// "Neura AI — Translate, Summarize, Write & More": opens the assistant.
class _NeuraAiCard extends StatelessWidget {
  final VoidCallback onTap;
  const _NeuraAiCard({required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      child: Material(
        color: Colors.transparent,
        child: Ink(
          decoration: BoxDecoration(
            gradient: AppColors.aiCardGradient,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: AppColors.isDark ? AppColors.border : AppColors.lightBlue.withValues(alpha: 0.6)),
          ),
          child: InkWell(
            key: const Key('neura-ai-card'),
            borderRadius: BorderRadius.circular(18),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 14, 14),
              child: Row(children: [
                Icon(Icons.auto_awesome, color: AppColors.cyan, size: 32),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('Neura AI', style: TextStyle(color: AppColors.ink, fontSize: 17.5, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text('Translate, Summarize, Write & More', style: TextStyle(color: AppColors.textSecondary, fontSize: 14)),
                  ]),
                ),
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: AppColors.ink.withValues(alpha: 0.7), width: 1.6)),
                  child: Icon(Icons.chevron_right, color: AppColors.ink, size: 22),
                ),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
