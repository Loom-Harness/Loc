// Gate for D-DECIMAL-SIZE (docs/decisions).
// `decimal(p, s)`, an exact decimal in a size of its own: how a size is written,
// which sizes there are, what the type mixes with, and what the frozen targets say.

import { describe, expect, it } from "vitest";
import type { Model } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import {
  buildLoomModel,
  generateSystemFiles,
  parseRawResult,
  parseString,
} from "../_helpers/index.js";

const model = (members: string) => `context C { aggregate Rate has crud {
  fx: decimal(28, 10)
  price: money
  loose: decimal
  n: int
  ${members}
} }`;

const errorsOf = async (members: string): Promise<string[]> =>
  (await parseString(model(members))).errors;

describe("a size is written by position or by name", () => {
  it.each([
    ["decimal(5, 2)", 5, 2],
    ["decimal(precision: 5, scale: 2)", 5, 2],
    ["decimal(scale: 2, precision: 5)", 5, 2],
    ["decimal(38, 38)", 38, 38],
    ["decimal(1, 0)", 1, 0],
  ])("%s holds %i digits, %i behind the point", async (type, precision, scale) => {
    const source = `system S { subdomain D { context C has handlers {
      aggregate Rate has crud { size: ${type} }
    } }
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable d { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
    }
language Domain { term Rate { plural: Rates } }`;
    const loom = await buildLoomModel(source);
    const rate = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(rate.fields.find((f) => f.name === "size")!.type).toEqual({
      kind: "primitive",
      name: "money",
      precision,
      scale,
    });
  });

  it("`decimal(19, 4)` is `money`", async () => {
    expect(await errorsOf("a: decimal(19, 4)  derived b: money = a  invariant a > price")).toEqual(
      [],
    );
  });

  it.each([
    "decimal(5)",
    "decimal(precision: 5)",
    "decimal(5, 2, 1)",
    "decimal(precision: 5, precision: 2)",
    "decimal(digits: 5, scale: 2)",
    "decimal(precision: 5, 2)",
  ])("%s is refused: both numbers, each once", async (type) => {
    const errors = await errorsOf(`a: ${type}`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Write `decimal(28, 10)` or `decimal(precision: 28, scale: 10)`");
  });

  it.each([
    "decimal(0, 0)",
    "decimal(39, 0)",
    "decimal(5, 6)",
  ])("%s is refused: there is no such size", async (type) => {
    const errors = await errorsOf(`a: ${type}`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("holds 1 to 38 digits in all");
  });

  it("prints as it reads", () => {
    const source = "context C { aggregate Rate { a: decimal(5, 2)?  b: decimal(28, 10)[] } }";
    const model = parseRawResult(source).value as Model;
    const text = printStructural(model.members[0]!);
    expect(text).toContain("a: decimal(5, 2)?");
    expect(text).toContain("b: decimal(28, 10)[]");
  });
});

describe("exact decimals mix with each other, not with a bare decimal", () => {
  it.each([
    "derived a: decimal(5, 2) = fx",
    "derived a: money = fx",
    "derived a: decimal(28, 10) = price",
    "derived a: money = price * fx",
    "derived a: money = price * price",
    "derived a: decimal(28, 10) = price / fx",
    "derived a: decimal(28, 10) = fx - price",
    "derived a: decimal(28, 10) = fx * n",
    "derived a: decimal(28, 10) = fx / loose",
    "derived a: decimal(28, 10) = fx + money(loose)",
    "derived a: decimal = decimal(fx)",
    "derived a: decimal(28, 10) = 12345678901234567.5",
    "derived a: bool = fx > price",
    "derived a: decimal(28, 10) = [fx, 1.5].sum()",
  ])("%s", async (member) => {
    expect(await errorsOf(member)).toEqual([]);
  });

  it.each([
    ["derived a: decimal(28, 10) = loose", "declared type is 'decimal(28, 10)'"],
    ["derived a: decimal = fx", "declared type is 'decimal'"],
    ["derived a: decimal(28, 10) = fx + loose", "incompatible operand types"],
    ["derived a: decimal(28, 10) = loose / fx", "incompatible operand types"],
    ["derived a: decimal(28, 10) = fx % price", "incompatible operand types"],
    ["derived a: bool = fx > loose", "cannot compare"],
  ])("%s is refused", async (member, why) => {
    const errors = await errorsOf(member);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(why);
  });
});

describe("a literal keeps its digits", () => {
  it("beside an operator too, where it stays a plain number", async () => {
    // Past 15 digits a JavaScript number would drop some.
    const files = await generateSystemFiles(
      `system S { subdomain D { context C has handlers {
        aggregate Rate has crud {
          fx: decimal(28, 10)
          derived a: decimal(28, 10) = fx * 1.00000000000000001
          derived b: decimal(28, 10) = 1.00000000000000001 * fx
          derived c: decimal(28, 10) = fx / 1.5
        }
      } }
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        deployable d { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
      }
language Domain { term Rate { plural: Rates } }`,
    );
    const rate = [...files].find(([path]) => path.endsWith("/rate.ts"))![1];
    expect(rate).toContain('this._fx.times("1.00000000000000001")');
    expect(rate).toContain('new Decimal("1.00000000000000001").times(this._fx)');
    expect(rate).toContain("this._fx.div(1.5)");
  });
});
