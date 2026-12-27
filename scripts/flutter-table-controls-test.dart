// Flutter `Table` control gate — copied into the CI scaffold-parity project by
// `generated-flutter-build.yml`, NOT emitted into user projects.
//
// Does the Table's sort header and pager actually DRIVE the page state they are
// bound to?  A control that RENDERS and a control that WORKS look identical in a
// built bundle; only this tells them apart.
//
// Flutter web renders to CANVAS, so the Playwright DOM smoke that proves the
// Feliz leg is not available here.  A widget test is: it pumps the real
// generated page, taps the real generated controls and reads the real generated
// Notifier.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:app/pages/product_list_page.dart';

void main() {
  testWidgets('sort header and pager drive the page state', (tester) async {
    final container = ProviderContainer();
    addTearDown(container.dispose);

    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: ProductListPage()),
    ));
    await tester.pumpAndSettle();

    // The table shows once the page holds rows.
    await tester.tap(find.text('Load'));
    await tester.pumpAndSettle();
    expect(find.text('alpha'), findsOneWidget);
    expect(container.read(productListProvider).pageNum, 1);
    expect(container.read(productListProvider).sortKey, '');

    // Tap the "Name" column header → sort key + ascending.
    await tester.tap(find.ancestor(of: find.text('Name'), matching: find.byType(InkWell)).first);
    await tester.pumpAndSettle();
    expect(container.read(productListProvider).sortKey, 'name');
    expect(container.read(productListProvider).sortDir, 'asc');

    // Re-tap the SAME column → direction flips (not a second key change).
    await tester.tap(find.ancestor(of: find.text('Name'), matching: find.byType(InkWell)).first);
    await tester.pumpAndSettle();
    expect(container.read(productListProvider).sortKey, 'name');
    expect(container.read(productListProvider).sortDir, 'desc');

    // Next / Prev move the page, and Prev is disabled on page 1.
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(container.read(productListProvider).pageNum, 2);
    await tester.tap(find.text('Prev'));
    await tester.pumpAndSettle();
    expect(container.read(productListProvider).pageNum, 1);
    final prev = tester.widget<TextButton>(
      find.ancestor(of: find.text('Prev'), matching: find.byType(TextButton)),
    );
    expect(prev.onPressed, isNull, reason: 'Prev must be disabled on page 1');
  });
}
