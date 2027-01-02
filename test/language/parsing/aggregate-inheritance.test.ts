// Gate for D-EMBEDDED-TPH, D-ES-TPH, D-RENAME (docs/decisions).
// Aggregate-inheritance surface (aggregate-inheritance.md, phase I1).
// Covers the grammar (`abstract` prefix, `extends <Base>`,
// `inheritanceUsing: sharedTable|ownTable` header modifier), the IR
// threading (`isAbstract` / `extendsAggregate` / `inheritanceUsing`), and
// the I1 validator rules (extends-non-abstract, modifier placement,
// abstract has no behaviour / no repository, and the D-ES-TPH forced
// `ownTable`).  No emission semantics yet — that is I2/I3.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { declaredInheritanceOf } from "../../../src/language/binding-layout.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Aggregate, Model } from "../../../src/language/generated/ast.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { hostSource, responseRows } from "../../_helpers/ir.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { parseValid } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

async function parse(src: string) {
  const { parseHelper } = await import("../../_helpers/versioned.js");
  const services = createDddServices(NodeFileSystem);
  const helper = parseHelper(services.Ddd);
  const doc = await helper(src, { validation: true });
  const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
  return { model: doc.parseResult.value as Model, errors };
}

function aggs(model: Model): Aggregate[] {
  const ctx = model.members[0] as
    | import("../../../src/language/generated/ast.js").BoundedContext
    | undefined;
  return (ctx?.members.filter((m) => m.$type === "Aggregate") ?? []) as Aggregate[];
}

