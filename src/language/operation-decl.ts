// An operation of an aggregate and one of an entity part: the same body, params,
// result and gates.  A part operation is called by its aggregate alone, so what is
// said of routes, `can` and extern code asks `isOperation`.

import type { AstNode } from "langium";
import {
  type EntityPart,
  isEntityPart,
  isFunctionDecl,
  isOperation,
  isPartOperation,
  type Operation,
  type PartOperation,
} from "./generated/ast.js";

export type AnyOperation = Operation | PartOperation;

export const isAnyOperation = (node: unknown): node is AnyOperation =>
  isOperation(node) || isPartOperation(node);

/** The operation `name` of the part `node`, if it is one. */
export function partOperation(node: AstNode | undefined, name: string): PartOperation | undefined {
  return isEntityPart(node)
    ? node.members.find((m): m is PartOperation => isPartOperation(m) && m.name === name)
    : undefined;
}

/** The aggregate, or another part of it, that declares the operation or function `name`,
 *  where `part` does not. */
export function declaredOutside(part: EntityPart, name: string): string | undefined {
  const declares = (owner: { members: readonly AstNode[] }): boolean =>
    owner.members.some((m) => (isAnyOperation(m) || isFunctionDecl(m)) && m.name === name);
  if (declares(part)) return undefined;
  const agg = part.$container;
  return [agg, ...agg.members.filter(isEntityPart)].find(declares)?.name;
}
