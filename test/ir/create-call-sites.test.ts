// `Agg.create({ … })` CALL-SITE validation
// (`loom.create-call-not-constructible`, `loom.create-call-missing-field`).
//
// Nothing validated the call site against the factory it calls, so two shapes
// reached the emitted project and failed its OWN compiler.
//
// 1. An invariant over a CONTAINED collection makes the aggregate
//    non-constructible (`isConstructible`, `src/ir/enrich/wire-projection.ts`)
//    and every backend then correctly emits no `static create(...)` — while the
//    unit-test emitter and the workflow emitter kept emitting the call:
//
//      domain/order.test.ts(7,21): TS2551: Property 'create' does not exist on
//        type 'typeof Order'. Did you mean '_create'?
//      http/workflows.ts(46,23):   (the same)
//
//    Deleting the one invariant makes it compile.
//
// 2. A call site that omits a REQUIRED create-input field:
//
//      domain/part.test.ts(8,27): TS2345: Property 'binCode' is missing in type
//        '{ sku: string; onHand: number; }' but required in type
//        '{ sku: string; binCode: string; onHand: number; }'.
//
// The gate calls `isConstructible` / `buildCreateInput` — the SAME functions
// the emitters gate on — rather than re-deriving the contract, so it cannot
// drift away from what is emitted.  (The WORKFLOW half of case 2 was already
// covered by `loom.workflow-create-missing-field`; case 1 was covered nowhere,
// and case 2 was covered nowhere outside a workflow body.)

import { describe, expect, it } from "vitest";
import { isAdvisoryCode } from "../../src/diagnostics/advisory.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { diagText } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/index.js";

async function codesFor(body: string): Promise<string[]> {
  const { model } = await parseString(
    `system S { subdomain M { context C {
${body}
    }}}`,
    { validate: false },
  );
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
}

/** Every diagnostic the IR validator raises, minus the advisory
 *  `Suggestions:` channel.  The zero-diagnostic assertions below mean "this
 *  model is well formed", and an advisory is not a verdict on that — the
 *  fixtures here declare aggregates no route constructs (they are built from
 *  a `test` block), which is exactly what `loom.aggregate-not-constructible`
 *  says out loud. */
async function diagsFor(body: string) {
  const { model } = await parseString(
    `system S { subdomain M { context C {
${body}
    }}}`,
    { validate: false },
  );
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => !isAdvisoryCode(d.code),
  );
}

/** The repro: one invariant over a containment removes the factory. */
const NON_CONSTRUCTIBLE = `
      aggregate Order {
        currency: string
        contains lines: Line[]
        derived display: string = currency
        invariant lines.all(l => l.currency == currency)
        entity Line { currency: string }
        test "an order can be built" {
          let o = Order.create(currency: "EUR")
          expect(o.display).toBe("EUR")
        }
      }
      workflow openOrder {
        create(currency: string) { let o = Order.create(currency: currency) }
      }`;

