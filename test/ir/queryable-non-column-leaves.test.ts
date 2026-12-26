// Three ExprIR leaves the queryable gate ADMITTED and no query renderer emits
// — wave CR1 packet CR1-f, audit row P0-2b.
//
// THE CRASH THIS CLOSES.  `firstNonQueryableNode` is the oracle every
// find / criterion / projection predicate passes before a backend renders it,
// and it listed `this` and `id` beside `literal` as unconditionally queryable
// and let a `duration` node through on its own amount.  None of the five query
// renderers has an arm for any of them.  Measured on the pre-fix HEAD, each of
// the three fixtures below printed
//
//   0 error(s), 0 warning(s).
//
// from `ddd parse` and then aborted `ddd generate system` with
//
//   QueryEmissionRefusal: drizzle-predicate: where-clause for find 'byId2' on
//   'Customer' is outside the declared query-emission vocabulary — the IR
//   validator should have rejected this filter before codegen reached it.
//     { code: 'loom.query-emission-invalid', mode: 'drizzle-predicate' }
//
// — the code whose own doc comment says reaching it "is a validator gap or a
// compiler bug, never a user mistake".  So the gap was in this oracle, and the
// fix is a refusal there rather than five new renderer arms: `where id == q`
// is a feature nobody has built (the primary key is not addressable in a
// predicate on ANY backend), and `where this == q` / `where days(7) ==
// days(3)` are not predicates a SQL dialect can express at all.
//
// MUTATION PROOF (CLAUDE.md — a green first run proves nothing): restore any
// one of the three arms in `src/ir/validate/checks/shared.ts` to its pre-fix
// shape and the matching `it(...)` below fails with
//
//   AssertionError: expected [] to contain 'loom.find-where-not-queryable'
//
// The CONTROL is the other half: `this.dueDate < q + days(2)` — the A5
// temporal shape the `duration` arm exists for — must still validate AND still
// generate, or the refusal would have closed a crash by deleting a working
// feature.  It is exercised through the emitter, not just the validator,
// because that is where the crash lived.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { criterionReadOfFind } from "../_helpers/criterion-read.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";

/** The predicate a census row spells as a find, as the criterion read that
 *  carries it now. */
const read = (find: string) => criterionReadOfFind(find, "Customer", "Customers");

function sys(find: string): string {
  return `
system Shop {
  subdomain S { context Sales has handlers {
    aggregate Customer has crud {
      name: string
      dueDate: datetime
    }
    ${read(find).members}
  } }
  api SalesApi has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Sales]
    dataSources: [st]
    serves: SalesApi
    port: 4000
  }
}

language Domain { term Customer { plural: Customers } }
`;
}

async function errorCodes(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  // `validate: false` yields NO diagnostics, so destructuring `errors` here and
  // guarding on it is an assertion that cannot fail (main's
  // `vacuous-parse-assertion.test.ts` catches exactly that).  `parseErrorsOf`
  // reads the PARSER's own errors, which is what the guard meant to check.
  const parseErrors = parseErrorsOf(source);
  if (parseErrors.length > 0)
    throw new Error(`fixture has parse errors:\n${parseErrors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "<no code>");
}

/** The three shapes, each with the leaf it is here for. */
const REFUSED: ReadonlyArray<{ leaf: string; find: string; says: RegExp }> = [
  {
    leaf: "bare `this`",
    find: "find byThis(q: Customer): Customer? where this == q",
    says: /compares COLUMNS/,
  },
  {
    leaf: "bare `id`",
    find: "find byId2(q: Customer id): Customer? where id == q",
    says: /primary-key column/,
  },
  {
    leaf: "a standalone `duration` constructor",
    find: "find byDur(): Customer? where days(7) == days(3)",
    says: /outside a 'datetime ± days\(n\)' comparison/,
  },
];

describe("queryable gate — leaves no query renderer emits are refused, not crashed on", () => {
  for (const { leaf, find, says } of REFUSED) {
    it(`${leaf} in a criterion a read runs is refused by loom.retrieval-where-not-queryable`, async () => {
      expect(await errorCodes(sys(find))).toContain("loom.retrieval-where-not-queryable");
    });

    it(`${leaf}: the message names WHY, not just "not queryable"`, async () => {
      const { model } = await parseString(sys(find), { validate: false });
      const text = validateLoomModel(enrichLoomModel(lowerModel(model)))
        .filter((d) => d.code === "loom.retrieval-where-not-queryable")
        .map((d) => d.message)
        .join("\n");
      expect(text).toMatch(says);
    });
  }

  // CONTROL — the A5 temporal shape the `duration` arm was written for. The
  // duration node rides the `binary` arm's destructuring (which recurses into
  // its AMOUNT, never the node), so narrowing the standalone arm must leave it
  // untouched: still queryable, still emitted.
  const TEMPORAL = "find dueBefore(q: datetime): Customer? where this.dueDate < q + days(2)";

  it("control: datetime ± days(n) is still queryable", async () => {
    expect(await errorCodes(sys(TEMPORAL))).toEqual([]);
  });

  it("control: datetime ± days(n) still generates a repository on node", async () => {
    const files = await generateSystemFiles(sys(TEMPORAL));
    const key = [...files.keys()].find((k) => k.endsWith("sales/customer.repository.ts"));
    expect(key, "customer.repository.ts not emitted").toBeDefined();
    // The criterion reifies into the repository module, temporal arithmetic and all.
    expect(files.get(key!)).toContain(
      "lt(schema.customers.dueDate, sql`${q}::timestamptz + make_interval(days => ${2})`)",
    );
  });
});

describe("a whole list stored apart from the table is not a column", () => {
  const model = (type: string, where: string) => `
system Shop {
  subdomain S { context Sales has handlers {
    valueObject Spot { x: int }
    aggregate Tag has crud { name: string }
    aggregate Customer has crud { name: string  spots: Spot[]  tags: Tag id[]  words: string[] }
    criterion By(v: ${type}) of Customer = ${where}
    query L { v: ${type} }
    queryHandler L(q: L): Customer[] { let r = Customer.all(By(q.v))  return r }
  } }
  api SalesApi has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: node contexts: [Sales] dataSources: [st] serves: SalesApi port: 4000 }
}`;

  it.each([
    ["Spot[]", "spots == v"],
    ["Spot[]", "this.spots != v"],
    ["Tag id[]", "tags == v"],
  ])("refuses comparing a whole %s", async (type, where) => {
    expect(await errorCodes(model(type, where))).toContain("loom.retrieval-where-not-queryable");
  });

  it("keeps membership and a list the table holds", async () => {
    expect(await errorCodes(model("Tag id", "tags.contains(v)"))).toEqual([]);
    expect(await errorCodes(model("string[]", "words == v"))).toEqual([]);
  });
});
