// Census: which permissions apply in a frame — a member's role grants, the
// token's, or the token's plus its role's grants — is decided once, in
// `src/ir/plan/effective-permissions.ts`.  A backend or validator that reads a
// role's grants off the catalogue has re-derived the rule: it asks
// `effectivePermissions(sys)` instead.
//
// The only other readers are the IR types that declare the catalogue, the
// lowering that builds it, `role-names.ts`, which reads the names alone, and
// `tenantless-gate.ts`, which asks whether any role grants a permission at all
// (never which apply in a frame) and runs in `ir/enrich`, which may not import
// the plan; and
// the attack sweep's facts: it checks a booted app against the declarations,
// so it may not take its answer from the plan the app was generated from.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

const SANCTIONED = new Set([
  "src/ir/plan/effective-permissions.ts",
  "src/ir/types/system.ts",
  "src/ir/lower/lower.ts",
  "src/ir/lower/lower-permissions.ts",
  "src/ir/util/role-names.ts",
  "src/ir/util/tenantless-gate.ts",
  "src/conformance/sweep-facts.ts",
]);

// A read of the system's role catalogue (`sys.roles`, `system.roles ?? []`), or
// the catalogue entry type.
const SPELLING = /\b(?:sys|system|s|model)\??\.roles\b|\bRoleDeclIR\b/;

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sources(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

describe("effective-permissions plan census", () => {
  const files = sources("src");

  it("reaches the source tree", () => {
    expectReach("source files", files.length, 500);
  });

  it("only the plan reads the role catalogue's grants", () => {
    const offenders = files.filter(
      (f) => !SANCTIONED.has(f) && SPELLING.test(fs.readFileSync(path.join(ROOT, f), "utf8")),
    );
    expect(
      offenders,
      "ask effectivePermissions(sys) (src/ir/plan/effective-permissions.ts)",
    ).toEqual([]);
  });

  it("every sanctioned file still exists and still reads the catalogue", () => {
    for (const f of SANCTIONED) {
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
      expect(SPELLING.test(fs.readFileSync(path.join(ROOT, f), "utf8")), f).toBe(true);
    }
  });

  it("the node emitter reads the plan", () => {
    expect(
      fs.readFileSync(path.join(ROOT, "src/platform/hono/shared/auth-emit.ts"), "utf8"),
    ).toMatch(/\beffectivePermissions\(/);
  });
});
