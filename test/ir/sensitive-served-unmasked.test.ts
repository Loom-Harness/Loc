// Ruling 241: `loom.sensitive-served-unmasked` — a `sensitive(…)` field a read
// serves must declare `mask unless`, `internal` or `secret`.  The tag alone
// redacts only the synthesized `inspect`, so a served tagged field with none of
// the three would reach every reader in cleartext; the model is refused
// (D-SENSITIVE-INSPECT-ONLY: the tag is inspect-only redaction, not a read mask).
// Each of the three protections is pinned as the thing that satisfies the rule.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.sensitive-served-unmasked";

const sys = (fields: string) => `
system Payroll {
  roles { hr }
  user { role: string }
  subdomain HR {
    context People {
      aggregate Person has crud {
${fields}
      }
    }
  }
}`;

async function diags(fields: string) {
  const { model, errors } = await parseString(sys(fields));
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const hits = (ds: Awaited<ReturnType<typeof diags>>) => ds.filter((d) => d.code === CODE);

describe("loom.sensitive-served-unmasked", () => {
  it("refuses a sensitive field a read serves unprotected", async () => {
    const ds = await diags(`        name: string
        ssn: string sensitive(pii)`);
    const found = hits(ds);
    expect(found.length, JSON.stringify(ds, null, 1)).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.source).toBe("Payroll/People/Person.ssn");
  });

  it("names the three ways to satisfy it", async () => {
    const [d] = hits(await diags(`        ssn: string sensitive(pii)`));
    expect(d!.message).toMatch(/mask unless/);
    expect(d!.message).toMatch(/internal/);
    expect(d!.message).toMatch(/secret/);
  });

  it("says nothing about an untagged field", async () => {
    expect(hits(await diags(`        name: string`))).toEqual([]);
  });

  it("is satisfied by `mask unless`, which redacts the field on a read", async () => {
    const ds = await diags(
      `        salary: money sensitive(pii) mask unless currentUser.role == hr`,
    );
    expect(hits(ds), JSON.stringify(ds, null, 1)).toEqual([]);
  });

  it("is satisfied by `secret` — write-only, never disclosed in any read", async () => {
    const ds = await diags(`        apiKey: string secret sensitive(credential)`);
    expect(hits(ds), JSON.stringify(ds, null, 1)).toEqual([]);
  });

  it("is satisfied by `internal` — never exposed via the API", async () => {
    const ds = await diags(`        riskScore: int internal sensitive(pii)`);
    expect(hits(ds), JSON.stringify(ds, null, 1)).toEqual([]);
  });

  it("reports each exposed sensitive field once, in declaration order", async () => {
    const ds = await diags(`        ssn: string sensitive(pii)
        email: string sensitive(pii, contact)
        salary: money sensitive(pii) mask unless currentUser.role == hr`);
    expect(hits(ds).map((d) => d.source)).toEqual([
      "Payroll/People/Person.ssn",
      "Payroll/People/Person.email",
    ]);
  });

  it("names every declared tag, so a multi-tag field is not reported as one", async () => {
    const [d] = hits(await diags(`        email: string sensitive(pii, contact)`));
    expect(d!.message).toMatch(/sensitive\(contact, pii\)|sensitive\(pii, contact\)/);
  });
});

describe("a command result carrying a sensitive field", () => {
  const src = (returns: string) => `
system S {
  subdomain D {
    sensitivity { pii }
    context C has handlers {
      aggregate P has crud { name: string  ssn: string sensitive(pii) mask unless currentUser.role == admin }
      command Look { p: P id }
      commandHandler look(cmd: Look): ${returns}
    }
  }
  user { id: string  role: string }
  roles { admin }
  api A has routes(of: D)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000, auth: required }
}`;
  const codes = async (returns: string) => {
    const { model } = await parseString(src(returns), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
  };

  it("is refused, through the aggregate or its response record", async () => {
    for (const returns of [
      "P { let x = P.getById(cmd.p)  return x }",
      "PResponse { let x = P.getById(cmd.p)  return x }",
    ]) {
      expect(await codes(returns), returns).toContain("loom.command-sensitive-result");
    }
  });

  it("an id result is allowed", async () => {
    expect(await codes("P id { let x = P.getById(cmd.p)  return x.id }")).not.toContain(
      "loom.command-sensitive-result",
    );
  });
});
