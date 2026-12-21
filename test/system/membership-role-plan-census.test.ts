// Census: which aggregate is the system's membership table, and what
// `currentUser.role` reads from it, is decided once, in
// `src/ir/plan/membership-role.ts`.  A backend or validator that spells the
// capability tag, or tests an aggregate's capabilities for it, has re-derived
// the decision: it asks `membershipRole(sys)` instead.
//
// The only other readers of the tag are the macro that leaves it and the
// AST-level index the type checker uses before any IR exists.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

const SANCTIONED = new Set([
  "src/ir/plan/membership-role.ts",
  // The plan's aggregate lookup, which enrichment reads (it may not import ir/plan).
  "src/ir/util/membership-aggregate.ts",
  "src/util/principal.ts",
  "src/macros/stdlib/index.ts",
  "src/macros/stdlib/tenantMembership/tenantMembership.ts",
  "src/language/typing/decl-index.ts",
  // The tenancy block's `membership using` entry applies the membership macro.
  "src/macros/expander.ts",
  "src/diagnostics/messages/tenancy.ts",
  "src/util/post-freeze-constructs.ts",
]);

const SPELLING = /TENANT_MEMBERSHIP_CAPABILITY|["'`]tenantMembership["'`]/;

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sources(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

describe("membership-role plan census", () => {
  const files = sources("src");

  it("reaches the source tree", () => {
    expectReach("source files", files.length, 500);
  });

  it("only the plan, the macro and the type-checker index name the capability", () => {
    const offenders = files.filter(
      (f) => !SANCTIONED.has(f) && SPELLING.test(fs.readFileSync(path.join(ROOT, f), "utf8")),
    );
    expect(offenders, "ask membershipRole(sys) (src/ir/plan/membership-role.ts)").toEqual([]);
  });

  it("every sanctioned file still exists", () => {
    expect([...SANCTIONED].filter((f) => !fs.existsSync(path.join(ROOT, f)))).toEqual([]);
  });

  it("the node emitters read the plan", () => {
    for (const f of ["src/platform/hono/shared/auth-emit.ts", "src/platform/hono/shared/emit.ts"]) {
      expect(fs.readFileSync(path.join(ROOT, f), "utf8")).toMatch(/\bmembershipRole\(/);
    }
  });
});
