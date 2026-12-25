// Flutter — model names in the positions `reserved-local-names.test.ts` leaves out,
// each a shape only `flutter analyze` would reject:
//   - page / store / component ACTION names are Dart METHODS (`void class()`,
//     `void switch()`), plus the page shell's tear-off
//     (`final class = notifier.class;`) and the store-action call
//     (`ref.read(cartProvider.notifier).switch()`);
//   - a component PARAM named after a widget / `State` member (`key`,
//     `context`, `widget`, `mounted`, `setState`, `build`) — a widget field
//     clashing with `Widget.key`, a `State` getter overriding `State.context`
//     (`invalid_override`) or `setState` (`conflicting_field_and_method`).
// Reserved / Object-member names take `dartMember`'s `<name>_`; component
// scope additionally respells the widget/`State` members (`dartComponentMember`),
// call sites included.

import { describe, expect, it } from "vitest";
import { dartComponentMember } from "../../../src/generator/flutter/dart-member.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYS = `
system Shop {
  subdomain Sales { context Orders has handlers {
    error Rejected { reason: string }
    aggregate Order has crud {
      code: string
      operation confirm(): Order or Rejected { code := "c" }
    }
  } }
  api ShopApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  ui App {
    store Cart {
      state { count: int = 0 }
      action switch() { let var = count + 1  count := var }
      action default(case: int) { let class = case + 1  count := class }
      action while() { count := 0 }
    }
    component Tag(key: string, context: int, widget: string, mounted: bool, setState: int, build: string) {
      state { n: int = 0 }
      action new() { n := n + context + setState }
      action bump() { let n = 5  n := n + 1 }
      body: Card { Stack {
        Button { "bump", onClick: bump },
        Text { \`{key} {widget} {mounted} {build} {n}\` },
        Button { "new", onClick: new }
      } }
    }
    page Home {
      route: "/"
      state { count: int = 0 }
      action class() { count := count + 1 }
      action default(do: int) { count := do }
      action switch() { Cart.switch() }
      action shadow() { let count = 100  count := count + 1 }
      body: Stack {
        Button { "sw", onClick: Cart.while },
        Button { "shadow", onClick: shadow },
        Text { \`{count} {Cart.count}\` },
        Tag(key: "a", context: 2, widget: "w", mounted: true, setState: 3, build: "b"),
        Button { "class", onClick: class },
        Button { "switch", onClick: switch }
      }
    }
  }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: ShopApi port: 3000 }
  deployable app { platform: flutter targets: api ui: App port: 3006 }
}`;

const files = async () => {
  const f = await generateSystemFiles(SYS);
  const get = (suffix: string) => [...f.entries()].find(([k]) => k.endsWith(suffix))![1];
  return {
    home: get("lib/pages/home_page.dart"),
    stores: get("lib/stores.dart"),
    components: get("lib/components.dart"),
  };
};

describe("dartComponentMember", () => {
  it("respells widget/State members and reserved words; leaves the rest", () => {
    expect(dartComponentMember("key")).toBe("key_");
    expect(dartComponentMember("context")).toBe("context_");
    expect(dartComponentMember("class")).toBe("class_");
    expect(dartComponentMember("label")).toBe("label");
  });
});

describe("flutter — reserved action names", () => {
  it("a page action: method, tear-off and the button that calls it", async () => {
    const { home } = await files();
    expect(home).toContain("  void class_() {");
    expect(home).toContain("  void default_(int do_) {");
    expect(home).toContain("final class_ = notifier.class_;");
    expect(home).toContain("onPressed: () { class_(); }");
    expect(home).not.toMatch(/void (class|default|switch)\(/);
  });

  it("a store action: method, call from a page action and binding on the page", async () => {
    const { home, stores } = await files();
    expect(stores).toContain("  void switch_() {");
    expect(stores).toContain("  void default_(int case_) {");
    expect(stores).toContain("    final class_ = (case_ + 1);");
    expect(home).toContain("ref.read(cartProvider.notifier).switch_();");
    expect(home).toContain("final while_ = ref.read(cartProvider.notifier).while_;");
  });

  it("a component: params named after widget/State members, and its action", async () => {
    const { home, components } = await files();
    expect(components).toContain("required this.key_, required this.context_");
    expect(components).toContain("int get setState_ => widget.setState_;");
    expect(components).toContain("  void new_() {");
    expect(home).toContain(
      "Tag(key_: 'a', context_: 2, widget_: 'w', mounted_: true, setState_: 3, build_: 'b')",
    );
  });

  it("a `let` that shares a state cell's name reads the local", async () => {
    const { home } = await files();
    expect(home).toMatch(
      /void shadow\(\) \{\s*final count = 100;\s*state = state\.copyWith\(count: \(count \+ 1\)\);/,
    );
  });
});
