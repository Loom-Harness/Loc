// -------------------------------------------------------------------------
// M-T5.34 / #2864 D6, fleet-plan decision D-2 —
// `loom.entity-part-param-unsupported`.
//
// An entity-part-typed parameter on a public action has no wire
// materialization on any backend (node emits `z.array(z.unknown())` + an
// identity map; dotnet/java/python don't compile).  D-2 rejects it rather than
// guessing at the replace-vs-merge identity question in an emitter.
//
// The tests below pin the REJECTION and, just as importantly, all three
// boundaries — because each one was verified against the emitters rather than
// assumed, and a widened gate here would break working models.
// -------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

const CODE = "loom.entity-part-param-unsupported";

async function codesFor(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
}

async function messageFor(source: string): Promise<string> {
  const { model } = await parseString(source, { validate: false });
  return (
    validateLoomModel(enrichLoomModel(lowerModel(model))).find((d) => d.code === CODE)?.message ??
    ""
  );
}

const wrap = (ctxBody: string) => `
system S {
  subdomain D { context Ops {
${ctxBody}
  } }
}`;

const entityCollectionParam = wrap(`
    aggregate Order {
      ref: string
      lines: Line[]
      entity Line { sku: string  qty: int }
      operation replaceLines(newLines: Line[]) { lines := newLines }
    }`);

// The alternative the diagnostic recommends.  Verified on fresh main to emit
// `z.array(LineSchema)` + `new Line(e.sku, e.qty)` — i.e. the advice works.
const valueObjectParam = wrap(`
    valueObject Line { sku: string  qty: int }
    aggregate Order {
      ref: string
      lines: Line[]
      operation replaceLines(newLines: Line[]) { lines := newLines }
    }`);

describe("loom.entity-part-param-unsupported", () => {
  it("rejects an entity-part COLLECTION parameter", async () => {
    expect(await codesFor(entityCollectionParam)).toContain(CODE);
  });

  it("rejects a SCALAR entity-part parameter too", async () => {
    const scalar = wrap(`
    aggregate Order {
      ref: string
      head: Head
      entity Head { note: string }
      operation setHead(h: Head) { head := h }
    }`);
    expect(await codesFor(scalar)).toContain(CODE);
  });

  it("the value-object spelling — the advice the message gives — passes", async () => {
    expect(await codesFor(valueObjectParam)).not.toContain(CODE);
  });

  it("points at the value-object alternative by name", async () => {
    const msg = await messageFor(entityCollectionParam);
    expect(msg).toContain("valueObject");
    expect(msg).toContain("Line");
    expect(msg).toContain("newLines");
  });

  // --- the three boundaries, each verified against the emitters -----------

  it("BOUNDARY: a `private` operation never crosses the wire, so it is not judged", async () => {
    const priv = wrap(`
    aggregate Order {
      ref: string
      lines: Line[]
      entity Line { sku: string  qty: int }
      private operation replaceLines(newLines: Line[]) { lines := newLines }
    }`);
    expect(await codesFor(priv)).not.toContain(CODE);
  });

  it("catches a part only the create body reads", async () => {
    const create = wrap(`
    aggregate Order {
      ref: string
      contains lines: Line[]
      entity Line { sku: string  qty: int }
      create(ref: string, first: Line) { let l = first }
    }`);
    expect(await codesFor(create)).toContain(CODE);
  });

  it("BOUNDARY: a create parameter that sets a field follows the field", async () => {
    // A field holding parts already emits `<Part>Response` on the create input.
    const create = wrap(`
    aggregate Order {
      ref: string
      lines: Line[]
      entity Line { sku: string  qty: int }
      create(ref: string, lines: Line[]) { }
    }`);
    expect(await codesFor(create)).not.toContain(CODE);
  });

  it("BOUNDARY: a payload/command param also lowers to `entity` and must NOT be caught", async () => {
    // #2886 emits wire types for payload-typed params; they need no ruling.
    // The discriminator is "the name is an entity PART of the aggregate".
    const payload = wrap(`
    command Reprice { factor: int }
    aggregate Order {
      ref: string
      total: int
      operation reprice(c: Reprice) { total := total * c.factor }
    }`);
    expect(await codesFor(payload)).not.toContain(CODE);
  });

  it("an aggregate with parts but no part-typed parameter is untouched", async () => {
    const clean = wrap(`
    aggregate Order {
      ref: string
      lines: Line[]
      entity Line { sku: string  qty: int }
      operation rename(name: string) { ref := name }
    }`);
    expect(await codesFor(clean)).not.toContain(CODE);
  });
});

describe("loom.entity-part-param-unsupported on an action a macro writes", () => {
  const order = (members: string, fields = "ref: string") =>
    wrap(`
    aggregate Order has crud {
      ${fields}
      lines: Line[]
      entity Line { sku: string  qty: int }
      ${members}
    }`);

  async function errorsFor(source: string): Promise<string[]> {
    const { model, errors } = await parseString(source);
    expect(errors).toEqual([]);
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.severity === "error")
      .map((d) => d.message);
  }

  it("names the macro and the declaration that replaces its action", async () => {
    const [message, ...rest] = await errorsFor(order(""));
    expect(rest).toEqual([]);
    expect(message).toContain("'has crud' on 'Order' writes 'Order.update'");
    expect(message).toContain("declare 'operation update(…)' on 'Order' yourself");
    expect(message).toContain("('ref')");
    expect(message).not.toContain("valueObject");
  });

  it("the advised declarations validate, keeping the macro and the entity", async () => {
    const source = order(`operation update(ref: string) { this.ref := ref }
      operation addLine(sku: string, qty: int) { lines += Line { sku: sku, qty: qty } }`);
    expect(await errorsFor(source)).toEqual([]);
  });

  it("leaves the parts out of the `create` the macro writes", async () => {
    const { model } = await parseString(order("operation update() { }"));
    const agg = allContexts(lowerModel(model)).flatMap((c) => c.aggregates)[0]!;
    expect(agg.creates?.[0]?.params.map((p) => p.name)).toEqual(["ref"]);
  });

  it("advises an empty `update` when the parts are the only fields", async () => {
    const [message] = await errorsFor(order("", ""));
    expect(message).toContain("none: 'operation update() { }'");
    expect(await errorsFor(order("operation update() { }", ""))).toEqual([]);
  });
});
