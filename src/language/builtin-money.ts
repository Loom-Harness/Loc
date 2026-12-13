// The money library: `enum Currency { <ISO 4217 codes> }` and
// `valueObject Money { amount: money  currency: Currency }`, seen by a context
// that names either through a reference (a field type, a construction, a
// parameter).  Every backend renders them through its ordinary enum and
// value-object emission: the code is an enum column and a string on the wire.

import { type AstNode, AstUtils } from "langium";
import { mkAst } from "../macros/api/_mk.js";
import { enumDecl, field, namedType, primType } from "../macros/api/index.js";
import { CURRENCY, MONEY } from "../util/builtin-type-names.js";
import { ISO_4217_CODES } from "../util/iso4217.js";
import { wire } from "./builtin-parse.js";
import type { BoundedContext, ValueObject } from "./generated/ast.js";

const NAMES: ReadonlySet<string> = new Set([MONEY, CURRENCY]);

/** Does `ctx` name `Money` or `Currency`? */
export function namesMoney(ctx: BoundedContext): boolean {
  return AstUtils.streamAllContents(ctx).some((n) =>
    AstUtils.streamReferences(n).some((r) => NAMES.has(r.reference.$refText)),
  );
}

/** The money library's declarations, built fresh. */
export function moneyMembers(): AstNode[] {
  const currency = enumDecl(CURRENCY, ISO_4217_CODES);
  const money = wire(
    mkAst<ValueObject>({
      $type: "ValueObject",
      published: false,
      legacySpelling: false,
      name: MONEY,
      members: [field("amount", primType("money")), field("currency", namedType(CURRENCY))],
    }),
  );
  return [currency, money];
}
