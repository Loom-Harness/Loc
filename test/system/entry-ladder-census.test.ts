// Entry-ladder census: every route reads the gates it checks from the plan's
// ladder for its kind, never from the declaration's own gate list.
//
// `ENTRY_KINDS` names the ladder each entry kind renders, and `entrySurface`
// gives each entry its rungs (`Entry.ladder`, from `src/ir/plan/gate-ladder.ts`):
// `operationLadder`, `destroyLadder`, `canOpLadder`, `createLadder`,
// `findLadder`, `projectionLadder`, `instanceLadder`, `bodyLadder`.  That the
// rungs climb `GATE_ORDER` for every entry over the corpus is checked by the
// sweep in `route-scope-census.test.ts`.  This file holds the readers:
//
//   readers   no emitter takes a route's gates from the declaration — a
//             `lifecycleGates(…)` call, a find's or a projection query's
//             `.requires`, a workflow's `instanceReadGate`.  It takes them from
//             the ladder (`ladderGates`, `ladderPredicates`), so a change to
//             where a gate runs lands once, in the plan.  A file that still
//             reads the declaration carries a dated deferral with its count;
//             a count that drops must drop here too, so the table ratchets.
//
// The comparison is on comment-stripped text, so prose never counts.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";

const SCANNED = ["src/generator", "src/platform"];

/** A route reading its gates from the declaration instead of the ladder. */
const DECLARED_GATES =
  /\blifecycleGates\s*\(|\binstanceReadGate\b|\b[A-Za-z]*[Ff]ind\??\.requires\b|\bquery\??\.requires\b/g;

/** The deferral every count below shares: these readers render the same
 *  gates the ladder names, from the declaration; moving one is a reader
 *  change, held with the behaviour half of the authorization piece. */
const DEFERRAL = {
  deferred:
    "reads a route's gates from the declaration; the ladder for its kind names the same gates " +
    "at the same rung",
  reviewUntil: "2027-03-31",
  blockedBy: "#6568",
};

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;

/** `file` → how many declared-gate reads it still makes. */
const DEFERRED_READS: Readonly<Record<string, number>> = {
  "src/generator/dotnet/cqrs/commands.ts": 1,
  "src/generator/dotnet/cqrs/controller.ts": 2,
  "src/generator/dotnet/cqrs/queries.ts": 10,
  "src/generator/dotnet/emit/base-reader.ts": 2,
  "src/generator/dotnet/projection-emit.ts": 1,
  "src/generator/dotnet/workflow-emit.ts": 1,
  "src/generator/elixir/lifecycle-seam.ts": 2,
  "src/generator/elixir/liveview-emit.ts": 8,
  "src/generator/elixir/vanilla/api-emit.ts": 5,
  "src/generator/elixir/vanilla/audit-history-emit.ts": 3,
  "src/generator/elixir/vanilla/context-emit.ts": 4,
  "src/generator/elixir/vanilla/eventsourced-emit.ts": 1,
  "src/generator/elixir/vanilla/openapi-emit.ts": 1,
  "src/generator/elixir/vanilla/projections-emit.ts": 1,
  "src/generator/elixir/vanilla/query-projections-emit.ts": 1,
  "src/generator/elixir/vanilla/workflow-instances-emit.ts": 1,
  "src/generator/java/emit/api.ts": 3,
  "src/generator/java/emit/audit-history.ts": 3,
  "src/generator/java/emit/base-read.ts": 2,
  "src/generator/java/emit/projection-reads.ts": 2,
  "src/generator/java/emit/service.ts": 1,
  "src/generator/java/emit/workflow-instances.ts": 2,
  "src/generator/python/base-reader-builder.ts": 2,
  "src/generator/python/projections-builder.ts": 1,
  "src/generator/python/routes-builder.ts": 9,
  "src/generator/python/workflows-builder.ts": 1,
  "src/generator/typescript/base-reader-builder.ts": 1,
  "src/platform/hono/shared/projection-builder.ts": 3,
  "src/platform/hono/shared/routes-builder.ts": 12,
  "src/platform/hono/shared/workflow-builder.ts": 1,
};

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

function scan(): Map<string, number> {
  const found = new Map<string, number>();
  for (const f of SCANNED.flatMap(sourceFiles)) {
    const n = code(f).match(DECLARED_GATES)?.length ?? 0;
    if (n > 0) found.set(f, n);
  }
  return found;
}

describe("entry-ladder census: routes read their gates from the ladder", () => {
  it("readers: no file reads a declaration's gates beyond its deferral", () => {
    const found = scan();
    expect(found.size, "the detector reaches the emitters").toBeGreaterThan(0);
    const problems: string[] = [];
    for (const [f, n] of found) {
      const allowed = DEFERRED_READS[f] ?? 0;
      if (n > allowed) {
        problems.push(
          `${f}: ${n} declared-gate read(s), ${allowed} deferred — take the rung's gates from ` +
            "the ladder (`ladderGates`, `ladderPredicates`)",
        );
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("readers: every deferral is live — its count is exact and it has not expired", () => {
    const found = scan();
    const problems: string[] = [];
    for (const [f, n] of Object.entries(DEFERRED_READS)) {
      const now = found.get(f) ?? 0;
      if (now !== n) problems.push(`${f}: deferral says ${n}, the file makes ${now} — update it`);
    }
    const due = Date.parse(`${DEFERRAL.reviewUntil}T23:59:59Z`);
    if (due < Date.now()) problems.push(`the deferral expired on ${DEFERRAL.reviewUntil}`);
    if ((due - Date.now()) / 86_400_000 > MAX_DEFERRAL_DAYS) {
      problems.push(`reviewUntil ${DEFERRAL.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