describe("Agg.create({…}) call sites", () => {
  it("refuses a create call on a NON-CONSTRUCTIBLE aggregate, in a test body", async () => {
    const diags = await diagsFor(NON_CONSTRUCTIBLE);
    const hits = diags.filter((d) => d.code === "loom.create-call-not-constructible");
    expect(
      hits.some((d) => d.source.includes("an order can be built")),
      JSON.stringify(
        diags.map((d) => `${d.code} @ ${d.source}`),
        null,
        1,
      ),
    ).toBe(true);
  });

  it("refuses it in a WORKFLOW body too — the second emitter that kept calling it", async () => {
    const diags = await diagsFor(NON_CONSTRUCTIBLE);
    const hits = diags.filter((d) => d.code === "loom.create-call-not-constructible");
    expect(
      hits.some((d) => d.source.includes("openOrder")),
      JSON.stringify(
        diags.map((d) => `${d.code} @ ${d.source}`),
        null,
        1,
      ),
    ).toBe(true);
  });

  it("names the invariant that removed the factory", async () => {
    // The emitted `tsc` error can only say "no such property"; the blocking
    // invariant is the line the author actually has to change.
    const diags = await diagsFor(NON_CONSTRUCTIBLE);
    const hit = diags.find((d) => d.code === "loom.create-call-not-constructible");
    expect(hit?.message).toContain("lines.all(l => l.currency == currency)");
  });

  it("refuses a create call that omits a required create-input field", async () => {
    const codes = await codesFor(`
      aggregate Part {
        sku: string
        binCode: string
        onHand: int
        derived display: string = sku
        test "part is built" {
          let p = Part.create(sku: "a", onHand: 1)
          expect(p.display).toBe("a")
        }
      }
     `);
    expect(codes).toContain("loom.create-call-missing-field");
  });

  it("does NOT count an optional / defaulted / bare-bool field as required", async () => {
    // The required-set rule is `isRequiredCreateInput`, not "non-null": an
    // optional field, an `= default`, and a bare `bool` (implicit `false`) are
    // all omittable.  Re-deriving that by hand is exactly the drift this gate
    // exists to avoid, so it has to be asserted.
    const codes = await codesFor(`
      aggregate Widget {
        sku: string
        note: string?
        colour: string = "red"
        active: bool
        derived display: string = sku
        test "widget is built" {
          let w = Widget.create(sku: "a")
          expect(w.display).toBe("a")
        }
      }
     `);
    expect(codes).not.toContain("loom.create-call-missing-field");
  });

  // NON-VACUITY -------------------------------------------------------------

  it("accepts a complete create call on a constructible aggregate with ZERO diagnostics", async () => {
    const diags = await diagsFor(`
      aggregate Part {
        sku: string
        binCode: string
        onHand: int
        derived display: string = sku
        test "part is built" {
          let p = Part.create(sku: "a", binCode: "B1", onHand: 1)
          expect(p.display).toBe("a")
        }
      }
      command Stock { sku: string }
      commandHandler stock(cmd: Stock) { let p = Part.create(sku: cmd.sku, binCode: "B1", onHand: 0) }`);
    expect(
      diags.map((d) => `${d.code} @ ${d.source}: ${d.message}`),
      "a well-formed model must produce nothing",
    ).toEqual([]);
  });

  it("stays quiet when the same aggregate keeps its create despite an invariant", async () => {
    // An invariant satisfiable from the create input alone does NOT remove the
    // factory — so the call site is fine and the gate must not fire.
    const diags = await diagsFor(`
      aggregate Order {
        currency: string
        qty: int
        derived display: string = currency
        invariant qty > 0
        test "an order can be built" {
          let o = Order.create(currency: "EUR", qty: 1)
          expect(o.display).toBe("EUR")
        }
      }
     `);
    expect(diags.map((d) => `${d.code} @ ${d.source}`)).toEqual([]);
  });
});

