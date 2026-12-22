// `mask unless` IR gates (authorization.md §5, M-T3.2 item 6 foundation slice):
//   - the predicate is lowered onto FieldIR.maskUnless;
//   - it must reference only currentUser (loom.field-mask-not-current-user);
//   - it is compile-gated until per-backend read redaction lands
//     (loom.field-mask-unsupported) — no unenforced mask ships.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const sys = (fieldClause: string, plat = "node") => `system S {
  roles { admin }
  user { id: string  role: string  permissions: string[] }
  subdomain M {
    permissions { unmask }
    context C {
      aggregate P has crud {
        name: string
        salary: decimal ${fieldClause}
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: ${platformSource(plat)}  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}`;

async function diags(fieldClause: string, plat = "node"): Promise<string[]> {
  const { model } = await parseString(sys(fieldClause, plat), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
}

describe("field mask — IR gates", () => {
  it("lowers the predicate onto FieldIR.maskUnless", async () => {
    const { model } = await parseString(
      sys("mask unless currentUser.permissions.contains(permissions.unmask)"),
      { validate: false },
    );
    const ir = enrichLoomModel(lowerModel(model));
    const salary = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!.fields.find(
      (f) => f.name === "salary",
    )!;
    expect(salary.maskUnless).toBeDefined();
    expect(salary.maskUnless!.kind).toBe("method-call");
  });

  it.each([
    "node",
    "dotnet",
    "python",
    "java",
    "elixir",
  ])("%s emits read redaction — no unsupported gate", async (plat) => {
    const codes = await diags(
      "mask unless currentUser.permissions.contains(permissions.unmask)",
      plat,
    );
    expect(codes).not.toContain("loom.field-mask-unsupported");
  });

  it("rejects a mask predicate that references the row", async () => {
    const codes = await diags('mask unless name == "x"');
    expect(codes).toContain("loom.field-mask-not-current-user");
  });

  it("a field with no mask emits neither diagnostic", async () => {
    const codes = await diags("");
    expect(codes).not.toContain("loom.field-mask-unsupported");
    expect(codes).not.toContain("loom.field-mask-not-current-user");
  });

  // A masked aggregate is a `from` source only while the projection reads no
  // masked member.  One refused case per position that can read one.
  const sourceSystem = (projection: string, plat = "node") => `system S {
  roles { admin }
  user { id: string  role: string  permissions: string[] }
  subdomain M {
    permissions { unmask }
    context C {
      aggregate Q has crud { name: string }
      aggregate P has crud {
        name: string
        other: Q id mask unless currentUser.permissions.contains(permissions.unmask)
        salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
        derived doubled: decimal = salary + salary
        function pay(): decimal = salary
      }
      criterion Rich of P = this.salary > 10
      ${projection}
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: ${plat}, contexts: [C], dataSources: [st], port: 8080, auth: required, serves: none }
}`;
  async function sourceDiags(projection: string, plat?: string) {
    const { model } = await parseString(sourceSystem(projection, plat), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.severity === "error",
    );
  }

  it.each([
    ["select", "projection R { a: decimal  from P as p  select a = p.salary }"],
    ["a derived in select", "projection R { a: decimal  from P as p  select a = p.doubled }"],
    ["where", "projection R { n: string  from P as p where p.salary > 10  select n = p.name }"],
    ["a criterion", "projection R { n: string  from P where Rich  select n = name }"],
    ["group by", "projection R { n: int  from P as p group by p.salary  select n = count() }"],
    [
      "an aggregation argument",
      "projection R { t: decimal  from P as p  select t = sum(p.salary) }",
    ],
    [
      "a join reference",
      "projection R { n: string  from P as p  join Q as q on p.other  select n = q.name }",
    ],
    ["the whole row (no select)", "projection R { from P as p }"],
    ["a function of the row", "projection R { a: decimal  from P as p  select a = p.pay() }"],
  ])("refuses a masked source read through %s, naming the field", async (_position, projection) => {
    const found = (await sourceDiags(projection)).filter(
      (d) => d.code === "loom.field-mask-projection-source",
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toMatch(/'(salary|other|doubled)/);
  });

  it("admits a masked source the projection reads no masked member of", async () => {
    const clean =
      'projection R { n: string  c: int  from P as p where p.name != "" group by p.name  select n = p.name, c = count() }';
    expect(await sourceDiags(clean)).toEqual([]);
  });

  it("refuses the admitted source on a frozen backend", async () => {
    const clean = "projection R { n: string  from P as p  select n = p.name }";
    expect((await sourceDiags(clean, "dotnet")).map((d) => d.code)).toContain(
      "loom.target-frozen-unsupported",
    );
  });

  // A JOINED aggregate's root masks are the producer's read contract: the
  // reference backend nulls each masked field for a caller the mask refuses
  // (the corpus fixture `sibling-read-policy` asserts the values), a frozen
  // backend refuses the join, and a mask on a contained part — which no join
  // redacts — is refused everywhere, like a masked `from` source.
  const joinSystem = (opts: { plat?: string; partMask?: boolean; sibling?: boolean } = {}) => {
    const customer = `aggregate Customer has crud {
        name: string
        ssn: string mask unless currentUser.role == admin${
          opts.partMask
            ? `
        contains notes: Note[]
        entity Note { body: string mask unless currentUser.role == admin }`
            : ""
        }
      }`;
    const order = `aggregate Order has crud {
        customerId: ${opts.sibling ? "Crm.Customer" : "Customer"} id
        total: int
      }
      projection OrderLeak keyed by orderId {
        orderId: Order id
        who: string
        leaked: string
        from Order as o
        join ${opts.sibling ? "Crm.Customer" : "Customer"} as c on o.customerId
        select orderId = o.id, who = c.name, leaked = c.ssn
      }`;
    const contexts = opts.sibling
      ? `context Crm { ${customer} }
    context C { ${order} }`
      : `context C {
      ${customer}
      ${order}
    }`;
    const hosted = opts.sibling ? "[Crm, C]" : "[C]";
    const resources = opts.sibling
      ? `resource crm { for: Crm, kind: state, use: db }
  resource st { for: C, kind: state, use: db }`
      : "resource st { for: C, kind: state, use: db }";
    return `system S {
  roles { admin }
  user { id: string  role: string }
  subdomain M {
    ${contexts}
  }
  storage db { type: postgres }
  ${resources}
  deployable api { platform: ${platformSource(opts.plat ?? "node")}  contexts: ${hosted}  dataSources: [${opts.sibling ? "crm, st" : "st"}]  port: 8080  auth: required  serves: none }
}`;
  };

  async function joinDiags(opts: Parameters<typeof joinSystem>[0]) {
    const { model } = await parseString(joinSystem(opts), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.severity === "error",
    );
  }

  it.each([
    false,
    true,
  ])("renders a join's root masks on the reference backend (sibling: %s)", async (sibling) => {
    expect((await joinDiags({ sibling })).map((d) => d.code)).toEqual([]);
  });

  it.each([
    "dotnet",
    "python",
    "java",
    "elixir",
  ])("refuses a masked join on frozen backend %s", async (plat) => {
    const diags = await joinDiags({ plat, sibling: true });
    expect(diags.map((d) => d.code)).toEqual(["loom.target-frozen-unsupported"]);
    expect(diags[0]!.message).toContain("projection 'C.OrderLeak' (reading 'Crm.Customer')");
  });

  it("refuses a join whose contained part carries a mask", async () => {
    const diags = await joinDiags({ partMask: true });
    expect(diags.map((d) => d.code)).toEqual(["loom.field-mask-projection-source"]);
    // The message must name the JOINED aggregate, not the `from` source.
    expect(diags[0]!.message).toContain("joins aggregate 'Customer'");
  });

  it("refuses a masked aggregate of a sibling context as a projection's `from` source", async () => {
    const src = joinSystem({ sibling: true }).replace(
      `from Order as o
        join Crm.Customer as c on o.customerId
        select orderId = o.id, who = c.name, leaked = c.ssn`,
      "from Crm.Customer as c\n        select orderId = c.id, who = c.name, leaked = c.ssn",
    );
    const { model } = await parseString(src, { validate: false });
    const codes = validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
    expect(codes).toContain("loom.field-mask-projection-source");
  });

  // M-T3.15 B0 — the FOLD bypass.  The query-time bound above refuses a
  // projection that READS a masked aggregate; an `emit` carrying the masked
  // value into a folded read model reached exactly the same cleartext row on
  // all five backends, with no unusual syntax and a clean `ddd parse`.
  const foldSystem = (emitFields: string) => `system S {
  roles { admin }
  user { id: string  role: string  permissions: string[] }
  subdomain M {
    permissions { unmask }
    context C {
      event Raised { who: P id  newSalary: money }
      aggregate P {
        who: string
        salary: money mask unless currentUser.permissions.contains(permissions.unmask)
        create(who: string, salary: money) { }
        operation raise(amount: money) {
          salary := amount
          emit Raised { ${emitFields} }
        }
      }
      projection SalaryBoard keyed by who {
        who: P id
        newSalary: money
        on(e: Raised) by e.who {
          newSalary := e.newSalary
        }
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}`;

  async function foldDiags(emitFields: string) {
    const { model } = await parseString(foldSystem(emitFields), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model)));
  }

  it("rejects a projection that folds an event laundering a masked field", async () => {
    const ds = await foldDiags("who: id, newSalary: salary");
    expect(ds.map((d) => d.code ?? "")).toContain("loom.field-mask-projection-source");
    const d = ds.find((x) => x.code === "loom.field-mask-projection-source")!;
    expect(d.message).toContain("folds event 'Raised'");
    expect(d.message).toContain("'P.salary'");
  });

  it("follows the masked value through a `let` binding into the emit", async () => {
    const src = foldSystem("who: id, newSalary: hidden").replace(
      "          emit Raised",
      "          let hidden = salary\n          emit Raised",
    );
    const { model } = await parseString(src, { validate: false });
    const ds = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(ds.map((d) => d.code ?? "")).toContain("loom.field-mask-projection-source");
  });

  it("leaves a fold that carries no masked value alone", async () => {
    // Same aggregate, same mask, same projection — the emit carries the
    // operation PARAM, not the masked column.  A gate that fired here would
    // ban every read model built off a masked aggregate.
    const ds = await foldDiags("who: id, newSalary: amount");
    expect(ds.map((d) => d.code ?? "")).not.toContain("loom.field-mask-projection-source");
  });
});