describe("aggregate inheritance — grammar (I1)", () => {
  it("parses an abstract base and a concrete subtype that extends it", async () => {
    const { model, errors } = await parse(`
      context Parties has handlers {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
      }
    
system Storage {
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`);
    expect(errors.map(diagText)).toEqual([]);
    const [party, customer] = aggs(model);
    expect(party.isAbstract).toBe(true);
    expect(declaredInheritanceOf(party)).toBe("sharedTable");
    expect(customer.isAbstract).toBe(false);
    expect(customer.superType?.ref?.name).toBe("Party");
  });

  it("parses an inheritanceUsing: { … } map entry per hierarchy member", async () => {
    const { model, errors } = await parse(`
      context Parties has handlers {
        abstract aggregate Party { name: string }
        aggregate Person extends Party { born: int }
      }
      system Storage {
        storage pg { type: postgres }
        resource partiesState { for: Parties, kind: state, use: pg,
          inheritanceUsing: { Party: ownTable, Person: ownTable } }
      }
    
language Domain { term Party { plural: Parties } term Person { plural: Persons } }
`);
    expect(errors.map(diagText)).toEqual([]);
    const [party, person] = aggs(model);
    expect(declaredInheritanceOf(party)).toBe("ownTable");
    expect(declaredInheritanceOf(person)).toBe("ownTable");
  });

  it("refuses an inheritanceUsing entry for an event-sourced aggregate", async () => {
    const { errors } = await parse(`
      context Parties has handlers {
        abstract aggregate Party { name: string }
        aggregate Ledger extends Party persistedAs: eventLog { n: int }
      }
      system Storage {
        storage pg { type: postgres }
        resource partiesState { for: Parties, kind: state, use: pg,
          inheritanceUsing: { Party: ownTable, Ledger: ownTable } }
      }
    
language Domain { term Party { plural: Parties } term Ledger { plural: Ledgers } }
`);
    expect(errors.map((e) => e.code)).toContain("loom.resource-layout-on-event-sourced");
  });

  it("omits inheritance fields on a plain aggregate", async () => {
    const { model, errors } = await parse(`context T { aggregate Cart { name: string } }
language Domain { term Cart { plural: Carts } }
`);
    expect(errors.map(diagText)).toEqual([]);
    const [cart] = aggs(model);
    expect(cart.isAbstract).toBe(false);
    expect(cart.superType).toBeUndefined();
    expect(declaredInheritanceOf(cart)).toBeUndefined();
  });

  it("rejects an unknown inheritanceUsing value", async () => {
    const { errors } = await parse(`
      context T { abstract aggregate Party { name: string } }
      system Storage {
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: tpt } }
      }
    
language Domain { term Party { plural: Parties } }
`);
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("aggregate inheritance — IR threading (I1)", () => {
  const SRC = `
system Sys {
  subdomain Sales {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
    }
  }
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`;

  it("threads isAbstract / extendsAggregate / inheritanceUsing onto AggregateIR", async () => {
    const loom = lowerModel(await parseValid(SRC));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "Parties")!;
    const party = ctx.aggregates.find((a) => a.name === "Party")!;
    const customer = ctx.aggregates.find((a) => a.name === "Customer")!;
    expect(party.isAbstract).toBe(true);
    expect(party.inheritanceUsing).toBe("sharedTable");
    expect(party.extendsAggregate).toBeUndefined();
    expect(customer.isAbstract).toBe(false);
    expect(customer.extendsAggregate).toBe("Party");
  });
});

describe("aggregate inheritance — validator (I1)", () => {
  const codes = (es: { code?: string | number }[]) =>
    es.map((e) => e.code).filter((c): c is string => typeof c === "string");

  it("rejects extending a non-abstract aggregate (loom.extends-non-abstract)", async () => {
    const { errors } = await parse(`
      context T {
        aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
      }
    
language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`);
    expect(codes(errors)).toContain("loom.extends-non-abstract");
  });

  it("rejects inheritanceUsing: on a plain aggregate (loom.inheritance-modifier-misplaced)", async () => {
    const { errors } = await parse(`
      context T { aggregate Cart { name: string } }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Cart: sharedTable } }
}

language Domain { term Cart { plural: Carts } }
`);
    expect(codes(errors)).toContain("loom.inheritance-modifier-misplaced");
  });

  it("rejects a create/operation on an abstract base (loom.abstract-aggregate-behavior)", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party {
          name: string
          operation rename(to: string) { name := to }
        }
      }
    
language Domain { term Party { plural: Parties } }
`);
    expect(codes(errors)).toContain("loom.abstract-aggregate-behavior");
  });

  // The sibling of the rule above, one step further: an abstract base declares
  // no `contains` either.  A containment needs an owner that can be READ and
  // WRITTEN, and the base has neither — it owns no repository (the next case)
  // and its concretes do not inherit its parts, so the part's child table would
  // have no reader and no writer.
  //
  // This was a `persistence: mikroorm`-ONLY reject (`loom.mikroorm-unsupported`)
  // until the shape was generated on every other target and the output read.
  // The reasoning held everywhere; only the failure mode differed, and each was
  // worse than a diagnostic: silently dropped on drizzle / efcore / python /
  // java (with the reference OpenAPI document still declaring the field REQUIRED on the
  // base), a real `addresses` table with a FK and NO reader or writer on dapper,
  // and on elixir a full Ecto schema + `has_many` + a `PartyController` whose
  // `serialize/1` runs `Enum.map(record.addresses || [], …)` over an unpreloaded
  // association whose table the migration never creates — a 500.
  it.each([
    ["with `contains`", "contains addresses: Address[]"],
    ["as a bare list", "addresses: Address[]"],
    ["as a bare optional part", "address: Address?"],
  ])("rejects a part held by an abstract base %s", async (_, held) => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party {
          name: string
          ${held}
          entity Address { street: string }
        }
        aggregate Customer extends Party { creditLimit: decimal }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Address { plural: Addresses } term Customer { plural: Customers } }
`);
    expect(codes(errors)).toEqual(["loom.abstract-aggregate-contains"]);
  });

  it("allows the SAME `contains` on the concrete subtype", async () => {
    // The way out the message names, and the shape every backend actually
    // supports (its child tables FK the shared TPH row / the concrete's own TPC
    // table) — covered by `dapper-tph-parts.ddd` and
    // `mikroorm-inheritance-parts.ddd`.  Pinned so the new rule cannot widen
    // into the supported case.
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party {
          creditLimit: decimal
          contains addresses: Address[]
          entity Address { street: string }
        }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } }
`);
    expect(codes(errors)).not.toContain("loom.abstract-aggregate-contains");
  });

  it("derives ownTable for an eventLog concrete of a sharedTable base — no entry, no error", async () => {
    // An event stream has no row to share with the base, so the concrete's
    // `ownTable` is derived rather than written (a binding entry naming an
    // event-sourced aggregate is `loom.resource-layout-on-event-sourced`).
    const { model, errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Ledger extends Party persistedAs: eventLog { n: int }
      }
      system Storage {
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
      }
    
language Domain { term Party { plural: Parties } term Ledger { plural: Ledgers } }
`);
    expect(codes(errors)).not.toContain("loom.es-tph-forced-own-table");
    expect(codes(errors)).not.toContain("loom.tph-own-override-unsupported");
    const [, ledger] = aggs(model);
    expect(declaredInheritanceOf(ledger)).toBe("ownTable");
  });

  it("forces ownTable for an EMBEDDED concrete of a sharedTable base (D-EMBEDDED-TPH)", async () => {
    // `shape: embedded` joined `document` / `eventLog` in wave C2.  It is the
    // crossing compile waivers F11 (node) and F13 (python) recorded: the shape's
    // jsonb containment columns are per-concrete and no backend puts them on the
    // TPH owner's table — node's embedded repository targeted `schema.things`
    // while the row lives in `schema.thingBases` (19 x TS2339 per case), and the
    // schema emitter created a relational `lines` child table instead of the
    // jsonb column the repository writes.
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party {
          creditLimit: decimal
          contains addresses: Address[]
          entity Address { street: string }
        }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, shape: { Customer: embedded }, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } }
