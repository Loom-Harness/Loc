import { isReference } from "langium";

/** Where a node stands and what it was made from, not what it says. */
const PLACE: ReadonlySet<string> = new Set([
  "$container",
  "$containerProperty",
  "$containerIndex",
  "$document",
  "$cstNode",
]);

/** Whether two ASTs say the same: the same nodes with the same values, a reference by
 *  the name it is written with.  Of the marks the macros put on a node, the ones that
 *  are a plain value count. */
export function sameTree(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameTree(x, b[i]));
  if (isReference(a)) return isReference(b) && a.$refText === b.$refText;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const says = (node: Record<string, unknown>): string[] =>
    Object.keys(node).filter(
      (k) =>
        node[k] !== undefined &&
        !PLACE.has(k) &&
        !(k.startsWith("$") && typeof node[k] === "object"),
    );
  const keys = says(left);
  return (
    keys.length === says(right).length &&
    keys.every((k) => k in right && sameTree(left[k], right[k]))
  );
}
