// The e2e PAYLOAD contract — F4.
//
// `e2e-route-contract.test.ts` gates the VERB: does `api.<agg>.<verb>(…)`
// resolve to a route this same compilation emits.  A verb that routes can
// still carry a body the route will refuse, and until this gate landed the
// compiler said nothing about it.  Seven deliberate defects in one `test e2e`
// body on `main @ 9e03c0ff`, and the two it caught were both about the verb:
//
//   | probe                                         | before            |
//   |-----------------------------------------------|-------------------|
//   | unknown operation `noSuchOperation(w)`        | ✅ (twice — see below) |
//   | unknown aggregate `api.gadgets.create(…)`     | ✅                |
//   | misspelled create key (`kode` for `code`)     | ❌ silent         |
//   | misspelled operation key (`amt` for `amount`) | ❌ silent         |
//   | missing required field in a create body       | ❌ silent         |
//   | wrong scalar type (`qty: "not-a-number"`)     | ❌ silent         |
//   | read of a response field that does not exist  | ❌ silent         |
//
// The cost is not the round trip to find out.  It is that a NEGATIVE test
// passes for the WRONG REASON: `expect(api.widgets.create({ kode: "A" }))
// .toThrow(422)` is green because of the typo, not because of the domain rule
// it claims to prove.  Not hypothetical — `schedule(techId: …)` called with
// `{ technicianId: … }` generated, ran, and 422'd on an unknown field, with
// `0 error(s), 0 warning(s)` at compile time.
//
// NON-VACUITY is the whole risk here.  A gate that refused every body would
// pass every negative case below and turn all 74 corpus models red, so every
// `describe` carries its positive twin, and the shapes the corpus sweep proved
// must stay legal — a value object as a nested object literal, an enum as its
// wire STRING, a `datetime` as an ISO-8601 string, a `money(...)` literal, an
// `x.id` reference, an optional field omitted, a `bool` omitted (implicit
// default), a defaulted field omitted — each has a test of its own.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** A `Widget` with one field of every shape the payload gate reasons about,
 *  plus an operation to carry an operation-body probe. */
const sys = (body: string, opts: { extra?: string; agg?: string } = {}) =>
  bindUiApis(`
  system S {
    subdomain D {
      context Sales has handlers {
        enum Status { Draft, Placed }
        valueObject Money2 { amount: decimal currency: string }
        aggregate ${opts.agg ?? "Widget has crud"} {
          code: string
          qty: int
          price: money
          status: Status
          cost: Money2
          openedAt: datetime
          active: bool
          note: string?
          tier: string = "basic"
          operation applyDiscount(amount: money) { price := amount }
          operation touch() { qty := qty + 1 }
          ${opts.extra ?? ""}
        }
      }
    }
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable d {
      platform: node
      contexts: [Sales]
      dataSources: [st]
      port: 4000
    serves: none
    }
    test e2e "t" against d {
      ${body}
    }
  }
`);

/** Every create key this fixture requires — the baseline a positive case
 *  supplies so it is testing the thing it names and nothing else. */
const FULL = `code: "c", qty: 1, price: money("1.00"), status: "Draft", cost: { amount: 1, currency: "USD" }, openedAt: "2024-01-01T00:00:00Z"`;

async function codesFor(body: string, opts: { extra?: string; agg?: string } = {}) {
  const { model, errors } = await parseString(withPlurals(sys(body, opts)));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(model))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "<uncoded>");
}

