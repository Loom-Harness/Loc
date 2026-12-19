// The policy forms of the narrowing step: a level rule narrowed by `where`,
// the registry rung and the `write X requires` gate.  Pins their
// lowering into the context's policy IR — the structural shape the row-scope
// plan reads, which no booted tier can name — and the printer's round trip.
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { isPolicyDecl } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseRaw } from "../_helpers/parse.js";

/** \`founded\` adds the rule that says who may found a tenant, and the access
 *  record the registry rung needs — a model that validates needs them; one
 *  that only lowers does not. */
const FOUNDED = `
      policy { write Org requires currentUser.role == admin }
      aggregate AccessRecord is tenantOwned, accessRecord { }
      policy { read AccessRecord requires currentUser.role == admin }`;
const system = (policy: string, founded = false) => `
system S {
  roles { admin boss }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org is tenantRegistry has crud { name: string }
      aggregate Doc is tenantOwned, auditable has crud { title: string  open: bool }
      policy { ${policy} }${founded ? FOUNDED : ""}
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000 auth: required tenant: user.tenantId serves: none }
}`;

const RULES = [
  "allow local on Doc as d when currentUser.role == boss where d.open",
  "allow write own on Doc as d where d.open",
  "allow on Org when currentUser.role == boss",
  "allow write on Org when currentUser.role == boss",
  "write Doc requires currentUser.role == admin",
];

async function ctxOf(policy: string) {
  const m = await buildLoomModel(system(policy));
  return m.systems[0]!.subdomains[0]!.contexts[0]!;
}

describe("narrowing policy forms", () => {
  it("lowers a level rule's `where` beside its level and `when`", async () => {
    const c = await ctxOf(RULES[0]!);
    expect(c.policyReadLevels).toHaveLength(1);
    const l = c.policyReadLevels[0]!;
    expect(l.level).toBe("local");
    expect(l.when).toBeDefined();
    // The binding is the filtered row: the predicate reads `this.open`.
    expect(l.where).toMatchObject({ kind: "member", receiver: { kind: "this" }, member: "open" });
    expect(c.policyRowRules).toHaveLength(0);
    const w = (await ctxOf(RULES[1]!)).policyWriteLevels[0]!;
    expect(w.level).toBe("own");
    expect(w.where).toBeDefined();
  });

  it("lowers the registry rung as a level rule, read or write", async () => {
    const read = await ctxOf(RULES[2]!);
    expect(read.policyReadLevels).toMatchObject([{ aggregate: "Org", level: "crossTenant" }]);
    expect(read.policyRowRules).toHaveLength(0);
    const write = await ctxOf(RULES[3]!);
    expect(write.policyWriteLevels).toMatchObject([{ aggregate: "Org", level: "crossTenant" }]);
    expect(write.policyReadLevels).toHaveLength(0);
  });

  it("lowers `write X requires` as a write gate", async () => {
    const c = await ctxOf(RULES[4]!);
    expect(c.policyWriteGates).toHaveLength(1);
    expect(c.policyWriteGates[0]).toMatchObject({
      aggregate: "Doc",
      source: 'write Doc requires currentUser.role == "admin"',
    });
    expect(c.policyReadGates).toHaveLength(0);
  });

  it("admits every form", async () => {
    for (const rule of RULES) {
      const r = await validate(system(rule, true));
      const codes = r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
      expect(codes, rule).toEqual([]);
    }
  });

  it("prints every form back to source that parses to the same rule", async () => {
    for (const rule of RULES) {
      const policy = AstUtils.streamAst(parseRaw(system(rule))).find(isPolicyDecl)!;
      expect(printStructural(policy)).toBe(`policy {\n  ${rule}\n}`);
    }
  });
});

describe("a delete is a write", () => {
  const guarded = (policy: string) => `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  auth { enforcement: denyByDefault  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org { name: string }
      aggregate Doc is tenantOwned {
        title: string
        create(title: string) { requires currentUser.role == admin  title := title }
        destroy { }
      }
      policy { read Doc requires true  read Org requires true  ${policy} }
    }
  }
  api Api has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`;
  const ungated = async (policy: string) =>
    (await validate(guarded(policy))).diagnostics
      .filter((d) => d.code === "loom.default-deny-ungated")
      .map((d) => d.message.match(/'([\w.]+)'/)?.[1]);

  it("leaves a destroy ungated under denyByDefault when only the read gate names it", async () => {
    expect(await ungated("")).toEqual(["Doc.destroy"]);
  });

  it("gates the destroy by `write X requires`", async () => {
    expect(await ungated('write Doc requires currentUser.role == "admin"')).toEqual([]);
  });
});