`);
    expect(codes(errors)).toContain("loom.es-tph-forced-own-table");
    // The message must name the SHAPE, not the event-sourced arm it shares a
    // code with — the remedy is the same but the reason a reader needs is not.
    // `String(...)` because a Langium diagnostic's `message` is typed
    // `string | MarkupContent`; the two older sibling assertions in this file
    // predate the test-typecheck ratchet and are its remaining baseline here.
    expect(errors.some((e) => /shape: embedded/.test(String(e.message ?? "")))).toBe(true);
  });

  it("accepts the embedded concrete once it declares inheritanceUsing: ownTable", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party {
          creditLimit: decimal
          contains addresses: Address[]
          entity Address { street: string }
        }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, shape: { Customer: embedded }, inheritanceUsing: { Party: sharedTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } }
`);
    expect(codes(errors)).not.toContain("loom.es-tph-forced-own-table");
    // …and the sanctioned opt-out must not trip the voluntary-override gate,
    // exactly as it does not for the eventLog / document arms.
    expect(codes(errors)).not.toContain("loom.tph-own-override-unsupported");
  });

  it("leaves an embedded concrete of a TPC (ownTable) base alone — it has its own table", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party {
          creditLimit: decimal
          contains addresses: Address[]
          entity Address { street: string }
        }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, shape: { Customer: embedded }, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } }
`);
    expect(codes(errors)).not.toContain("loom.es-tph-forced-own-table");
  });

  it("refuses an inheritanceUsing entry for the eventLog concrete itself", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Ledger extends Party persistedAs: eventLog { n: int }
      }
      system Storage {
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable, Ledger: ownTable } }
      }
    
language Domain { term Party { plural: Parties } term Ledger { plural: Ledgers } }
`);
    expect(codes(errors)).toContain("loom.resource-layout-on-event-sourced");
  });

  it("rejects a voluntary ownTable override under a sharedTable base (loom.tph-own-override-unsupported)", async () => {
    // Mixed strategy (Pattern 3): LegacyVendor opts out of the shared table.
    // Rejected at the declaration regardless of any polymorphic reference,
    // naming the offending concrete.
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
        aggregate LegacyVendor extends Party { obscure: string }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable, LegacyVendor: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term LegacyVendor { plural: LegacyVendors } }
`);
    expect(codes(errors)).toContain("loom.tph-own-override-unsupported");
    expect(errors.some((e) => /LegacyVendor/.test(diagText(e)))).toBe(true);
  });

  it("rejects a sharedTable entry below an ownTable root, at any depth", async () => {
    const at = (layouts: string) =>
      parse(`
      context T {
        abstract aggregate Party { name: string }
        abstract aggregate Company extends Party { size: int }
        aggregate Firm extends Company { vat: string }
      }
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { ${layouts} } }
}
language Domain { term Party { plural: Parties } term Company { plural: Companies } term Firm { plural: Firms } }
`);
    const code = "loom.inheritance-shared-below-own";
    const count = async (layouts: string) =>
      codes((await at(layouts)).errors).filter((c) => c === code).length;
    expect(await count("Party: ownTable, Company: sharedTable, Firm: sharedTable")).toBe(2);
    expect(await count("Party: ownTable, Firm: sharedTable")).toBe(1);
    expect(await count("Party: ownTable, Company: ownTable")).toBe(0);
    expect(await count("Party: sharedTable, Firm: sharedTable")).toBe(0);
  });

  it("allows a 'contains' part on a TPH (sharedTable) concrete (Pattern 4)", async () => {
    // A TPH concrete's contained part gets its own table FK'd to the SHARED
    // base table — the concrete's id IS the shared-table row id, so the
    // repository's parentId-keyed load/save works unchanged.
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party {
          creditLimit: decimal
          contains addresses: Address[]
          entity Address { street: string }
        }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } }
`);
    expect(codes(errors)).not.toContain("loom.tph-contains-unsupported");
  });

  it("allows a 'contains' part on an ownTable (TPC) concrete (it has its own table)", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party {
          creditLimit: decimal
          contains addresses: Address[]
          entity Address { street: string }
        }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } }
`);
    expect(codes(errors)).not.toContain("loom.tph-contains-unsupported");
  });
});

describe("aggregate inheritance — field inheritance into wireShape (I2 foundation)", () => {
  const SRC = `
system Sys {
  subdomain Sales {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string email: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
    }
  }
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`;

  it("merges base fields ahead of own fields in the concrete's wireShape", async () => {
    const enriched = enrichLoomModel(lowerModel(await parseValid(hostSource(SRC))));
    const ctx = enriched.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "Parties")!;
    const customer = ctx.aggregates.find((a) => a.name === "Customer")!;
    const names = responseRows(enriched, customer).map((f) => f.name);
    // id first, then inherited base fields, then own.
    expect(names).toEqual(["id", "name", "email", "creditLimit", "rowVersion"]);
  });

  it("does not duplicate a base field the concrete redeclares (own shadows)", async () => {
    const SRC2 = `
