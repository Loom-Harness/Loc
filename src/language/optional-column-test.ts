// `this.nick.contains(q)` over an OPTIONAL column, in a query condition.
//
// A database answers a text test over an empty column without a null guard, so
// a criterion, a retrieval's `where` and a projection's `where` write the test
// directly, and a row with an empty value answers `false` to it (ruling 172:
// `not this.nick.contains(q)` matches that row).  Anywhere else the receiver has
// to be narrowed first (`loom.nullable-receiver`).
//
// Two readers: the nullable-receiver rule admits the chain, and lowering guards
// it (`nick != null and nick.contains(q)`), which is what makes the same
// condition answer alike in memory, in SQL and under a negation.

import { type AstNode, AstUtils } from "langium";
import { intrinsicFor, isQueryableBoolIntrinsic } from "../util/intrinsics.js";
import {
  isCriterion,
  isMemberSuffix,
  isNameRef,
  isProjection,
  isRetrieval,
  isThisRef,
  type PostfixChain,
} from "./generated/ast.js";
import { typingFor } from "./typing/shared.js";
import type { Ty } from "./typing/ty.js";

/** The parameters in scope where `node` is a query condition, or undefined
 *  where it is not one. */
function queryConditionParams(node: AstNode): readonly { name: string }[] | undefined {
  const owner = AstUtils.getContainerOfType(
    node,
    (n): n is AstNode => isCriterion(n) || isRetrieval(n) || isProjection(n),
  );
  if (!owner) return undefined;
  if (isCriterion(owner)) return owner.params;
  if (isRetrieval(owner))
    return owner.where && within(node, owner.where) ? owner.params : undefined;
  if (isProjection(owner))
    return owner.filter && within(node, owner.filter) ? owner.params : undefined;
  return undefined;
}

function within(node: AstNode, root: AstNode): boolean {
  for (let c: AstNode | undefined = node; c; c = c.$container) if (c === root) return true;
  return false;
}

const scalar = (t: Ty | undefined): string | undefined =>
  t?.kind === "primitive" ? t.name : undefined;

/** When `chain` is a text test over an optional column in a query condition,
 *  how many of its suffixes name the column; otherwise undefined. */
export function optionalColumnTest(chain: PostfixChain): number | undefined {
  const params = queryConditionParams(chain);
  if (!params) return undefined;
  const { head, suffixes } = chain;
  if (isNameRef(head) ? params.some((p) => p.name === head.name) : !isThisRef(head))
    return undefined;
  const typing = typingFor(chain);
  const typeBefore = (i: number) => typing.synthAt(i === 0 ? head : suffixes[i - 1]!);
  const at = suffixes.findIndex((s) => isMemberSuffix(s) && s.call);
  if (at < 0) return undefined;
  const column = typeBefore(at);
  if (column?.kind !== "optional") return undefined;
  let receiver = scalar(column.inner);
  for (let i = at; i < suffixes.length; i++) {
    const s = suffixes[i]!;
    if (receiver === undefined || !isMemberSuffix(s) || !s.call) return undefined;
    if (i === suffixes.length - 1)
      return isQueryableBoolIntrinsic(receiver, s.member) ? at : undefined;
    if (!intrinsicFor(receiver, s.member)?.queryable) return undefined;
    receiver = scalar(typeBefore(i + 1));
  }
  return undefined;
}
