import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neuratalk/widgets/nt_ui.dart';

/// Bottom menus must never hide options below the screen edge: on a small
/// phone with large system text the last option is still reachable.
void main() {
  testWidgets('showNtSheet: 12 options on a 360x640 phone at 200% text, last one reachable', (tester) async {
    tester.view.physicalSize = const Size(360 * 3, 640 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    String? picked;
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2.0)),
        child: child!,
      ),
      home: Builder(
        builder: (context) => Scaffold(
          body: Center(
            child: TextButton(
              onPressed: () async {
                picked = await showNtSheet<String>(
                  context: context,
                  builder: (sheet) => SafeArea(
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      for (var i = 1; i <= 12; i++)
                        ListTile(title: Text('Option $i'), onTap: () => Navigator.pop(sheet, 'Option $i')),
                    ]),
                  ),
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull); // no overflow
    await tester.scrollUntilVisible(find.text('Option 12'), 200, scrollable: find.byType(Scrollable).last);
    await tester.tap(find.text('Option 12'));
    await tester.pumpAndSettle();
    expect(picked, 'Option 12');
  });

  testWidgets('NtSheetTile: long labels stay on one line, no overflow at 200% text', (tester) async {
    tester.view.physicalSize = const Size(360 * 3, 640 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2.0)),
        child: child!,
      ),
      home: Scaffold(
        body: GridView.count(crossAxisCount: 3, children: [
          for (final l in ['Gallery', 'Document', 'View once', 'Ask location', 'Ask address'])
            NtSheetTile(icon: Icons.photo_library_outlined, label: l, onTap: () {}),
        ]),
      ),
    ));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
