// The sidebar derivation — `src/generator/_frontend/menu-emitter.ts`.
//
// `deriveSidebarFromUi` is the ONE sidebar driver all five ui-bearing targets
// share (React, Vue, Svelte, Angular and the Phoenix sidebar), so a divergence
// here is a divergence everywhere.  It merges the caller's default sections
// with the ui's CUSTOM pages (hand-written, with a parameterless route) and
// returns `undefined` when nothing at all is derivable (the caller then falls
// back to the hard-coded aggregate/workflow grouping).
//
// The load-bearing property (first describe below) is the one that makes a
// generated app compile and navigate: every entry the sidebar emits must point
// at a page the frontend actually emitted a module for.  A nav link to a page
// that was never written is a dangling route at runtime; a nav link whose page
// the shell imports from a reconstructed path is TS2307 at build time.

import { describe, expect, it } from "vitest";
import {
  deriveSidebarFromUi,
  navPageNameFallbacks,
} from "../../../src/generator/_frontend/menu-emitter.js";
import {
  buildPageModuleIndex,
  pageModuleSpecifier,
} from "../../../src/generator/_frontend/page-identity.js";
import { pageNameEntry } from "../../../src/generator/_walker/i18n-extract.js";
import type { PageIR, UiIR } from "../../../src/ir/types/loom-ir.js";
import { classifyPage, type PageNameCtx, pageSlotKey } from "../../../src/ir/util/page-kind.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const CTX: PageNameCtx = { aggregateNames: ["Order"], workflowNames: [] };

const HEAD = `
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource st { for: Orders, kind: state, use: primary }
  deployable api { platform: node contexts: [Orders] serves: SalesApi dataSources: [st] port: 8080 }
`;

// Custom pages over the whole matrix an entry can be: an area-qualified page
// with a title, an untitled one, one whose route takes a parameter (never
// linked), and the slotted pages `pages(of:)` writes.
const custom = (scaffold: string) =>
  bindUiApis(`
system Shop {
${HEAD}
  ui WebApp${scaffold} {
    area Ops {
      page Dashboard { route: "/ops/dashboard" title: "Ops dashboard" body: Heading { "Ops" } }
    }
    page Secret { route: "/secret" body: Heading { "Secret" } }
    page Lookup(id: string) { route: "/lookup/:id" body: Heading { "Lookup" } }
  }
  deployable web { platform: web design: shadcn targets: api ui: WebApp port: 3001 }
}
`);

const CUSTOM = custom(" has pages(of: [SalesApi]), home");

// The same custom pages with no `frame:`, so the emitter derives the shell and
// its sidebar.
const HAND_BUILT = custom("");

// Scaffold-only: every page is a slotted archetype, so the fallback driver has
// nothing eligible and the caller must get its default grouping back.
const SCAFFOLD_ONLY = bindUiApis(`
system Shop3 {
${HEAD}
  ui WebApp has pages(of: [SalesApi]), home {
  }
  deployable web { platform: web design: shadcn targets: api ui: WebApp port: 3001 }
}
`);

async function loadUi(source: string): Promise<UiIR> {
  const model = await buildLoomModel(source);
  const ui = model.systems[0]?.uis[0];
  if (!ui) throw new Error("fixture emitted no ui");
  return ui;
}

/** The page an entry actually links to.  `NavEntryVM` carries no page handle —
 *  its identity IS the resolved route (`to`), which is what the router matches
 *  — so this is the accessor every "does this link go anywhere" question goes
 *  through. */
const pageOfEntry = (ui: UiIR, to: string): PageIR | undefined =>
  ui.pages.find((p) => (p.route ?? "") === to);

