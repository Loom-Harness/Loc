// Where a part or a list of them stands, as the containment that holds it.  Two
// expressions name one place when their keys are equal.

import { PART_GET } from "../../util/collection-ops.js";
import { exprKey } from "../enrich/mask-flow.js";
import type { ExprIR, PathIR } from "../types/loom-ir.js";

/** Collection ops whose answer is elements of the receiver. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  "where",
  "first",
  "firstOrNull",
  "sortBy",
  "distinct",
  "take",
  "skip",
  PART_GET,
]);

/** The path `e` reads, or the expression itself where it is none. */
function pathKey(e: ExprIR): string {
  if (e.kind === "paren") return pathKey(e.inner);
  if (e.kind === "ref") return e.refKind === "this-prop" ? e.name : `${e.refKind} ${e.name}`;
  if (e.kind === "member") return memberOf(e.receiver, e.member);
  return exprKey(e);
}

const memberOf = (holder: ExprIR, member: string): string =>
  holder.kind === "this" ? member : `${pathKey(holder)}.${member}`;

/** The containment a statement writes, as the expression that reads it. */
export function writtenPlace({ into, segments }: PathIR): string {
  return into ? memberOf(into.ref, into.member) : segments.join(".");
}

/** The containment `e` names by its path, in the spelling of `writtenPlace`. */
export function readPlace(e: ExprIR): string | undefined {
  if (e.kind === "paren") return readPlace(e.inner);
  if (e.kind === "ref" && e.refKind === "this-prop") return e.name;
  return e.kind === "member" ? memberOf(e.receiver, e.member) : undefined;
}

/** The containment `e` reads a part or a list of them out of, in the spelling
 *  of `writtenPlace`; undefined when that is not known. */
export function sourceOf(e: ExprIR, lets: ReadonlyMap<string, ExprIR>): string | undefined {
  switch (e.kind) {
    case "paren":
      return sourceOf(e.inner, lets);
    case "ref": {
      if (e.refKind === "this-prop") return e.name;
      const bound = e.refKind === "let" ? lets.get(e.name) : undefined;
      return bound && sourceOf(bound, lets);
    }
    case "member":
      return memberOf(e.receiver, e.member);
    case "method-call":
      return e.isCollectionOp && KEEPS_ELEMENTS.has(e.member)
        ? sourceOf(e.receiver, lets)
        : undefined;
    default:
      return undefined;
  }
}

/** The `let` whose value `e` names, through any `let` that only renames it. */
export function letOf(e: ExprIR, lets: ReadonlyMap<string, ExprIR>): string | undefined {
  if (e.kind === "paren") return letOf(e.inner, lets);
  if (e.kind !== "ref" || e.refKind !== "let") return undefined;
  const bound = lets.get(e.name);
  return (bound && letOf(bound, lets)) ?? e.name;
}
