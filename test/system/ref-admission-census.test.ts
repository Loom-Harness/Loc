// Gate for D-REF-ADMISSION (docs/decisions).
// Write-time reference admission census (docs/tenancy.md → "Reference
// admission").
//
// `src/ir/plan/ref-scope.ts` decides which persisted `X id` references a save
// must probe (`admittedReferences`).  This census forbids a write path that
// persists such a reference without consuming that decision: over every corpus
// fixture whose model carries one, on every backend, the generated repository
// of each relational aggregate with an admitted reference spells that backend's
// probe.  A document or embedded save, and a frozen backend's event-sourced one, is
// refused before generation by `loom.target-unsupported#reference-admission-unrealized`,
// so it has no row here; node's event-sourced save is in the third block.
//
// A reference into another context the deployable reaches (`foreignReferences`)
// is probed on the live backend only; a frozen one keeps the context-local
// reach and reports the reference (`loom.tenancy-ref-unresolvable`).  The
// second block holds those: every corpus fixture whose node deployable checks
// a foreign reference spells the foreign probe in the writer's repository — on
// the writer's storage the probe itself, on another storage the question it asks
// the producer's read port.
//
// It asserts wiring nothing else observes until a two-tenant boot: the
// behaviour itself is the isolation e2e's `assertReferenceAdmission` rung and
// the corpus fixture `foreign-id-check`.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { foldTenancyFor } from "../../src/ir/enrich/fold-tenancy.js";
import {
  admittedReferences,
  foreignReferences,
  stateReferences,
  streamHolders,
  workflowHolders,
} from "../../src/ir/plan/ref-scope.js";
import { aggregateIsEventSourced } from "../../src/ir/util/resolve-resource.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";
import { splitPyRepositories } from "../_helpers/python-layout.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { corpusFeature } from "../fixtures/corpus/manifest.js";

/** The corpus fixtures whose model persists a reference to a tenantOwned
 *  target.  A fixture that gains one is caught by the completeness case. */
const FIXTURES = [
  "row-security",
  "base-reference",
  "hand-written-tenant",
  "list-filters",
  "tenant-child-rows",
  "extern-write-rules",
  "foreign-id-check",
  "tenancy-owned",
  "tenant-links-sharing",
  "tenancy-gated",
  "policy-row-rules",
  "policy-row-rules-scaffolded",
  "projection-abstract-base",
  "shareable",
  "tenant-membership",
  "tenant-with",
  "ref-in-process-held",
  "ref-in-process-target",
  "value-object-reference",
] as const;

import type { Backend } from "../fixtures/corpus/backends.js";

/** Every backend on its default persistence, plus the alternate adapters. */
const LEGS: readonly { backend: Backend; persistence?: string }[] = [
  { backend: "node" },
  { backend: "node", persistence: "mikroorm" },
  { backend: "dotnet" },
  { backend: "dotnet", persistence: "dapper" },
  { backend: "java" },
  { backend: "python" },
  { backend: "vanilla" },
];

const snake = (n: string): string => n.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
const lowerFirst = (n: string): string => n.charAt(0).toLowerCase() + n.slice(1);

/** Each backend's aggregate, and the probe it spells. */
const PROBE: Record<Backend, { file: (agg: string) => RegExp; probe: string }> = {
  node: {
    file: (a) => new RegExp(`/${lowerFirst(a)}\\.repository\\.ts$`),
    probe: "throw danglingReferenceError()",
  },
  dotnet: {
    file: (a) => new RegExp(`/${a}Repository\\.cs$`),
    probe: "knownCount != admitted.Count",
  },
  java: {
    file: (a) => new RegExp(`/${a}RepositoryImpl\\.java$`),
    // The call at the start of a statement, not the method's declaration.
    probe: "\n        admitReferences(",
  },
  python: {
    file: (a) => new RegExp(`/${snake(a)}_repository\\.py$`),
    probe: "_reference_not_admitted()",
  },
  vanilla: {
    file: (a) => new RegExp(`/${snake(a)}_repository\\.ex$`),
    probe: "admit_references()",
  },
};

async function admittingAggregates(fixture: string): Promise<string[]> {
  const loom = await buildLoomModel(withPlurals(corpusSourceFor(fixture, "node")));
  return enrichedContexts(loom).flatMap((ctx) =>
    ctx.aggregates
      .filter((a) => !a.isAbstract && !aggregateIsEventSourced(a))
      .filter((a) => (a.savingShape ?? "relational") === "relational")
      .filter((a) => admittedReferences(a, ctx).length > 0)
      .map((a) => a.name),
  );
}

