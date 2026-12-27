// A deployable that takes no request names no tenant: its listeners run in the
// tenant of the event they react to (docs/tenancy.md, `loom.tenancy-tenant-missing`).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { orglessTenantRefs } from "../../src/ir/plan/event-org.js";
import { tenantContextPlan } from "../../src/ir/util/current-tenant.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { theSystem } from "../_helpers/system-view.js";

const model = (portalTenant: string, listener: string, ref = "", platform = "node"): string => `
system S {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context Dir has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.isSystem }
      ${ref}
    }
    context W has handlers, multitenancy {
      aggregate Note has crud { text: string }
      published event Noted { log: Logs.Log id  at: datetime }
    }
    context Logs has handlers, multitenancy {
      aggregate Log { note: string }
      workflow Keep { log: Log id  at: datetime?  create(e: W.Noted) by e.log { at := e.at } }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource a { for: Dir, kind: state, use: pg }
  resource b { for: W, kind: state, use: pg }
  resource c { for: Logs, kind: state, use: pg }
  deployable portal { platform: node contexts: [Dir, W] dataSources: [a, b] serves: A port: 3000 auth: required tenant: ${portalTenant} }
  deployable keeper { platform: ${platform} contexts: [Logs] dataSources: [c] ${listener} port: 3001 auth: required }
}
`;

const missing = async (src: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.code === "loom.tenancy-tenant-missing")
    .map((d) => d.source ?? "");

describe("a deployable that takes no request", () => {
  it("needs no `tenant:`, whatever the other deployables read theirs from", async () => {
    expect(await missing(model("user.tenantId", "serves: none"))).toEqual([]);
    expect(await missing(model('header "x-tenant"', "serves: none"))).toEqual([]);
  });

  it("has a gate and no home tenant when no deployable names a claim", async () => {
    const sys = theSystem(await buildLoomModel(model('header "x-tenant"', "serves: none")));
    expect(tenantContextPlan(sys, ["Logs"], undefined)).toEqual({ gate: true });
  });

  it("needs one as soon as it serves an api", async () => {
    expect(await missing(model("user.tenantId", "serves: A"))).toEqual(["S/keeper"]);
  });

  it("still needs a claim on a frozen backend, which holds the tenant in it", async () => {
    const on = (tenant: string) => missing(model(tenant, "serves: none", "", "python"));
    expect(await on("user.tenantId")).toEqual([]);
    expect(await on('header "x-tenant"')).toEqual(["S/keeper"]);
  });
});

describe("shared data naming tenant data", () => {
  it("is found on an event as on an aggregate", async () => {
    const ref = "aggregate Plan { note: W.Note id }  event Sold { plan: Plan id  note: W.Note id }";
    const sys = theSystem(await buildLoomModel(model("user.tenantId", "serves: none", ref)));
    const dir = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Dir")!;
    expect(orglessTenantRefs(sys, dir).map((r) => JSON.stringify(r))).toHaveLength(2);
  });
});

describe("census: a deployable's tenant source", () => {
  // `sweep-facts.ts` is the attack sweep's own reading of the model, so it may
  // not ask the plan it checks.
  const OWNERS = ["src/conformance/sweep-facts.ts", "src/ir/plan/tenant-source.ts"];
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
    });

  it("the claim a silent deployable falls back to is decided in one place", () => {
    const readers = files("src").filter((f) =>
      /kind: "claim",\s*claim: [\w.]*claimField/.test(readFileSync(f, "utf8")),
    );
    expect(readers.sort()).toEqual(OWNERS);
  });
});
