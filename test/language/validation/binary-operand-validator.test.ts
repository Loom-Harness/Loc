// Validator coverage for the GENERIC binary operand-compatibility
// rule.  Companion to money-validator.test.ts: that file covers
// the money-specific rules (`money + decimal` etc.); this one
// covers every other invalid combination the same `checkBinaryOperands`
// pass catches now — string + int, bool + decimal, enum comparison,
// VO-vs-non-VO comparison, logical ops on non-bool.
//
// Pre-flip ("every unknown should be an error"), these all silently
// typechecked because the validator's `actual.kind !== "unknown"`
// suppression in `checkDerived` / `checkAssignOrCall` couldn't
// distinguish "I couldn't figure it out" (legitimate cascade) from
// "this expression IS invalid" (operator-semantics rejection).

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

describe("validator — generic invalid arithmetic operands", () => {
  it("`string + int` is admitted (implicit string-concat — see implicit-string-concat.test.ts)", async () => {
    // Updated from the original "rejected" expectation: `string + X`
    // for X in {int, long, decimal, money, bool, enum, X id} is now
    // an admitted implicit conversion (universal across modern
    // `+`-for-concat languages).  The other strict-mode invariants
    // — typed-value coercion across numeric/money boundaries,
    // comparison cross-type, etc. — stay intact.
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          name: string
          age:  int
          derived label: string = name + age
        }
      }
    `);
    expect(errors).toEqual([]);
  });

  it("`bool * decimal` errors", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          flag: bool
          rate: decimal
          derived weird: decimal = flag * rate
        }
      }
    `);
    expect(errors.join("\n")).toMatch(/incompatible operand types/);
  });

  it("`int - string` errors", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          n:   int
          tag: string
          derived gone: int = n - tag
        }
      }
    `);
    expect(errors.join("\n")).toMatch(/incompatible operand types/);
  });

  it("`int + int` and `string + string` (legal) stay clean", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          a: int
          b: int
          x: string
          y: string
          derived sum:    int    = a + b
          derived concat: string = x + y
        }
      }
    `);
    expect(errors).toEqual([]);
  });

  it("numeric widening (`int + decimal`) stays clean", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          n: int
          r: decimal
          derived sum: decimal = n + r
        }
      }
    `);
    expect(errors).toEqual([]);
  });
});

describe("validator — generic invalid comparison operands", () => {
  it("`string == int` errors", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          name: string
          age:  int
          derived bad: bool = name == age
        }
      }
    `);
    expect(errors.join("\n")).toMatch(/cannot compare 'string' with 'int'/);
  });

  it("`bool > int` errors", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          flag: bool
          n:    int
          derived bad: bool = flag > n
        }
      }
    `);
    expect(errors.join("\n")).toMatch(/cannot compare/);
  });

  it("comparing two different enums errors", async () => {
    const { errors } = await parseString(`
      context X {
        enum Colour { Red, Green, Blue }
        enum Shape  { Square, Circle }
        aggregate Foo {
          c: Colour
          s: Shape
          derived bad: bool = c == s
        }
      }
    `);
    expect(errors.join("\n")).toMatch(/cannot compare/);
  });

  it("`int < long` (numeric widening) stays clean", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          a: int
          b: long
          derived less: bool = a < b
        }
      }
    `);
    expect(errors).toEqual([]);
  });

  it("comparing the same enum stays clean", async () => {
    const { errors } = await parseString(`
      context X {
        enum Colour { Red, Green, Blue }
        aggregate Foo {
          c: Colour
          derived isRed: bool = c == Colour.Red
        }
      }
    `);
    expect(errors).toEqual([]);
  });
});

describe("validator — invalid logical operands", () => {
  it("`int && bool` errors", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          n:    int
          flag: bool
          derived bad: bool = n and flag
        }
      }
    `);
    expect(errors.join("\n")).toMatch(/requires boolean operands/);
  });

  it("`bool && bool` stays clean", async () => {
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          a: bool
          b: bool
          derived both: bool = a and b
        }
      }
    `);
    expect(errors).toEqual([]);
  });
});

