// Entry-surface census: every route a backend's generated tree mounts is an
// entry `entrySurface` lists, and every HTTP entry it lists is mounted.
//
// `entrySurface(deployable)` (`src/ir/plan/entry-surface.ts`) is the one list
// of the ways work enters generated code.  The promise probes range over it,
// so an entry missing from it is an entry no probe ever calls: a route a
// backend mounts that the plan does not name is exactly how a cross-tenant
// read reached `main` with every gate green.  This census reads what each
// backend ACTUALLY emits — its route declarations, the workers it starts at
// boot and the events its dispatchers handle, parsed per framework by
// `test/_helpers/mounted-entries.ts` — across the whole corpus (each corpus
// template on all five backends, every other tracked `.ddd` as written), and
// compares it with the plan, both ways:
//
//   unlisted  a mounted route or started entry the plan does not list.  A new entry kind lands
//             in the plan (with its row in `ENTRY_KINDS`) before any backend
//             mounts it.
//   unmounted a planned entry this backend does not mount or start.
//
// A backend that disagrees with the plan is a defect the plan surfaces.  It is
// waived only in `DISAGREEMENTS`, one route per entry, with the issue that
// tracks it; a waiver that no longer matches anything fails the census, so the
// fix deletes it.
//
// A gateway is held the same way: the paths its nginx answers itself (its
// compose project, and its in-cluster workload when it runs one) against the
// plan's gateway entries.  Whatever it proxies is a gathered part's entry.
//
// A framework page that documents the api and reads no data (Swagger UI,
// ReDoc) is not an entry; the readers report it apart and the census only
// checks it is one of `DOC_PAGES`.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ENTRY_KINDS, type EntryKind } from "../../src/ir/plan/entry-surface.js";
import { factsFor } from "../../src/platform/metadata.js";
import { mapInWorkers } from "../_helpers/census-pool/pool.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, REPO_ROOT, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import type { Cell, CellResult, Finding } from "../_helpers/entry-surface-cell.js";
import { gatewayExample } from "../_helpers/gateway-example.js";
import type { MountedBackend } from "../_helpers/mounted-entries.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const BACKENDS: readonly MountedBackend[] = ["node", "dotnet", "java", "python", "elixir"];

/** The entry kinds only a gateway has: the paths it answers itself under its
 *  reserved prefix.  A backend never reaches them; a gateway reaches only them. */
const GATEWAY_KINDS: readonly EntryKind[] = ["gatewayHealth", "gatewayApps"];

/** A known backend defect: a route one backend mounts outside the plan, or a
 *  planned route it does not mount, with the issue that tracks it.  Keyed
 *  `<.ddd> [<backend>] <unlisted|unmounted> <slot>`, exactly as the census
 *  reports it, so a waiver covers one route and nothing else. */
const DISAGREEMENTS: Readonly<Record<string, string>> = {
  "test/fixtures/corpus/target-reserved-words.ddd [elixir] unmounted post /api/verbses/{}/list":
    "#6423",
  "test/fixtures/corpus/target-reserved-words.ddd [elixir] unmounted post /api/verbses/{}/delete":
    "#6423",
  "test/fixtures/corpus/channels-broker-projection.ddd [python] unlisted get /api/realtime/events":
    "#6424",
  "test/fixtures/corpus/channels-broker-redis.ddd [dotnet] unmounted start brokerConsumer": "#7053",
  "test/fixtures/corpus/channels-broker-redis.ddd [java] unmounted start brokerConsumer": "#7053",
  "test/fixtures/corpus/channels-broker-redis.ddd [python] unmounted start brokerConsumer": "#7053",
  "test/fixtures/corpus/channels-broker-redis.ddd [elixir] unmounted start brokerConsumer": "#7053",
  "test/fixtures/corpus/workflow-create-state.ddd [dotnet] unlisted post /api/workflows/escalation":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [dotnet] unmounted post /api/workflows/escalation/raise":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [java] unlisted post /api/workflows/escalation":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [java] unmounted post /api/workflows/escalation/raise":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [python] unlisted post /api/workflows/escalation":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [python] unmounted post /api/workflows/escalation/raise":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [elixir] unlisted post /api/workflows/escalation":
    "#7245",
  "test/fixtures/corpus/workflow-create-state.ddd [elixir] unmounted post /api/workflows/escalation/raise":
    "#7245",
};

