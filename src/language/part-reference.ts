// References to a contained part.
//
// A body changes a part in place only through a reference to it: the part's
// path from `this` (`bill.city := t`), a `let` bound to one part of a list by
// its id (`let l = lines.get(line)`), or the variable of a loop over such a list
// (`for l in lines { … }`).  Anything else that answers a part
// (`lines.where(…).first`) is a value picked out of the aggregate, and writing
// through it is refused.

import { AstUtils } from "langium";
import { PART_GET } from "../util/collection-ops.js";
import {
  type Expression,
  type ForStmt,
  isApply,
  isContainment,
  isCreate,
  isForStmt,
  isLetStmt,
  isMemberSuffix,
  isNameRef,
  isParenExpr,
  isPostfixChain,
  isProperty,
  isThisRef,
  type LValue,
  type MemberSuffix,
  type PostfixChain,
  type PostfixSuffix,
} from "./generated/ast.js";
import { isAnyOperation } from "./operation-decl.js";
import { typingFor } from "./typing/shared.js";
import { isPartTy } from "./typing/ty.js";

/** Whether `suffix` is a `.get(…)` on a list of contained parts. */
export function isPartGetSuffix(suffix: MemberSuffix): boolean {
  if (!suffix.call || suffix.member !== PART_GET) return false;
  const chain = suffix.$container;
  if (!isPostfixChain(chain)) return false;
  const at = chain.suffixes.indexOf(suffix);
  const typing = typingFor(chain);
  const recv = typing.synthAt(at === 0 ? chain.head : chain.suffixes[at - 1]!);
  const list = recv?.kind === "optional" ? recv.inner : recv;
  return list?.kind === "array" && isPartTy(list.element);
}

/** Whether the `.get(…)` at `suffix` reads a containment itself, by its path
 *  from `this` or from another reference, and not a list made out of one. */
export function readsContainment(suffix: MemberSuffix): boolean {
  const chain = suffix.$container as PostfixChain;
  return isContainmentPath(chain.head, chain.suffixes.slice(0, chain.suffixes.indexOf(suffix)));
}

/** Whether `<head><path>` reads a containment by its path from `this` or from a
 *  reference to a part. */
function isContainmentPath(head: Expression, path: readonly PostfixSuffix[]): boolean {
  if (!path.every((s) => isMemberSuffix(s) && !s.call)) return false;
  if (isThisRef(head)) return path.length > 0;
  if (!isNameRef(head)) return false;
  const bound = typingFor(head).bindingAt(head, head.name)?.origin;
  return isContainment(bound) || (path.length > 0 && isPartReference(bound));
}

/** Whether `loop` walks a list of contained parts itself, so its variable
 *  refers to each part in turn. */
function walksContainment(loop: ForStmt): boolean {
  const e = loop.iterable;
  const list = typingFor(e).synthAt(e);
  if (list?.kind !== "array" || !isPartTy(list.element)) return false;
  return isPostfixChain(e) ? isContainmentPath(e.head, e.suffixes) : isContainmentPath(e, []);
}

/** Whether `bound` is a local that refers to a part. */
export function isPartReference(bound: unknown): boolean {
  if (isForStmt(bound)) return walksContainment(bound);
  if (!isLetStmt(bound)) return false;
  let e: Expression | undefined = bound.expr;
  while (isParenExpr(e)) e = e.inner;
  const last = isPostfixChain(e) ? e.suffixes.at(-1) : undefined;
  return isMemberSuffix(last) && isPartGetSuffix(last) && readsContainment(last);
}

/** Whether `node` stands in a body that may change its aggregate's parts. */
export const inPartWritingBody = (node: MemberSuffix): boolean =>
  (AstUtils.getContainerOfType(node, isAnyOperation) ??
    AstUtils.getContainerOfType(node, isApply) ??
    AstUtils.getContainerOfType(node, isCreate)) !== undefined;

/** Whether the bare name `head`, or `this` where there is none, starts a path to a part a
 *  body may change: a member of the row the body runs on, or a reference to a part. */
export function namesPart(at: Expression | LValue, head: string | undefined): boolean {
  if (head === undefined) return true;
  const bound = typingFor(at).bindingAt(at, head)?.origin;
  return isContainment(bound) || isProperty(bound) || isPartReference(bound);
}
