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

describe("loom.sensitive-served-unmasked below the top of the aggregate", () => {
  const nested = async (person: string, decls = "") => {
    const src = sys(person).replace("      aggregate Person", `${decls}\n      aggregate Person`);
    const { model, errors } = await parseString(src);
    if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
    return hits(validateLoomModel(enrichLoomModel(lowerModel(model))));
  };
  const VO = `
      valueObject Home { zip: string  street: string sensitive(pii) }
      valueObject Contact { city: string  phone: string sensitive(pii)  home: Home }`;

  it("refuses each tagged member a served value object holds, by its path", async () => {
    const found = await nested(`        contact: Contact\n        others: Contact[]`, VO);
    expect(found.map((d) => d.source)).toEqual([
      "Payroll/People/Person.contact.phone",
      "Payroll/People/Person.contact.home.street",
      "Payroll/People/Person.others.phone",
      "Payroll/People/Person.others.home.street",
    ]);
    expect(found[1]!.message).toContain("value object 'Home'");
    expect(found[1]!.message).toContain("to 'contact'");
  });

  it.each([
    "mask unless currentUser.role == hr",
    "internal",
    "secret",
  ])("is satisfied by `%s` on the field that holds the value object", async (how) => {
    const [mod, mask] = how.startsWith("mask") ? ["", how] : [how, ""];
    expect(await nested(`        contact: Contact ${mod} ${mask}`, VO)).toEqual([]);
  });

  it.each([
    "internal",
    "secret",
  ])("is satisfied by `%s` on the value object's own field", async (mod) => {
    const decl = `\n      valueObject Contact { phone: string ${mod} sensitive(pii) }`;
    expect(await nested(`        contact: Contact`, decl)).toEqual([]);
  });

  it("refuses a part's field, and takes any of the three on the part's field", async () => {
    const part = (mod: string, mask: string) =>
      `        entity Note { body: string ${mod} sensitive(pii) ${mask} }\n        contains notes: Note[]`;
    const [d] = await nested(part("", ""));
    expect(d!.source).toBe("Payroll/People/Person.notes.body");
    expect(await nested(part("internal", ""))).toEqual([]);
    expect(await nested(part("", "mask unless currentUser.role == hr"))).toEqual([]);
  });
});

describe("the shapes a field may have, and a tagged value behind each", () => {
  /** The errors of a model whose aggregate and event each hold `type`. */
  const errorsOf = async (type: string) => {
    const src = sys(`        x: ${type}`)
      .replace(
        "      aggregate Person",
        `      valueObject Home { zip: string  street: string sensitive(pii) }
      payload Card { street: string sensitive(pii) }
      payload Shop { zip: string }
      payload Place = Card or Shop
      event Moved { person: Person id  x: ${type} }
      aggregate Person`,
      )
      .replace(
        "    context People",
        `    context Maps { published valueObject Door { nr: int  code: string sensitive(pii) } }
    context People`,
      );
    const { model, errors } = await parseString(src);
    if (errors.length > 0) return errors;
    return hits(validateLoomModel(enrichLoomModel(lowerModel(model)))).map((d) => d.source ?? "");
  };

  it.each([
    ["Home", "x.street"],
    ["Home[]", "x.street"],
    ["Home?", "x.street"],
    ["Home provenanced", "x.street"],
    ["Maps.Door", "x.code"],
    ["Maps.Door[]", "x.code"],
  ])("a value object, as `%s`, is looked into", async (type, path) => {
    expect(await errorsOf(type)).toEqual([`Payroll/People/Person.${path}`]);
  });

  // No field holds one of these, so no tagged value hides behind one.  A shape
  // that becomes legal here needs an arm in `heldValueObject`.
  it.each([
    ["Card", /'Card' is a payload, a transport record/],
    ["Card[]", /'Card' is a payload, a transport record/],
    ["Place", /'Place' is a named union/],
    ["Place[]", /'Place' is a named union/],
    ["Home or Money", /An inline 'or' union is a transport shape/],
    ["Home paged", /A generic carrier \('paged'\) is a transport shape/],
  ])("`%s` is no type of an aggregate's or an event's field", async (type, why) => {
    const errors = await errorsOf(type);
    expect(
      errors.filter((e) => why.test(e)),
      errors.join("\n"),
    ).toHaveLength(2);
    expect(errors.some((e) => e.startsWith("Payroll/"))).toBe(false);
  });
});

describe("loom.sensitive-served-unmasked on a projection row and a workflow's state", () => {
  const rows = async (projection: string, workflow: string) => {
    const src = sys("        name: string").replace(
      "      aggregate Person",
      `      valueObject Home { zip: string  street: string sensitive(pii) }
      event Moved { person: Person id, to: Home }
      projection Homes keyed by person { person: Person id  ${projection} on(e: Moved) by e.person { home := e.to } }
      workflow Move { person: Person id  ${workflow} create(e: Moved) by e.person { home := e.to } }
      aggregate Person`,
    );
    const { model, errors } = await parseString(src);
    if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
    return hits(validateLoomModel(enrichLoomModel(lowerModel(model))));
  };

  it("refuses a tagged field and one that holds a tagged value", async () => {
    const found = await rows(
      "home: Home?  code: string? sensitive(pii)",
      "home: Home?  code: string? sensitive(pii)",
    );
    expect(found.map((d) => d.source)).toEqual([
      "Payroll/People/Homes.home.street",
      "Payroll/People/Homes.code",
      "Payroll/People/Move.home.street",
      "Payroll/People/Move.code",
    ]);
    // A workflow's reads apply no mask, so its message offers none on the field.
    expect(found[2]!.message).toContain("Mark 'home' `internal` or `secret`");
  });

  it.each(["internal", "secret"])("is satisfied by `%s` on both", async (mod) => {
    expect(await rows(`home: Home? ${mod} `, `home: Home? ${mod} `)).toEqual([]);
  });

  it("is satisfied by a mask on a projection's field", async () => {
    const found = await rows(
      "home: Home? mask unless currentUser.role == hr ",
      "home: Home? internal ",
    );
    expect(found).toEqual([]);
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
