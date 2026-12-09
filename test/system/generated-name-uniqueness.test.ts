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

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import {
  collisions,
  type Decl,
  generatedDecls,
  generatedRoutes,
} from "../_helpers/emitted-declarations.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { BACKENDS, PLATFORM_CLAUSE, platformSource } from "../fixtures/corpus/backends.js";

interface Case {
  readonly label: string;
  readonly source: string;
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const ddd of trackedDddFiles()) {
    const text = readFileSync(resolve(REPO_ROOT, ddd), "utf8");
    if (!text.includes("__PLATFORM__")) {
      out.push({ label: ddd, source: text });
      continue;
    }
    for (const b of BACKENDS)
      out.push({
        label: `${ddd} [${b}]`,
        source: text.replaceAll("__PLATFORM__", platformSource(PLATFORM_CLAUSE[b])),
      });
  }
  return out;
}

/** Known collisions, each a reviewed claim with the issue that will close it.
 *  Keyed `<case label> | <scope> | <key>`. A stale entry fails the ratchet
 *  below, so a fix deletes its waiver in the same PR. */
const KNOWN: Record<string, string> = {
  "test/fixtures/corpus/scaffold-handlers-or-e.ddd [node] | d operationIds | settleOrder":
    "#4658: a scaffolded handler routed beside the operation route it wraps shares that route's operationId",
  "test/fixtures/corpus/scaffold-handlers-or-e.ddd [node] | d operationIds | closeOrder":
    "#4658: a scaffolded handler routed beside the operation route it wraps shares that route's operationId",
  "test/fixtures/corpus/scaffold-handlers-or-e.ddd [python] | d operationIds | settleOrder":
    "#4658: a scaffolded handler routed beside the operation route it wraps shares that route's operationId",
  "test/fixtures/corpus/scaffold-handlers-or-e.ddd [python] | d operationIds | closeOrder":
    "#4658: a scaffolded handler routed beside the operation route it wraps shares that route's operationId",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [dotnet] | d routes | GET /api/crates/{}/history":
    "#7120: a frozen backend mounts the derived history route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [java] | d routes | GET /api/crates/{}/history":
    "#7120: a frozen backend mounts the derived history route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [vanilla] | d routes | GET /api/crates/{}/history":
    "#7120: a frozen backend mounts the derived history route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [dotnet] | d routes | GET /api/workflows/receiving/instances":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [dotnet] | d routes | GET /api/workflows/receiving/instances/{}":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [java] | d routes | GET /api/workflows/receiving/instances":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [java] | d routes | GET /api/workflows/receiving/instances/{}":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [vanilla] | d routes | GET /api/workflows/receiving/instances":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [vanilla] | d routes | GET /api/workflows/receiving/instances/{}":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [python] | d routes | GET /api/workflows/receiving/instances":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
  "test/fixtures/corpus/lifecycle-guard-scaffolded.ddd [python] | d routes | GET /api/workflows/receiving/instances/{}":
    "#7120: a frozen backend mounts the derived instance route beside the scaffolded one",
};

interface Sweep {
  readonly generated: number;
  readonly scopes: number;
  readonly routeScopes: number;
  readonly found: Map<string, string>; // waiver key → rendered collision
}

let SWEEP: Promise<Sweep> | undefined;

function sweep(): Promise<Sweep> {
  SWEEP ??= (async () => {
    let generated = 0;
    const scopes = new Set<string>();
    const routeScopes = new Set<string>();
    const found = new Map<string, string>();
    for (const c of cases()) {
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
  })();
  return SWEEP;
}

describe("no generated output scope receives one name from two producers", () => {
  it("the corpus mints every module-level name, route and operationId once per scope", async () => {
    const { generated, scopes, routeScopes, found } = await sweep();
    // DENOMINATOR FLOORS — a census that stopped reaching its scopes reads as a pass.
    expect(generated, "the corpus stopped generating — this census is vacuous").toBeGreaterThan(
      500,
    );
    expect(scopes, "the extractors stopped finding declaration scopes").toBeGreaterThan(20_000);
    expect(routeScopes, "the route extractors stopped reaching deployables").toBeGreaterThan(400);
    const unwaived = [...found].filter(([k]) => !(k in KNOWN)).map(([, v]) => v);
    expect(unwaived.join("\n\n"), "two producers minted one name into one scope").toBe("");
  }, 1_800_000);

  it("every KNOWN waiver still reproduces (the list ratchets)", async () => {
    const { found } = await sweep();
    const stale = Object.keys(KNOWN).filter((k) => !found.has(k));
    expect(stale, "delete the stale waiver — its collision is gone").toEqual([]);
  }, 1_800_000);
});
