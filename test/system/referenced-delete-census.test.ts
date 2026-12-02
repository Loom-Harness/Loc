// The still-referenced delete at the request door has one answer:
// `referencedDeleteAnswer` (`src/ir/plan/referenced-delete.ts`), the
// `ReferencedInUse` refusal both doors that delete a row answer — the derived
// destroy route and a command handler's `Repo.remove(o)`.  A door that spells
// the refusal itself drifts from the other (a handler delete left to the
// app-wide arm answers the dangling-reference 422 where the derived route
// answers 409), so this census holds, over the reference backend:
//
//   - no node emitter spells the `referenced-in-use` wire class: the status,
//     title, code and detail come from the plan;
//   - the still-referenced SQLSTATE test lives in one node module, which both
//     doors render through;
//   - every handler body the node emitter renders goes through
//     `answersReferencedDelete`, so a handler's delete cannot skip the arm;
//   - the routed route's declared statuses read the plan's `handlerDeletes`.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repo = path.resolve(__dirname, "../..");
const NODE_DIRS = ["src/platform/hono", "src/generator/typescript"];
const SQLSTATE_HOME = "src/platform/hono/shared/referenced-delete.ts";

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

const rel = (p: string) => path.relative(repo, p).split(path.sep).join("/");
const code = (f: string) =>
  fs
    .readFileSync(path.join(repo, f), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

const nodeFiles = NODE_DIRS.flatMap((d) => tsFiles(path.join(repo, d))).map(rel);

describe("referenced-delete census", () => {
  it("no node emitter spells the referenced-in-use wire class", () => {
    expectReach("node emitter files", nodeFiles.length, 80);
    const offenders = nodeFiles.filter((f) => /["']referenced-in-use["']/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("the still-referenced SQLSTATE test lives in one node module, read by both doors", () => {
    const offenders = nodeFiles.filter(
      (f) => f !== SQLSTATE_HOME && /\bPG_REFERENCED_IN_USE_SQLSTATES\b/.test(code(f)),
    );
    expect(offenders).toEqual([]);
    expect(code(SQLSTATE_HOME)).toMatch(/\bPG_REFERENCED_IN_USE_SQLSTATES\b/);
    const routes = code("src/platform/hono/shared/routes-builder.ts");
    expect(routes).toMatch(/\breferencedDeleteTest\(/);
    expect(routes).toMatch(/\breferencedDeleteAnswer\(/);
  });

  it("every handler body the node emitter renders answers a still-referenced delete", () => {
    const src = code("src/platform/hono/shared/explicit-handlers-builder.ts");
    // Each `renderWorkflowStmtChunks(h.statements, <target>, …)` call: the
    // target is the text up to the indent argument.
    const calls = [
      ...src.matchAll(/renderWorkflowStmtChunks\(\s*h\.statements,([\s\S]*?),\s*"\s*"\s*,?\s*\)/g),
    ];
    expectReach("handler body renders", calls.length, 2);
    const bare = calls.filter((m) => !/\banswersReferencedDelete\(/.test(m[1]));
    expect(bare.map((m) => m[1].trim())).toEqual([]);
  });

  it("the routed route declares the refusal from the plan's handlerDeletes", () => {
    const routed = code("src/ir/util/routed-handler.ts");
    expect(routed).toMatch(/\bhandlerDeletes\(/);
    expect(routed).toMatch(/\breferencedDeleteAnswer\(/);
  });
});