async function messagesFor(body: string, opts: { extra?: string; agg?: string } = {}) {
  const { model, errors } = await parseString(withPlurals(sys(body, opts)));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(model))
    .filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("e2e payload — an unknown key in a CREATE body", () => {
  it("refuses the misspelled key (probe 3)", async () => {
    expect(await codesFor(`let w = api.widgets.create({ kode: "A", ${FULL} })`)).toEqual([
      "loom.e2e-unknown-body-key",
    ]);
  });

  it("names the key, the aggregate, the 422 and the accepted keys", async () => {
    const [msg] = await messagesFor(`let w = api.widgets.create({ kode: "A", ${FULL} })`);
    expect(msg).toContain("'kode'");
    expect(msg).toContain("'Widget'");
    expect(msg).toContain("422");
    expect(msg).toContain("code, qty, price, status, cost, openedAt, active, note, tier");
  });

  it("ONE mistake, ONE diagnostic: a typo does not ALSO report the field it misspelled as missing", async () => {
    // `{ kode: … }` makes `code` absent as well.  Reporting both is one typo
    // described twice, and fixing the key resolves the other.
    expect(
      await codesFor(
        `let w = api.widgets.create({ kode: "A", qty: 1, price: money("1.00"), status: "Draft", cost: { amount: 1, currency: "USD" }, openedAt: "2024-01-01T00:00:00Z" })`,
      ),
    ).toEqual(["loom.e2e-unknown-body-key"]);
  });

  it("NON-VACUITY: the correctly spelled body is clean", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });
});

describe("e2e payload — an unknown key in an OPERATION body", () => {
  it("refuses the misspelled parameter (probe 4)", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  api.widgets.applyDiscount(w, { amt: money("1.00") })`,
      ),
    ).toEqual(["loom.e2e-unknown-body-key"]);
  });

  it("names the operation and its real parameter list", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ ${FULL} })  api.widgets.applyDiscount(w, { amt: money("1.00") })`,
    );
    expect(msg).toContain("api.widgets.applyDiscount(id, {…})");
    expect(msg).toContain("'amt'");
    expect(msg).toContain("Accepted keys: amount");
  });

  it("NON-VACUITY: the declared parameter is clean", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  api.widgets.applyDiscount(w, { amount: money("1.00") })`,
      ),
    ).toEqual([]);
  });

  it("NON-VACUITY: a zero-parameter operation may pass no body at all", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })  api.widgets.touch(w)`)).toEqual(
      [],
    );
  });
});

describe("e2e payload — a missing required create field", () => {
  it("refuses the omission (probe 5)", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ code: "c", price: money("1.00"), status: "Draft", cost: { amount: 1, currency: "USD" }, openedAt: "2024-01-01T00:00:00Z" })`,
      ),
    ).toEqual(["loom.e2e-missing-required-field"]);
  });

  it("names the field and the rule that decides required-ness", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ code: "c", price: money("1.00"), status: "Draft", cost: { amount: 1, currency: "USD" }, openedAt: "2024-01-01T00:00:00Z" })`,
    );
    expect(msg).toContain("omits 'qty'");
    expect(msg).toContain("'f: T?'");
    expect(msg).toContain("= default");
    expect(msg).toContain("bare 'bool'");
  });

  it("NON-VACUITY: an OPTIONAL field may be omitted (`note: string?`)", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });

  it("NON-VACUITY: a bare `bool` may be omitted (the implicit default)", async () => {
    // `active: bool` is absent from FULL and must stay omittable — the
    // language-defined `false`.  This is the arm a required-set derived from
    // type nullability alone would get wrong.
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });

  it('NON-VACUITY: an explicitly defaulted field may be omitted (`tier: string = "basic"`)', async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });
});

