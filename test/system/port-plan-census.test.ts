// Gate for the port plan (`src/ir/plan/ports.ts`, target-language.md §10).
// Whether a call is a port call, which ports a body uses and whether an
// outside call is a `read` or an `effect` are decided once, there.  A file
// that re-derives one — reads a call's `portRef`, or tests `callKind` against
// `"port-op"` — answers the question its own way, and the effect-in-query
// error, the effect-in-transaction hint and the effect key drift apart.
//
// String census over compiler SOURCE (not emitted text): what it guards is an
// import discipline, which no booted tier can observe.  The expression
// dispatchers that render or verify a call by its kind are the sanctioned
// readers, listed below; an entry that stops reading fails the census, so the
// list only shrinks with the code.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = join(__dirname, "..", "..");

const READS_PORT_CALL = /\.portRef\b|["']port-op["']/;

/** The plan itself, the IR type and lowering that build the call, and the
 *  per-kind dispatchers that must name every call kind. */
const SANCTIONED = new Set([
  "src/ir/plan/ports.ts",
  "src/ir/enrich/mask-flow.ts",
  "src/ir/types/expr.ts",
  "src/ir/lower/lower-expr.ts",
  "src/ir/verify/verify-lowered.ts",
  "src/generator/dotnet/render-expr.ts",
  "src/generator/elixir/render-expr.ts",
  "src/generator/java/render-expr.ts",
  "src/generator/python/render-expr.ts",
  "src/generator/typescript/render-expr.ts",
]);

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
}

const readers = tsFiles(join(ROOT, "src"))
  .map((f) => ({ path: relative(ROOT, f), text: readFileSync(f, "utf8") }))
  .filter(({ text }) =>
    text.split("\n").some((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && READS_PORT_CALL.test(l)),
  )
  .map(({ path }) => path);

describe("port plan census", () => {
  it("reaches the sanctioned readers", () => {
    expectReach("port-call readers", readers.length, SANCTIONED.size);
  });

  it("reads a port call only through the plan", () => {
    expect(readers.filter((p) => !SANCTIONED.has(p))).toEqual([]);
  });

  it("keeps every sanctioned entry a reader", () => {
    expect([...SANCTIONED].filter((p) => !readers.includes(p))).toEqual([]);
  });
});
