// `organizationContext` — the OPERATING-scope accessor.  The accessor lands
// ONLY with its fail-closed switch gate, so this file pins both halves of the
// compile-time contract:
//
//   - the SURFACE (`loom.org-context-surface`, AST): `.org` is the one member,
//     and never inside a `ui` — a frontend has no switch gate;
//   - the GATE's precondition (`loom.org-context-gate-unmet`, phase ⑦):
//     `auth: required` on every backend deployable that hosts a read — the
//     gate lives in the auth middleware;
//   - LOWERING: `organizationContext.org` is the derived principal member
//     `currentUser.operatingOrg`, so it rides every backend's principal
//     threading instead of growing a second one.
//
// The per-backend emitted gate is pinned by
// `test/generator/org-context-gate.test.ts`; the runtime proof on a booted app
// per backend is `test/e2e/tenancy-org-context*.test.ts`.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel, mergeLoomModels } from "../../../src/ir/lower/lower.js";
import { forEachModelExpr } from "../../../src/ir/util/model-exprs.js";
import {
  contextReadsOrgContext,
  isOrgContextRead,
  systemReadsOrgContext,
} from "../../../src/ir/util/org-context.js";
import { parseValid } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../fixtures/corpus/org-context.ddd"),
  "utf8",
);
const on = (platform: string, src = FIXTURE): string =>
  src.replace("__PLATFORM__", platformSource(platform));

async function codes(src: string): Promise<string[]> {
  return (await validate(src)).diagnostics.map((d) => d.code ?? "?");
}

describe("organizationContext — the accepted model", () => {
  it("the corpus fixture validates clean on node", async () => {
    const diags = (await validate(on("node"))).diagnostics.filter((d) => d.severity === "error");
    expect(diags.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  });
  // The fixture's registry rung writes the built-in access record, a construct
  // added after the freeze: the frozen backends refuse it, and that refusal is
  // their only error.
  for (const platform of ["dotnet", "java", "python", "elixir"]) {
    it(`the corpus fixture is refused on frozen ${platform} by the freeze alone`, async () => {
      const errors = (await validate(on(platform))).diagnostics.filter(
        (d) => d.severity === "error",
      );
      expect([...new Set(errors.map((d) => d.code))]).toEqual(["loom.target-frozen-unsupported"]);
    });
  }
});

describe("organizationContext — surface (loom.org-context-surface)", () => {
  it("refuses a member other than org", async () => {
    const src = on("node").replace(
      "scope := organizationContext.org",
      "scope := organizationContext.tenantId",
    );
    const raised = await codes(src);
    expect(raised).toContain("loom.org-context-surface");
    // Owned by the surface check alone — not ALSO an undeclared-claim report.
    expect(raised).not.toContain("loom.unknown-user-claim");
  });

  it("refuses `.ancestors` and names the replacement", async () => {
    const src = on("node").replace(
      "scope := organizationContext.org",
      "scope := organizationContext.ancestors.count().toString()",
    );
    const diags = (await validate(src)).diagnostics.filter(
      (d) => d.code === "loom.org-context-surface",
    );
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("tenant registry is flat");
    expect(diags[0]!.message).toContain("membership");
  });

  it("refuses an unknown member without double-reporting it as a claim", async () => {
    const src = on("node").replace(
      "scope := organizationContext.org",
      "scope := organizationContext.orgId",
    );
    const raised = await codes(src);
    expect(raised).toContain("loom.org-context-surface");
    expect(raised).not.toContain("loom.unknown-user-claim");
  });

  it("refuses a bare organizationContext (the frame is not a value)", async () => {
    const src = on("node").replace(
      "scope := organizationContext.org",
      "scope := organizationContext",
    );
    expect(await codes(src)).toContain("loom.org-context-surface");
  });

  it("refuses a read inside a ui (no switch gate on a frontend)", async () => {
    const src = on("node").replace(
      "  api BooksApi has routes(of: Core)",
      `  ui Web {
    page Home {
      body: Text(organizationContext.org)
    }
  }
  api BooksApi has routes(of: Core)`,
    );
    const { diagnostics } = await validate(src);
    const surface = diagnostics.filter((d) => d.code === "loom.org-context-surface");
    expect(surface.length).toBeGreaterThan(0);
    expect(surface.some((d) => /inside a 'ui'/.test(d.message))).toBe(true);
  });
});

describe("organizationContext — gate preconditions (loom.org-context-gate-unmet)", () => {
  it("refuses a read on a deployable without auth", async () => {
    const { diagnostics } = await validate(on("node").replace("    auth: required\n", ""));
    const gate = diagnostics.filter((d) => d.code === "loom.org-context-gate-unmet");
    expect(gate.map((d) => d.message).join("\n")).toMatch(/deployable 'd' hosts it without/);
  });

  it("needs no registry tree — a flat registry admits the read", async () => {
    const flat = on("node").replace("        implements tenantRegistry\n", "");
    expect(await codes(flat)).not.toContain("loom.org-context-gate-unmet");
  });

  for (const platform of ["dotnet", "java", "python", "elixir"]) {
    it(`fires on ${platform} too — every backend hosts the gate or refuses the read`, async () => {
      const raised = await codes(on(platform).replace("    auth: required\n", ""));
      expect(raised).toContain("loom.org-context-gate-unmet");
    });
  }
});

describe("organizationContext — lowering (one frame underneath)", () => {
  it("lowers organizationContext.org to the derived principal member", async () => {
    const model = await parseValid(on("node"));
    const loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
    const reads: string[] = [];
    forEachModelExpr(loom, (v) => {
      if (isOrgContextRead(v.expr)) reads.push(v.site);
    });
    // The stamp AND the operation body — both through the principal ref.
    expect(reads).toContain("ContextStampAssignmentIR.value");
    expect(reads).toContain("OperationIR.statements");
    const sys = loom.systems[0]!;
    expect(systemReadsOrgContext(sys)).toBe(true);
    const books = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Books")!;
    expect(contextReadsOrgContext(books)).toBe(true);
  });

  it("a `tenantOwned` floor reads it: the prelude anchors on the operating org", async () => {
    const plain = fs.readFileSync(
      path.resolve(here, "../../fixtures/corpus/tenancy-hierarchy.ddd"),
      "utf8",
    );
    const model = await parseValid(plain.replace("__PLATFORM__", platformSource("node")));
    const loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
    expect(systemReadsOrgContext(loom.systems[0]!)).toBe(true);
  });

  it("a system without tenancy derives false (the gate is not emitted)", async () => {
    const plain = fs.readFileSync(
      path.resolve(here, "../../fixtures/corpus/auth-simple.ddd"),
      "utf8",
    );
    const model = await parseValid(plain.replace("__PLATFORM__", platformSource("node")));
    const loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
    expect(systemReadsOrgContext(loom.systems[0]!)).toBe(false);
  });
});
