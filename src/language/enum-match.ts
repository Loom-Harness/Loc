// `match` over an enum value: `match status { Draft => …, Done => … }`.
//
// The subject's type decides which `match` a subject form is: over an enum (or
// an enum that may be absent) an arm names one of the enum's VALUES, over
// anything else it names a variant type.  Both parse through the same arm
// rule, so every reader of an arm's name asks here.

import { GrammarUtils } from "langium";
import type {
  EnumDecl,
  MatchExpr,
  MatchStmt,
  VariantArm,
  VariantStmtArm,
} from "./generated/ast.js";
import { isNamedType, isPrimitiveType } from "./generated/ast.js";
import { envForNode, typeOf } from "./type-system.js";

/** The enum a `match` subject has as its type. */
export interface MatchedEnum {
  name: string;
  decl: EnumDecl | undefined;
  /** The subject may be absent, so `null` is a case of its own. */
  optional: boolean;
}

/** The enum `m` matches over, or undefined when its subject is no enum value. */
export function matchedEnum(m: MatchExpr | MatchStmt): MatchedEnum | undefined {
  if (!m.subject) return undefined;
  const t = typeOf(m.subject, envForNode(m.subject));
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind !== "enum") return undefined;
  return { name: inner.name, decl: inner.ref, optional: t.kind === "optional" };
}

/** The enum value an arm names, as written: `Draft`, or `Status.Draft`.
 *  Undefined for the `null` arm and for an arm that spells a compound type. */
export function enumArmName(arm: VariantArm | VariantStmtArm): string | undefined {
  if (arm.valueName) return arm.valueName;
  const t = arm.varType;
  if (!t || t.array || t.optional || (t.ctors?.length ?? 0) > 0) return undefined;
  if (isNamedType(t.base)) return t.base.target.$refText;
  if (isPrimitiveType(t.base)) return t.base.name;
  return t.$cstNode?.text;
}

/** The bare value name of `written` read as a value of enum `enumName`
 *  (`Status.Draft` → `Draft`); a name qualified by anything else stays whole
 *  and so names no value. */
export function enumValueNamed(written: string, enumName: string): string {
  return written.startsWith(`${enumName}.`) ? written.slice(enumName.length + 1) : written;
}

/** Whether a statement `match` wrote an `else` arm — read off the concrete
 *  syntax, because an empty `else => { }` leaves `elseBody` as empty as no
 *  `else` at all, and only the first is exhaustive. */
export function matchStmtHasElse(stmt: MatchStmt): boolean {
  return (
    stmt.elseBody.length > 0 || GrammarUtils.findNodeForKeyword(stmt.$cstNode, "else") !== undefined
  );
}

/** Whether `m`, over an enum value, ends in `else => { }`: the values no arm
 *  names then run nothing, so the statement answers nothing for them. */
export function hasEmptyEnumElse(m: MatchStmt): boolean {
  return m.elseBody.length === 0 && matchStmtHasElse(m) && matchedEnum(m) !== undefined;
}
