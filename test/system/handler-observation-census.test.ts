// Which statements of a handler announce a domain operation has one answer:
// `observedOperation` (`src/ir/plan/handler-observation.ts`).  The two
// statement spines ask it once and hand the answer to the backend's `observe`
// leaf, which spells the log line and the counter; a backend that decided for
// itself which statements announce would drift from the others, and from the
// derived routes the handlers stand in for.
//
// This census holds:
//   - no `src/` file but the plan (its two modules) and the spines reads `observedOperation`
//     (a `generator/` emitter learns whether a body announces through
//     `observesOperations`, which the plan owns too);
//   - every backend's explicit-handler emitter wires an `observe` leaf and
//     takes the event name from the log catalog, never spelling it.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repo = path.resolve(__dirname, "../..");

const SANCTIONED = new Set([
  "src/ir/plan/handler-observation.ts",
  // Places what the spine announces, by the save that follows it.
  "src/ir/plan/after-save.ts",
  "src/ir/plan/index.ts",
  "src/generator/_workflow/stmt-target.ts",
]);

/** The files that spell a backend's audit rows from the plan's answer
 *  (`auditedHandlerWrite`, `ir/plan/handler-audit.ts`). */
const AUDIT_READERS = new Set([
  "src/ir/plan/handler-audit.ts",
  "src/ir/plan/index.ts",
  "src/platform/hono/shared/handler-history.ts",
  "src/generator/python/handler-history.ts",
  "src/generator/java/handler-history.ts",
  "src/generator/dotnet/handler-history.ts",
  "src/generator/elixir/vanilla/explicit-handlers-emit.ts",
]);

/** The explicit-handler emitter of each backend. */
const EMITTERS = [
  "src/platform/hono/shared/handler-history.ts",
  "src/generator/python/handler-history.ts",
  "src/generator/java/handler-history.ts",
  "src/generator/dotnet/handler-history.ts",
  "src/generator/elixir/vanilla/explicit-handlers-emit.ts",
];

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : tsFiles(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

const rel = (p: string) => path.relative(repo, p).split(path.sep).join("/");

const code = (f: string): string =>
  fs
    .readFileSync(path.join(repo, f), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

describe("handler observation census", () => {
  it("only the plan and the statement spines read observedOperation", () => {
    const files = tsFiles(path.join(repo, "src")).map(rel);
    expectReach("src files", files.length, 1400);
    const readers = files.filter((f) => /\bobservedOperation\b/.test(code(f)));
    expectReach("files that read observedOperation", readers.length, 3);
    expect(readers.filter((f) => !SANCTIONED.has(f))).toEqual([]);
  });

  it("only the plan and each backend's handler announcer read auditedHandlerWrite", () => {
    const files = tsFiles(path.join(repo, "src")).map(rel);
    const readers = files.filter((f) => /\bauditedHandlerWrite\b/.test(code(f)));
    expectReach("files that read auditedHandlerWrite", readers.length, 6);
    expect(readers.filter((f) => !AUDIT_READERS.has(f))).toEqual([]);
  });

  it("every backend's explicit-handler emitter wires an observe leaf from the catalog", () => {
    expectReach("explicit-handler emitters", EMITTERS.length, 5);
    for (const f of EMITTERS) {
      const text = code(f);
      expect(text, `${f} wires \`observe\``).toMatch(/\bobserve\b/);
      expect(text, `${f} spells an event name the catalog owns`).not.toMatch(
        /["'`](aggregate_created|operation_invoked)["'`]/,
      );
    }
  });
});
