// `platform/lib/long.ts` — a `long` at the edges of a node project.
//
// In memory a `long` is a `bigint`; in JSON it is its decimal digits.  A
// `bigint` has no JSON form of its own (`JSON.stringify(1n)` throws), so the
// module gives it that one, as decimal.js gives a money amount its own: every
// document the runtime writes (an outbox payload, an event, a broker message,
// a stored value object) then spells a `long` the way a REST answer does.

import { longWire } from "../../../ir/enrich/codec.js";
import { QUERY_PARAM_MISMATCH_MESSAGES } from "../../../ir/plan/projection-params.js";
import { fieldCode } from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";
import { TS_RUNTIME } from "../../_symbols/plan.js";

export function renderLongModule(): string {
  const { min, max, grammar, rangeMessage } = longWire();
  const issue = (message: string, code: string, values?: string): string[] => [
    "    ctx.addIssue({",
    '      code: "custom",',
    `      message: ${JSON.stringify(message)},`,
    `      params: { ${TS_RUNTIME.issueCode}: ${JSON.stringify(code)}${values ? `, ${TS_RUNTIME.issueValues}: ${values}` : ""} },`,
    "    });",
    "    return z.NEVER;",
  ];
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    'import { z } from "@hono/zod-openapi";',
    "",
    "// A 64-bit integer is its decimal digits in JSON: a JSON number is read as a",
    "// double by most clients, which is exact only to 2^53.",
    "declare global {",
    "  interface BigInt {",
    "    toJSON(): string;",
    "  }",
    "}",
    'Object.defineProperty(BigInt.prototype, "toJSON", {',
    "  value(this: bigint): string {",
    "    return this.toString();",
    "  },",
    "  configurable: true,",
    "  writable: true,",
    "});",
    "",
    "/** A 64-bit integer in a request: its decimal digits, as text. */",
    'export const longSchema = z.string().openapi({ format: "int64" }).transform((s: string, ctx: z.RefinementCtx): bigint => {',
    `  if (!/${grammar}/.test(s)) {`,
    ...issue(QUERY_PARAM_MISMATCH_MESSAGES.integer, fieldCode("type-mismatch")),
    "  }",
    "  const value = BigInt(s);",
    `  if (value < ${min}n || value > ${max}n) {`,
    ...issue(rangeMessage, fieldCode("integer-range"), `{ min: "${min}", max: "${max}" }`),
    "  }",
    "  return value;",
    "});",
    "",
  );
}