/** Narrows the sweep while iterating locally (a regex over the `.ddd` path);
 *  unset in CI. */
const ONLY = process.env.ENTRY_SURFACE_CENSUS_ONLY;

/** Tracked sources the census also instantiates on every backend, swapping
 *  their one `platform:` clause: the entry kinds no corpus template reaches. */
const ALL_BACKEND_SOURCES: Readonly<Record<string, string>> = {
  // `timerSource` — the only `timer` entries in the tracked sources.
  "examples/timers.ddd": "platform: node",
};

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const [ddd, clause] of Object.entries(ALL_BACKEND_SOURCES)) {
    if (ONLY && !new RegExp(ONLY).test(ddd)) continue;
    const source = readFileSync(resolve(REPO_ROOT, ddd), "utf8");
    for (const b of BACKENDS) {
      if (b === "node") continue; // the tracked source itself, swept below
      out.push({
        ddd: `${ddd} [${b}]`,
        source: source.replace(clause, `platform: ${platformSource(b)}`),
        templated: true,
      });
    }
  }
  for (const ddd of trackedDddFiles()) {
    if (ONLY && !new RegExp(ONLY).test(ddd)) continue;
    if (ddd.startsWith("test/fixtures/corpus/")) {
      const template = readFileSync(resolve(REPO_ROOT, ddd), "utf8");
      for (const b of BACKENDS) {
        out.push({
          ddd: `${ddd} [${b}]`,
          source: template.replaceAll("__PLATFORM__", platformSource(b)),
          templated: true,
        });
      }
    } else {
      out.push({ ddd, source: dddSourceOf(ddd), templated: false });
    }
  }
  const site = "gateway-example.ts [gateway]";
  if (!ONLY || new RegExp(ONLY).test(site))
    out.push({ ddd: site, source: gatewayExample(), templated: true, gateway: true });
  return out;
}

interface Sweep {
  readonly unlisted: Finding[];
  readonly unmounted: Finding[];
  readonly badDocPages: string[];
  readonly swallowed: string[];
  readonly deployables: number;
  readonly kindsSeen: Map<MountedBackend, Set<EntryKind>>;
  /** Gateway deployables compared, and the entry kinds reached on them. */
  readonly gateways: number;
  readonly gatewayKindsSeen: Set<EntryKind>;
  readonly waiverHits: Set<string>;
}

let SWEEP: Promise<Sweep> | undefined;

function sweep(): Promise<Sweep> {
  SWEEP ??= (async () => {
    const all = cells();
    const results = await mapInWorkers<Cell, CellResult>(
      new URL("../_helpers/entry-surface-cell.ts", import.meta.url),
      "censusCell",
      all,
    );
    const unlisted: Finding[] = [];
    const unmounted: Finding[] = [];
    const badDocPages: string[] = [];
    const swallowed: string[] = [];
    const kindsSeen = new Map<MountedBackend, Set<EntryKind>>();
    const waiverHits = new Set<string>();
    const gatewayKindsSeen = new Set<EntryKind>();
    let deployables = 0;
    let gateways = 0;
    const unwaived = (found: readonly Finding[]): Finding[] =>
      found.filter((f) => {
        if (!DISAGREEMENTS[f.waiver]) return true;
        waiverHits.add(f.waiver);
        return false;
      });
    for (const [i, r] of results.entries()) {
      if (ONLY && r.skipped) console.log(`skip ${all[i]!.ddd}: ${r.skipped}`);
      unlisted.push(...unwaived(r.unlisted));
      unmounted.push(...unwaived(r.unmounted));
      badDocPages.push(...r.badDocPages);
      swallowed.push(...r.swallowed);
      deployables += r.deployables;
      gateways += r.gateways;
      for (const k of r.gatewayKindsSeen) gatewayKindsSeen.add(k);
      for (const [b, kinds] of r.kindsSeen) {
        kindsSeen.set(b, new Set([...(kindsSeen.get(b) ?? []), ...kinds]));
      }
    }
    if (ONLY) console.log(`deployables: ${deployables}, gateways: ${gateways}`);
    return {
      unlisted,
      unmounted,
      badDocPages,
      swallowed,
      deployables,
      kindsSeen,
      gateways,
      gatewayKindsSeen,
      waiverHits,
    };
  })();
  return SWEEP;
}

