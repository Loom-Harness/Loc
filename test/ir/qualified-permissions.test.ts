// `Sub.permissions.x` names another subdomain's permission (row 373) in a
// gate and in `mask unless`, and lowers exactly as `permissions.x` does
// inside that subdomain — the implied permissions included.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { fieldMask } from "../../src/ir/util/mask-of.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseValid } from "../_helpers/parse.js";

const model = (perm: string, home: "Ops" | "Sales") => `
system S {
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Ops {
    permissions { admin implies [seePII, cancel]  seePII  cancel }
    ${home === "Ops" ? body(perm) : ""}
  }
  subdomain Sales {
    ${home === "Sales" ? body(perm) : ""}
  }
  storage pg { type: postgres }
  resource st { for: Customers, kind: state, use: pg }
  deployable d { platform: node, contexts: [Customers], dataSources: [st], port: 4000, auth: required, serves: none }
}`;

const body = (perm: string) => `
    context Customers has handlers {
      aggregate Customer has crud {
        name: string
        email: string mask unless currentUser.permissions.contains(${perm}.seePII)
        operation close() requires currentUser.permissions.contains(${perm}.cancel) { name := "closed" }
      }
    }`;

async function lowered(perm: string, home: "Ops" | "Sales") {
  const m = enrichLoomModel(lowerModel(await parseValid(model(perm, home))));
  const agg = m.systems[0]!.subdomains.flatMap((s) => s.contexts)[0]!.aggregates[0]!;
  const errors = validateLoomModel(m).filter((d) => d.severity === "error");
  // Source positions and the echoed gate text differ; nothing else may.
  const json = (v: unknown) =>
    JSON.stringify(v, (k, x) => (k === "origin" || k === "source" ? undefined : x));
  return {
    errors: errors.map((d) => `${d.code}: ${d.message}`),
    mask: json(fieldMask(agg.fields.find((f) => f.name === "email")!)),
    gate: json(agg.operations.find((o) => o.name === "close")?.statements),
  };
}

describe("Sub.permissions.x", () => {
  it("lowers like the subdomain's own permissions.x, in a mask and a gate", async () => {
    const own = await lowered("permissions", "Ops");
    const foreign = await lowered("Ops.permissions", "Sales");
    expect(foreign.errors).toEqual([]);
    expect(foreign.mask).toBe(own.mask);
    expect(foreign.gate).toBe(own.gate);
    // `admin implies seePII, cancel`: holding admin satisfies both.
    expect(foreign.mask).toContain('"ops.admin"');
    expect(foreign.gate).toContain('"ops.cancel"');
    expect(foreign.gate).toContain('"ops.admin"');
  });
});
