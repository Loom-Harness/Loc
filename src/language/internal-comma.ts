// The comma between a field and an operation where `internal` stands between
// them.
//
//   note: string internal
//   operation markPaid() { … }
//
// Line breaks carry no meaning, and `internal` is a modifier behind a field as
// well as in front of an operation, so this text reads two ways.  A comma
// settles it: `note: string, internal operation …` is an internal operation,
// `note: string internal, operation …` a hidden field.  Without one it is an
// error (`loom.operation-internal-comma`).  A field is the only member that may
// end in `internal`, and `private` stands in front only, so nothing else reads
// two ways.

import type { AstNode } from "langium";
import { isOperation, isProperty } from "./generated/ast.js";

/** Whether the comma between two neighbouring members carries meaning. */
export function commaDecides(prev: AstNode | undefined, next: AstNode | undefined): boolean {
  if (!isProperty(prev) || !isOperation(next) || next.private) return false;
  return next.internal || endsInInternal(prev);
}

/** Whether a field's text ends in the modifier `internal`. */
function endsInInternal(p: AstNode): boolean {
  if (!isProperty(p) || p.access !== "internal") return false;
  if (p.$cstNode) return /\binternal\s*,?$/.test(p.$cstNode.text);
  return !p.default && !p.check && !p.maskUnless;
}

/** The two neighbours where the text leaves the comma out. */
export function missingComma(prev: AstNode, next: AstNode): boolean {
  if (!isProperty(prev) || !isOperation(next) || next.private || !endsInInternal(prev))
    return false;
  const from = prev.$cstNode;
  const to = next.$cstNode;
  if (!from || !to || from.text.endsWith(",")) return false;
  const between = from.root.fullText.slice(from.end, to.offset);
  return !between.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "").includes(",");
}