describe("reference admission census — every admitting save probes", () => {
  it("lists every corpus fixture that persists a reference to a tenantOwned target", async () => {
    const dir = path.resolve(__dirname, "../fixtures/corpus");
    const found: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ddd"))) {
      const id = f.replace(/\.ddd$/, "");
      if (!fs.readFileSync(path.join(dir, f), "utf8").includes("__PLATFORM__")) continue;
      if (!/tenantOwned|multitenancy/.test(fs.readFileSync(path.join(dir, f), "utf8"))) continue;
      if ((await admittingAggregates(id)).length > 0) found.push(id);
    }
    expect(found.sort()).toEqual([...FIXTURES].sort());
  }, 600_000);
  for (const fixture of FIXTURES) {
    it(`${fixture}: carries an admitted reference`, async () => {
      expect(await admittingAggregates(fixture)).not.toEqual([]);
    });
    for (const leg of LEGS) {
      const { backend, persistence } = leg;
      const label = persistence ? `${backend}/${persistence}` : backend;
      // A backend the fixture's sidecar does not list does not generate the
      // model (a refusal), so there is no repository to read.  node's mikroorm
      // save renders no observer, so it refuses a change-audited aggregate
      // (`loom.observe-persistence-unsupported`).
      const unlisted =
        !(corpusFeature(fixture)?.backends.includes(backend) ?? true) ||
        (persistence === "mikroorm" &&
          corpusSourceFor(fixture, backend).includes("is changeAudited"));
      it.skipIf(unlisted)(
        `${fixture} × ${label}: each admitting repository spells the probe`,
        async () => {
          const aggs = await admittingAggregates(fixture);
          expectReach(`${fixture} admitting aggregates`, aggs.length, 1);
          const emitted = await generateSystemFiles(
            withPlurals(corpusSourceFor(fixture, backend, persistence)),
          );
          const files = backend === "python" ? splitPyRepositories(emitted) : emitted;
          for (const agg of aggs) {
            const hits = [...files.entries()].filter(([p]) =>
              PROBE[backend].file(agg).test(`/${p}`),
            );
            expect(hits.length, `${label}: no `).toBe(1);
            expect(hits[0]![1], `${label}: ${agg}'s save does not probe its references`).toContain(
              PROBE[backend].probe,
            );
          }
        },
        120_000,
      );
    }
  }
});

/** The corpus fixtures whose node deployable checks a foreign reference. */
const FOREIGN_FIXTURES = [
  "row-security",
  "anonymous-reference",
  "base-reference",
  "hand-written-tenant",
  "cross-context-fk",
  "unchecked-reference",
  "foreign-id-check",
  "projection-shared-events",
  "service-principal-anonymous",
  "service-principal-gates",
  "sibling-read-policy",
  "ref-in-process-held",
  "ref-in-process-target",
  "seed-cross-context-order",
  "org-context",
  "policy-row-rules",
  "policy-row-rules-scaffolded",
  "stream-references",
  "tenancy-gated",
  "tenancy-owned",
  "tenant-links",
  "namesake-contexts",
  "value-object-reference",
] as const;

/** The lines of `files` that ask who the caller of a reference check is, ahead of a line
 *  that refuses a caller who is nobody.  Such a caller has no user to ask, so the request
 *  would fail (500) instead of answering like a missing row. */
