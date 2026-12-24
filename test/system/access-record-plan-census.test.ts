// Census: where the system's built-in access record is, and whether a switch
// can leave the caller's top-level tenant, is decided once, in
// `src/ir/plan/access-record.ts`.  A backend or validator that spells the old
// capability tag has re-derived the decision: it asks `accessRecord(sys)` /
// `switchLeavesHomeOrg(sys)` instead.
//
// The only other readers of the tag are the expander, which refuses
// `is accessRecord` written by hand, the constant it is spelled under, and the
// refusal's message.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

const SANCTIONED = new Set([
  "src/util/principal.ts",
  "src/macros/expander.ts",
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

  it("only the expander names the capability", () => {
    const offenders = files.filter(
      (f) => !SANCTIONED.has(f) && SPELLING.test(fs.readFileSync(path.join(ROOT, f), "utf8")),
    );
    expect(offenders, "ask accessRecord(sys) (src/ir/plan/access-record.ts)").toEqual([]);
  });

  it("every sanctioned file still exists", () => {
    expect([...SANCTIONED].filter((f) => !fs.existsSync(path.join(ROOT, f)))).toEqual([]);
  });

  it("the node emitters read the plan", () => {
    for (const [file, asks] of [
      // The tenant gate's plan says whether an entry is recorded.
      ["src/platform/hono/shared/auth-emit.ts", /\borgAdmission\(/],
      ["src/ir/plan/org-admission.ts", /\baccessRecord\(/],
      ["src/platform/hono/shared/adapters/api-client.ts", /\baccessRecord\(/],
      ["src/generator/_persistence/access-record-sql.ts", /\baccessRecord\(/],
    ] as const) {
      expect(fs.readFileSync(path.join(ROOT, file), "utf8"), file).toMatch(asks);
    }
  });
});