// A `factory-let` NESTED in an `if let` branch / a `for` body (claims eval D5).
// The workflow arm of this gate only ran on a body's TOP-LEVEL statements, so
// the eval's `fileClaim` — which builds `Claim` inside `if let terms = … { }` —
// validated clean and node emitted `Claim.create(…)` against a class with no
// factory (TS2551).  `Claim` is non-constructible because its invariant reads
// the `protected` field `reportedAt`.
describe("Agg.create({…}) nested in a workflow branch (claims eval D5)", () => {
  const CLAIM = `
      aggregate Rep {
        pid: string
        active: bool
        operation off() { active := false }
      }
      criterion ForPid(p: string) of Rep = pid == p
      aggregate Claim {
        lossDate: datetime
        protected reportedAt: datetime
        description: string
        invariant description.length >= 10
        invariant lossDate <= reportedAt
        operation touch() { description := description }
      }
     `;

  it("refuses it inside an `if let` branch", async () => {
    const diags = await diagsFor(`${CLAIM}
      workflow fileClaim {
        create(pid: string, lossDate: datetime, description: string) {
          if let r = Rep.find(ForPid(pid)) {
            let c = Claim.create(lossDate: lossDate, description: description)
          } else {
            precondition unknownRule: false
          }
        }
      }`);
    const hits = diags.filter((d) => d.code === "loom.create-call-not-constructible");
    expect(hits.map((d) => d.source)).toEqual(["C/fileClaim"]);
  });

  it("refuses it inside a `for` body, one level further down", async () => {
    const diags = await diagsFor(`${CLAIM}
      retrieval Active of Rep { where active }
      workflow fileAll {
        create(lossDate: datetime, description: string) {
          let rs = Rep.all(Active)
          for r in rs {
            if let x = Rep.find(ForPid(r.pid)) {
              let c = Claim.create(lossDate: lossDate, description: description)
            }
          }
        }
      }`);
    expect(diags.map((d) => d.code)).toContain("loom.create-call-not-constructible");
  });

  it("names ONLY the invariant that blocks construction", async () => {
    const diags = await diagsFor(`${CLAIM}
      workflow fileClaim {
        create(lossDate: datetime, description: string) {
          let c = Claim.create(lossDate: lossDate, description: description)
        }
      }`);
    const hit = diags.find((d) => d.code === "loom.create-call-not-constructible");
    expect(hit?.message).toContain("`lossDate <= reportedAt`");
    // `description.length >= 10` reads only create input — it never blocked.
    expect(hit?.message).not.toContain("description.length");
  });

  it("still checks the field contract of a nested call on a constructible aggregate", async () => {
    const diags = await diagsFor(`
      aggregate Rep {
        pid: string
        active: bool
        operation off() { active := false }
      }
      criterion ForPid(p: string) of Rep = pid == p
      aggregate Note { text: string  owner: string  operation touch() { text := text } }
      workflow jot {
        create(pid: string) {
          if let r = Rep.find(ForPid(pid)) {
            let n = Note.create(text: "x")
          }
        }
      }`);
    expect(diags.map((d) => d.code)).toContain("loom.workflow-create-missing-field");
  });
});

// A command / query handler body owes the factory the same contract a workflow
// body does: an omitted required field type-checks against no factory input.
describe("Agg.create({…}) in a command handler", () => {
  const handler = (args: string) => `
      aggregate Car { doors: int  color: string  note: string?  create(doors: int, color: string) { } }
      command MakeCar { n: int }
      commandHandler MakeCarH(cmd: MakeCar): Car id {
        let c = Car.create(${args})
        return c.id
      }`;

  it("refuses an omitted required field", async () => {
    const codes = await codesFor(handler("doors: cmd.n"));
    expect(codes).toContain("loom.workflow-create-missing-field");
  });

  it("admits a call that supplies every required field", async () => {
    const codes = await codesFor(handler(`doors: cmd.n, color: "red"`));
    expect(codes.filter((c) => c.startsWith("loom.workflow-create"))).toEqual([]);
  });
});

// An aggregate `emit` constructs the event record, so a required field left out
// has no value; an optional one is filled with `null` at lowering.
describe("emit that omits an event field", () => {
  const emit = (fields: string) => `system S { subdomain M { context C {
    event Shipped { a: As id  note: string  memo: string? }
    aggregate As { x: int  operation ship() { emit Shipped { ${fields} } } }
  }}}`;
  const hits = async (fields: string) =>
    (await parseString(emit(fields))).diagnostics.filter((d) =>
      diagText(d).includes("Event field"),
    );

  it("is an error for a required field", async () => {
    const found = await hits("a: id");
    expect(found.map((d) => [d.severity, diagText(d).includes("'note'")])).toEqual([[1, true]]);
  });

  it("is silent for an optional one", async () => {
    expect(await hits(`a: id, note: "n"`)).toEqual([]);
  });
});