system Sys {
  subdomain Sales {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent { name: string tier: int }
    }
  }
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`;
    const enriched = enrichLoomModel(lowerModel(await parseValid(hostSource(SRC2))));
    const ctx = enriched.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "Parties")!;
    const customer = ctx.aggregates.find((a) => a.name === "Customer")!;
    const names = responseRows(enriched, customer).map((f) => f.name);
    expect(names.filter((n) => n === "name")).toHaveLength(1);
    expect(names).toEqual(["id", "name", "tier", "rowVersion"]);
  });

  it("emits no inheritance diagnostic for an ownTable (TPC) hierarchy (IR-validate)", async () => {
    // SRC declares inheritanceUsing: ownTable on both base and concrete —
    // TPC emission is wired (each concrete is a standalone table; the base
    // is dropped from the generation view), so validation stays quiet.
    const diags = validateLoomModel(enrichLoomModel(lowerModel(await parseValid(SRC))));
    const inheritance = diags.filter((d) => /TPH|TPC|inheritance/i.test(d.message));
    expect(inheritance).toEqual([]);
  });
});

describe("aggregate inheritance — storage gate + ownTable emission (I2/I3)", () => {
  const codes = (es: { code?: string | number }[]) =>
    es.map((e) => e.code).filter((c): c is string => typeof c === "string");

  const OWN_TABLE = `
system Sys {
  subdomain Parties {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string email: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
    }
  }
  storage primary { type: postgres }
  resource partiesState { for: Parties, kind: state, use: primary, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
  api PartiesApi has routes(of: Parties)
  deployable api {
    platform: node
    contexts: [Parties]
    resources: [partiesState]
    port: 3000
    serves: PartiesApi
  }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`;

  it("gates a sharedTable (TPH) hierarchy as a not-implemented error (IR-validate)", async () => {
    const SHARED = `
system Sys {
  subdomain Sales {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
    }
  }
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: sharedTable, Customer: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`;
    const diags = validateLoomModel(enrichLoomModel(lowerModel(await parseValid(SHARED))));
    const errors = diags.filter((d) => d.severity === "error" && /TPH/.test(d.message));
    // both the abstract base and the concrete subtype resolve to sharedTable.
    expect(errors.map((e) => e.source).sort()).toEqual(["Parties/Customer", "Parties/Party"]);
  });

  it("gates an inheritance hierarchy with no inheritanceUsing: (sharedTable default) as an error", async () => {
    const DEFAULTED = `
system Sys {
  subdomain Sales {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
    }
  }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } }
