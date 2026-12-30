// Which statements of a canonical `create` / `destroy` body run.
//
// A `create` body runs whole on the new row (`createBodyStatements`,
// src/ir/util/op-gates.ts).  An assignment that restates what the factory has
// stored is left out, and `createBodyWrites` tells a body that changes the row
// from one that only checks and announces.  A `destroy` body renders its
// `requires` gate and nothing else, and the rest is a named error rather than
// a statement that silently does not run.  What a gate may READ is enforced
// separately (`loom.lifecycle-guard-unreadable`), and an EVENT-SOURCED
// lifecycle guard is refused outright
// (`loom.target-unsupported#lifecycle-guard-event-sourced`).

import { describe, expect, it } from "vitest";
import { createBodyStatements, createBodyWrites } from "../../src/ir/util/op-gates.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { enrichedAggregates } from "../_helpers/ir.js";

const CODE = "loom.lifecycle-body-dropped";

// #2536's `loom.guard-principal-without-auth` requires a principal-reading
// guard to have the auth module that supplies `currentUser` — so the wrapper
// carries the same minimal auth block that validator's own tests use.
const wrap = (agg: string): string => `
system P {
  roles { admin }
  user { role: string }
  auth { oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain D {
    context Orders has handlers {
      enum Priority { low  high }
      valueObject Cost { amount: decimal  currency: string }
${agg}
    }
  }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] auth: required port: 3000  serves: none }
}
`;

// The principal-guard cases need a legal principal: `loom.guard-principal-
// without-auth` (its own suite) refuses `requires currentUser…` on an
// auth-less deployable, so these two fixtures declare the auth the guard
// reads.
const wrapWithAuth = (agg: string): string => `
system P {
  roles { admin }
  user { role: string }
  auth { oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain D {
    context Orders has handlers {
      enum Priority { low  high }
      valueObject Cost { amount: decimal  currency: string }
${agg}
      policy { read Order requires true }
    }
  }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] auth: required port: 3000  serves: none }
}
`;

