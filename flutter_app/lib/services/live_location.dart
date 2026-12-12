import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../theme/app_theme.dart';
import '../widgets/location_share.dart';
import 'api_service.dart';

/// Live location: while a share is running, the phone sends its position about
/// every 30 seconds. On Android this runs as a foreground service with a
/// "Sharing live location" notification, so it keeps going with the screen off
/// or the app in the background (like WhatsApp). Stops at the time limit or on
/// "Stop sharing".
class LiveLocationService extends ChangeNotifier {
  LiveLocationService._();
  static final LiveLocationService instance = LiveLocationService._();

  /// Running shares: id → end time.
  final Map<int, DateTime> active = {};
  StreamSubscription<Position>? _sub;
  DateTime _lastSent = DateTime.fromMillisecondsSinceEpoch(0);
  Timer? _expiry;

  bool isSharing(int id) => active.containsKey(id) && active[id]!.isAfter(DateTime.now());

  /// Start sharing in a 1:1 chat (threadId) or a group (groupId).
  Future<Map<String, dynamic>> start({int? threadId, int? groupId, required double lat, required double lng, double? accuracy, required int minutes}) async {
    final res = await ApiService.post('/api/live-locations', {
      if (threadId != null) 'threadId': threadId,
      if (groupId != null) 'groupId': groupId,
      'lat': lat, 'lng': lng, if (accuracy != null) 'accuracy': accuracy, 'minutes': minutes,
    });
    final live = Map<String, dynamic>.from(res['live'] as Map);
    active[live['id'] as int] = DateTime.now().add(Duration(seconds: (live['secondsLeft'] as num).toInt()));
    _ensureStream();
    notifyListeners();
    return res;
  }

  Future<void> stop(int id) async {
    active.remove(id);
    _maybeStopStream();
    notifyListeners();
    try {
      await ApiService.post('/api/live-locations/$id/stop', {});
    } catch (_) {/* ends on the server at its time limit anyway */}
  }

  /// After the app restarts: pick up shares that are still running.
  Future<void> resume() async {
    try {
      final res = await ApiService.get('/api/me/live-locations');
      for (final l in (res['live'] as List? ?? const [])) {
        final m = Map<String, dynamic>.from(l as Map);
        active[m['id'] as int] = DateTime.now().add(Duration(seconds: (m['secondsLeft'] as num).toInt()));
      }
      if (active.isNotEmpty) {
        final perm = await Geolocator.checkPermission();
        if (perm == LocationPermission.always || perm == LocationPermission.whileInUse) _ensureStream();
      }
      notifyListeners();
    } catch (_) {}
  }

  void _ensureStream() {
    _expiry ??= Timer.periodic(const Duration(seconds: 30), (_) => _dropEnded());
    if (_sub != null) return;
    final LocationSettings settings = (!kIsWeb && Platform.isAndroid)
        ? AndroidSettings(
            accuracy: LocationAccuracy.high,
            distanceFilter: 10,
            intervalDuration: const Duration(seconds: 30),
            foregroundNotificationConfig: const ForegroundNotificationConfig(
              notificationTitle: 'Sharing live location',
              notificationText: 'People in your chat can see where you are. Open NeuraTalk to stop.',
              enableWakeLock: true,
            ),
          )
        : const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 10);
    _sub = Geolocator.getPositionStream(locationSettings: settings).listen(_onPosition, onError: (_) {});
  }

  Future<void> _onPosition(Position p) async {
    _dropEnded();
    if (active.isEmpty) return;
    if (DateTime.now().difference(_lastSent) < const Duration(seconds: 25)) return;
    _lastSent = DateTime.now();
    for (final id in active.keys.toList()) {
      try {
        await ApiService.put('/api/live-locations/$id', {'lat': p.latitude, 'lng': p.longitude, 'accuracy': p.accuracy});
      } on ApiException catch (e) {
        // 410 = ended on the server (time up or stopped elsewhere); 404 = gone.
        if (e.statusCode == 410 || e.statusCode == 404) active.remove(id);
      } catch (_) {/* offline: try again with the next position */}
    }
    _maybeStopStream();
  }

  void _dropEnded() {
    final before = active.length;
    active.removeWhere((_, until) => until.isBefore(DateTime.now()));
    if (active.length != before) notifyListeners();
    _maybeStopStream();
  }

  void _maybeStopStream() {
    if (active.isNotEmpty) return;
    _sub?.cancel();
    _sub = null;
    _expiry?.cancel();
    _expiry = null;
  }
}

/// The live location message: map at the latest position, "Live until …",
/// and "Stop sharing" for the sender. Refreshes every 15 seconds while shown.
class LiveLocationBubble extends StatefulWidget {
  const LiveLocationBubble({super.key, required this.liveId, required this.initialGeo});
  final int liveId;
  final String? initialGeo;

  @override
  State<LiveLocationBubble> createState() => _LiveLocationBubbleState();
}

class _LiveLocationBubbleState extends State<LiveLocationBubble> {
  Map<String, dynamic>? _live;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (_live == null || _live!['active'] == true) _load();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get('/api/live-locations/${widget.liveId}');
      if (mounted) setState(() => _live = Map<String, dynamic>.from(res['live'] as Map));
    } catch (_) {}
  }

  String _ago(Object? secondsSinceUpdate) {
    if (secondsSinceUpdate is! num) return '';
    final d = Duration(seconds: secondsSinceUpdate.round());
    if (d.inMinutes < 1) return 'updated just now';
    if (d.inMinutes < 60) return 'updated ${d.inMinutes} min ago';
    return 'updated ${d.inHours} h ago';
  }

  @override
  Widget build(BuildContext context) {
    final l = _live;
    final start = parseGeo(widget.initialGeo ?? '');
    final lat = (l?['lat'] as num?)?.toDouble() ?? start?.$1 ?? 0;
    final lng = (l?['lng'] as num?)?.toDouble() ?? start?.$2 ?? 0;
    final isActive = l?['active'] == true;
    final mine = l?['mine'] == true;
    final left = (l?['secondsLeft'] as num?)?.toInt() ?? 0;
    final until = DateTime.now().add(Duration(seconds: left));
    final untilText = TimeOfDay.fromDateTime(until).format(context);
    return Material(
      key: Key('live-location-${widget.liveId}'),
      color: AppColors.surface,
      borderRadius: BorderRadius.circular(14),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => openInMaps(context, lat, lng),
        child: SizedBox(
          width: 250,
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            SizedBox(height: 120, child: MapPreview(lat: lat, lng: lng, loading: l == null && start == null)),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
              child: Row(children: [
                Icon(isActive ? Icons.share_location : Icons.location_off_outlined, color: isActive ? AppColors.green : AppColors.textMuted, size: 20),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(l == null ? 'Live location' : isActive ? 'Live until $untilText' : 'Live location ended',
                        style: TextStyle(color: AppColors.ink, fontSize: 15, fontWeight: FontWeight.w700)),
                    if (l != null)
                      Text(isActive ? _ago(l['secondsSinceUpdate']) : 'Last seen here · ${_ago(l['secondsSinceUpdate']).replaceFirst('updated ', '')}',
                          style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
                  ]),
                ),
              ]),
            ),
            if (isActive && mine)
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
                child: TextButton(
                  key: const Key('button-stop-live'),
                  onPressed: () async {
                    await LiveLocationService.instance.stop(widget.liveId);
                    await _load();
                  },
                  style: TextButton.styleFrom(foregroundColor: AppColors.red),
                  child: const Text('Stop sharing'),
                ),
              ),
          ]),
        ),
      ),
    );
  }
}