describe("e2e payload — a literal of the wrong scalar type", () => {
  it("refuses a string for an `int` (probe 6)", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL.replace("qty: 1", 'qty: "not-a-number"')} })`,
      ),
    ).toEqual(["loom.e2e-body-type-mismatch"]);
  });

  it("names what was sent, what was declared, and that the body is WIRE", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ ${FULL.replace("qty: 1", 'qty: "not-a-number"')} })`,
    );
    expect(msg).toContain(`the string "not-a-number"`);
    expect(msg).toContain("'qty'");
    expect(msg).toContain("declared 'int'");
    expect(msg).toContain("WIRE");
  });

  it("refuses an int for a `bool`", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL}, active: 1 })`)).toEqual([
      "loom.e2e-body-type-mismatch",
    ]);
  });

  it("refuses an int for a `string`", async () => {
    expect(
      await codesFor(`let w = api.widgets.create({ ${FULL.replace('code: "c"', "code: 7")} })`),
    ).toEqual(["loom.e2e-body-type-mismatch"]);
  });

  // ---- the shapes the corpus sweep proved must stay legal ----

  it('NON-VACUITY: `money("1.00")` is a money literal, not a string', async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });

  it("refuses a bare number for a `money` — the wire takes no JSON number", async () => {
    for (const n of ["5", "2.50"]) {
      expect(
        await codesFor(
          `let w = api.widgets.create({ ${FULL.replace('price: money("1.00")', `price: ${n}`)} })`,
        ),
      ).toEqual(["loom.e2e-body-type-mismatch"]);
    }
  });

  it("tells a bare-number money body how to spell it", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ ${FULL.replace('price: money("1.00")', "price: 2.50")} })`,
    );
    expect(msg).toContain(`write "2.50" or money("2.50")`);
  });

  it("NON-VACUITY: a `money`'s string wire form is admissible", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL.replace('price: money("1.00")', 'price: "2.50"')} })`,
      ),
    ).toEqual([]);
  });

  it("NON-VACUITY: a `datetime` rides the wire as an ISO-8601 STRING", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });

  it("NON-VACUITY: a value object is a nested object literal, and its interior is not judged", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} })`)).toEqual([]);
  });

  it("NON-VACUITY: an `x.id` reference is not a literal and is left alone", async () => {
    expect(
      await codesFor(
        `let a = api.widgets.create({ ${FULL} })  let b = api.widgets.create({ ${FULL.replace('code: "c"', "code: a.id")} })`,
      ),
    ).toEqual([]);
  });
});

describe("e2e payload — an enum crosses the wire as its member STRING", () => {
  it("accepts the serialized member name", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL.replace('status: "Draft"', 'status: "Placed"')} })`,
      ),
    ).toEqual([]);
  });

  it("refuses a string that is not a member, and lists the members", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ ${FULL.replace('status: "Draft"', 'status: "Shipped"')} })`,
    );
    expect(msg).toContain(`the string "Shipped"`);
    expect(msg).toContain("Members of 'Status': Draft, Placed");
  });

  it("does NOT duplicate `loom.e2e-unresolved-ref` for the BARE enum form", async () => {
    // `status: Placed` (no quotes) is already that check's business — it tells
    // the author to write the wire string.  A second complaint here would be
    // the same mistake twice.
    const codes = await codesFor(
      `let w = api.widgets.create({ ${FULL.replace('status: "Draft"', "status: Placed")} })`,
    );
    expect(codes).toEqual(["loom.e2e-unresolved-ref"]);
  });
});

describe("e2e payload — a response field the body cannot carry", () => {
  it("refuses the read (probe 7)", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  let g = api.widgets.getById(w)  expect(g.nonesuch).toBe("x")`,
      ),
    ).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("names the binding, the call behind it, and what IS readable", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ ${FULL} })  let g = api.widgets.getById(w)  expect(g.nonesuch).toBe("x")`,
    );
    expect(msg).toContain("'g.nonesuch'");
    expect(msg).toContain("api.widgets.getById(…)");
    expect(msg).toContain("'Widget'");
    expect(msg).toContain("undefined");
    expect(msg).toContain("Readable: id, code, qty");
  });

  it("reports a repeated read ONCE", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  let g = api.widgets.getById(w)  expect(g.nonesuch).toBe("x")  expect(g.nonesuch).toBe("y")`,
      ),
    ).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("NON-VACUITY: every declared field, the id and a derived field read clean", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  let g = api.widgets.getById(w)  expect(g.id).toBe(w.id)  expect(g.code).toBe("c")  expect(g.qty).toBe(1)  expect(g.note).toBe("n")  expect(g.doubled).toBe(2)`,
        { extra: "derived doubled: int = qty * 2" },
      ),
    ).toEqual([]);
  });

  it("NON-VACUITY: a read off a FIND result is not judged — its envelope is not derived here", async () => {
    // `all()` answers `{items,total}` for a list find and a bare row for a
    // unique-key one; this layer has no derivation for that split, so it stays
    // silent rather than guessing.  145 `all(...)` sites in the corpus depend
    // on it.
    expect(
      await codesFor(
        `let xs = api.widgets.all()  expect(xs.items.length).toBe(0)  expect(xs.total).toBe(0)`,
      ),
    ).toEqual([]);
  });
});

