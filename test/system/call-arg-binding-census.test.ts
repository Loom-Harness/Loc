// The arguments of a call are paired with the callee's parameters in one place,
// `boundArgs` (`src/language/callee-params.ts`).  A lowerer that maps a call's own `args`
// to values pairs them by position and drops the names, so `e.two(b: 1, a: x)` passes 1 as
// `a` with no diagnostic.  This census finds such a map anywhere in the lowering, and every
// use of the binding functions below `boundArgs`.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = join(__dirname, "..", "..");

/** `x.args.map((a) => … a.value …)`, with or without a `?? []`. */
const RAW_ARGS =
  /\.args(?:\s*\?\?\s*\[\]\s*\))?\s*\.map\(\s*\((\w+)[^)]*\)\s*=>[^;]*?\b\1\.value\b/g;

/** file → the maps it may keep, and why each loses no name. */
const RAW_ALLOWED: Record<string, { count: number; reason: string }> = {
  "src/ir/lower/repo-read.ts": {
    count: 1,
    reason:
      "a read by id takes one value and refuses a name; the arguments of a criterion or a retrieval go through `queryArgs`",
  },
  "src/ir/lower/lower-expr.ts": {
    count: 1,
    reason:
      "`factoryInputRecord` keys each lowered value by its node; `factoryArgs` binds the names",
  },
};

/** The files that may call the binding functions themselves. */
const BINDERS: Record<string, string> = {
  "src/language/call-args.ts": "defines them",
  "src/language/callee-params.ts": "`boundArgs`, the one binding the lowering reads",
  "src/language/literal-slot.ts": "the parameter one argument fills, to type a literal",
  "src/language/validators/value-sites.ts": "reports an unknown or doubled name",
  "src/language/validators/can-expr.ts": "reports the arguments of `can o.op(…)`",
  "src/ir/lower/lower-expr.ts": "`can o.op(…)` substitutes the arguments into the gates",
};

const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.startsWith("generated"))
    .map((f) => relative(ROOT, join(ROOT, dir, f)));

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

describe("call-argument binding census", () => {
  it("no lowerer maps a call's arguments to values without binding their names", () => {
    const scanned = files("src/ir/lower");
    expectReach("lowering files scanned", scanned.length, 20);
    const found: Record<string, number> = {};
    for (const f of scanned) {
      const n = [...read(f).matchAll(RAW_ARGS)].length;
      if (n > 0) found[f] = n;
    }
    expect(found, "read a call's arguments through `boundArgs(call)`").toEqual(
      Object.fromEntries(Object.entries(RAW_ALLOWED).map(([f, a]) => [f, a.count])),
    );
  });

  it("only the listed files call the binding functions", () => {
    const users = [
      ...files("src/language"),
      ...files("src/ir"),
      ...files("src/generator/typescript"),
    ]
      .filter((f) => /\b(bindCallArgs|callArgOrder)\(/.test(read(f)))
      .sort();
    expect(users).toEqual(Object.keys(BINDERS).sort());
  });
});
