// Census: which aggregate is the system's access record, and whether a switch
// can leave the caller's top-level tenant, is decided once, in
// `src/ir/plan/access-record.ts`.  A backend or validator that spells the
// capability tag, or tests an aggregate's capabilities for it, has re-derived
// the decision: it asks `accessRecord(sys)` / `switchLeavesHomeOrg(sys)` instead.
//
// The only other readers of the tag are the prelude that declares the
// capability and the constant it is declared under.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

const SANCTIONED = new Set([
  "src/ir/plan/access-record.ts",
  "src/util/principal.ts",
  "src/macros/prelude.ts",
  "src/diagnostics/messages/tenancy.ts",
  "src/util/post-freeze-constructs.ts",
]);

const SPELLING = /ACCESS_RECORD_CAPABILITY|["'`]accessRecord["'`]/;

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sources(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

describe("access-record plan census", () => {
  const files = sources("src");

  it("reaches the source tree", () => {
    expectReach("source files", files.length, 500);
  });

  it("only the plan and the prelude name the capability", () => {
    const offenders = files.filter(
      (f) => !SANCTIONED.has(f) && SPELLING.test(fs.readFileSync(path.join(ROOT, f), "utf8")),
    );
    expect(offenders, "ask accessRecord(sys) (src/ir/plan/access-record.ts)").toEqual([]);
  });

  it("every sanctioned file still exists", () => {
    expect([...SANCTIONED].filter((f) => !fs.existsSync(path.join(ROOT, f)))).toEqual([]);
  });

  it("the node emitters read the plan", () => {
    for (const f of [
      "src/platform/hono/shared/auth-emit.ts",
      "src/platform/hono/shared/adapters/api-client.ts",
      "src/generator/_persistence/access-record-sql.ts",
    ]) {
      expect(fs.readFileSync(path.join(ROOT, f), "utf8")).toMatch(/\baccessRecord\(/);
    }
  });
});