// A `create` answers `201 { id }` on all five backends — never the row.  A read
// of any other field off it is `undefined` at run time, so
// `expect(w.note).toBeAbsent()` passed against an envelope with no `note` key,
// while the RS-35 explicit-null claim it names is only observable on a read.
describe("e2e payload — a CREATE result is the { id } envelope", () => {
  it("refuses a declared field read off a bound create result", async () => {
    expect(
      await codesFor(`let w = api.widgets.create({ ${FULL} })  expect(w.code).toBe("c")`),
    ).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("refuses the absent-optional probe that passed for the wrong reason", async () => {
    expect(
      await codesFor(`let w = api.widgets.create({ ${FULL} })  expect(w.note).toBeAbsent()`),
    ).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("refuses the same read written inline on the call", async () => {
    expect(await codesFor(`expect(api.widgets.create({ ${FULL} }).code).toBe("c")`)).toEqual([
      "loom.e2e-unknown-response-field",
    ]);
  });

  it("refuses it on an `extends` subtype too — the envelope does not depend on the fields", async () => {
    const src = `
      system S {
        subdomain D { context C has handlers {
          abstract aggregate Party is optimisticallyConcurrent { name: string }
          aggregate Customer extends Party is optimisticallyConcurrent, has crud { creditLimit: int }
        } }
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
        deployable d { platform: node, contexts: [C], dataSources: [st], port: 4000, serves: none
}
        test e2e "t" against d {
          let c = api.customers.create({ name: "Acme", creditLimit: 1 })
          expect(c.name).toBe("Acme")
        }
      }`;
    const { model, errors } = await parseString(withPlurals(src));
    expect(errors).toEqual([]);
    const codes = validateLoomModel(toLoomModel(model))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
    expect(codes).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("says the body is { id } and points at getById", async () => {
    const [msg] = await messagesFor(
      `let w = api.widgets.create({ ${FULL} })  expect(w.note).toBeAbsent()`,
    );
    expect(msg).toContain("'w.note'");
    expect(msg).toContain("api.widgets.create(…)");
    expect(msg).toContain("'{ id }'");
    expect(msg).toContain("'api.widgets.getById(w)', then '.note'");
    expect(msg).toContain("'w.id'");
  });

  it("NON-VACUITY: the id reads clean, bound or inline, and the read-back carries the fields", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  let g = api.widgets.getById(w)  expect(g.id).toBe(w.id)  expect(g.note).toBeNull()  let h = api.widgets.getById(api.widgets.create({ ${FULL} }).id)  expect(h.code).toBe("c")`,
      ),
    ).toEqual([]);
  });

  it("an inline getById read is judged like a bound one", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  expect(api.widgets.getById(w).nonesuch).toBe("x")  expect(api.widgets.getById(w).code).toBe("c")`,
      ),
    ).toEqual(["loom.e2e-unknown-response-field"]);
  });
});

describe("e2e payload — the gate defers where it has no ground truth", () => {
  it("says nothing about a body whose verb does not ROUTE", async () => {
    // One mistake, one diagnostic: a body aimed at a route that does not exist
    // has no contract to be measured against.
    expect(await codesFor(`let w = api.widgets.create({ kode: "A" })`, { agg: "Widget" })).toEqual([
      "loom.e2e-unrouted-verb",
    ]);
  });

  it("says nothing about a `find`'s query arguments", async () => {
    // A find's argument is a QUERY string carrying an implicit pagination set
    // (`page`/`pageSize`/`sort`/`dir`) on top of the declared params.
    expect(
      await codesFor(
        `let xs = api.widgets.all({ page: 1, pageSize: 10, sort: "code", dir: "asc" })`,
      ),
    ).toEqual([]);
  });

  it("says nothing about a body that is not an object literal", async () => {
    expect(
      await codesFor(
        `let w = api.widgets.create({ ${FULL} })  let g = api.widgets.getById(w)  api.widgets.applyDiscount(w, g)`,
      ),
    ).toEqual([]);
  });
});

// The read shapes the payload gate used to skip: a projection row read
// (`byKey`), a getById read on an `extends` subtype, the `all({…})` query keys
// and the projection read arity.  Each one validated `0 error(s)` and then ran
// against `undefined` / the default page / a request with its argument
// dropped.
const readSys = (body: string) =>
  bindUiApis(`
  system S {
    subdomain D { context C has handlers {
      event Placed { orderId: Widget id  qty: int }
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent, has crud { creditLimit: int }
      aggregate Widget is optimisticallyConcurrent, has crud { code: string }
      projection Overview keyed by orderId {
        orderId: Widget id
        total: int
        on(e: Placed) { total := total + e.qty }
      }
    } }
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
    deployable d { platform: node, contexts: [C], dataSources: [st], port: 4000, serves: none
}
    test e2e "t" against d {
      let w = api.widgets.create({ code: "W" })
      ${body}
    }
  }`);

async function readCodes(body: string): Promise<string[]> {
  const { model, errors } = await parseString(withPlurals(readSys(body)));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(model))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "<uncoded>");
}

describe("e2e reads — a projection's byKey row", () => {
  it("refuses a field the row does not carry, bound or inline", async () => {
    expect(await readCodes(`let b = api.overview.byKey(w)  expect(b.totl).toBe(0)`)).toEqual([
      "loom.e2e-unknown-response-field",
    ]);
    expect(await readCodes(`expect(api.overview.byKey(w).totl).toBe(0)`)).toEqual([
      "loom.e2e-unknown-response-field",
    ]);
  });

  it("NON-VACUITY: the key and every state field read clean; a list read is not judged", async () => {
    expect(
      await readCodes(
        `let b = api.overview.byKey(w)  expect(b.total).toBe(0)  expect(b.orderId).toBe(w.id)  let bs = api.overview.list()  expect(bs.length).toBe(1)`,
      ),
    ).toEqual([]);
  });
});

describe("e2e reads — a getById on an `extends` subtype", () => {
  it("refuses a field neither the subtype nor its base declares", async () => {
    expect(
      await readCodes(
        `let c = api.customers.create({ name: "A", creditLimit: 1 })  let g = api.customers.getById(c)  expect(g.nmae).toBe("A")`,
      ),
    ).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("NON-VACUITY: an inherited field and an own field both read clean", async () => {
    expect(
      await readCodes(
        `let c = api.customers.create({ name: "A", creditLimit: 1 })  let g = api.customers.getById(c)  expect(g.name).toBe("A")  expect(g.creditLimit).toBe(1)`,
      ),
    ).toEqual([]);
  });
});

describe("e2e reads — the all({…}) query keys", () => {
  it("refuses a key the list route does not read", async () => {
    expect(await readCodes(`let ws = api.widgets.all({ pgae: 2 })`)).toEqual([
      "loom.e2e-unknown-query-key",
    ]);
  });

  it("NON-VACUITY: the whole pagination set, and no argument at all, read clean", async () => {
    expect(
      await readCodes(
        `let ws = api.widgets.all({ page: 1, pageSize: 10, sort: "code", dir: "asc" })  let all = api.widgets.all()`,
      ),
    ).toEqual([]);
  });
});

describe("e2e reads — projection read arity", () => {
  it("refuses an argument to list() — the renderer drops it", async () => {
    expect(await readCodes(`let bs = api.overview.list(w)`)).toEqual([
      "loom.e2e-projection-read-arity",
    ]);
  });

  it("refuses byKey() with no key — the renderer cannot address a row", async () => {
    expect(await readCodes(`let b = api.overview.byKey()`)).toEqual([
      "loom.e2e-projection-read-arity",
    ]);
  });
});

const MADE = `let w = api.widgets.create({ ${FULL} })`;

describe("e2e payload — a missing required operation parameter", () => {
  it("refuses an empty body and no body, which would 422 before the rule under test", async () => {
    expect(
      await codesFor(`${MADE}  expect(api.widgets.applyDiscount(w, { })).toThrow(422)`),
    ).toEqual(["loom.e2e-missing-required-field"]);
    expect(await codesFor(`${MADE}  api.widgets.applyDiscount(w)`)).toEqual([
      "loom.e2e-missing-required-field",
    ]);
    const [msg] = await messagesFor(`${MADE}  api.widgets.applyDiscount(w)`);
    expect(msg).toContain("'api.widgets.applyDiscount(…)' omits 'amount'");
  });

  it("refuses a create with no body at all", async () => {
    expect(await codesFor("let w = api.widgets.create()")).toEqual([
      "loom.e2e-missing-required-field",
    ]);
  });

  it("NON-VACUITY: an optional parameter and a merge-patch update may be omitted", async () => {
    const extra = "operation annotate(text: string?) { note := text }";
    expect(await codesFor(`${MADE}  api.widgets.annotate(w)`, { extra })).toEqual([]);
    expect(await codesFor(`${MADE}  api.widgets.update(w, { qty: 2 })`)).toEqual([]);
  });
});

describe("e2e calls — an argument the request never carries", () => {
  it("refuses a surplus argument of a create and of a read", async () => {
    expect(await codesFor(`let w = api.widgets.create({ ${FULL} }, 7)`)).toEqual([
      "loom.e2e-call-arity",
    ]);
    expect(await codesFor(`${MADE}  let r = api.widgets.getById(w, 3)`)).toEqual([
      "loom.e2e-call-arity",
    ]);
    expect(await codesFor("let l = api.widgets.all({ page: 1 }, 2)")).toEqual([
      "loom.e2e-call-arity",
    ]);
  });

  it("refuses a read with no id", async () => {
    expect(await codesFor("let r = api.widgets.getById()")).toEqual(["loom.e2e-call-arity"]);
  });

  it("refuses a page object of no row", async () => {
    const ui = async (call: string) => {
      const { model, errors } = await parseString(`
        system S {
          subdomain D { context C has handlers {
            aggregate Bin has crud { n: int  operation bump() { n := n + 1 } }
          } }
          api A has routes(of: D)
          ui W has scaffold(subdomains: [D], api: [A]) { }
          storage pg { type: postgres }
          resource st { for: C, kind: state, use: pg }
          deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
          deployable w { platform: web, design: shadcn, targets: d, ui: W { A: d }, port: 4001 }
          test e2e "t" against w { let b = ui.bins.create({ n: 1 })  ${call} }
        }
        language Domain { term Bin { plural: Bins } }`);
      expect(errors).toEqual([]);
      return validateLoomModel(toLoomModel(model))
        .filter((d) => d.severity === "error")
        .map((d) => d.code);
    };
    expect(await ui("let r = ui.bins.getById(b)  ui.bins.bump(b)")).toEqual([]);
    expect(await ui("let r = ui.bins.getById()")).toEqual(["loom.e2e-call-arity"]);
    expect(await ui("ui.bins.bump()")).toEqual(["loom.e2e-call-arity"]);
  });

  it("NON-VACUITY: the declared shapes are clean", async () => {
    expect(
      await codesFor(`${MADE}  let r = api.widgets.getById(w)  let l = api.widgets.all()`),
    ).toEqual([]);
  });
});

describe("e2e calls — a status the rejection can never carry", () => {
  it("refuses a status outside the HTTP error range", async () => {
    for (const status of [200, 999]) {
      expect(await codesFor(`${MADE}  expect(api.widgets.getById(w)).toThrow(${status})`)).toEqual([
        "loom.e2e-impossible-status",
      ]);
    }
  });

  it("refuses 404 for an id that is not a UUID, which answers 422", async () => {
    expect(await codesFor(`expect(api.widgets.getById("abc")).toThrow(404)`)).toEqual([
      "loom.e2e-impossible-status",
    ]);
    expect(await codesFor(`expect(api.widgets.touch("abc")).toThrow(404)`)).toEqual([
      "loom.e2e-impossible-status",
    ]);
  });

  it("NON-VACUITY: a well-formed missing id, and the 422 of a malformed one", async () => {
    const none = "00000000-0000-0000-0000-000000000000";
    expect(await codesFor(`expect(api.widgets.getById("${none}")).toThrow(404)`)).toEqual([]);
    expect(await codesFor(`expect(api.widgets.getById("abc")).toThrow(422)`)).toEqual([]);
  });
});