function askedOfNobody(files: ReadonlyMap<string, string>): string[] {
  const refusesNobody =
    /currentUser === null\) (?:throw danglingReferenceError\(\)|return false);$/;
  const asks =
    /!\(.*\buserOf\(.*throw danglingReferenceError\(\);$|const found = .*\bby: [\w.#]*caller\b/;
  return [...files].flatMap(([p, text]) => {
    const all = text.split("\n");
    return all.flatMap((line, i) => {
      if (!asks.test(line)) return [];
      const before = all.slice(Math.max(0, i - 4), i);
      return before.some((l) => refusesNobody.test(l)) ? [] : [`${p}: ${line.trim()}`];
    });
  });
}

/** The corpus fixtures whose node deployable asks a read port. */
const PORT_FIXTURES = [
  "base-reference",
  "foreign-id-two-databases",
  "sibling-read-two-databases",
  "value-object-reference",
] as const;

async function foreignCheckingAggregates(
  fixture: string,
  reach: "checked" | "port" = "checked",
): Promise<string[]> {
  const loom = await buildLoomModel(withPlurals(corpusSourceFor(fixture, "node")));
  const ctxs = enrichedContexts(loom);
  const out = new Set<string>();
  for (const sys of loom.systems) {
    for (const dep of sys.deployables.filter((d) => d.platform === "node")) {
      for (const ctx of ctxs.filter((c) => dep.contextNames.includes(c.name))) {
        for (const a of ctx.aggregates) {
          if (a.isAbstract || aggregateIsEventSourced(a)) continue;
          if ((a.savingShape ?? "relational") !== "relational") continue;
          const refs = foreignReferences(a, ctx, ctxs, { sys, dep });
          if (refs.some((r) => r.reach === reach)) out.add(a.name);
        }
      }
    }
  }
  return [...out];
}

/** The corpus fixtures whose node deployable checks a reference of a workflow's
 *  state, of an aggregate's stored event or of a folded row, and the files that do. */
const STATE_FIXTURES = [
  "row-security",
  "base-reference",
  "es-tenant-mixed-log",
  "listener-cause",
  "membership-second-database",
  "namesake-event-tenancy",
  "policy-system-rule",
  "principal-copy",
  "read-audit-tenant",
  "registry-founded",
  "row-rules-ignoring",
  "row-rules-without-tenant",
  "shareable",
  "stream-references",
  "stream-references-by-level",
  "system-gate",
  "tenant-source",
  "workflow-create-gate",
  "workflow-instance-tenancy",
  "workflow-state-references",
  "value-object-reference",
] as const;

/** `<store file>: <Target>` for each reference a save of `fixture` checks. */
async function stateChecks(fixture: string): Promise<string[]> {
  const loom = await buildLoomModel(withPlurals(corpusSourceFor(fixture, "node")));
  const ctxs = enrichedContexts(loom);
  const out = new Set<string>();
  for (const sys of loom.systems)
    for (const dep of sys.deployables.filter((d) => d.platform === "node"))
      for (const ctx of ctxs.filter((c) => dep.contextNames.includes(c.name))) {
        const of = (h: Parameters<typeof stateReferences>[0], file: string): void => {
          for (const r of stateReferences(h, ctx, ctxs, { sys, dep }))
            out.add(`${file}: ${r.target}`);
        };
        for (const agg of ctx.aggregates)
          for (const h of streamHolders(agg, ctx)) of(h, `${lowerFirst(agg.name)}.repository.ts`);
        for (const wf of ctx.workflows)
          for (const h of workflowHolders(wf, ctx)) of(h, `${dep.name}/host/workflows.store.ts`);
        for (const p of ctx.projections.filter((x) => foldTenancyFor(x) !== undefined))
          of({ name: p.name, fields: p.stateFields }, `${dep.name}/host/projections.store.ts`);
      }
  return [...out].sort();
}

describe("reference admission census — a workflow's state and a folded row check theirs", () => {
  it("lists every corpus fixture with such a reference", async () => {
    const dir = path.resolve(__dirname, "../fixtures/corpus");
    const found: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ddd"))) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      if (!text.includes("__PLATFORM__") || !/tenantOwned|multitenancy|policy/.test(text)) continue;
      if (!/\b(workflow|projection|has registration|eventLog)\b/.test(text)) continue;
      if ((await stateChecks(f.replace(/\.ddd$/, ""))).length > 0)
        found.push(f.replace(/\.ddd$/, ""));
    }
    expect(found.sort()).toEqual([...STATE_FIXTURES].sort());
  }, 600_000);
  for (const fixture of STATE_FIXTURES) {
    for (const persistence of [undefined, "mikroorm"]) {
      const source = corpusSourceFor(fixture, "node", persistence);
      // MikroORM refuses each of these, a tenant's event-sourced aggregate last (#4686).
      const refused =
        persistence === "mikroorm" &&
        /^\s*observe |is changeAudited|\breadAudited\b|aggregate \w+ .*persistedAs: eventLog/m.test(
          source,
        );
      it.skipIf(refused)(
        `${fixture} × ${persistence ? `node/${persistence}` : "node"}: each store calls its check`,
        async () => {
          const checks = await stateChecks(fixture);
          expectReach(`${fixture} state references`, checks.length, 1);
          const files = await generateSystemFiles(withPlurals(source));
          for (const check of checks) {
            const [file, target] = check.split(": ") as [string, string];
            const text = [...files].find(([p]) => `/${p}`.endsWith(`/${file}`))?.[1] ?? "";
            expect(text, check).toContain(`await admits${target}(work`);
            expect(text, check).toContain(PROBE.node.probe);
          }
          expect(askedOfNobody(files)).toEqual([]);
          // `rival<Target>` reads without the caller's scope: a call decides the refusal
          // and nothing else.
          for (const [p, text] of files)
            for (const [line] of text.matchAll(/^.*\brival[A-Z]\w*\(.*$/gm))
              expect(line, p).toMatch(
                /^\s*(?:async (?:function )?rival\w+\(.*Promise<boolean> \{|if \(await (?:\w+\.)?rival\w+\(work, (?:ids|rest)\)\) throw danglingReferenceError\(\);)$/,
              );
        },
        120_000,
      );
    }
  }
});

describe("reference admission census — a reached foreign reference is probed on node", () => {
  it("lists every corpus fixture whose node deployable checks a foreign reference", async () => {
    const dir = path.resolve(__dirname, "../fixtures/corpus");
    const found: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ddd"))) {
      const id = f.replace(/\.ddd$/, "");
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      if (!text.includes("__PLATFORM__") || !/\b[A-Z]\w*\.[A-Z]\w* id\b/.test(text)) continue;
      if ((await foreignCheckingAggregates(id)).length > 0) found.push(id);
    }
    expect(found.sort()).toEqual([...FOREIGN_FIXTURES].sort());
  }, 600_000);
  it("lists every corpus fixture whose node deployable asks a read port", async () => {
    const dir = path.resolve(__dirname, "../fixtures/corpus");
    const found: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ddd"))) {
      const id = f.replace(/\.ddd$/, "");
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      if (!text.includes("__PLATFORM__") || !/\b[A-Z]\w*\.[A-Z]\w* id\b/.test(text)) continue;
      if ((text.match(/^\s*storage /gm) ?? []).length < 2) continue;
      if ((await foreignCheckingAggregates(id, "port")).length > 0) found.push(id);
    }
    expect(found.sort()).toEqual([...PORT_FIXTURES].sort());
  }, 600_000);
  for (const fixture of PORT_FIXTURES) {
    for (const persistence of [undefined, "mikroorm"]) {
      const label = persistence ? `node/${persistence}` : "node";
      it(`${fixture} × ${label}: each checking repository asks the read port`, async () => {
        const aggs = await foreignCheckingAggregates(fixture, "port");
        expectReach(`${fixture} asking aggregates`, aggs.length, 1);
        const files = await generateSystemFiles(corpusSourceFor(fixture, "node", persistence));
        for (const agg of aggs) {
          const hits = [...files.entries()].filter(([p]) => PROBE.node.file(agg).test(`/${p}`));
          expect(hits.length, `${label}: no `).toBe(1);
          expect(hits[0]![1], `${label}: ${agg}'s save does not ask the port`).toMatch(
            /ReadPort\.(?:admits|exists)\w+\(.*throw danglingReferenceError\(\)/,
          );
        }
        expect(askedOfNobody(files)).toEqual([]);
      }, 120_000);
    }
  }
  for (const fixture of FOREIGN_FIXTURES) {
    for (const persistence of [undefined, "mikroorm"]) {
      const label = persistence ? `node/${persistence}` : "node";
      // node's mikroorm save renders no observer, so it refuses the model
      // (`loom.observe-persistence-unsupported`), as it does one whose manifest row says so.
      const refused =
        persistence === "mikroorm" &&
        (/^\s*observe /m.test(corpusSourceFor(fixture, "node")) ||
          corpusFeature(fixture)?.behavioural?.xfail?.mikroorm !== undefined);
      it.skipIf(refused)(
        `${fixture} × ${label}: each checking repository spells the foreign probe`,
        async () => {
          const aggs = await foreignCheckingAggregates(fixture);
          expectReach(`${fixture} checking aggregates`, aggs.length, 1);
          const files = await generateSystemFiles(
            withPlurals(corpusSourceFor(fixture, "node", persistence)),
          );
          for (const agg of aggs) {
            const hits = [...files.entries()].filter(([p]) => PROBE.node.file(agg).test(`/${p}`));
            expect(hits.length, `${label}: no `).toBe(1);
            expect(hits[0]![1], `${label}: ${agg}'s save does not probe`).toMatch(
              /if \(\w+Ids\.length > 0\) \{/,
            );
            expect(hits[0]![1]).toContain(PROBE.node.probe);
          }
          expect(askedOfNobody(files)).toEqual([]);
        },
        120_000,
      );
    }
  }
});
