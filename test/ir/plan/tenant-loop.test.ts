// The loop over every tenant (`src/ir/plan/tenant-loop.ts`): where it is read,
// what its body may read off the row, and that the registry may sit in another
// context.  The generated loop is booted by the corpus fixture `per-tenant-job`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readsEveryTenant, tenantLoopsOf } from "../../../src/ir/plan/tenant-loop.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const FIXTURE = readFileSync("test/fixtures/corpus/per-tenant-job.ddd", "utf8").replace(
  "__PLATFORM__",
  "node",
);

const edited = (from: string, to: string): string => {
  const out = FIXTURE.replace(from, to);
  if (out === FIXTURE) throw new Error(`nothing to replace: ${from}`);
  return out;
};

const codes = async (src: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");

describe("the loop over every tenant", () => {
  it("is a platform read, not a repository's, from a context without the registry", async () => {
    const sys = theSystem(await buildLoomModel(FIXTURE));
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    const loops = contexts.flatMap((c) => tenantLoopsOf(c).map((l) => [c.name, l.loop.varAggName]));
    expect(loops).toEqual([["Night", "Org"]]);
    expect(readsEveryTenant(sys, ["Night"])).toBe(true);
    expect(readsEveryTenant(sys, ["Directory", "Ledger"])).toBe(false);
    expect(await codes(FIXTURE)).toEqual([]);
  });

  it("gives the id only, and refuses the row itself", async () => {
    const named = edited(
      "command CloseDay { day: datetime }",
      "command CloseDay { day: datetime  label: string }",
    ).replace("day: t.at }", "day: t.at, label: o.name }");
    expect(await codes(named)).toEqual(["loom.tenant-loop-field"]);
    const bound = edited(
      "with currentTenant = o.id {",
      "let row = o\n            with currentTenant = o.id {",
    );
    expect(await codes(bound)).toContain("loom.tenant-loop-field");
  });

  it("needs a deployable that hosts the registry", async () => {
    const src = edited("contexts: [Directory, ", "contexts: [").replace("[directoryState, ", "[");
    expect(await codes(src)).toContain("loom.tenancy-registry-remote-unsupported");
  });
});

describe("census: one reader of `over`", () => {
  // Everyone else asks `isTenantLoop` / `tenantLoopsOf`.
  const OWNERS = new Set(["src/ir/plan/tenant-loop.ts"]);
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
    });

  it("no other file compares it", () => {
    const readers = files("src").filter((f) => /\.over\s*[!=]==/.test(readFileSync(f, "utf8")));
    expect(new Set(readers)).toEqual(OWNERS);
  });
});
