// IR-validator coverage for `loom.workflow-inline-repository-call` — a
// repository read a workflow / handler body evaluates only on some paths, so
// lowering cannot hoist it into a `let` ahead of its statement
// (`src/ir/lower/hoist-reads.ts`, `src/ir/validate/checks/workflow-checks.ts`).
// The emitted-output half of the hoist is
// `test/generator/handler-expr-repo-read.test.ts`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.workflow-inline-repository-call";

async function hits(handlers: string) {
  const { model, errors } = await parseString(`
    context Shop {
      aggregate Item { sku: string  qty: int  unique (sku) }
      criterion Big(n: int) of Item = this.qty > n
      ${handlers}
    }
  
language Domain { term Item { plural: Items } }
`);
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) => d.code === CODE);
}

describe(CODE, () => {
  it.each([
    [
      "a `and` right operand",
      "query Q { n: int }  queryHandler Q(q: Q): bool { return q.n > 0 and Item.all(Big(q.n)).count > 0 }",
    ],
    [
      "a `or` right operand",
      "query Q { n: int }  queryHandler Q(q: Q): bool { return q.n > 0 or Item.all(Big(q.n)).count > 0 }",
    ],
    [
      "a `?:` branch",
      "query Q { n: int }  queryHandler Q(q: Q): int { return q.n > 0 ? Item.all(Big(q.n)).count : 0 }",
    ],
    [
      "a lambda body",
      "query Q { skus: string[] }  queryHandler Q(q: Q): bool { return q.skus.any(s => Item.getBy(sku: s).qty > 0) }",
    ],
    [
      "a `let` value's `?:` branch",
      "query Q { n: int }  queryHandler Q(q: Q): int { let c = q.n > 0 ? Item.all(Big(q.n)).count : 0  return c }",
    ],
  ])("fires on a read in %s", async (_label, handler) => {
    const found = await hits(handler);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("repository 'Items'");
  });

  it.each([
    [
      "a `return`",
      "query Q { n: int }  queryHandler Q(q: Q): int { return Item.all(Big(q.n)).count }",
    ],
    [
      "a `?:` condition",
      "query Q { n: int }  queryHandler Q(q: Q): int { return Item.all(Big(q.n)).count > 0 ? 1 : 0 }",
    ],
    [
      "a `and` left operand",
      "query Q { n: int }  queryHandler Q(q: Q): bool { return Item.all(Big(q.n)).count > 0 and q.n > 0 }",
    ],
    [
      "a nested read argument",
      "query Q { s: string }  queryHandler Q(q: Q): string { return Item.get(Item.getBy(sku: q.s).id).sku }",
    ],
    [
      "a `let` source",
      "query Q { s: string }  queryHandler Q(q: Q): Item { let i = Item.getBy(sku: q.s)  return i }",
    ],
  ])("stays silent on a read in %s (hoisted)", async (_label, handler) => {
    expect(await hits(handler)).toEqual([]);
  });
});
