// ---------------------------------------------------------------------------
// Entity history, reachable from a real app — the api-client `history()` call
// on every JS-family frontend, and the scaffolded History section that
// consumes the trail on React, the frontend that renders a page's api reads.
//
// The derived history read sits BESIDE `repo.finds` (`RepositoryIR.historyFind`
// — deliberate, since ~120 generic `finds` consumers assume a find reads the
// aggregate's own table at `/<name-snake>`), so a client that only iterates
// `finds` has no method to call and the scaffold has nothing to render.
//
// Two claims are load-bearing here and BOTH are asserted, in both directions:
//
//   1. An `audited` aggregate gets `history(id)` on its client and, on React, a
//      History section on its scaffolded Detail page.
//   2. A NON-audited aggregate's output is UNCHANGED — no schema, no hook, no
//      section.  Asserted as a real byte-for-byte file diff between an audited
//      and a non-audited generation of the SAME system, not as a handful of
//      `not.toContain`s, because "byte-identical" is the actual promise.
//
// The disposition of every walker target's read layer is asserted too
// (`HISTORY_CAPABLE_FRAMEWORKS`).
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
  HISTORY_CAPABLE_FRAMEWORKS,
  skipsEntityHistoryRead,
} from "../../../src/generator/_walker/history-read.js";
import { angularTarget } from "../../../src/generator/angular/walker/angular-target.js";
import { heexTarget } from "../../../src/generator/elixir/heex-target.js";
import { felizTarget } from "../../../src/generator/feliz/feliz-target.js";
import { flutterTarget } from "../../../src/generator/flutter/flutter-target.js";
import { tsxTarget } from "../../../src/generator/react/walker/tsx-target.js";
import { svelteTarget } from "../../../src/generator/svelte/walker/svelte-target.js";
import { vueTarget } from "../../../src/generator/vue/walker/vue-target.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

/** The same system twice — `audited` on or off.  Everything else is identical,
 *  so any output difference is attributable to the audit trail.  React scaffolds
 *  its pages from the api; every other frontend shows one static page, and its
 *  api client is what the trail reaches. */
const auditSystem = (frontend: string, audited: boolean): string => {
  const ui =
    frontend === "react"
      ? "has pages(of: [OrderingApi]), home { framework: react }"
      : `{ framework: ${frontend} page Home { route: "/" body: Text { "Welcome" } } }`;
  return bindUiApis(`
  system HistoryDemo {
    subdomain Ordering {
      context Ordering has handlers {
        aggregate Order ${audited ? "is changeAudited, " : ""}has crud {
          reference: string
          quantity: int
        }
      }
    }
    ui Web ${ui}
    storage primary { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: primary }
    api OrderingApi has routes(of: Ordering)
    deployable api {
      platform: node, contexts: [Ordering], resources: [orderingState], port: 3000, serves: OrderingApi
    }
    deployable web { platform: web${designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
  }

language Domain { term Order { plural: Orders } }
`);
};

const allFiles = (files: Map<string, string>): string => {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
};

/** Every frontend-project path whose CONTENT differs between the audited and
 *  non-audited generations of the same system.  Scoped to `web/` because the
 *  audit WRITE side (the `audit_records` DDL, the per-command insert, the
 *  backend history route) legitimately differs — this file is about what the
 *  FRONTEND does with it. */
async function frontendDiffPaths(frontend: string): Promise<string[]> {
  const on = await generateSystemFiles(auditSystem(frontend, true));
  const off = await generateSystemFiles(auditSystem(frontend, false));
  const paths = new Set([...on.keys(), ...off.keys()].filter((p) => p.startsWith("web/")));
  return [...paths].filter((p) => on.get(p) !== off.get(p)).sort();
}

/** Markers of every emission the trail adds.  None may appear anywhere in a
 *  non-audited aggregate's frontend. */
const HISTORY_MARKERS = [
  "useHistoryOrder",
  "AuditEntry",
  "AuditFieldChange",
  "app-timeline",
  "orders-detail-history",
  "History is not yet supported on",
];

describe("api client — `history(id)` on the frozen JS-family frontends", () => {
  it.each([
    ["vue", "export function useHistoryOrder(id: string | undefined) {"],
    // svelte-query v6 takes thunks, matching this module's own `use<Agg>ById`.
    ["svelte", "export function useHistoryOrder(id: () => string | undefined) {"],
    ["angular", "export function useHistoryOrder(id: string | undefined) {"],
  ])("%s emits the hook over GET /<tag>/{id}/history", async (frontend, signature) => {
    const out = allFiles(await generateSystemFiles(auditSystem(frontend, true)));
    expect(out).toContain(signature);
    // The route is PATH-nested over a different table — not the `/<tag>/<find>
    // ?<param>=…` shape every `finds` arm builds.  That difference is the whole
    // reason `historyFind` sits beside `finds`.
    expect(out).toMatch(/\/orders\/\$\{pathSegment\(id\(?\)?\)\}\/history/);
  });

  it("react: the page calls the hook the route module exports, the one history hook", async () => {
    // The page names the api's operation; the module's export and the page's
    // import are two spellings of one name, so both are read here.
    const files = await generateSystemFiles(auditSystem("react", true));
    expect(files.get("web/src/api/routes.ts")).toContain("export function useGetOrderHistory(id:");
    expect(allFiles(files)).not.toContain("useHistoryOrder");
    const detail = files.get("web/src/pages/orders/detail.tsx");
    expect(detail).toContain('import { useGetOrderHistory } from "../../api/routes";');
    expect(detail).toContain("const getOrderHistory = useGetOrderHistory(id, historyPage, 20);");
  });

  it("derives the entry DTO from the shared wire shape, `changes` narrowed", async () => {
    const out = allFiles(await generateSystemFiles(auditSystem("react", true)));
    // The canonical ordered field list from `auditEntryWireShape()`.
    expect(out).toContain("export const AuditEntry = z.object({\n  auditId: z.string(),");
    expect(out).toContain("  actor: z.unknown().nullish(),");
    expect(out).toContain("  correlationId: z.string().nullish(),");
    // `changes` is `json[]` on the wire (TypeIR has no nested-record leaf); the
    // client narrows the ELEMENT so `__c.field` typechecks in the Timeline.
    expect(out).toContain("  changes: z.array(AuditFieldChange),");
  });
});