describe("validator — slot operand rejection", () => {
  // A `slot`-typed component param is opaque JSX; any binary expression
  // mixing it with another type is meaningless and the validator should
  // flag it the same way `string == int` is flagged.  These tests gate
  // the AST-level type system's slot variant against silent misuse.
  it("`string + slot` errors (slot can't be concat'd into a string)", async () => {
    const { errors } = await parseString(`
      system S {
        ui WebApp {
          component Bad(heading: slot) {
            state { label: string = "hi " + heading }
            body: Text { label }
          }
        }
      }
    `);
    expect(errors.join("\n"), errors.join("\n")).toMatch(/incompatible operand types/);
  });

  it("`slot == slot` is admitted (same-type comparison is legal even if odd)", async () => {
    // Both operands are slot → `typesEqual` short-circuits comparable
    // to true.  We don't actively prohibit slot-vs-slot identity
    // because the rule is "operands must be the same type", not
    // "operands must be a domain value type" — and locking that down
    // would constrain a future "rerender-key" pattern.
    const { errors } = await parseString(`
      system S {
        ui WebApp {
          component Same(a: slot, b: slot) {
            state { eq: bool = a == b }
            body: Text { eq }
          }
        }
      }
    `);
    const cmpErrs = errors.filter((e) => /cannot compare/.test(e));
    expect(cmpErrs).toEqual([]);
  });

  it("`slot == string` errors (cross-type comparison)", async () => {
    const { errors } = await parseString(`
      system S {
        ui WebApp {
          component Bad(heading: slot) {
            state { eq: bool = heading == "x" }
            body: Text { eq }
          }
        }
      }
    `);
    expect(errors.join("\n"), errors.join("\n")).toMatch(/cannot compare/);
  });
});

describe("validator — slot member access rejection", () => {
  it("`heading.length` on a slot param emits `loom.slot-member-access`", async () => {
    // Slots are opaque JSX values — they have no addressable
    // members, so `.length` / `.foo` / etc. on a slot-typed ref is
    // a clear type mistake.  The validator emits a precise
    // diagnostic at the member position instead of letting the
    // access silently cascade to `T.unknown`.
    const { errors } = await parseString(`
      system S {
        ui WebApp {
          component Bad(heading: slot) {
            state { len: int = heading.length }
            body: Text { len }
          }
        }
      }
    `);
    expect(errors.join("\n"), errors.join("\n")).toMatch(
      /'length' is not accessible on a slot value/,
    );
  });

  it("legitimate slot use (bare ref, no member access) stays clean", async () => {
    const { errors } = await parseString(`
      system S {
        ui WebApp {
          component Ok(heading: slot) {
            body: Stack { heading }
          }
        }
      }
    `);
    const slotErrs = errors.filter((e) => /slot-member-access/.test(e));
    expect(slotErrs).toEqual([]);
  });
});

