import { isNumberSized } from "../../ir/enrich/codec.js";
import { lines } from "../../util/code-builder.js";
import { type DecimalSize, MONEY_SIZE } from "../../util/exact-decimal.js";
import { DECLARED_INT_RANGE, type IntegralKind } from "../_expr/checked-int.js";
import type { NumericTarget } from "../_numeric/target.js";
import { tsMoneyColumnLabel, tsMoneyIntegerDigits } from "./codec-spelling.js";
import { T } from "./ts-symbols.js";

// ---------------------------------------------------------------------------
// TypeScript's `NumericTarget` (M-T9.36) — the ONE place `.toFixed(4)` /
// `new Decimal(...)` / `Number(...)` numeric-codec literals live for the
// node/Hono backend.  Shared verbatim by the Hono route layer
// (`src/platform/hono/shared/**`), which is the same generated-JS runtime.
//
// Each leaf is the BARE encode fragment — no null-guard, no `?? 0` default.
// Callers keep their own optional-handling exactly as before; only the inner
// literal moved here, which is what keeps the refactor byte-identical (see
// `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/waves/handoffs/wave-2-numeric-codec.md`).
// ---------------------------------------------------------------------------

export const TS_NUMERIC: NumericTarget = {
  lang: "typescript",
  // A type with a size of its own goes through `tsExact`.
  money: {
    "repo-read": (e) => tsExact(MONEY_SIZE, "repo-read", e),
    "find-param": (e) => tsExact(MONEY_SIZE, "find-param", e),
    "dto-map": (e) => tsExact(MONEY_SIZE, "dto-map", e),
    "repo-write": (e) => tsExact(MONEY_SIZE, "repo-write", e),
    "projection-read": (e) => tsExact(MONEY_SIZE, "projection-read", e),
  },
  decimal: {
    // `numeric` (decimal) columns hydrate lossy through JS `number` by
    // design — money exists precisely for the case that can't afford this.
    "repo-read": (e) => `Number(${e})`,
    // `numeric` text; a value that is not finite is refused.
    "repo-write": (e) => `${T.storedDecimal}(${e})`,
    // A raw aggregate/grouped-key driver value narrows the same way.
    "projection-read": (e) => `Number(${e})`,
  },
  int: {
    // An int is already a number coming off the ORM; a projection's raw
    // driver value (string, from a `numeric`-typed SQL aggregate provider,
    // or already a JS number) narrows through the same `Number(...)` rule as
    // decimal — one rule keeps the three shapes on one line at the call site.
    "projection-read": (e) => `Number(${e})`,
  },
  // A `bigint` in memory and its digits on the wire.  `BigInt` takes the text a
  // stored document or a driver holds, and a value that already is one.
  long: {
    "repo-read": (e) => `BigInt(${e})`,
    "find-param": (e) => `BigInt(${e})`,
    "dto-map": (e) => `String(${e})`,
    "projection-read": (e) => `String(${e})`,
  },
};

type ExactBoundary = "repo-read" | "find-param" | "dto-map" | "repo-write" | "projection-read";

/** An exact decimal (`money`, or a `decimal(p, s)` of `size`) at one boundary.
 *
 *   - `repo-read` / `find-param`: a column's or a request's own text or number
 *     becomes a `Decimal`; the driver reads `numeric` as a string, so nothing is
 *     lost on the way.
 *   - `dto-map`: the FIXED wire scale (RS-12), because decimal.js drops trailing
 *     zeros; a size a JSON number carries exactly crosses as one.  A value outside the
 *     declared size is an error of the read that names `field`: a JSON number would
 *     lose its last digits.
 *   - `repo-write`: rounded half-even to the column's scale, and refused when the
 *     column cannot hold it (`renderStoredNumbers`).
 *   - `projection-read`: a raw driver value, wrapped first, then as `dto-map`, so an
 *     aggregate read spells an amount as the row read does. */
export function tsExact(
  size: DecimalSize,
  boundary: ExactBoundary,
  e: string,
  field: string = fieldLabel(e),
): string {
  const { precision, scale } = size;
  const wire = (d: string): string =>
    `${isNumberSized(size) ? T.sentNumber : T.sentExact}(${d}, ${precision}, ${scale}, ${JSON.stringify(field)})`;
  switch (boundary) {
    case "repo-read":
    case "find-param":
      return `new ${T.Decimal}(${e})`;
    case "dto-map":
      return wire(e);
    case "projection-read":
      return wire(`new ${T.Decimal}(${e})`);
    case "repo-write":
      return precision === MONEY_SIZE.precision && scale === MONEY_SIZE.scale
        ? `${T.storedMoney}(${e})`
        : `${T.storedExact}(${e}, ${precision}, ${scale})`;
  }
}

/** How an error names the value the expression `e` reads: its path behind the root, inside
 *  `within` where `e` is an element of that list. */
export function fieldLabel(e: string, within?: string): string {
  const path = /^\w+\.([\w.!]+)$/.exec(e)?.[1]?.replaceAll("!", "");
  if (within === undefined) return path ?? (/^\w+$/.test(e) ? e : "value");
  return path === undefined ? within : `${within}.${path}`;
}

/** The digits of a number or a `Decimal`, never in exponent form. */
export const tsDigits = (e: string): string => `new ${T.Decimal}(${e}).toFixed()`;