const render = (fs: readonly Finding[]): string =>
  fs
    .map(
      (f) =>
        `  ${f.where} [${f.backend}] ${f.slot}${f.kind ? ` (${f.kind})` : ""}${f.file ? `  ← ${f.file}` : ""}`,
    )
    .join("\n");

describe("entry-surface census", () => {
  it("every mounted route and started entry is one the plan lists", {
    timeout: 1_800_000,
  }, async () => {
    const s = await sweep();
    expectReach("backend deployables", s.deployables, ONLY ? 1 : 1350);
    expect(s.unlisted, `routes mounted outside entrySurface:\n${render(s.unlisted)}`).toEqual([]);
  });

  it("every planned entry is mounted or started", {
    timeout: 1_800_000,
  }, async () => {
    const s = await sweep();
    expect(
      s.unmounted,
      `planned entries a backend does not mount:\n${render(s.unmounted)}`,
    ).toEqual([]);
  });

  it("every waiver still matches a disagreement", { timeout: 1_800_000 }, async () => {
    if (ONLY) return;
    const s = await sweep();
    const stale = Object.keys(DISAGREEMENTS).filter((k) => !s.waiverHits.has(k));
    expect(stale, "waivers that no longer match a disagreement — delete them").toEqual([]);
  });

  // The router takes the first route that fits (`src/ir/plan/route-order.ts`).
  it("node mounts no route ahead of a closer one", { timeout: 1_800_000 }, async () => {
    const s = await sweep();
    expect(s.swallowed).toEqual([]);
  });

  it("documentation pages are the framework's own", { timeout: 1_800_000 }, async () => {
    const s = await sweep();
    expect(s.badDocPages).toEqual([]);
  });

  it("every entry kind is reached on every backend", { timeout: 1_800_000 }, async () => {
    if (ONLY) return;
    const s = await sweep();
    // `uiHost` is served by static middleware, not a declared route, on node,
    // .NET and Java, so only the backends that declare it can reach it.
    const kinds = (Object.keys(ENTRY_KINDS) as EntryKind[]).filter(
      (k) => k !== "uiHost" && !GATEWAY_KINDS.includes(k),
    );
    // `info` and the upload cleanup are a live backend's only; a frozen one has
    // no such entry.
    // A live host serves a workflow's instance reads, a projection's reads and
    // an audited aggregate's history as explicit `route:` operations
    // (scaffolded query handlers), so those derived entries exist only on a
    // frozen host.
    const DERIVED_ON_FROZEN: readonly EntryKind[] = [
      "workflowInstances",
      "workflowInstance",
      "projectionList",
      "projectionGet",
      "queryProjection",
      "history",
    ];
    const servedOn = (b: MountedBackend, k: EntryKind) =>
      k === "info" ||
      k === "uploadCleanup" ||
      k === "testClock" ||
      k === "testSettle" ||
      k === "testFailSend" ||
      k === "testMember"
        ? factsFor(b)?.frozen === false
        : !(DERIVED_ON_FROZEN.includes(k) && factsFor(b)?.frozen === false);
    const missing = BACKENDS.flatMap((b) =>
      kinds.filter((k) => servedOn(b, k) && !s.kindsSeen.get(b)?.has(k)).map((k) => `${b} ${k}`),
    );
    expect(missing, "entry kinds no fixture reaches on that backend").toEqual([]);
  });

  it("every gateway entry kind is reached on a gateway", { timeout: 1_800_000 }, async () => {
    if (ONLY) return;
    const s = await sweep();
    expectReach("gateway deployables", s.gateways, 1);
    const missing = GATEWAY_KINDS.filter((k) => !s.gatewayKindsSeen.has(k));
    expect(missing, "gateway entry kinds no fixture reaches").toEqual([]);
  });
});
