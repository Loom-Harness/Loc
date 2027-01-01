// Small spellings of TypeScript every node emitter shares, so generated source
// carries no parentheses, quotes or joins a person would leave out.

import type { ExprIR } from "../../ir/types/loom-ir.js";
import { CLOSE, OPEN } from "../_imports/symbol.js";

const GROUP = /\([^()[\]]*\)|\[[^()[\]]*\]/g;

/** A name another module declares, until its import is written (`_imports/symbol.ts`). */
const REFERENCE = new RegExp(`${OPEN}[^${CLOSE}]*${CLOSE}`, "g");
const LITERAL = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

/** `text` at its own length, each reference and each string a name of underscores;
 *  undefined for one with a slash or a backtick beside those.  It may open a regex, a
 *  template or a comment, whose brackets and quotes group nothing: whoever asks then keeps
 *  every parenthesis, because one lost here changes the condition. */
function masked(text: string): string | undefined {
  const name = (part: string): string => "_".repeat(part.length);
  const mask = text.replace(REFERENCE, name).replace(LITERAL, name);
  return /[`/]/.test(mask) ? undefined : mask;
}

/** The outline of a text that cannot be read: it binds looser than any operator. */
const UNREAD = "_ ?? _";

/** `text` with every literal a name and every bracketed group reduced to one mark. */
function outline(text: string): string {
  let out = masked(text) ?? UNREAD;
  for (let before = ""; before !== out; ) {
    before = out;
    out = out.replace(GROUP, "@");
  }
  return out;
}

/** Whether `text` is a name, a literal or a group, with any calls and members after it:
 *  nothing an operator beside it could split. */
const isPrimary = (text: string): boolean =>
  /^(?:[\w$#]+|@)(?:@|\??\.[\w$#]+)*$/.test(outline(text));

/** `text` without the parentheses around the whole of it. */
export const tsBare = (text: string): string =>
  text.startsWith("(") && outline(text) === "@" ? tsBare(text.slice(1, -1)) : text;

/** The negation of `text`: `a !== b` for `a === b`, else `!<text>`, in parentheses only
 *  where `text` needs them.  An ordering keeps them: `!(a > b)` also holds where the two
 *  do not compare, `a <= b` does not. */
export function tsNot(text: string): string {
  if (isPrimary(text)) return `!${text}`;
  const equality = /^[^=!<>&|?]* ([=!])== [^=!<>&|?]*$/.exec(outline(text));
  if (equality) {
    const op = `${equality[1]}==`;
    const sides = text.split(` ${op} `);
    if (sides.length === 2) return sides.join(op === "===" ? " !== " : " === ");
  }
  return `!(${text})`;
}

const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">="]);

/** `text`, the rendering of `e`, as an operand of `&&`: bare when it is a primary or a
 *  comparison, which bind tighter. */
export function tsAndOperand(text: string, e: ExprIR): string {
  const comparison =
    e.kind === "binary" && COMPARISONS.has(e.op) && !/[?&|]|=>/.test(outline(text));
  return isPrimary(text) || comparison ? text : `(${text})`;
}

/** An object-literal entry: shorthand where the value is the name, quoted only where
 *  the name is no identifier. */
export function tsEntry(name: string, value: string): string {
  if (name === value) return name;
  return `${/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)}: ${value}`;
}

type Join = Extract<ExprIR, { kind: "binary" }>;

/** Whether `e` joins texts of which one is written in the model. */
function isTemplate(e: ExprIR): e is Join {
  if (e.kind !== "binary" || e.op !== "+") return false;
  if (e.resultType?.kind !== "primitive" || e.resultType.name !== "string") return false;
  return [e.left, e.right].some((o) => isTextLiteral(o) || isTemplate(o));
}

const isTextLiteral = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "string";

/** What `e`, rendered as `text`, contributes to the template literal around it. */
function templatePart(text: string, e: ExprIR): string {
  if (e.kind === "literal" && e.lit === "string") {
    const escaped = JSON.stringify(e.value).slice(1, -1).replace(/\\"/g, '"');
    return escaped.replace(/`|\$(?=\{|$)/g, "\\$&");
  }
  if (isTemplate(e) && text.startsWith("`")) return text.slice(1, -1);
  // `${x}` converts as `String(x)` does.
  const converted = e.kind === "convert" && /^String(\(.*\))$/s.exec(text)?.[1];
  return `\${${tsBare(converted || text)}}`;
}

/** The template literal of a string concatenation with a text of the model in it, or
 *  undefined for any other expression.  `left` and `right` are the rendered operands. */
export function tsTemplate(left: string, right: string, e: Join): string | undefined {
  if (!isTemplate(e)) return undefined;
  return `\`${templatePart(left, e.left)}${templatePart(right, e.right)}\``;
}
