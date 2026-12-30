// Flutter parity FREEZE test.
//
// The plain parity test (`parity.test.ts`) proves the lint FINDS a marker and
// reports a clean bill for a gap-free ui.  That's necessary but not sufficient:
// its showcase is small, so on its own it would silently tolerate a gap in any
// primitive it does not name.  This test closes that hole.
//
// It generates a page of the static primitives the Flutter target renders, then
// asserts the parity findings equal a PINNED allowlist — each entry carrying a
// reason and the owning follow-up mission.  The discipline mirrors
// pipeline-layering / walker-stdlib-completeness:
//   - a NEW gap (a finding not on the list) fails CI — it must be rendered or
//     explicitly pinned with a reason,
//   - CLOSING a gap (a real widget lands, so a marker disappears) ALSO fails
//     here — delete the entry, a welcome direction.
//
// The allowlist is EMPTY, the strongest form of this test: ANY marker the
// fixture provokes is a regression.

import { describe, expect, it } from "vitest";
import { analyzeFlutterParity } from "../../../src/generator/flutter/parity.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

// A flutter ui of static primitives: display, layout, bound fields, a modal, and
// a Table and a For over rows held in page state.  The vacuity test below asserts
// the shapes really reached the emitted Dart.
const GAP_EXERCISER = `
system Par {
  api A has routes(of: D)
  subdomain D { context C has handlers {
    valueObject LineItem { sku: string  qty: int }
    aggregate Item has crud { name: string }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui App {
    framework: flutter
    page Home {
      route: "/"
      state { lines: LineItem[]  q: string = ""  count: int = 0  notes: string = ""  secret: string = ""  stage: string = "a"  open: bool = false  receipt: File  sortKey: string = ""  sortDir: string = "asc"  pageNum: int = 1 }
      action toggle() { open := not open }
      body: Container {
        Breadcrumbs { Anchor { "Home", to: "/" }, Text { "Here" } },
        Toolbar { Heading { "H", level: 1 }, Button { "Toggle", onClick: toggle, icon: "check" } },
        Grid { Card { "Card", Text { "in" } }, Paper { Badge { "b" }, Bold { "b" }, Italic { "i" }, InlineCode { "c" } } },
        Group { Avatar { src: "/a.png", alt: "A" }, Image { "/l.png", alt: "L" }, Icon { name: "check" }, Loader { }, Skeleton { } },
        Tabs { Tab { "One", Text { "1" } }, Tab { "Two", Text { "2" } } },
        Section { Stat { "Count", count }, Divider { }, KeyValueRow { "K", Text { "v" } }, Alert { "careful" }, Empty { "none" }, CodeBlock { "x = 1" } },
        Money { 1999, currency: "USD" }, EnumBadge { "Draft" },
        Field { "Q", bind: q }, NumberField { "Count", bind: count }, PasswordField { "Secret", bind: secret },
        MultilineField { "Notes", bind: notes }, SelectField { "Stage", bind: stage, options: ["a", "b"] }, Toggle { "Open", bind: open },
        FileUpload { "Receipt", bind: receipt },
        For { each: lines, l => Text { l.sku } },
        Table { Column { "Sku", l => l.sku, sortable: true }, Column { "Qty", l => l.qty, sortable: true }, rows: lines, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 3, filter: q },
        Modal { Text { "Editing" }, open: open, title: "Editing" }
      }
    }
  }
  deployable api1 { platform: node contexts: [C] dataSources: [st] serves: A port: 8081 }
  deployable app { platform: flutter targets: api1 ui: App port: 3006 }
}`;

/** The FROZEN set of Flutter parity gaps the GAP_EXERCISER fixture provokes,
 *  keyed by the exact marker message the lint reports, each with WHY it's still a
 *  gap and the mission that owns closing it.
 *
 *  EMPTY: a re-added entry is a regression, not a deferral.
 *
 *    M-A — the drop is LOUD: the emitter marks it instead of silently omitting.
 *    M-B — closing the gap means emitting a real Dart widget.
 *    M-C — auth-gate parity (not exercised by this fixture; listed for the enum). */
//  REGISTERED in `test/platform/allowlist-ratchet.test.ts` at `max: 0`: the
//  equality below fails on a pin with no matching finding, the count-ratchet on a
//  new pin added beside a new degradation.
const KNOWN_FLUTTER_GAPS: Record<string, { reason: string; mission: "M-A" | "M-B" | "M-C" }> = {};

describe("flutter parity freeze", () => {
  it("the parity findings equal the pinned known-gap allowlist", async () => {
    const files = await generateSystemFiles(GAP_EXERCISER);
    const actual = analyzeFlutterParity(files)
      .map((f) => f.message)
      .sort();
    expect(actual).toEqual(Object.keys(KNOWN_FLUTTER_GAPS).sort());
  });

  it("every pinned gap carries a non-empty reason and an owning mission", () => {
    for (const [msg, { reason, mission }] of Object.entries(KNOWN_FLUTTER_GAPS)) {
      expect(reason.trim().length, `pinned flutter gap '${msg}' needs a reason`).toBeGreaterThan(0);
      expect(["M-A", "M-B", "M-C"]).toContain(mission);
    }
  });

  it("the fixture really reaches the emitted Dart (the empty freeze is not vacuous)", async () => {
    // With the allowlist empty, "no findings" would also be the answer if the
    // fixture stopped producing a page at all.
    const files = await generateSystemFiles(GAP_EXERCISER);
    const page = [...files.entries()].find(([k]) => k.endsWith("lib/pages/home_page.dart"));
    expect(page, "no home_page.dart — the freeze would be vacuous").toBeDefined();
    const src = page![1];
    for (const widget of [
      "AppModalHost(", // Modal
      "DefaultTabController(length: 2", // Tabs
      "DropdownButtonFormField<String>(", // SelectField
      "FilePicker.platform.pickFiles(", // FileUpload
      "Chip(", // Badge, EnumBadge
      "...state.lines.map((l) =>", // For
      "t('chrome.tableFilterAria', 'Filter table')", // Table
    ]) {
      expect(src, `no ${widget} in the page`).toContain(widget);
    }
  });

  it("NO pack no-renderer diagnostic fires (every primitive renders)", async () => {
    // The `diagnostic` (pack no-renderer) family must NOT fire — every page
    // primitive renders, so a resurfaced no-renderer line is a real regression
    // (a primitive silently dropped) and fails here.
    const findings = analyzeFlutterParity(await generateSystemFiles(GAP_EXERCISER));
    expect(findings.some((f) => f.kind === "diagnostic")).toBe(false);
  });
});