describe("scaffolded Detail page — the History section", () => {
  it("react renders a Timeline over the history read", async () => {
    const out = allFiles(await generateSystemFiles(auditSystem("react", true)));
    expect(out).toContain("orders-detail-history");
    expect(out).toContain("orders-detail-history-timeline");
    expect(out).toContain("app-timeline");
    // Wrapped in a QueryView, so the trail gets the same loading / error /
    // empty arms every other scaffolded read has.  An audit trail that
    // silently renders nothing while in flight reads as "never touched".
    expect(out).toContain("Couldn't load history");
    expect(out).toContain("No history yet.");
  });

  it("keys the section off the ROUTE id, not the loaded record", async () => {
    // A page-level sibling of the record QueryView — the trail is addressed by
    // the route param, so it neither needs nor should wait for the entity read.
    const out = allFiles(await generateSystemFiles(auditSystem("react", true)));
    expect(out).toContain("const getOrderHistory = useGetOrderHistory(id, ");
    expect(out).toContain("<Timeline entries={(getOrderHistory.data.items ?? [])}");
  });
});

describe("non-audited aggregate — nothing new reaches its frontend", () => {
  it.each([
    ["react"],
    ["vue"],
    ["svelte"],
    ["angular"],
  ])("%s: not one marker of the audit trail appears", async (frontend) => {
    const files = await generateSystemFiles(auditSystem(frontend, false));
    const web = [...files].filter(([p]) => p.startsWith("web/"));
    const hits = web.flatMap(([p, c]) =>
      HISTORY_MARKERS.filter((m) => c.includes(m)).map((m) => `${p}: ${m}`),
    );
    expect(hits).toEqual([]);
  });

  // The blast-radius pin.  "Byte-identical for a non-audited aggregate" is
  // enforced end-to-end by the baseline-fixture gate
  // (`page-emitter-equivalence.test.ts` diffs `examples/acme.ddd`, which has
  // no audited aggregate, against `test/fixtures/baseline-output/`).  What
  // THIS asserts is the complementary half the fixture can't: when the trail
  // IS on, nothing else in the project shifts.
  it.each([
    ["vue"],
    ["svelte"],
    ["angular"],
  ])("%s: the audit trail moves the two api client modules, and no other file", async (frontend) => {
    const moved = await frontendDiffPaths(frontend);
    expect(moved).toHaveLength(2);
    expect(moved.filter((p) => /api\/order\.ts$/.test(p))).toHaveLength(1);
    expect(moved.filter((p) => /api\/auditEntry\.ts$/.test(p))).toHaveLength(1);
  });

  it("react: the audit trail moves its client, its Detail page and the catalogue, and no other file", async () => {
    expect(await frontendDiffPaths("react")).toEqual([
      "web/src/api/order.ts",
      "web/src/api/routes.ts",
      // A change of a reference shows the record it names.
      "web/src/lib/format.tsx",
      "web/src/lib/ref-label.tsx",
      "web/src/lib/timeline.tsx",
      "web/src/locales/en.json",
      // The live-read wiring of the paged history route.
      "web/src/main.tsx",
      "web/src/pages/orders/detail.tsx",
      // The history section's page number is a state its buttons count from.
      "web/src/platform/use-cell.ts",
    ]);
  });

  it("react: no schema, no hook, no section", async () => {
    const out = allFiles(await generateSystemFiles(auditSystem("react", false)));
    expect(out).not.toContain("useHistoryOrder");
    expect(out).not.toContain("AuditEntryListResponse");
    expect(out).not.toContain("orders-detail-history");
  });
});

describe("every walker target collects the read (the degrade-honestly set is empty)", () => {
  // Every framework a walker target declares is either in the capable set or
  // named here as a reviewed skip; a skipped one shows a VISIBLE "History is not
  // yet supported on <framework>" widget, never a source comment.
  //
  // It stops two silent drifts: a new frontend target inheriting the skip by
  // default, and a ported frontend whose name does not move into
  // `HISTORY_CAPABLE_FRAMEWORKS` in the same edit.
  it("every walker target's framework is dispositioned — capable, or a named skip", () => {
    const declared = [
      tsxTarget,
      vueTarget,
      svelteTarget,
      angularTarget,
      felizTarget,
      flutterTarget,
      heexTarget,
    ].map((t) => t.framework);

    /** Frameworks whose read layer does NOT collect `history(id)` — see the
     *  module header of `_walker/history-read.ts` for what each does wrong. */
    const SKIPPED: string[] = [];

    expect([...declared].sort()).toEqual([...HISTORY_CAPABLE_FRAMEWORKS, ...SKIPPED].sort());
    // And the predicate agrees with the table, rather than merely coexisting
    // with it: a skipped framework really does skip a history read.
    const aggregates = { has: (n: string) => n === "Order" };
    const historyRead = {
      kind: "method-call",
      member: "history",
      receiver: { kind: "ref", name: "Order" },
    } as unknown as Parameters<typeof skipsEntityHistoryRead>[1];
    for (const framework of declared) {
      expect(skipsEntityHistoryRead(framework, historyRead, aggregates)).toBe(
        SKIPPED.includes(framework),
      );
    }
  });
});
