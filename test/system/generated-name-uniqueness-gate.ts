// No output scope of a generated tree receives one name from two producers —
// over the WHOLE tracked `.ddd` corpus, every `__PLATFORM__` fixture on all
// five backends (and every frontend those models declare).
//
// The class: two independent naming rules, each locally correct, minting one
// symbol into one scope. #2983 (an operation's and a workflow's `<Wf>Request`),
// #3015/#3046/#3047 (two rules minting one OpenAPI component), #2879 (Svelte
// redeclaring a picker query in the shared `<script>` scope), #2943 (two enums
// sharing a member name). Nothing checked that the SET of names a scope
// receives is collision-free, so each shipped with `0 error(s)`.
//
// What a scope is, per target (test/_helpers/emitted-declarations.ts):
//   - a TS/TSX module and an SFC's instance `<script>` — value space and type
//     space separately (`const X` beside `type X` is the zod idiom, not a bug);
//   - a Python module — a column-0 rebinding silently shadows the first;
//   - a C# namespace, across every file of the project (CS0101);
//   - an Elixir application's module set (a second `defmodule` redefines);
//   - a Dart library;
//   - a deployable's route table (METHOD + shape-normalised path) and its
//     operationId set — a duplicate route is first-wins on Hono / FastAPI /
//     Phoenix, a duplicate operationId is invalid OpenAPI.
// OpenAPI component names are `openapi-component-uniqueness-census.test.ts`'s
// (node + java registry keys); elixir's component form is a file-path clobber,
// which the write-once `EmissionSink` now refuses at generation time.
//
// A collision is reported with EVERY producer's `path:line`, so the failure
// names both naming rules' output, not just the scope.

import { describe, expect, it } from "vitest";
import {
  collisions,
  type Decl,
  generatedDecls,
  generatedRoutes,
} from "../_helpers/emitted-declarations.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import {
  type GenerationCase,
  generationCases,
  MIN_GENERATED_SHARE,
  sliceOf,
} from "../_helpers/generation-cases.js";

/** Known collisions, each a reviewed claim with the issue that will close it.
 *  Keyed `<case label> | <scope> | <key>`. A stale entry fails the ratchet
 *  below, so a fix deletes its waiver in the same PR. */
const KNOWN: Record<string, string> = {
  "test/fixtures/corpus/workflow-emitter-names.ddd [python] | d/app/host/dispatch.py | _bill_on_rechecked":
    "#7797: two `on(…)` handlers of one event mint one function name on a frozen target",
};

/** Floors per case of a slice; the corpus yields about 27 declaration scopes and
 *  0.8 route scopes per case, in every slice. */
const MIN_SCOPES_PER_CASE = 24;
const MIN_ROUTE_SCOPES_PER_CASE = 0.7;

interface Sweep {
  readonly generated: number;
  readonly scopes: number;
  readonly routeScopes: number;
  readonly found: Map<string, string>; // waiver key → rendered collision
}

async function sweep(cases: readonly GenerationCase[]): Promise<Sweep> {
  let generated = 0;
  const scopes = new Set<string>();
  const routeScopes = new Set<string>();
  const found = new Map<string, string>();
  for (const c of cases) {
    let files: Map<string, string>;
    try {
      files = await generateSystemFiles(c.source);
    } catch {
      continue; // not generatable standalone — ddd-source-census.test.ts's business
    }
    if (files.size === 0) continue;
    generated++;
    const decls: Decl[] = [...generatedDecls(files), ...generatedRoutes(files)];
    for (const d of decls) {
      scopes.add(`${c.label} ${d.scope}`);
      if (d.scope.endsWith(" routes")) routeScopes.add(`${c.label} ${d.scope}`);
    }
    for (const col of collisions(decls)) {
      found.set(
        `${c.label} | ${col.scope} | ${col.key}`,
        `${c.label}\n    ${col.scope}: "${col.key}" declared ${col.at.length}×\n${col.at
          .map((a) => `      ${a}`)
          .join("\n")}`,
      );
    }
  }
  return { generated, scopes: scopes.size, routeScopes: routeScopes.size, found };
}

/** Define the census over slice `index` (1-based) of `count`. */
export function defineGeneratedNameUniqueness(index: number, count: number): void {
  describe(`no generated output scope receives one name from two producers (${index}/${count})`, () => {
    const all = generationCases();
    const mine = sliceOf(all, index, count);
    let swept: Promise<Sweep> | undefined;
    const sweepOnce = () => (swept ??= sweep(mine));

    it("the corpus mints every module-level name, route and operationId once per scope", async () => {
      const { generated, scopes, routeScopes, found } = await sweepOnce();
      // DENOMINATOR FLOORS — a census that stopped reaching its scopes reads as a pass.
      expect(generated, "the corpus stopped generating — this census is vacuous").toBeGreaterThan(
        MIN_GENERATED_SHARE * mine.length,
      );
      expect(scopes, "the extractors stopped finding declaration scopes").toBeGreaterThan(
        MIN_SCOPES_PER_CASE * mine.length,
      );
      expect(routeScopes, "the route extractors stopped reaching deployables").toBeGreaterThan(
        MIN_ROUTE_SCOPES_PER_CASE * mine.length,
      );
      const unwaived = [...found].filter(([k]) => !(k in KNOWN)).map(([, v]) => v);
      expect(unwaived.join("\n\n"), "two producers minted one name into one scope").toBe("");
    }, 1_800_000);

    it("every KNOWN waiver still reproduces (the list ratchets)", async () => {
      const { found } = await sweepOnce();
      // A waiver is judged by the slice that generates its case; one whose case is
      // gone from the corpus belongs to no slice, so every slice reports it.
      const elsewhere = new Set(all.filter((c) => !mine.includes(c)).map((c) => c.label));
      const stale = Object.keys(KNOWN).filter(
        (k) => !found.has(k) && !elsewhere.has(k.split(" | ")[0]!),
      );
      expect(stale, "delete the stale waiver — its collision is gone").toEqual([]);
    }, 1_800_000);
  });
}
