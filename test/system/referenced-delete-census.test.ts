// The still-referenced delete at the request door has one answer:
// `referencedDeleteAnswer` (`src/ir/plan/referenced-delete.ts`), the
// `Referenced` refusal a delete through a command handler's
// `Repo.remove(o)` answers.  A door that spells the refusal itself drifts from
// the plan (a delete left to the app-wide arm answers the dangling-reference
// 422 where the plan says 409), so this census holds, over the reference
// backend:
//
//   - no node emitter spells the `referenced-in-use` wire class: the status,
//     title, code and detail come from the plan;
//   - the still-referenced SQLSTATE test lives in one node module;
//   - every handler body the node emitter renders goes through
//     `answersReferencedDelete`, so a handler's delete cannot skip the arm;
//   - `ReferencedInUseError` is answered by one `onError` arm
//     (`referencedDeleteArmLines`), in the ladder every router uses;
//   - in the generated node app of the `referenced-delete-scaffolded` fixture,
//     every router whose routes call a dispatch that raises the refusal (the
//     api's explicit routes, a workflow sending to the handler) answers it;
//   - the routed and workflow routes' declared statuses read the plan.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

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

  it("the still-referenced SQLSTATE test lives in one node module", () => {
    const offenders = nodeFiles.filter(
      (f) => f !== SQLSTATE_HOME && /\bPG_REFERENCED_IN_USE_SQLSTATES\b/.test(code(f)),
    );
    expect(offenders).toEqual([]);
    expect(code(SQLSTATE_HOME)).toMatch(/\bPG_REFERENCED_IN_USE_SQLSTATES\b/);
  });

  it("every handler body the node emitter renders answers a still-referenced delete", () => {
    const src = ["dispatch.ts", "route.ts", "route-body.ts"]
      .map((f) => code(`src/platform/hono/shared/explicit-handlers/${f}`))
      .join("\n");
    // Each `renderWorkflowStmtChunks(h.statements, <target>, …)` call: the
    // target is written in place, or read off the local declared nearest above.
    const calls = [
      ...src.matchAll(/renderWorkflowStmtChunks\(\s*h\.statements,([\s\S]*?),\s*"\s*"\s*[,)]/g),
    ];
    expectReach("handler body renders", calls.length, 2);
    const bare = calls.filter((m) => {
      const target = m[1]!.trim();
      const local = /^(\w+)(?:\.\w+)?$/.exec(target)?.[1];
      const declared = local
        ? src
            .slice(0, m.index)
            .split(/(?=\n {2}const )/)
            .filter((d) => new RegExp(`^\\n {2}const (?:\\{[^}]*)?\\b${local}\\b[^=]*=`).test(d))
            .at(-1)
        : target;
      return !/\banswersReferencedDelete\(/.test(declared ?? "");
    });
    expect(bare.map((m) => m[1]!.trim())).toEqual([]);
  });

  it("the routed and workflow routes declare the refusal from the plan", () => {
    const routed = code("src/ir/util/routed-handler.ts");
    expect(routed).toMatch(/\bbodyReachesDelete\(/);
    expect(routed).toMatch(/\breferencedDeleteAnswer\(/);
    const workflow = code("src/ir/plan/workflow-route-status.ts");
    expect(workflow).toMatch(/\bworkflowReachesDelete\(/);
    expect(workflow).toMatch(/\breferencedDeleteAnswer\(/);
  });

  it("one onError arm answers ReferencedInUseError, in the ladder every router uses", () => {
    const answering = nodeFiles.filter((f) =>
      /instanceof \$\{T\.ReferencedInUseError\}|instanceof ReferencedInUseError/.test(code(f)),
    );
    expect(answering).toEqual([SQLSTATE_HOME]);
    expect(code("src/platform/hono/shared/error-ladder.ts")).toMatch(
      /\breferencedDeleteArmLines\(/,
    );
    // The ladder is one module, and holds the arm where a workflow reaches a delete too.
    expect(code("src/platform/hono/shared/workflow-builder.ts")).toMatch(/"answerErrors"/);
    expect(code("src/platform/hono/shared/emit.ts")).toMatch(
      /referencedDelete: [^\n]*\bworkflowsReachDelete\(/,
    );
  });

  it("every generated router that can reach a deleting dispatch answers the refusal", async () => {
    const source = fs
      .readFileSync(
        path.join(repo, "test/fixtures/corpus/referenced-delete-scaffolded.ddd"),
        "utf8",
      )
      .replace(/__PLATFORM__/g, "node");
    const files = await generateSystemFiles(source);
    const ts = [...files].filter(([p]) => p.endsWith(".ts"));
    // The exported functions whose body raises the refusal, or calls one that does: a
    // router reaches a workflow's delete through the workflow's own module.
    const functions = ts.flatMap(([, text]) =>
      [...text.matchAll(/export async function (\w+)\([\s\S]*?\n\}/g)].map((m) => ({
        name: m[1]!,
        body: m[0].slice(m[0].indexOf("{")),
      })),
    );
    const raising = functions
      .filter((f) => /throw new ReferencedInUseError\(/.test(f.body))
      .map((f) => f.name);
    expectReach("raising dispatches", raising.length, 1);
    for (const fn of raising)
      for (const f of functions)
        if (!raising.includes(f.name) && new RegExp(`\\b${fn}\\(`).test(f.body))
          raising.push(f.name);
    const routers = ts.filter(
      ([, text]) =>
        /app\.onError\(/.test(text) && raising.some((fn) => new RegExp(`\\b${fn}\\(`).test(text)),
    );
    // The api's explicit routes and the workflow's send.
    expectReach("routers reaching a deleting dispatch", routers.length, 2);
    // A router answers it in its own handler or through the shared one.
    const answers = (text: string) => /instanceof ReferencedInUseError\b/.test(text);
    const shared = files.get("d/platform/error-answers.ts") ?? "";
    const bare = routers
      .filter(([, text]) => !answers(text) && !(text.includes("answerErrors(") && answers(shared)))
      .map(([p]) => p);
    expect(bare).toEqual([]);
  });
});
