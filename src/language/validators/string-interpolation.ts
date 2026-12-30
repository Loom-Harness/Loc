// `"hi ${name}"` — another language's interpolation written in a quoted
// string.  A quoted string is emitted exactly as written; Loom inserts values
// only through a backtick template's `{expr}` holes (`template.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isCallArg,
  isMemberSuffix,
  isStringLit,
  type Model,
  type StringLit,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

// What must stand between `${` and `}` for the text to read as an expression:
// an identifier path, optionally with calls / indexing, optionally followed by
// a binary operator and more.  `${}`, `${1}` and the shell / Spring defaults
// `${NAME:-x}` / `${name:x}` are not one.
const PATH = String.raw`[A-Za-z_]\w*(?:\s*\??\.\s*[A-Za-z_]\w*|\([^{}]*\)|\[[^\]{}]*\])*`;
const EXPRESSION = String.raw`\s*${PATH}(?:\s*(?:[-+*/%<>]|[=!<>]=|(?:and|or)\b|\?\?)[^{}]+)?\s*`;

// Matched against the SOURCE text, so an author who writes `\${x}` has said
// the characters are meant literally.  The leading group consumes escaped
// pairs, so `\\${x}` (a backslash, then a placeholder) still matches.
const PLACEHOLDER = new RegExp(String.raw`(?<!\\)(?:\\\\)*\$\{(${EXPRESSION})\}`);

/** The pattern of `s.matches("…")` is a regex, where `$` and braces are its
 *  own syntax. */
function isRegexPattern(node: StringLit): boolean {
  const arg = node.$container;
  if (!isCallArg(arg)) return false;
  const call = arg.$container;
  return isMemberSuffix(call) && call.member === "matches";
}

export function checkStringPlaceholders(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isStringLit(node) || isRegexPattern(node)) continue;
    // A macro-synthesised literal has no source text the author could edit.
    const source = node.$cstNode?.text;
    const found = source === undefined ? null : PLACEHOLDER.exec(source);
    if (!found) continue;
    accept("warning", diagMessage("loom.string-dollar-placeholder", { inner: found[1]! }), {
      node,
      code: "loom.string-dollar-placeholder",
    });
  }
}
