import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../services/media_store.dart';
import '../theme/app_theme.dart';
import 'nt_ui.dart';

/// Gallery / Camera / Video / Document picker sheet. Returns the chosen files
/// (already checked against the size limit and blocked types), or an empty list.
class AttachmentPicker {
  static const maxItems = 10;

  /// [onLocation] adds a Location tile; it runs instead of picking files.
  /// [onEvent] adds an Event tile (group events).
  /// [onAskLocation] (businesses) adds "Ask location": the customer gets a Send location button.
  static Future<List<(File, String)>> show(BuildContext context, {VoidCallback? onLocation, VoidCallback? onEvent, VoidCallback? onAskLocation, VoidCallback? onAskAddress}) async {
    final choice = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      // Grows to fit all tiles and scrolls when needed: nothing cut off.
      isScrollControlled: true,
      constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
      builder: (sheet) {
        Widget item(String id, IconData icon, String label) =>
            NtSheetTile(icon: icon, label: label, onTap: () => Navigator.pop(sheet, id));
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: GridView.count(
              crossAxisCount: 3,
              shrinkWrap: true,
              children: [
                item('gallery', Icons.photo_library_outlined, 'Gallery'),
                item('camera', Icons.photo_camera_outlined, 'Camera'),
                item('video', Icons.videocam_outlined, 'Video'),
                item('document', Icons.insert_drive_file_outlined, 'Document'),
                if (onLocation != null) item('location', Icons.location_on_outlined, 'Location'),
                if (onEvent != null) item('event', Icons.event_outlined, 'Event'),
                if (onAskLocation != null) item('ask_location', Icons.share_location, 'Ask location'),
                if (onAskAddress != null) item('ask_address', Icons.home_outlined, 'Ask address'),
              ],
            ),
          ),
        );
      },
    );
    if (choice == null || !context.mounted) return const [];
    if (choice == 'location') {
      onLocation?.call();
      return const [];
    }
    if (choice == 'event') {
      onEvent?.call();
      return const [];
    }
    if (choice == 'ask_location') {
      onAskLocation?.call();
      return const [];
    }
    if (choice == 'ask_address') {
      onAskAddress?.call();
      return const [];
    }

    List<(File, String)> picked = const [];
    try {
      switch (choice) {
        case 'gallery':
          // The system Photo Picker needs no permission.
          final media = await ImagePicker().pickMultipleMedia(limit: maxItems);
          picked = [for (final x in media) (File(x.path), _nameOf(x))];
        case 'camera':
          final x = await ImagePicker().pickImage(source: ImageSource.camera, imageQuality: 88, maxWidth: 2560);
          if (x != null) picked = [(File(x.path), _nameOf(x))];
        case 'video':
          final x = await ImagePicker().pickVideo(source: ImageSource.camera, maxDuration: const Duration(minutes: 5));
          if (x != null) picked = [(File(x.path), _nameOf(x))];
        case 'document':
          final result = await FilePicker.platform.pickFiles(allowMultiple: true, withData: false);
          picked = [
            for (final f in (result?.files ?? const <PlatformFile>[]))
              if (f.path != null) (File(f.path!), f.name),
          ];
      }
    } catch (_) {
      if (context.mounted) _toast(context, 'Could not open ${choice == 'document' ? 'your files' : choice == 'gallery' ? 'your gallery' : 'the camera'}.');
      return const [];
    }

    final ok = <(File, String)>[];
    for (final (file, name) in picked.take(maxItems)) {
      if (MediaStore.isBlocked(name)) {
        if (context.mounted) _toast(context, '"$name" can\'t be sent: apps and scripts are blocked for safety.');
        continue;
      }
      final size = await file.length();
      if (size == 0) continue;
      if (size > MediaStore.maxUploadBytes) {
        if (context.mounted) {
          _toast(context, '"$name" is ${MediaStore.formatSize(size)}. The limit is ${MediaStore.formatSize(MediaStore.maxUploadBytes)}.');
        }
        continue;
      }
      ok.add((file, name));
    }
    return ok;
  }

  static String _nameOf(XFile x) {
    final name = x.name.isNotEmpty ? x.name : x.path.split(Platform.pathSeparator).last;
    return name.contains('.') ? name : '$name.jpg';
  }

  static void _toast(BuildContext context, String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
}