describe("deriveSidebarFromUi — every entry resolves to an EMITTED module", () => {
  it("links only to pages the frontend wrote a module for", async () => {
    const ui = await loadUi(CUSTOM);
    const sections = deriveSidebarFromUi(ui, CTX);
    expect(sections).toBeDefined();
    const entries = (sections ?? []).flatMap((s) => s.entries);
    expect(entries.length).toBeGreaterThan(0);
    const index = buildPageModuleIndex(ui, CTX);

    for (const entry of entries) {
      const page = pageOfEntry(ui, entry.to);
      // (a) the route the entry navigates to is a route this ui declares.
      expect(page, `entry "${entry.label}" → ${entry.to} matches no page`).toBeDefined();
      if (!page) continue;
      // (b) the module that page emits is one the shell can reach.  Two
      //     mount paths, and the entry must be on one of them:
      //       - a SLOTTED page is imported through `buildPageModuleIndex`;
      //       - a `custom` page has no slot (`pageSlotKey` → undefined) and is
      //         mounted directly at its own specifier.
      //     Note this is why the property is NOT `index.has(slot)` for every
      //     entry: a custom page is legitimately absent from the index.
      const slot = pageSlotKey(classifyPage(page, CTX));
      if (slot === undefined) {
        expect(pageModuleSpecifier(page)).toMatch(/^\.\/pages\//);
      } else {
        expect(index.has(slot)).toBe(true);
        expect(index.get(slot)).toBe(pageModuleSpecifier(page));
      }
    }
  });
});

describe("deriveSidebarFromUi — custom pages", () => {
  it("lists the navigable custom pages in one derived section, in source order", async () => {
    const ui = await loadUi(CUSTOM);
    const sections = deriveSidebarFromUi(ui, CTX) ?? [];
    expect(sections.map((s) => s.label)).toEqual(["Pages"]);
    // The parameterised route is never a link; the scaffold's own pages are the
    // caller's default sections, not custom pages.
    expect(sections[0]?.entries.map((e) => e.to)).toEqual(["/ops/dashboard", "/secret"]);
    // The derived heading is emitter-made, so it carries no catalog key.
    expect(sections[0]?.labelKey).toBeUndefined();
  });

  it("labels: page title > page name", async () => {
    const ui = await loadUi(CUSTOM);
    const entries = (deriveSidebarFromUi(ui, CTX) ?? []).flatMap((s) => s.entries);
    expect(entries.find((e) => e.to === "/ops/dashboard")?.label).toBe("Ops dashboard");
    expect(entries.find((e) => e.to === "/secret")?.label).toBe("Secret");
  });

  it("carries a catalog key only for AUTHORED labels (A13b)", async () => {
    const ui = await loadUi(CUSTOM);
    const entries = (deriveSidebarFromUi(ui, CTX) ?? []).flatMap((s) => s.entries);
    // A page `title:` label reuses the page's own title key (one catalog entry).
    // (A key-shape claim on an IR data field, not on emitted source.)
    expect(
      entries
        .find((e) => e.to === "/ops/dashboard")
        ?.labelKey?.split(".")
        .slice(0, 4),
    ).toEqual(["WebApp", "page", "Dashboard", "title"]);
    // A page-NAME fallback is not in the catalog by default, so it carries no
    // key — a key that resolves to nothing is the dead-key defect.
    expect(entries.find((e) => e.to === "/secret")?.labelKey).toBeUndefined();
  });

  it("a page-NAME fallback carries the page's `name` key for a caller that catalogs it", async () => {
    const ui = await loadUi(HAND_BUILT);
    const secret = ui.pages.find((p) => p.name === "Secret")!;
    const entries = (
      deriveSidebarFromUi(ui, CTX, false, [], { nameLabelKeys: true }) ?? []
    ).flatMap((s) => s.entries);
    const entry = entries.find((e) => e.to === "/secret");
    // The key IS the catalog's name entry for that page (one source of truth).
    expect(entry?.labelKey).toBe(pageNameEntry(ui, secret)?.key);
    expect(entry?.labelKey?.split(".").slice(0, 4)).toEqual(["WebApp", "page", "Secret", "name"]);
    // An authored title keeps its own key; the name key is the fallback only.
    expect(entries.find((e) => e.to === "/ops/dashboard")?.labelKey?.split(".")[3]).toBe("title");
    const named = navPageNameFallbacks(ui, CTX).map((p) => p.name);
    expect([named.includes("Secret"), named.includes("Dashboard")]).toEqual([true, false]);
    // A ui that writes its own `frame:` derives no sidebar, so nothing to catalog.
    expect(navPageNameFallbacks(await loadUi(CUSTOM), CTX)).toEqual([]);
  });

  it("test ids: AREA-QUALIFIED for a custom page", async () => {
    const ui = await loadUi(CUSTOM);
    const entries = (deriveSidebarFromUi(ui, CTX) ?? []).flatMap((s) => s.entries);
    // `nav-dashboard` would be ambiguous across sibling areas (Playwright
    // strict mode matches two links) — the area is folded in.
    expect(entries.find((e) => e.to === "/ops/dashboard")?.testId).toBe("nav-ops_dashboard");
    expect(entries.find((e) => e.to === "/ops/dashboard")?.activeArgs).toBe(`"/ops/dashboard"`);
  });

  it("returns undefined when nothing drives a sidebar (caller keeps its default)", async () => {
    const ui = await loadUi(SCAFFOLD_ONLY);
    // Every page here is a slotted archetype, so none is `custom` — the
    // derivation is deliberately restricted to hand-written pages so scaffold
    // defaults never pre-empt the app shell's own grouping.
    expect(ui.pages.length).toBeGreaterThan(0);
    expect(deriveSidebarFromUi(ui, CTX)).toBeUndefined();
  });
});