`;
    const diags = validateLoomModel(enrichLoomModel(lowerModel(await parseValid(DEFAULTED))));
    const errors = diags.filter((d) => d.severity === "error" && /sharedTable/.test(d.message));
    expect(errors.length).toBeGreaterThan(0);
  });

  it("drops the abstract base's TABLE from the generation view (concretes are standalone)", async () => {
    const files = await generateSystemFiles(OWN_TABLE);
    const all = [...files.values()].join("\n");
    // The concrete subtype emits its standalone table (carrying the merged
    // base fields); the abstract base emits no table of its own. (The
    // `pgSchema("parties")` namespace is the context schema, not a base table.)
    expect(all).toMatch(/\.table\("customers"/);
    expect(all).not.toMatch(/\.table\("parties"/);
    // Inherited base fields ride along on the concrete's table.
    expect(all).toMatch(/text\("email"\)/);
    expect(all).toMatch(/numeric\("credit_limit"\)/);
    // The abstract base contributes no TABLE, but it is the polymorphic read
    // home: a read-only routes file and mount for `GET /api/parties`.
    const paths = [...files.keys()];
    expect(paths.some((p) => /customer/i.test(p))).toBe(true);
    expect(paths.some((p) => /party\.routes/i.test(p))).toBe(true);
    const idx = files.get("api/host/app.ts") ?? "";
    expect(idx).toContain('app.route("/api/parties", partyRoutes())');
    // …but on Hono it DOES emit the polymorphic read home: the `Party` union
    // + a read-only `PartyRepository` that delegates to the concrete repos
    // (the `find all Party` reader — covered in detail below).
    expect(paths).toContain("api/parties/party.ts");
    expect(paths).toContain("api/parties/party.repository.ts");
  });

  it("emits a TPC base reader: a page of Party loads its rows through each concrete repo", async () => {
    const files = await generateSystemFiles(OWN_TABLE);
    const union = files.get("api/parties/party.ts") ?? "";
    expect(union).toMatch(/export type Party = ReadOnlyCustomer/);
    // Not a `kind`-discriminated shared table — resolved per-table.
    expect(union).toMatch(/each concrete is its own table/);
    const reader = files.get("api/parties/party.repository.ts") ?? "";
    expect(reader).toMatch(/export class PartyRepository/);
    // Constructs the concrete repos and delegates.
    expect(reader).toMatch(/new CustomerRepository\(work\)/);
    expect(reader).toMatch(/async findPage\(page: number, pageSize: number\)/);
    expect(reader).toMatch(/this\.customerRepo\.findManyByIds\(/);
    // findById tries each concrete in turn.
    expect(reader).toMatch(/async findById\(id: Ids\.PartyId\): Promise<Party \| null>/);
    expect(reader).toMatch(/this\.customerRepo\.findById\(/);
    // Read-only: no save/delete.
    expect(reader).not.toMatch(/async save\(/);
  });

  it("rejects a polymorphic 'Base id' reference to an abstract base (loom.polymorphic-id-ref-unsupported)", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
        aggregate Order { buyer: Party id }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Order { plural: Orders } }
`);
    expect(codes(errors)).toContain("loom.polymorphic-id-ref-unsupported");
  });

  // The abstract-base handling lives in the shared system orchestrator
  // (collectContextsFor), upstream of every platform's emitProject — so
  // ownTable/TPC (including the polymorphic `find all <Base>` read home) is
  // complete cross-backend, not just for Hono. A concrete `extends` subtype is
  // a normal aggregate carrying the merged base fields; the abstract base owns
  // no table/repo/routes but anchors the per-backend polymorphic reader.
  const TPC_TWO_CONCRETE = (platform: string, port: number) => `
system Sys {
  subdomain Parties {
    context Parties has handlers {
      abstract aggregate Party { name: string email: string }
      aggregate Customer extends Party { creditLimit: decimal }
      aggregate Supplier extends Party { rating: int }
    }
  }
  storage primary { type: postgres }
  resource partiesState { for: Parties, kind: state, use: primary, inheritanceUsing: { Party: ownTable, Customer: ownTable, Supplier: ownTable } }
  api PartiesApi has routes(of: Parties)
  deployable api { platform: ${platformSource(platform)} contexts: [Parties] resources: [partiesState] port: ${port} serves: PartiesApi }
}
language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Supplier { plural: Suppliers } }
`;

  it("emits a .NET polymorphic reader: abstract Party base + delegating PartyRepository", async () => {
    const files = await generateSystemFiles(TPC_TWO_CONCRETE("dotnet", 5000));
    const get = (suffix: string) => dotnetFile(files, suffix) ?? "";
    // Concrete subtypes emit as standalone entities/tables.
    expect(dotnetHas(files, "Domain/Customers/Customer.cs")).toBe(true);
    expect(dotnetHas(files, "Domain/Suppliers/Supplier.cs")).toBe(true);
    // The abstract base emits an abstract C# class carrying the shared fields,
    // and the concretes inherit it instead of re-declaring them.
    const party = get("Domain/Parties/Party.cs");
    expect(party).toMatch(/public abstract class Party/);
    expect(party).toMatch(/public string Name \{ get; internal set; \}/);
    const customer = get("Domain/Customers/Customer.cs");
    expect(customer).toMatch(/public sealed class Customer : Party/);
    // The inherited base field is NOT re-declared as a mutable entity property
    // on the concrete (would shadow → CS0108).  (The nested `State` hydration
    // carrier still lists it as `{ get; init; }`, which is expected.)
    expect(customer).not.toMatch(/public string Name \{ get; (private|internal) set;/);
    // The own field IS declared on the concrete.
    expect(customer).toMatch(/public decimal CreditLimit \{ get; private set;/);
    // The base keeps no Id of its own (identity stays per-concrete).
    expect(dotnetHas(files, "Domain/Ids/PartyId.cs")).toBe(false);
    // Read-only polymorphic reader: interface + delegating impl.
    expect(get("Domain/Parties/IPartyRepository.cs")).toMatch(
      /Task<IReadOnlyList<Party>> FindAllAsync/,
    );
    const reader = get("Infrastructure/Repositories/PartyRepository.cs");
    expect(reader).toMatch(/public sealed class PartyRepository : IPartyRepository/);
    expect(reader).toMatch(/ICustomerRepository/);
    expect(reader).toMatch(/ISupplierRepository/);
    expect(reader).toMatch(
      /result\.AddRange\(\(await _customers\.AllAsync\(cancellationToken\)\)\.Select\(/,
    );
    expect(reader).not.toMatch(/SaveAsync/);
    // EF excludes the base from the model so each concrete maps standalone.
    expect(get("Infrastructure/Persistence/AppDbContext.cs")).toMatch(
      /modelBuilder\.Ignore<Party>\(\);/,
    );
    // No Party table/DbSet leaks.
    expect(get("Infrastructure/Persistence/AppDbContext.cs")).not.toMatch(/DbSet<Party>/);
  });

  it("emits Ecto schemas for the TPC concretes on the vanilla foundation", async () => {
    const files = await generateSystemFiles(TPC_TWO_CONCRETE("elixir", 4000));
    const paths = [...files.keys()];
    // Concrete subtypes emit Ecto schemas, each carrying the merged base fields.
    expect(paths.some((p) => p.endsWith("parties/customer.ex"))).toBe(true);
    expect(paths.some((p) => p.endsWith("parties/supplier.ex"))).toBe(true);
    // The context façade delegates the per-aggregate reads to each Repository.
    // Inheritance concretes keep the bare `list` (M-T2.6 pages only plain
    // single-table relational aggregates — the polymorphic `find all <Base>`
    // reader concatenates each subtype's list, which a per-subtype page can't
    // compose), so the façade delegate carries no page/sort controls.
    const domain = dotnetFile(files, "/parties.ex") ?? "";
    expect(domain).toMatch(/defdelegate list_customers\(\), to: Api\.Parties\.CustomerRepository/);
    expect(domain).toMatch(/defdelegate list_suppliers\(\), to: Api\.Parties\.SupplierRepository/);
  });
});

describe("aggregate inheritance — sharedTable/TPH emission on Hono (I2)", () => {
  const codes = (es: { code?: string | number }[]) =>
    es.map((e) => e.code).filter((c): c is string => typeof c === "string");

  const TPH = `
system Sys {
  subdomain Parties {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string email: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
      aggregate Supplier extends Party is optimisticallyConcurrent { taxId: string }
    }
  }
  storage primary { type: postgres }
  resource partiesState { for: Parties, kind: state, use: primary, inheritanceUsing: { Party: sharedTable } }
  api PartiesApi has routes(of: Parties)
  deployable api { platform: node contexts: [Parties] resources: [partiesState] port: 3000 serves: PartiesApi }
}
language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Supplier { plural: Suppliers } }
`;

  it("does not gate a TPH hierarchy hosted by a Hono backend", async () => {
    const diags = validateLoomModel(enrichLoomModel(lowerModel(await parseValid(TPH))));
    expect(diags.filter((d) => d.severity === "error" && /TPH/.test(d.message))).toEqual([]);
  });

  it("does not gate a TPH hierarchy hosted by a .NET backend", async () => {
    // .NET ships TPH via EF Core `HasDiscriminator` (aggregate-inheritance.md I2).
    const ON_DOTNET = TPH.replace("platform: node", "platform: dotnet").replace(
      "port: 3000",
      "port: 5000",
    );
    const diags = validateLoomModel(enrichLoomModel(lowerModel(await parseValid(ON_DOTNET))));
    expect(diags.filter((d) => d.severity === "error" && /TPH/.test(d.message))).toEqual([]);
  });

  it("does not gate a TPH hierarchy hosted by a Phoenix backend", async () => {
    // Phoenix ships TPH via Ash shared-table multi-resource + base_filter on
    // `kind` (aggregate-inheritance.md I2).  All three DB backends now support
    // TPH, so the gate has no triggering host left.
    const ON_PHOENIX = TPH.replace(
      "platform: node",
      "platform: elixir design: coreComponents",
    ).replace("port: 3000", "port: 5000");
    const diags = validateLoomModel(enrichLoomModel(lowerModel(await parseValid(ON_PHOENIX))));
    expect(diags.filter((d) => d.severity === "error" && /TPH/.test(d.message))).toEqual([]);
  });

  it("emits ONE shared table with a `kind` discriminator + nullable concrete columns", async () => {
    const files = await generateSystemFiles(TPH);
    const schema = nodeFile(files, "api/db/schema.ts") ?? "";
    // One shared `parties` table; no per-concrete tables.
    expect(schema).toMatch(/\.table\("parties"/);
    expect(schema).not.toMatch(/\.table\("customers"/);
    expect(schema).not.toMatch(/\.table\("suppliers"/);
    // Discriminator + base columns not-null, concrete columns nullable.
    expect(schema).toMatch(/kind: text\("kind"\)\.notNull\(\)/);
    expect(schema).toMatch(/name: text\("name"\)\.notNull\(\)/);
    expect(schema).toMatch(/creditLimit: numeric\("credit_limit"\),/); // no .notNull()
    expect(schema).toMatch(/taxId: text\("tax_id"\),/); // no .notNull()
  });

  it("targets the shared table, filtering and stamping `kind`, in each concrete repo", async () => {
    const files = await generateSystemFiles(TPH);
    const repo = files.get("api/parties/customer.repository.ts") ?? "";
    // Reads/writes go to the shared `parties` table…
    expect(repo).toMatch(/from\(schema\.parties\)/);
    expect(repo).toMatch(/insert\(schema\.parties\)/);
    // …filtered by this concrete's `kind` on reads (its scope helper)…
    expect(repo).toMatch(/customerScope\(\)/);
    expect(nodeFile(files, "api/db/read-scopes.ts") ?? "").toMatch(
      /eq\(schema\.parties\.kind, "Customer"\)/,
    );
    // …and stamped with `kind` on writes.
    expect(repo).toMatch(/kind: "Customer"/);
    // Nullable shared columns are asserted non-null on hydrate (kind filter
    // guarantees presence) so the domain `_create` stays strictly typed.
    expect(repo).toMatch(/Number\(row\.creditLimit!\)/);
  });

  it("serves the concretes from the api's router, and the abstract base as a read-only one", async () => {
    const files = await generateSystemFiles(TPH);
    const paths = [...files.keys()];
    expect(paths).toContain("api/parties-api/customer.schemas.ts");
    expect(paths).toContain("api/parties-api/supplier.schemas.ts");
    // The abstract base is never instantiated, so its router is read-only: the
    // paged list and (TPH) the by-id read, no write route.
    const baseRoutes = files.get("api/parties-api/party.routes.ts") ?? "";
    expect(baseRoutes).toMatch(/method: "get",\s+path: "\/",/);
    expect(baseRoutes).toMatch(/method: "get",\s+path: "\/\{id\}",/);
    expect(baseRoutes).not.toMatch(/method: "(post|put|patch|delete)"/);
    const idx = files.get("api/host/app.ts") ?? "";
    expect(idx).not.toMatch(/app\.route\("\/api\/customers"/);
    expect(idx).toMatch(/app\.route\("\/api\/parties"/);
  });

  it("emits a matching shared-table migration (no per-concrete tables)", async () => {
    const files = await generateSystemFiles(TPH);
    const sql =
      [...files.entries()].find(([p]) => /^api\/migrations\/contexts\/.*\.sql$/.test(p))?.[1] ?? "";
    // The Parties context lands in its own `parties` Postgres schema.
    expect(sql).toMatch(/CREATE TABLE "parties"\."parties" \(/);
    expect(sql).toMatch(/"kind" TEXT NOT NULL/);
    expect(sql).toMatch(/"credit_limit" DECIMAL NULL/);
    expect(sql).toMatch(/"tax_id" TEXT NULL/);
    expect(sql).not.toMatch(/CREATE TABLE customers/);
    expect(sql).not.toMatch(/CREATE TABLE suppliers/);
  });

  it("allows a polymorphic 'Party id' ref under TPH (single shared table)", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
        aggregate Order { buyer: Party id }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Order { plural: Orders } }
`);
    expect(codes(errors)).not.toContain("loom.polymorphic-id-ref-unsupported");
  });

  it("emits a polymorphic base reader: <Base> union + read-only <Base>Repository", async () => {
    const files = await generateSystemFiles(TPH);
    // The abstract base's discriminated-union type.
    const union = files.get("api/parties/party.ts") ?? "";
    expect(union).toMatch(/export type Party = ReadOnlyCustomer \| ReadOnlySupplier;/);
    // A read-only repository that reads the shared table ONCE per read and
    // hydrates each row as its `kind` — one global order and page window.  The
    // restrictions it applies are pinned in hono-tph-capability-filter.test.ts.
    const reader = files.get("api/parties/party.repository.ts") ?? "";
    expect(reader).toMatch(/export class PartyRepository/);
    expect(reader).toMatch(/async findById\(id: Ids\.PartyId\): Promise<Party \| null>/);
    expect(reader).toMatch(/async findAll\(\): Promise<Party\[\]>/);
    expect(reader).toMatch(/async findPage\(page: number, pageSize: number\)/);
    expect(reader).toMatch(
      /from\(schema\.parties\)[^;]*\.orderBy\(asc\(schema\.parties\.id\)\)\.limit\(pageSize\)\.offset\(offset\)/,
    );
    expect(reader).toMatch(/switch \(root\.kind\)/);
    expect(reader).toMatch(
      /case "Customer": return \[asLoaded<LoadedCustomer>\(this\.#work, customerFromRow\(root\)\)/,
    );
    expect(reader, "no per-subtype read concatenated").not.toMatch(/this\.customerRepo\.all\(\)/);
  });

  it("rejects a polymorphic 'Party id' ref to an ownTable (TPC) base (ambiguous FK)", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
        aggregate Order { buyer: Party id }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Order { plural: Orders } }
`);
    expect(codes(errors)).toContain("loom.polymorphic-id-ref-unsupported");
  });

  it("rejects a polymorphic 'Party id' ref to a MIXED hierarchy (sharedTable base + ownTable override)", async () => {
    // LegacyVendor overrides to ownTable, so it lives in its own table outside
    // the shared one the base reader scans — a `Party id` would silently miss
    // it.  The diagnostic names the offending sibling.
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
        aggregate LegacyVendor extends Party { obscure: string }
        aggregate Order { buyer: Party id }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable, LegacyVendor: ownTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term LegacyVendor { plural: LegacyVendors } term Order { plural: Orders } }
`);
    expect(codes(errors)).toContain("loom.polymorphic-id-ref-mixed-strategy");
    expect(errors.some((e) => /LegacyVendor/.test(diagText(e)))).toBe(true);
    // It's the mixed case specifically, not the all-ownTable case.
    expect(codes(errors)).not.toContain("loom.polymorphic-id-ref-unsupported");
  });

  it("allows a polymorphic 'Party id' ref when every concrete is sharedTable", async () => {
    const { errors } = await parse(`
      context T {
        abstract aggregate Party { name: string }
        aggregate Customer extends Party { creditLimit: decimal }
        aggregate Supplier extends Party { taxId: string }
        aggregate Order { buyer: Party id }
      }
    
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, inheritanceUsing: { Party: sharedTable, Supplier: sharedTable } }
}

language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Supplier { plural: Suppliers } term Order { plural: Orders } }
`);
    expect(codes(errors)).not.toContain("loom.polymorphic-id-ref-mixed-strategy");
    expect(codes(errors)).not.toContain("loom.polymorphic-id-ref-unsupported");
  });

  // A base in the middle is stored as its root is, and its concretes may be at any
  // depth, in the reference's own context or in another one.
  const threeLevels = (layouts: string, leaf: string, ref: string) => `
context T {
  abstract aggregate Party { name: string }
  aggregate Person extends Party { nick: string }
  abstract aggregate Company extends Party { size: int }
  ${leaf}
  aggregate Deal { co: ${ref} id }
}
context Far { aggregate Ticket { co: T.${ref} id } }
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg${layouts} }
  resource farState { for: Far, kind: state, use: pg }
}
language Domain { term Party { plural: Parties } term Person { plural: Persons } term Company { plural: Companies } term Firm { plural: Firms } term Deal { plural: Deals } term Ticket { plural: Tickets } }`;
  const FIRM = "aggregate Firm extends Company { vat: string }";
  it.each([
    [
      "a middle base whose root is ownTable",
      threeLevels(", inheritanceUsing: { Party: ownTable }", FIRM, "Company"),
      "loom.polymorphic-id-ref-unsupported",
    ],
    [
      "a root whose concrete two levels down is an event stream",
      threeLevels(
        "",
        "event Named { firm: Firm id  vat: string }\n  aggregate Firm extends Company persistedAs: eventLog { vat: string  apply(e: Named) { vat := e.vat } }",
        "Party",
      ),
      "loom.polymorphic-id-ref-mixed-strategy",
    ],
    [
      "a middle base with no concrete below it",
      threeLevels("", "", "Company").replace(" term Firm { plural: Firms }", ""),
      "loom.polymorphic-id-ref-no-subtype",
    ],
  ])("rejects a base reference to %s", async (_what, source, code) => {
    const { errors } = await parse(source);
    expect(codes(errors).filter((c) => c?.startsWith("loom.polymorphic-id-ref"))).toEqual([
      code,
      code,
    ]);
  });

  it("allows a reference to a middle base that shares its root's table", async () => {
    const { errors } = await parse(threeLevels("", FIRM, "Company"));
    expect(codes(errors)).toEqual([]);
  });

  it("emits a contained part on a TPH concrete as a table FK'd to the SHARED base (Pattern 4)", async () => {
    const SRC = `
system Sys {
  subdomain Parties {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string email: string }
      aggregate Customer extends Party is optimisticallyConcurrent {
        creditLimit: decimal
        contains addresses: Address[]
        entity Address { street: string city: string }
      }
      aggregate Supplier extends Party is optimisticallyConcurrent { taxId: string }
    }
  }
  storage primary { type: postgres }
  resource partiesState { for: Parties, kind: state, use: primary, inheritanceUsing: { Party: sharedTable } }
  api PartiesApi has routes(of: Parties)
  deployable api { platform: node contexts: [Parties] resources: [partiesState] port: 3000 serves: PartiesApi }
}
language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Address { plural: Addresses } term Supplier { plural: Suppliers } }
`;
    const files = await generateSystemFiles(SRC);
    const schema = nodeFile(files, "api/db/schema.ts") ?? "";
    // The part gets its own table…
    expect(schema).toMatch(/\.table\("addresses"/);
    // …whose parent FK targets the SHARED base table (`party_id`), NOT a
    // non-existent `customer_id`.  The base has a guid id, so the FK is uuid
    // (lockstep with the migration's idColumnType).
    expect(schema).toMatch(/parentId: uuid\("party_id"\)/);
    expect(schema).not.toMatch(/text\("customer_id"\)/);
    // The repo loads/saves the part keyed on parentId (= the shared row id).
    const repo = files.get("api/parties/customer.repository.ts") ?? "";
    expect(repo).toMatch(/from\(schema\.addresses\).+parentId/s);
    // The migration FKs `addresses` to the shared `parties` table.
    const sql =
      [...files.entries()].find(([p]) => /^api\/migrations\/contexts\/.*\.sql$/.test(p))?.[1] ?? "";
    expect(sql).toMatch(/CREATE TABLE "parties"\."addresses"/);
    expect(sql).toMatch(/FOREIGN KEY \("party_id"\) REFERENCES "parties"\."parties"/);
  });
});
