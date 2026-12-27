// `mask unless` IR gates (authorization.md §5, M-T3.2 item 6 foundation slice):
//   - the predicate is lowered onto FieldIR.maskUnless;
//   - it must reference only currentUser (loom.field-mask-not-current-user);
//   - it is compile-gated until per-backend read redaction lands
//     (loom.field-mask-unsupported) — no unenforced mask ships.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { loweredProjectionQuery } from "../../src/ir/types/lowered.js";
import { fieldMask, wireMask } from "../../src/ir/util/mask-of.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const sys = (fieldClause: string, plat = "node") => `system S {
  roles { admin }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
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
    expect(fieldMask(salary)?.kind).toBe("method-call");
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
  auth { provider: keycloak  enforcement: opt }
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
    ["a function of the row", "projection R { a: decimal  from P as p  select a = p.pay() }"],
  ])("admits a masked source read through %s, and hides what it answers", async (_, projection) => {
    expect(await sourceDiags(projection)).toEqual([]);
    const { model } = await parseString(sourceSystem(projection), { validate: false });
    const { query } = enrichLoomModel(
      lowerModel(model),
    ).systems[0]!.subdomains[0]!.contexts[0]!.projections.find((p) => p.name === "R")!;
    expect(
      query!.rowMasks !== undefined || loweredProjectionQuery(query!).requires !== undefined,
    ).toBe(true);
  });

  it("refuses a masked source answered whole (no select), naming the field", async () => {
    const found = (await sourceDiags("projection R { from P as p }")).filter(
      (d) => d.code === "loom.mask-flow",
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
  // backend refuses the join.  Reading a contained part's mask through a join is
  // covered in `mask-projections.test.ts`.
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
  auth { provider: keycloak  enforcement: opt }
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

  it("admits a join whose contained part carries a mask it does not read", async () => {
    expect(await joinDiags({ partMask: true })).toEqual([]);
  });

  it("nulls a masked field of a sibling context's aggregate read as the `from` source", async () => {
    const src = joinSystem({ sibling: true }).replace(
      `from Order as o
        join Crm.Customer as c on o.customerId
        select orderId = o.id, who = c.name, leaked = c.ssn`,
      "from Crm.Customer as c\n        select orderId = c.id, who = c.name, leaked = c.ssn",
    );
    const { model } = await parseString(src, { validate: false });
    const loom = enrichLoomModel(lowerModel(model));
    expect(validateLoomModel(loom).map((d) => d.code)).not.toContain("loom.mask-flow");
    const read = loom.systems[0]!.subdomains[0]!.contexts.flatMap((c) => c.projections)[0]!;
    expect(read.query!.rowMasks!.map((m) => m.field)).toEqual(["leaked"]);
  });

  // M-T3.15 B0 — the FOLD bypass.  The query-time bound above refuses a
  // projection that READS a masked aggregate; an `emit` carrying the masked
  // value into a folded read model reached exactly the same cleartext row on
  // all five backends, with no unusual syntax and a clean `ddd parse`.
  const foldSystem = (emitFields: string) => `system S {
  roles { admin }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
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
    expect(ds.map((d) => d.code ?? "")).toContain("loom.mask-flow");
    const d = ds.find((x) => x.code === "loom.mask-flow")!;
    expect(d.message).toContain("'P.salary'");
    expect(d.message).toContain("'Raised.newSalary'");
  });

  it("follows the masked value through a `let` binding into the emit", async () => {
    const src = foldSystem("who: id, newSalary: hidden").replace(
      "          emit Raised",
      "          let hidden = salary\n          emit Raised",
    );
    const { model } = await parseString(src, { validate: false });
    const ds = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(ds.map((d) => d.code ?? "")).toContain("loom.mask-flow");
  });

  it("leaves a fold that carries no masked value alone", async () => {
    // Same aggregate, same mask, same projection — the emit carries the
    // operation PARAM, not the masked column.  A gate that fired here would
    // ban every read model built off a masked aggregate.
    const ds = await foldDiags("who: id, newSalary: amount");
    expect(ds.map((d) => d.code ?? "")).not.toContain("loom.mask-flow");
  });
});

// A `provenanced` field records what it read and answers both on every read,
// so it has to be masked for the callers of each masked value it reads.
describe("field mask — provenance sink", () => {
  const model = (costClause: string, body: string, extra = "") => `system S {
  roles { admin hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    context C {
      aggregate P has crud {
        salary: money mask unless currentUser.role == hr
        bonus: money
        cost: money provenanced immutable ${costClause}
        ${extra}
        operation estimate(months: int) { ${body} }
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required serves: none }
}`;
  const leaks = async (src: string): Promise<boolean> => {
    const { model: ast } = await parseString(src, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(ast))).some(
      (d) => d.code === "loom.mask-flow",
    );
  };
  const hr = "mask unless currentUser.role == hr";

  it.each([
    ["a direct read", "cost := salary * months", ""],
    ["through a let", "let s = salary  cost := s * months", ""],
    ["through a derived", "cost := doubled * months", "derived doubled: money = salary * 2"],
    ["through a function", "cost := rate() * months", "function rate(): money = salary * 2"],
  ])("refuses %s into an unmasked provenanced field", async (_n, body, extra) => {
    expect(await leaks(model("", body, extra))).toBe(true);
  });

  it("refuses a target masked for a different set of callers", async () => {
    expect(
      await leaks(model("mask unless currentUser.role == admin", "cost := salary * months")),
    ).toBe(true);
  });

  it("admits a target that carries the source's predicate", async () => {
    expect(await leaks(model(hr, "cost := salary * months"))).toBe(false);
    expect(await leaks(model(`${hr} && currentUser.id == "u"`, "cost := salary * months"))).toBe(
      false,
    );
  });

  it("admits a write that reads no masked value", async () => {
    expect(await leaks(model("", "cost := bonus * months"))).toBe(false);
  });
});

// A mask on a projection column is honoured by the projection's own reads; on
// a workflow state field no read applies it, so it is refused.
describe("field mask — projection and workflow state", () => {
  const model = (member: string, plat = "node") => `system S {
  roles { admin }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    context C {
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      ${member}
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: ${platformSource(plat)} contexts: [C] dataSources: [st] port: 8080 auth: required serves: none }
}`;
  const column = (mask: string) => `projection Seen keyed by p {
        p: P id
        n: int ${mask}
        on(w: Went) { n := n + 1 }
      }`;
  const codes = async (src: string): Promise<string[]> => {
    const { model: ast } = await parseString(src, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(ast)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code ?? "");
  };
  const masked = column("mask unless currentUser.role == admin");

  it("admits a masked projection column on node and types it nullable on the wire", async () => {
    expect(await codes(model(masked))).toEqual([]);
    const { model: ast } = await parseString(model(masked), { validate: false });
    const proj = enrichLoomModel(lowerModel(ast)).systems[0]!.subdomains[0]!.contexts[0]!
      .projections[0]!;
    expect(wireMask(proj.wireShape!.find((w) => w.name === "n")!)).toBeDefined();
  });

  it.each(["dotnet", "python", "java", "elixir"])("%s refuses it (frozen)", async (plat) => {
    expect(await codes(model(masked, plat))).toContain("loom.target-frozen-unsupported");
  });

  it("holds the predicate to the caller, like an aggregate field's", async () => {
    expect(await codes(model(column("mask unless n > 1")))).toContain(
      "loom.field-mask-not-current-user",
    );
  });

  it("admits a query-time projection over the masked rows on node only", async () => {
    const over = `${masked}
      projection Copy {
        n: int
        from Seen as s
        select n = s.n
      }`;
    expect(await codes(model(over))).toEqual([]);
    expect(await codes(model(over, "dotnet"))).toContain("loom.target-frozen-unsupported");
  });

  it("refuses a mask on workflow state", async () => {
    const wf = `workflow W {
        p: P id
        note: int mask unless currentUser.role == admin
        create(w: Went) by w.p { note := 1 }
      }`;
    expect(await codes(model(wf))).toContain("loom.workflow-state-mask");
  });
});