describe("validator — cascade prevention", () => {
  it("does NOT duplicate-error when an operand has an upstream resolution failure", async () => {
    // `nonExistent` doesn't resolve — typeOf returns unknown — the
    // ref-resolver already complains.  The binary-operand check
    // should skip (cascade prevention), not emit a second error
    // about "incompatible operand types with unknown".
    const { errors } = await parseString(`
      context X {
        aggregate Foo {
          n: int
          derived broken: int = n + nonExistent
        }
      }
    `);
    // Exactly one error about the unresolved name; nothing about
    // operand types.
    const operandErrors = errors.filter((e) => /incompatible operand types/.test(e));
    expect(operandErrors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// M-FT.4 / field finding F13 — a declaration that shadows an enum case.
//
// `status == Open` reads as an enum comparison.  A criterion (or policy
// function, or helper) named `Open` in the same context resolves the bare name
// to a BOOLEAN and wins, so the author gets
//
//     Operator '==' cannot compare 'Status' with 'bool'
//
// about a line that mentions neither a bool nor the criterion.  The type
// verdict is correct; what was missing is that the enum case is still
// reachable, spelled `Status.Open`.
// ---------------------------------------------------------------------------
describe("validator — a declaration shadowing an enum case", () => {
  const shadowed = (decl: string) => `
    context X {
      enum Status { Open, Done }
      aggregate Task {
        title: string
        status: Status
        operation finish() {
          precondition status == Open
          status := Done
        }
      }
      ${decl}
    }
  `;

  it("names the shadow, the enum, and the qualified form that works", async () => {
    const { errors } = await parseString(
      shadowed(`criterion Open() of Task = this.status != Done`),
    );
    const cmp = errors.filter((e) => /cannot compare/.test(e));
    expect(cmp).toHaveLength(1);
    expect(cmp[0]).toContain("resolves to the criterion 'Open'");
    expect(cmp[0]).toContain("Write 'Status.Open'");
  });

  it("qualifying the case makes it compile — the hint's advice is real", async () => {
    const { errors } = await parseString(
      shadowed(`criterion Open() of Task = this.status != Done`).replace(
        "status == Open",
        "status == Status.Open",
      ),
    );
    expect(errors).toEqual([]);
  });

  it("keeps the plain wording when nothing shadows anything", async () => {
    // The same mismatch reached a different way: no `Open` declaration, so the
    // hint must NOT fire and invent a shadow.
    const { errors } = await parseString(`
      context X {
        aggregate Foo { name: string  age: int  derived bad: bool = name == age }
      }
    `);
    const cmp = errors.filter((e) => /cannot compare/.test(e));
    expect(cmp).toHaveLength(1);
    expect(cmp[0]).toContain("Operands must be the same type");
    expect(cmp[0]).not.toContain("shadows");
  });

  it("fires for a policy function too — the hint is not criterion-specific", async () => {
    const { errors } = await parseString(shadowed(`policy Open(): bool = true`));
    const cmp = errors.filter((e) => /cannot compare/.test(e));
    expect(cmp[0]).toContain("policy function");
  });
});

describe("validator — a role name hidden by something nearer", () => {
  const model = (body: string) => `system S {
  roles { member }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D { context C has handlers {
    aggregate Member { name: string }
    ${body}
  } }
}`;
  const loan = (field: string, op = "", rule = "") =>
    model(`aggregate Loan { ${field}: Member id  who: string  ${op} }
    policy { ${rule} }`);

  it.each([
    [
      "a row rule's `when`, by a field of the row",
      loan(
        "member",
        "",
        "allow local on Loan as l when currentUser.role == member where l.who == currentUser.id",
      ),
      "field",
    ],
    [
      "a gate, by a field",
      loan("member", "operation a() requires member == currentUser.role { who := who }"),
      "field",
    ],
    [
      "a gate, by a parameter",
      loan(
        "lender",
        "operation a(member: Member id) requires currentUser.role != member { who := who }",
      ),
      "parameter",
    ],
  ])("says so in %s", async (_name, source, kind) => {
    const { errors } = await parseString(source);
    const found = errors.filter((e) => e.includes("cannot compare"));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`'member' here is the ${kind} 'member', which hides the role`);
  });

  it("keeps the plain message where no role has the name", async () => {
    const { errors } = await parseString(
      loan("lender", "operation a() requires currentUser.role == lender { who := who }"),
    );
    expect(errors.filter((e) => e.includes("cannot compare"))).toHaveLength(1);
    expect(errors.join()).not.toContain("hides the role");
  });
});

describe("two declarations of one name, from two contexts", () => {
  const model = (members: string) => `
    system S { subdomain D {
      context Directory { published enum Level { low, high }  aggregate Org { name: string } }
      context Shelf {
        enum Level { low, high }
        aggregate Org { name: string }
        aggregate Box {
          own: Org id  there: Directory.Org id  mine: Level  theirs: Directory.Level
          ${members}
        }
      }
    } }`;

  it.each([
    ["derived x: bool = own == there", "'Shelf.Org id' with 'Directory.Org id'"],
    ["derived x: bool = mine == theirs", "'Shelf.Level' with 'Directory.Level'"],
    [
      "other: Directory.Org id?  derived x: bool = own == other",
      "'Shelf.Org id' with 'Directory.Org id?'",
    ],
    [
      "derived x: Directory.Org id = own",
      "type 'Shelf.Org id' but declared type is 'Directory.Org id'",
    ],
  ])("%s: the message names each context", async (members, text) => {
    const { errors } = await parseString(model(members));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(text);
  });

  it("names no context where the names tell the types apart", async () => {
    const { errors } = await parseString(model("derived x: bool = own == mine"));
    expect(errors[0]).toContain("'Org id' with 'Level'");
  });
});