/** The functions `module` imports from `kernel/<name>.ts`. */
function kernelImports(module: string, name: "stored-numbers" | "integers"): string[] {
  const clause = new RegExp(`import \\{([^}]*)\\} from "[^"]*/${name}";`).exec(module)?.[1] ?? "";
  return clause
    .split(",")
    .map((n) => n.trim().split(/\s+as\s+/)[0]!)
    .filter((n) => n !== "");
}

/** The functions of `kernel/stored-numbers.ts` that `module` imports. */
export const storedNumberFunctions = (module: string): string[] =>
  kernelImports(module, "stored-numbers");

/** The functions of `kernel/integers.ts` that `module` imports. */
export const integerFunctions = (module: string): string[] => kernelImports(module, "integers");

/** `kernel/integers.ts` — the range check around integer arithmetic (RS-48).
 *  `used` names the functions the project imports. */
export function renderIntegers(used: ReadonlySet<string>): string {
  const check = (name: string, kind: IntegralKind): string[] => {
    const { min, max } = DECLARED_INT_RANGE[kind];
    const [type, unit] = kind === "long" ? ["bigint", "n"] : ["number", ""];
    return [
      "",
      `/** \`value\`, refused when \`${kind}\` arithmetic left the range ${min} to ${max}. */`,
      `export function ${name}(value: ${type}): ${type} {`,
      `  if (value < ${min}${unit} || value > ${max}${unit}) throw ${T.DomainError}.arithmeticOverflow();`,
      "  return value;",
      "}",
    ];
  };
  return lines(
    "// Auto-generated.",
    used.has("checkedInt") && check("checkedInt", "int"),
    used.has("checkedLong") && check("checkedLong", "long"),
    "",
  );
}

/** `kernel/stored-numbers.ts` — the text form of a `money` / `decimal` value a
 *  row stores.  A value its column cannot hold is the domain floor's "Value out
 *  of range" (RS-49), raised while the row is built: no statement has run, so
 *  the enclosing transaction stays usable, and a `NaN`, which Postgres stores
 *  in a `numeric` column without an error, is refused too.
 *
 *  `used` names the functions the project imports; a project that stores no
 *  money does not depend on decimal.js. */
export function renderStoredNumbers(used: ReadonlySet<string>): string {
  const money = used.has("storedMoney");
  const exact = used.has("storedExact");
  return lines(
    "// Auto-generated.",
    "",
    "/** `value`, refused when it is not a finite number. */",
    "export function finite<T extends number | { isFinite(): boolean }>(value: T): T {",
    '  const ok = typeof value === "number" ? Number.isFinite(value) : value.isFinite();',
    `  if (!ok) throw ${T.DomainError}.arithmeticOverflow();`,
    "  return value;",
    "}",
    used.has("storedDecimal") && [
      "",
      "/** The text a `decimal` column stores. */",
      "export function storedDecimal(value: number): string {",
      "  return String(finite(value));",
      "}",
    ],
    exact && [
      "",
      `/** The text an exact decimal column of \`precision\` digits stores, rounded half-even to`,
      " *  `scale`; a value with more integer digits than the column is refused. */",
      `export function storedExact(value: ${T.Decimal}, precision: number, scale: number): string {`,
      `  const rounded = finite(value).toDecimalPlaces(scale, ${T.Decimal}.ROUND_HALF_EVEN);`,
      `  if (rounded.abs().gte(\`1e\${precision - scale}\`)) throw ${T.DomainError}.arithmeticOverflow();`,
      "  return rounded.toFixed(scale);",
      "}",
    ],
    money && [
      "",
      `/** The text a \`money\` column (${tsMoneyColumnLabel()}) stores, rounded half-even to`,
      " *  its scale; a value with more integer digits than the column is refused. */",
      `export function storedMoney(value: ${T.Decimal}): string {`,
      `  const rounded = finite(value).toDecimalPlaces(${MONEY_SIZE.scale}, ${T.Decimal}.ROUND_HALF_EVEN);`,
      `  if (rounded.abs().gte("1e${tsMoneyIntegerDigits()}")) throw ${T.DomainError}.arithmeticOverflow();`,
      `  return rounded.toFixed(${MONEY_SIZE.scale});`,
      "}",
    ],
    (used.has("sentExact") || used.has("sentNumber")) && [
      "",
      "/** The text an answer gives `value` as: rounded half-even to `scale`.  A value outside its",
      " *  declared size is an error of the read, and a larger size is what the field needs. */",
      `export function sentExact(value: ${T.Decimal}, precision: number, scale: number, field: string): string {`,
      `  const rounded = value.toDecimalPlaces(scale, ${T.Decimal}.ROUND_HALF_EVEN);`,
      "  if (!rounded.isFinite() || rounded.abs().gte(`1e${precision - scale}`)) {",
      "    throw new Error(`field '${field}': ${value.toString()} is outside its declared size (${precision} digits, ${scale} behind the point); declare a larger size`);",
      "  }",
      "  return rounded.toFixed(scale);",
      "}",
    ],
    used.has("sentNumber") && [
      "",
      "/** `sentExact` for a size a JSON number holds exactly. */",
      `export const sentNumber = (value: ${T.Decimal}, precision: number, scale: number, field: string): number =>`,
      "  Number(sentExact(value, precision, scale, field));",
    ],
    "",
  );
}
