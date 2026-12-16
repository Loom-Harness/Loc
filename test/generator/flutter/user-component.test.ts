// Phase 6 — user components.  A `component Foo(params) { body }` declaration
// emits a Dart `StatelessWidget` into `lib/components.dart` (one final field per
// param, the walked body as the `build` return); an invocation `Foo(a: x)`
// renders as a widget constructor call and the page imports `../components.dart`.
// Only USED, stateless, value-param, no-read components are emitted; stateful /
// extern / read-bearing components fall back to the diagnostic comment.  No Dart
// is compiled here; generated-flutter-build.yml owns the SDK gate.

import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// READ-BEARING components.  Until this shipped, a component whose body issued an
// api read was dropped WHOLE — `lib/components.dart` was not emitted at all and
// every call site became `const SizedBox.shrink() /* unknown layout component:
// … */`.  Valid Dart, missing UI.
//
// The fix is the shape a read-bearing PAGE already takes: a Riverpod
// `ConsumerWidget` whose `build` receives the `WidgetRef` and hoists
// `ref.watch(<var>Provider…)` through the same `renderDataBindings` seam.
// `collectFlutterReads` scans component bodies too, so the provider it watches
// is in `reads.dart`.
// ---------------------------------------------------------------------------
const READS = `
system S {
  api A with scaffoldApi(of: D)
  subdomain D { context C with scaffoldHandlers {
    aggregate Order { name: string }
    repository Orders for Order {}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui App {
    framework: flutter
    api Shop: A
    component RecentOrders(title: string) {
      body: Stack {
        Heading { title, level: 2 },
        QueryView { of: Shop.Order.all, loading: Loader {}, error: Alert { "e" }, empty: Empty { "none" },
          data: rows => Stack { For { each: rows, o => Text { o.name } } } }
      }
    }
    component OneOrder() {
      body: QueryView { of: Shop.Order.byId(id), single: true, loading: Loader {}, error: Alert { "e" },
        empty: Empty { "none" }, data: o => Text { o.name } }
    }
    page Home { route: "/" body: Stack { RecentOrders(title: "Recent"), OneOrder() } }
  }
  deployable api1 { platform: node contexts: [C] dataSources: [st] serves: A port: 8081 }
  deployable app { platform: flutter targets: api1 ui: App { Shop: api1 } port: 3006 }
}
`;

describe("flutter read-bearing user components", () => {
  it("emits a read component as a ConsumerWidget that watches its own provider", async () => {
    const files = await generateSystemFilesUnchecked(
      READS,
      "the READS ui deliberately pairs a SUPPORTED read component with the route-id-bearing `OneOrder`, which loom.user-component-deferred-target now reports; emitting from it is how these tests prove the deferral is PER COMPONENT, not per ui",
    );
    const comp = [...files.entries()].find(([k]) => k.endsWith("lib/components.dart"));
    expect(comp, "no components.dart — the read component was dropped whole").toBeDefined();
    const src = comp![1];
    expect(src).toContain("class RecentOrders extends ConsumerWidget {");
    expect(src).toContain("Widget build(BuildContext context, WidgetRef ref) {");
    // The data wiring: the hoisted watch, plus the two imports it needs.
    expect(src).toContain("ref.watch(orderAllProvider");
    expect(src).toContain("import 'package:flutter_riverpod/flutter_riverpod.dart';");
    expect(src).toContain("import 'reads.dart';");
    // Declared props still ride constructor fields.
    expect(src).toContain("final String title;");
  });

  it("the provider the component watches is emitted in reads.dart", async () => {
    const files = await generateSystemFilesUnchecked(
      READS,
      "the READS ui deliberately pairs a SUPPORTED read component with the route-id-bearing `OneOrder`, which loom.user-component-deferred-target now reports; emitting from it is how these tests prove the deferral is PER COMPONENT, not per ui",
    );
    const reads = [...files.entries()].find(([k]) => k.endsWith("lib/reads.dart"));
    expect(reads, "no reads.dart for a component-only read").toBeDefined();
    expect(reads![1]).toContain("orderAllProvider");
  });

  it("the call site renders the widget instead of the give-up comment", async () => {
    const files = await generateSystemFilesUnchecked(
      READS,
      "the READS ui deliberately pairs a SUPPORTED read component with the route-id-bearing `OneOrder`, which loom.user-component-deferred-target now reports; emitting from it is how these tests prove the deferral is PER COMPONENT, not per ui",
    );
    const page = [...files.entries()].find(([k]) => k.endsWith("home_page.dart"))![1];
    expect(page).toContain("import '../components.dart';");
    expect(page).toContain("RecentOrders(title: 'Recent')");
    expect(page).not.toContain("unknown layout component: RecentOrders");
  });

  it("a byId read in a component stays deferred — a component binds no route id", async () => {
    // `byId(id)` renders the bare local `id`, which only a page shell binds from
    // its route arguments.  Deferral keeps that honest rather than emitting Dart
    // that names nothing.
    const files = await generateSystemFilesUnchecked(
      READS,
      "the READS ui deliberately pairs a SUPPORTED read component with the route-id-bearing `OneOrder`, which loom.user-component-deferred-target now reports; emitting from it is how these tests prove the deferral is PER COMPONENT, not per ui",
    );
    const comp = [...files.entries()].find(([k]) => k.endsWith("lib/components.dart"))?.[1] ?? "";
    expect(comp).not.toContain("class OneOrder");
    const page = [...files.entries()].find(([k]) => k.endsWith("home_page.dart"))![1];
    expect(page).toContain("unknown layout component: OneOrder");
  });
});