async function codesFor(agg: string): Promise<string[]> {
  const diags = validateLoomModel(await buildLoomModel(wrap(agg)));
  return diags.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

async function codesForWithAuth(agg: string): Promise<string[]> {
  const diags = validateLoomModel(await buildLoomModel(wrapWithAuth(agg)));
  return diags.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

/** The kinds of the create body's statements that run, and of those that write. */
async function createBody(agg: string): Promise<{ runs: string[]; writes: string[] }> {
  const loom = await buildLoomModel(wrap(agg));
  expect(validateLoomModel(loom).map((d) => d.code)).not.toContain(CODE);
  const order = enrichedAggregates(loom).find((a) => a.name === "Order")!;
  return {
    runs: createBodyStatements(order).map((s) => s.kind),
    writes: createBodyWrites(order).map((s) => s.kind),
  };
}

const NOTHING = { runs: [], writes: [] };

describe("validator — the lifecycle body no backend renders", () => {
  it("ACCEPTS a `requires` in a state-based create — the gate is emitted now", async () => {
    // The inverse of what this test asserted before M-T3.16 step 5.  Keeping the
    // drop-report would make the emitted gate unreachable from any valid source,
    // which is the same "the source and the runtime disagree" failure in the
    // other direction.
    const codes = await codesForWithAuth(`
      aggregate Order {
        code: string
        create(code: string) requires currentUser.role == admin {
          code := code
        }
      }`);
    expect(codes).not.toContain(CODE);
    expect(codes).toEqual([]);
  });

  it("ACCEPTS a `requires` in a destroy that reads the loaded row", async () => {
    // The destroy gate runs after the by-id load every backend already performs,
    // so `this` IS a legitimate receiver there (unlike in a create).
    const codes = await codesForWithAuth(`
      aggregate Order {
        code: string
        status: string
        destroy() requires currentUser.role == admin and status == "draft" { }
      }`);
    expect(codes).toEqual([]);
  });

  it("names the consequence, not just the fact", async () => {
    const diags = validateLoomModel(
      await buildLoomModel(
        wrap(`
      aggregate Order {
        code: string
        destroy() {
          precondition code.length > 0
        }
      }`),
      ),
    );
    const d = diags.find((x) => x.code === CODE);
    // An author who reaches this needs to know the guard is not merely
    // undeclared but not RUNNING.
    expect(d?.message).toMatch(/unchecked/);
    expect(d?.message).toMatch(/operation/);
  });

  it("ACCEPTS a create's `precondition`, `emit` and `let` — the body renders them", async () => {
    const codes = await codesFor(`
      event Placed { order: Order id, code: string }
      aggregate Order {
        code: string
        create(code: string) {
          let trimmed = code
          precondition codeRequired: trimmed.length > 0
          emit Placed { order: id, code: code }
        }
      }`);
    expect(codes).not.toContain(CODE);
  });

  it("still rejects a `precondition` / `emit` in a DESTROY — that body is NOT rendered", async () => {
    const codes = await codesFor(`
      event Gone { order: Order id }
      aggregate Order {
        code: string
        destroy() {
          precondition code.length > 0
          emit Gone { order: id }
        }
      }`);
    expect(codes.filter((c) => c === CODE).length).toBe(2);
  });

  it("runs a computed assignment in a create", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        note: string = "none"
        create(code: string) {
          note := code
        }
      }`);
    expect(body).toEqual({ runs: ["assign"], writes: ["assign"] });
  });

  it("refuses an EVENT-SOURCED lifecycle guard by its own name", async () => {
    // Its body renders into the domain `_init`, which has no principal in
    // scope: `currentUser` is a free identifier there, so the guard does not
    // deny — it does not compile.  Naming it keeps the state-based emission
    // from resting on a false premise about the ES path.
    const codes = await codesFor(`
      event Opened { order: Order id }
      aggregate Order persistedAs: eventLog {
        code: string
        create(code: string) requires currentUser.role == admin {
          emit Opened { order: id }
        }
        apply(e: Opened) { }
      }`);
    expect(codes).toContain("loom.target-unsupported");
  });

  it("runs an assignment to a required field the parameters leave out", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        status: string
        create(code: string) {
          code := code
          status := "New"
        }
      }`);
    expect(body.runs).toEqual(["assign"]);
  });

  it("leaves out `field := <same-named param>` — the input already supplies it", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        status: string
        create(code: string, status: string) {
          code := code
          status := status
        }
      }`);
    expect(body).toEqual(NOTHING);
  });

  it("runs it after a statement that changed the row", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        create(code: string) {
          if code == "a" { code := "x" }
          code := code
        }
      }`);
    expect(body.runs).toEqual(["if", "assign"]);
  });

  it("leaves out a literal that matches the FIELD's declared default", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        status: string = "New"
        create(code: string) {
          code := code
          status := "New"
        }
      }`);
    expect(body).toEqual(NOTHING);
  });

  it("exempts an event-sourced create — that path IS rendered", async () => {
    // `agg.creates[0]` drives the ES command path, which emits the body.
    // Gating it would reject working code.
    const codes = await codesFor(`
      event Opened { order: Order id }
      aggregate Order persistedAs: eventLog {
        code: string
        create(code: string) {
          emit Opened { order: id }
        }
        apply(e: Opened) { }
      }`);
    expect(codes).not.toContain(CODE);
  });

  it("runs an assignment from a `let` that merely SHADOWS the field name", async () => {
    // Only a PARAM of the field's name restates the input.
    const body = await createBody(`
      aggregate Order {
        code: string
        total: int
        create(code: string, qty: int) {
          let total = qty * 2
          code := code
          total := total
        }
      }`);
    expect(body).toEqual({ runs: ["let", "assign"], writes: ["assign"] });
  });

  it("runs a collection mutation in a create, and a call in a branch", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        tags: string[]
        create(code: string, tag: string) {
          code := code
          tags += tag
          if tag == "x" { note(tag) }
        }
        private operation note(t: string) { tags += t }
      }`);
    expect(body.writes).toEqual(["add", "if"]);
  });

  it("reports every statement of a destroy body but its gate", async () => {
    const codes = await codesFor(`
      aggregate Order {
        code: string
        tags: string[]
        destroy() { code := "x"  tags += "y"  if code == "x" { code := "z" } }
      }`);
    expect(codes.filter((c) => c === CODE).length).toBe(3);
  });

  it("leaves out an ENUM / VO / differently-spelled numeric default restated in the body", async () => {
    for (const agg of [
      `aggregate Order {
        code: string
        priority: Priority = Priority.low
        create(code: string) { code := code  priority := Priority.low }
      }`,
      `aggregate Order {
        code: string
        total: decimal = 0
        create(code: string) { code := code  total := 0.0 }
      }`,
      `aggregate Order {
        code: string
        total: Cost = Cost { amount: 0, currency: "USD" }
        create(code: string) { code := code  total := Cost { amount: 0, currency: "USD" } }
      }`,
    ]) {
      expect(await createBody(agg), agg).toEqual(NOTHING);
    }
  });

  it("runs an assignment whose value DIFFERS from the field default", async () => {
    const body = await createBody(`
      aggregate Order {
        code: string
        total: int = 0
        create(code: string) { code := code  total := 7 }
      }`);
    expect(body.runs).toEqual(["assign"]);
  });
});
