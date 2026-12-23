// Census: whether a paged-run queryHandler's route needs the principal — to
// bind it, and to pass it to the paged find — is decided once, in
// `src/ir/plan/paged-read-principal.ts`.  `pagedRunGatesUseCurrentUser`
// answers the gates alone, so the live node renderer that reads it directly
// binds too little: a predicate or an argument over `currentUser` then
// compiles to a short call or to a name nothing binds.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return sources(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

describe("paged-read principal plan", () => {
  it("the node renderer reads the plan, never the gates-only half of it", () => {
    const files = [...sources("src/platform/hono"), ...sources("src/generator/typescript")];
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
    const readers = files.filter((f) => read(f).includes("pagedReadPrincipal("));
    expectReach("node sources that read the plan", readers.length, 1);
    expect(files.filter((f) => read(f).includes("pagedRunGatesUseCurrentUser"))).toEqual([]);
  });
});
