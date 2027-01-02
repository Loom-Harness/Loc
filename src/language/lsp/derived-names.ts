// The declarations a macro writes are named after what they are written from: `ShipTask`
// after the operation `ship` of `Task`, `TaskResponse` after the aggregate.  The macros say
// which, and under what name: the project is expanded with the new name, and what stands
// where an old declaration stood shows the name that one takes.

import type { AstNode } from "langium";
import type { Edited } from "./rename-capture.js";

export interface DerivedRename {
  /** The macro-written declaration, in the unedited project. */
  readonly declaration: AstNode;
  readonly oldName: string;
  readonly newName: string;
}

/** The macro-written declarations of `documents` that an edit names anew.  The edit only
 *  respells names, so both texts expand to the same declarations in the same order; where
 *  they do not, nothing is paired. */
export function derivedRenames(documents: readonly Edited[]): DerivedRename[] {
  const out: DerivedRename[] = [];
  const pair = (was: AstNode, is: AstNode): void => {
    const [oldName, newName] = [nameOf(was), nameOf(is)];
    if (!was.$cstNode && oldName && newName && oldName !== newName)
      out.push({ declaration: was, oldName, newName });
    const now = new Map<string, unknown>(Object.entries(is));
    for (const [property, value] of Object.entries(was)) {
      // What a macro writes into a body is used in that body alone.
      if (property.startsWith("$") || property === "body") continue;
      const before = nodesIn(value);
      const after = nodesIn(now.get(property));
      if (before.length !== after.length) continue;
      if (before.some((n, i) => n.$type !== after[i]!.$type)) continue;
      for (const [i, n] of before.entries()) pair(n, after[i]!);
    }
  };
  for (const [was, is] of documents) pair(was, is);
  return out;
}

const nameOf = (node: AstNode): string | undefined => {
  const { name } = node as { name?: unknown };
  return typeof name === "string" ? name : undefined;
};

const nodesIn = (value: unknown): AstNode[] => [value].flat().filter(isNode);

// A `Reference` has no `$type`, so what a node points at is not taken for part of it.
const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && typeof (value as AstNode).$type === "string";
