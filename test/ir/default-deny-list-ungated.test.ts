// Gate for D-DEFAULT-DENY-LIST-WARN (docs/decisions).
// Eval item 22, ruling D5 — under `auth { enforcement: denyByDefault }` the
// aggregate LIST read (`GET /api/<plural>`, backed by the enrichment-injected
// `find all`) served every row to any authenticated caller with no diagnostic:
// an admin-gated create + operation and no explicit `find all` validated with
// only the by-id warning.  `loom.default-deny-list-ungated` (an error, the
// by-id read's tier) names the route and the policy line that gates it, and
// enrichment stamps the deny gate on the ungated list read, so output emitted
// from a model that skips validation still refuses it (403).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { loweredFind } from "../../src/ir/types/lowered.js";
import { type LoomDiagnostic, validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

const CODE = "loom.default-deny-list-ungated";

async function diagnose(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(withPlurals(source), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

function vault(opts: { enforcement?: string; repo?: string }): string {
  const enforcement = opts.enforcement ? `enforcement: ${opts.enforcement}  ` : "";
  return `
system S {
  roles { admin }
  user { id: guid  role: string }
  auth { ${enforcement}oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain D { context Vault has handlers {
    aggregate Secret {
      body: string
      create() requires currentUser.role == admin { }
      operation reveal() requires currentUser.role == admin { body := body }
    }
    ${opts.repo ?? ""}
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Vault, kind: state, use: pg }
  deployable api { platform: node contexts: [Vault] dataSources: [st] serves: Api port: 3000 auth: required }
}`;
}

describe("loom.default-deny-list-ungated — the ungated list read is an error", () => {
  it("fires under denyByDefault when the list read is the injected `find all`", async () => {
    const diags = await diagnose(vault({ enforcement: "denyByDefault" }));
    const list = diags.filter((d) => d.code === CODE);
    expect(list).toHaveLength(1);
    expect(list[0]!.severity).toBe("error");
    expect(list[0]!.source).toBe("Vault/Secret/all");
    // Names the route and the exact line that gates it — spelled `paged`,
    // the shape the injected read already answers, so following the advice
    // does not swap the `Paged<T>` envelope for a bare array.
    expect(list[0]!.message).toContain("GET /api/secrets");
    expect(list[0]!.message).toContain("policy { read Secret requires <expr> }");
    expect(list[0]!.message).toContain("REFUSED AT RUNTIME (403)");
    expect(list[0]!.message).toContain("enforcement: opt");
    expect(list[0]!.message).not.toContain("later release");
  });

  it("stamps the synthesised DENY gate on the ungated list read (runtime 403)", async () => {
    const { model } = await parseString(withPlurals(vault({ enforcement: "denyByDefault" })), {
      validate: false,
    });
    const repo = enrichLoomModel(
      lowerModel(model),
    ).systems[0]!.subdomains[0]!.contexts[0]!.repositories.find(
      (r) => r.aggregateName === "Secret",
    );
    const all = repo?.finds.find((f) => f.name === "all");
    expect(all?.defaultDenied).toBe(true);
    expect(loweredFind(all)?.requires).toEqual({ kind: "literal", lit: "bool", value: "false" });
  });

  it("fires under the DEFAULT enforcement (an auth block with no `enforcement:`)", async () => {
    const diags = await diagnose(vault({}));
    expect(diags.filter((d) => d.code === CODE)).toHaveLength(1);
  });

  it("fires for an author-declared `find all` that carries no gate", async () => {
    const diags = await diagnose(
      vault({
        enforcement: "denyByDefault",
        repo: "",
      }),
    );
    const list = diags.filter((d) => d.code === CODE);
    expect(list).toHaveLength(1);
    expect(list[0]!.message).toContain("policy { read Secret requires <expr> }");
  });

  it("is silenced by the policy read gate, or `requires true`", async () => {
    for (const gate of ["currentUser.role == admin", "true"]) {
      const diags = await diagnose(
        vault({
          enforcement: "denyByDefault",
          repo: `
          policy { read Secret requires ${gate} }`,
        }),
      );
      expect(diags.filter((d) => d.code === CODE)).toEqual([]);
    }
  });

  it("is silent under `enforcement: opt`", async () => {
    const diags = await diagnose(vault({ enforcement: "opt" }));
    expect(diags.filter((d) => d.code === CODE)).toEqual([]);
  });
});
