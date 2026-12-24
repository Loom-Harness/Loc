// Route-scope census: every entry names the rows it reads through, and every
// kind of row-scope target has a renderer on every backend.
//
// `entrySurface` gives each entry `rowScopes` — the targets of the `rowScope`
// calls its reads and writes go through (`src/ir/plan/route-scope.ts`) — and
// each entry kind states in `ENTRY_KINDS` whether it always names one, names
// what its body reaches, or reads no rows.  Three rules hold that fact:
//
//   complete   over every tracked model, an `always` entry names a target, a
//              `none` entry names none, and every target is a declaration of
//              a context the deployable hosts.  So a route kind cannot be
//              born outside the law: its `ENTRY_KINDS` row must state a
//              stance, and the stance is checked against what it builds.
//              The same sweep holds the entry's other two stances: its
//              ladder (`Entry.ladder`) climbs `GATE_ORDER`, starts at
//              authentication exactly for a signed-in caller, loads when its
//              ladder kind loads and checks no gate when it is `none`; its
//              mask points (`Entry.maskPoints`) match the kind's `masks`
//              stance and resolve (`entry-ladder-census`, `mask-point-census`
//              hold the readers).
//   rendered   every target kind has, in `RENDERERS`, the emitter files that
//              render its scope on the five backends, or a dated deferral
//              naming the issue that owns the gap.  A deferral expires.
//   single     no emitter resolves a query-time projection's source aggregate
//              by name: it is the projection read's row-scope target, taken
//              from the plan (`projectionSourceIn`,
//              `queryProjectionsSourcedFrom`).  A reader that answers
//              differently from the plan stays on a dated deferral.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENTRY_KINDS,
  type Entry,
  type EntryKind,
  entrySurface,
} from "../../src/ir/plan/entry-surface.js";
import { rungsOrdered } from "../../src/ir/plan/gate-ladder.js";
import type { RowScopeTarget, RowScopeVia } from "../../src/ir/plan/route-scope.js";
import type { BoundedContextIR, EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, REPO_ROOT, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { systemsOf } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SCANNED = ["src/generator", "src/platform"];

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;

type Waiver = { deferred: string; reviewUntil: string; blockedBy: string };

type TargetKey = `aggregate/${RowScopeVia}` | "workflowInstance" | "projectionRows";

const keyOf = (t: RowScopeTarget): TargetKey =>
  t.kind === "aggregate" ? `aggregate/${t.via}` : t.kind;

/** The repository readers: each backend applies an aggregate's row scope on
 *  every load and save through its repository. */
const REPOSITORY_READERS = [
  "src/generator/typescript/repository-find-predicate.ts",
  "src/generator/dotnet/emit/repository.ts",
  "src/generator/java/capability-filter.ts",
  "src/generator/python/find-predicate.ts",
  "src/generator/elixir/vanilla/capability-filter.ts",
];

/** What a target kind's renderer must call: `rowScope*` for an aggregate's
 *  rows, the fold tenancy for a folded projection's. */
const ROW_SCOPE_CALL = /\browScope(Restrictions|WriteGuard|Discriminator)\s*\(/;
const FOLD_TENANCY = /\bfoldTenancyFor\s*\(/;

/** Every target kind, with the files rendering it or the deferral that owns
 *  its gap.  A deferral marks behaviour the plan names and the backends do
 *  not render yet. */
const RENDERERS: Readonly<
  Record<TargetKey, { readers: readonly string[]; call: RegExp } | Waiver>
> = {
  "aggregate/route": { readers: REPOSITORY_READERS, call: ROW_SCOPE_CALL },
  "aggregate/body": { readers: REPOSITORY_READERS, call: ROW_SCOPE_CALL },
  "aggregate/projectionSource": {
    deferred:
      "a query-time projection's source read applies only the source's filter restrictions; " +
      "the full row scope (reach, across, deny) is the held half of the route-kinds piece (row 325)",
    reviewUntil: "2027-03-31",
    blockedBy: "#6375",
  },
  // A join loads its rows by id through the joined aggregate's repository,
  // whose read applies the producer's row scope.
  "aggregate/projectionJoin": { readers: REPOSITORY_READERS, call: ROW_SCOPE_CALL },
  "aggregate/fileHolder": {
    deferred: "file routes read no row: a download is not read through the row holding the file",
    reviewUntil: "2027-03-31",
    blockedBy: "#6280",
  },
  workflowInstance: {
    readers: ["src/platform/hono/shared/workflow-builder.ts"],
    call: /\bworkflowInstanceRowScope\s*\(/,
  },
  projectionRows: {
    readers: [
      "src/platform/hono/shared/projection-store-builder.ts",
      "src/generator/dotnet/projection-emit.ts",
      "src/generator/java/emit/projection-reads.ts",
      "src/generator/python/projections-builder.ts",
      "src/generator/elixir/vanilla/projections-emit.ts",
    ],
    call: FOLD_TENANCY,
  },
};

/** `file` → its deferral for the `single` rule: a reader that still finds a
 *  projection's source by name and answers differently from the plan.  These
 *  three attach a query-time projection's read to the aggregate of the same
 *  name in the PROJECTION's context; the plan attaches it to the source's
 *  home context, so a projection reading an aggregate of a sibling context is
 *  read through the wrong repository.  Moving them is the held half. */
const SINGLE_WAIVERS: Readonly<Record<string, Waiver>> = {
  "src/generator/typescript/projection-finds.ts": {
    deferred: "matches the source by name in the projection's own context, not its home context",
    reviewUntil: "2027-03-31",
    blockedBy: "#6375",
  },
  "src/generator/dotnet/index.ts": {
    deferred: "matches the source by name in the projection's own context, not its home context",
    reviewUntil: "2027-03-31",
    blockedBy: "#6375",
  },
  "src/generator/python/repository-builder.ts": {
    deferred: "matches the source by name in the projection's own context, not its home context",
    reviewUntil: "2027-03-31",
    blockedBy: "#6375",
  },
};

/** The `single` waiver count may only fall. */
const SINGLE_WAIVER_CEILING = 3;

/** A hand lookup of a projection's source aggregate by name, either way round. */
const SOURCE_BY_NAME = /\bquery\??\.source\s*===|===\s*[\w.?]*\bquery\??\.source\b/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

/** The file's text with comments blanked, so prose is not code. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function waiverProblem(w: Waiver, today: Date): string {
  if (w.deferred.trim() === "") return "a deferral needs a reason";
  if (!/^#\d+$/.test(w.blockedBy)) return `blockedBy "${w.blockedBy}" is not an issue`;
  const due = Date.parse(`${w.reviewUntil}T23:59:59Z`);
  if (Number.isNaN(due)) return `reviewUntil "${w.reviewUntil}" is not a date`;
  if (due < today.getTime()) return `the deferral expired on ${w.reviewUntil}`;
  if ((due - today.getTime()) / 86_400_000 > MAX_DEFERRAL_DAYS) {
    return `reviewUntil ${w.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`;
  }
  return "";
}

/** Every tracked model; a corpus template once (the plan is platform-neutral). */
function sources(): { ddd: string; source: string }[] {
  return trackedDddFiles().map((ddd) => ({
    ddd,
    source: ddd.startsWith("test/fixtures/corpus/")
      ? fs
          .readFileSync(path.join(REPO_ROOT, ddd), "utf8")
          .replaceAll("__PLATFORM__", platformSource("node"))
      : dddSourceOf(ddd),
  }));
}

/** The ladder kinds whose route loads a row (or a projection's rows). */
const LOADS = new Set(["operation", "destroy", "probe", "read", "projection", "instance"]);

/** An entry's rungs against its kind's ladder stance: they climb
 *  `GATE_ORDER`, a signed-in caller's start at authentication, a loading
 *  ladder has its load, and a `none` ladder checks no gate. */
function ladderProblems(e: Entry, where: string): string[] {
  const out: string[] = [];
  const stance = ENTRY_KINDS[e.kind].ladder;
  if (!rungsOrdered(e.ladder)) {
    out.push(`${where}: ladder ${e.ladder.map((r) => r.step).join(" → ")} steps back`);
  }
  if ((e.principal === "caller") !== (e.ladder[0]?.step === "authn")) {
    out.push(`${where}: authentication rung does not match the ${e.principal} principal`);
  }
  if (LOADS.has(stance) && !e.ladder.some((r) => r.step === "load")) {
    out.push(`${where}: a \`${stance}\` ladder has no load rung`);
  }
  if (stance === "none" && e.ladder.some((r) => r.gate !== undefined)) {
    out.push(`${where}: a \`none\` ladder checks a gate`);
  }
  return out;
}

/** An entry's mask points against its kind's stance, each resolving to a
 *  declaration of a context the system declares. */
function maskProblems(e: Entry, where: string, contexts: readonly BoundedContextIR[]): string[] {
  const out: string[] = [];
  const stance = ENTRY_KINDS[e.kind].masks;
  if (stance === "always" && e.maskPoints.length === 0) {
    out.push(`${where}: an \`always\` entry names no mask point`);
  }
  if (stance === "none" && e.maskPoints.length > 0) {
    out.push(`${where}: a \`none\` entry names mask points`);
  }
  for (const p of e.maskPoints) {
    const ctx = contexts.find((c) => c.name === p.context);
    const declared =
      p.kind === "workflowInstance"
        ? ctx?.workflows.some((w) => w.name === p.workflow)
        : p.kind === "projectionRows"
          ? ctx?.projections?.some((x) => x.name === p.projection)
          : p.kind === "eventFrame"
            ? !!ctx
            : p.kind === "deadLetter"
              ? ctx?.events.some((e) => e.name === p.event)
              : ctx?.aggregates.some((a) => a.name === p.aggregate);
    if (!declared) out.push(`${where}: mask point ${JSON.stringify(p)} is not a declaration`);
  }
  return out;
}

interface Sweep {
  readonly problems: string[];
  readonly entries: number;
  readonly keysSeen: Set<TargetKey>;
  readonly kindsSeen: Set<EntryKind>;
}

let SWEEP: Promise<Sweep> | undefined;

function sweep(): Promise<Sweep> {
  SWEEP ??= (async () => {
    const problems: string[] = [];
    const keysSeen = new Set<TargetKey>();
    const kindsSeen = new Set<EntryKind>();
    let entries = 0;
    for (const { ddd, source } of sources()) {
      let loom: EnrichedLoomModel;
      try {
        loom = await buildLoomModel(source);
      } catch {
        continue; // not buildable standalone — `ddd-source-census.test.ts` owns that
      }
      for (const sys of systemsOf(loom)) {
        const contexts = sys.subdomains.flatMap((s) => s.contexts);
        for (const d of sys.deployables) {
          const hosted = contexts.filter((c) => d.contextNames.includes(c.name));
          for (const e of entrySurface({ deployable: d, contexts: hosted, sys }).entries) {
            entries++;
            kindsSeen.add(e.kind);
            const where = `${ddd} → ${d.name} ${e.kind}`;
            const stance = ENTRY_KINDS[e.kind].rows;
            if (stance === "always" && e.rowScopes.length === 0) {
              problems.push(`${where}: an \`always\` entry names no row-scope target`);
            }
            if (stance === "none" && e.rowScopes.length > 0) {
              problems.push(`${where}: a \`none\` entry names row-scope targets`);
            }
            problems.push(...ladderProblems(e, where), ...maskProblems(e, where, contexts));
            for (const t of e.rowScopes) {
              keysSeen.add(keyOf(t));
              const ctx = hosted.find((c) => c.name === t.context);
              const declared =
                t.kind === "aggregate"
                  ? ctx?.aggregates.some((a) => a.name === t.aggregate)
                  : t.kind === "workflowInstance"
                    ? ctx?.workflows.some((w) => w.name === t.workflow)
                    : ctx?.projections?.some((p) => p.name === t.projection);
              if (!declared) {
                problems.push(`${where}: target ${JSON.stringify(t)} is not a hosted declaration`);
              }
            }
          }
        }
      }
    }
    return { problems, entries, keysSeen, kindsSeen };
  })();
  return SWEEP;
}

describe("route-scope census: every entry names its row-scope target", () => {
  it("complete: each entry's targets match its kind's stance and resolve", async () => {
    const s = await sweep();
    expectReach("entries", s.entries, 2000);
    expect(s.problems, s.problems.join("\n")).toEqual([]);
  }, 600_000);

  it("complete: every entry kind with a row stance is reached by the sweep", async () => {
    const s = await sweep();
    const unreached = (Object.keys(ENTRY_KINDS) as EntryKind[]).filter(
      (k) => ENTRY_KINDS[k].rows !== "none" && !s.kindsSeen.has(k),
    );
    expect(unreached, "entry kinds no tracked model reaches").toEqual([]);
  }, 600_000);

  it("rendered: every target kind the sweep reaches has a renderer or a live deferral", async () => {
    const s = await sweep();
    const today = new Date();
    const problems: string[] = [];
    for (const [key, r] of Object.entries(RENDERERS) as [
      TargetKey,
      (typeof RENDERERS)[TargetKey],
    ][]) {
      if ("deferred" in r) {
        const p = waiverProblem(r, today);
        if (p) problems.push(`${key}: ${p}`);
        continue;
      }
      for (const f of r.readers) {
        if (!fs.existsSync(path.join(REPO_ROOT, f))) problems.push(`${key}: ${f} does not exist`);
        else if (!r.call.test(code(f))) problems.push(`${key}: ${f} does not render it`);
      }
    }
    for (const key of s.keysSeen) if (!RENDERERS[key]) problems.push(`${key}: no renderer row`);
    expect(problems, problems.join("\n")).toEqual([]);
  }, 600_000);

  it("single: no emitter resolves a projection's source aggregate by name", () => {
    const files = SCANNED.flatMap(sourceFiles);
    expectReach("emitter source files", files.length, 100);
    const offenders = files.filter(
      (f) => SOURCE_BY_NAME.test(code(f)) && !Object.hasOwn(SINGLE_WAIVERS, f),
    );
    expect(
      offenders,
      "a projection read's source is its row-scope target: take it from " +
        "`projectionSourceIn` / `queryProjectionsSourcedFrom` (src/ir/plan/route-scope.ts)",
    ).toEqual([]);
  });

  it("single: waivers are live, match an offender, and only fall", () => {
    const today = new Date();
    const problems = Object.entries(SINGLE_WAIVERS).flatMap(([f, w]) => {
      const p = waiverProblem(w, today);
      if (p) return [`${f}: ${p}`];
      if (!fs.existsSync(path.join(REPO_ROOT, f)) || !SOURCE_BY_NAME.test(code(f))) {
        return [`${f}: stale — it no longer looks the source up by name; delete its waiver`];
      }
      return [];
    });
    expect(problems, problems.join("\n")).toEqual([]);
    expect(Object.keys(SINGLE_WAIVERS).length).toBeLessThanOrEqual(SINGLE_WAIVER_CEILING);
  });
});
