// A bare number takes the type declared where it stands: the validators admit it there and
// the lowering converts it, held together by one table (`test/_helpers/number-positions.ts`).

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { NUMBER_POSITIONS, numberModel } from "../../_helpers/number-positions.js";
import { parseString } from "../../_helpers/parse.js";

/** A number no model writes elsewhere. */
const MARK = "77031";
/** The mark past 2^53, where a double has lost the last digit. */
const PAST_DOUBLE = "9077031254740993";

const errorsOf = async (source: string): Promise<string[]> => {
  const { model, diagnostics } = await parseString(source, { validate: true });
  const found = diagnostics.filter((d) => d.severity === 1).map((d) => String(d.message));
  if (found.length > 0) return found;
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => String(d.message));
};

/** The kind of each literal that holds the marked number, anywhere in the lowered model. */
function markedLiterals(node: unknown, seen = new Set<object>()): string[] {
  if (typeof node !== "object" || node === null || seen.has(node)) return [];
  seen.add(node);
  if ("lit" in node && "value" in node && String(node.value).includes(MARK))
    return [`${node.lit} ${node.value}`];
  const parts = node instanceof Map ? [...node.values()] : Object.values(node);
  return parts.flatMap((v) => markedLiterals(v, seen));
}

const CASES = NUMBER_POSITIONS.flatMap((p) =>
  [
    ["money", MARK],
    ["money", `${MARK}.5`],
    ["money", `-${MARK}`],
    ["decimal", MARK],
    ["long", MARK],
    ["long", PAST_DOUBLE],
  ]
    .filter(([type]) => p.types?.includes(type!) ?? true)
    .map(([type, number]) => [p.what, type!, number!, p] as const),
);

describe("a bare number where a type is declared", () => {
  it.each(CASES)("%s: %s from %s", async (_what, type, number, p) => {
    const source = numberModel(p, type, number);
    expect(await errorsOf(source)).toEqual([]);
    const { model } = await parseString(source);
    const literals = new Set(markedLiterals(lowerModel(model)));
    expect([...literals]).toEqual([`${type} ${number}`]);
  });

  it.each(
    NUMBER_POSITIONS.map((p) => [p.what, p] as const),
  )("%s: a text is refused, unless an issue says it is not yet", async (_what, p) => {
    const errors = await errorsOf(numberModel(p, p.types?.[0] ?? "money", '"x"'));
    expect(errors.length === 0).toBe(p.unjudged !== undefined);
  });

  /** Steps between a check and `canPromoteLiteralTo`: a caller of one of them admits too. */
  const STEPS = [
    "canPromoteLiteralTo",
    "misfitting",
    "checkField",
    "checkArgType",
    "checkArgTypesPositional",
    "checkCallArgs",
    "admitSeedLiteral",
    "checkSeedFields",
  ];
  /** Checks whose declared types are never a `money`, a `decimal` or a `long`. */
  const NO_NUMBER = {
    checkDurationConstructors: "`days(5)` takes an int",
    checkPartGets: "`lines.get(id)` takes an id",
    checkResourceCall: "a resource verb takes text or json",
  };

  it("every check that admits a number has a position here", () => {
    const dir = path.join(import.meta.dirname, "../../../src/language/validators");
    const checks = new Set<string>();
    const calls = new RegExp(`(?<!function )\\b(?:${STEPS.join("|")})\\b[(,]`);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      let within = "";
      for (const line of fs.readFileSync(path.join(dir, file), "utf8").split("\n")) {
        if (line.startsWith("import ")) continue;
        within = /^(?:export )?(?:function|const) (\w+)/.exec(line)?.[1] ?? within;
        if (
          calls.test(line.replace(/\/\/.*|^ \*.*/, "")) &&
          within !== "" &&
          !STEPS.includes(within)
        )
          checks.add(within);
      }
    }
    expect([...checks].sort()).toEqual(
      [
        ...new Set([
          ...Object.keys(NO_NUMBER),
          ...NUMBER_POSITIONS.flatMap((p) => p.admittedBy ?? []),
        ]),
      ].sort(),
    );
  });
});
