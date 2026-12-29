// Lowering of a `match` over an enum value.
//
// It reaches the IR as the conditions it stands for, `subject == Value` per
// arm: a value `match` as its predicate form, a statement as an `if` / `else
// if` chain.  The arms are proven to cover every value where no `else` is
// written (`src/language/validators/enum-match.ts`), so the last one is the
// fallthrough and needs no test of its own.

import { enumArmName, enumValueNamed } from "../../language/enum-match.js";
import type { VariantArm, VariantStmtArm } from "../../language/generated/ast.js";
import type { ExprIR, TypeIR } from "../types/loom-ir.js";

const BOOL: TypeIR = { kind: "primitive", name: "bool" };

/** One arm with the test that selects it; the fallthrough has none. */
export interface EnumArm<A> {
  readonly arm: A;
  readonly cond: ExprIR | undefined;
  /** The test as the author would write it. */
  readonly source: string;
}

/** The enum `t` is a value of, also when the value may be absent. */
function enumTypeOf(t: TypeIR | undefined): Extract<TypeIR, { kind: "enum" }> | undefined {
  const inner = t?.kind === "optional" ? t.inner : t;
  return inner?.kind === "enum" ? inner : undefined;
}

/** The arms of a `match` over a subject of type `subjectType` as tests in
 *  order, or undefined when the subject is no enum value.  `subject` lowers it
 *  anew for each test, so no two tests share a node. */
export function enumArms<A extends VariantArm | VariantStmtArm>(
  subject: () => ExprIR,
  subjectType: TypeIR | undefined,
  subjectText: string,
  arms: readonly A[],
  hasElse: boolean,
): EnumArm<A>[] | undefined {
  const enumType = enumTypeOf(subjectType);
  const enumName = enumType?.name;
  if (!enumType || !enumName || !subjectType) return undefined;
  return arms.map((arm, i) => {
    const written = arm.absent ? "null" : (enumArmName(arm) ?? "");
    const source = `${subjectText} == ${written}`;
    if (!hasElse && i === arms.length - 1) return { arm, cond: undefined, source };
    const type: TypeIR = enumType;
    const right: ExprIR = arm.absent
      ? { kind: "literal", lit: "null", value: "null" }
      : {
          kind: "ref",
          name: enumValueNamed(written, enumName),
          refKind: "enum-value",
          enumName,
          type,
        };
    const cond: ExprIR = {
      kind: "binary",
      op: "==",
      left: subject(),
      right,
      leftType: subjectType,
      ...(arm.absent ? {} : { rightType: type }),
      resultType: BOOL,
    };
    return { arm, cond, source };
  });
}
