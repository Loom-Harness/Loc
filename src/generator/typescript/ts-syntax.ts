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

/** The operands of the one operator `text` joins at its top, `&&` or `||`. */
function joined(text: string): { readonly op: string; readonly terms: readonly string[] } {
  const mask = masked(text) ?? "";
  const terms: string[] = [];
  let [depth, from, op] = [0, 0, ""];
  for (let i = 0; i < mask.length; i++) {
    if (/[([{]/.test(mask[i]!)) depth++;
    else if (/[)\]}]/.test(mask[i]!)) depth--;
    const at = depth === 0 ? /^ (&&|\|\|) /.exec(mask.slice(i, i + 4))?.[1] : undefined;
    if (at === undefined) continue;
    if (op !== "" && op !== at) return { op: "", terms: [text] };
    op = at;
    terms.push(text.slice(from, i));
    from = i + 4;
  }
  return { op, terms: [...terms, text.slice(from)] };
}

/** When a condition refuses: `a.system || a.role !== "x"` for `!a.system && a.role === "x"`,
 *  as long as every term has such an opposite, else its negation (`tsNot`). */
function tsRefuses(text: string): string {
  const { op, terms } = joined(text);
  if (op === "") return tsNot(text);
  const opposite = terms.map((t) =>
    /^![^!]/.test(t) && isPrimary(t.slice(1)) ? t.slice(1) : tsNot(t),
  );
  return opposite.some((t) => t.startsWith("!("))
    ? tsNot(text)
    : opposite.join(op === "&&" ? " || " : " && ");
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

/** What a parenthesized text holds outside its own brackets, loosest first. */
type Binding = "or" | "and" | "tight" | "primary" | "other";

function bindingOf(text: string): Binding {
  if (isPrimary(text)) return "primary";
  const outer = outline(text);
  if (/\?\?|\?[^.]| as |=>|[,;{]/.test(outer)) return "other";
  if (outer.includes("||")) return "or";
  return outer.includes("&&") ? "and" : "tight";
}

/** A function with a body or a typed result, an assignment, a computed class: the
 *  parentheses in these are not all an operator's. */
const NO_CONDITION = /=> *\{|\) *:[^?]*=>|[^=!<>]=[^=>]|\bnew \(/;

/** `text`, a condition, without the parentheses its operators do not need.  Kept where
 *  a reader needs them: around `&&` beside `||`. */
export function tsPlain(text: string): string {
  const mask = masked(text);
  if (mask === undefined || NO_CONDITION.test(mask)) return text;
  const open: number[] = [];
  const drop = new Set<number>();
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === "(") open.push(i);
    if (mask[i] !== ")") continue;
    const from = open.pop();
    // A call's parentheses, or a parameter list's.
    if (from === undefined || /[\w$)\]>?.]/.test(mask[from - 1] ?? "")) continue;
    const before = mask.slice(0, from).trimEnd();
    const after = mask.slice(i + 1).trimStart();
    if (/^=>/.test(after)) continue;
    const alone = /(?:^|[(,:]|[^?]\?)$/.test(before) && /^(?:$|[),:]|\?[^.?])/.test(after);
    const beside = (op: "&&" | "||"): boolean =>
      (alone || before.endsWith(op) || after.startsWith(op)) &&
      /(?:^|[(,:]|[^?]\?|&&|\|\|)$/.test(before) &&
      /^(?:$|[),:]|\?[^.?]|&&|\|\|)/.test(after);
    const none = (op: "&&" | "||"): boolean => !before.endsWith(op) && !after.startsWith(op);
    // The pairs already dropped inside hold nothing together any more.
    const inside = [...mask.slice(from + 1, i)].filter((_, k) => !drop.has(from + 1 + k)).join("");
    const binding = bindingOf(inside);
    const needless =
      binding === "primary"
        ? !(/^\d/.test(inside) || inside.includes("?.")) || !/^[.[(!]/.test(after)
        : binding === "tight"
          ? beside("&&") || beside("||")
          : binding === "and"
            ? beside("&&") && none("||")
            : binding === "or" && beside("||") && none("&&");
    if (needless) drop.add(from).add(i);
  }
  return text
    .split("")
    .filter((_, i) => !drop.has(i))
    .join("");
}

/** A gate as an emitter spells it. */
export interface GateText {
  /** What must hold for it to be asked at all. */
  readonly when?: readonly string[];
  /** The rendered condition. */
  readonly holds: string;
  /** The statement that refuses. */
  readonly refuse: string;
}

const PATH = /[\w$]+(?:\.[\w$]+)+/g;
/** `text` without its tests for null, which narrow a property to no single value. */
const besidesNull = (text: string): string =>
  text.replace(/[\w$.]+ [!=]== null\b|\bnull [!=]== [\w$.]+/g, "");

/** The properties `text` compares with a value, by their paths, on either side. */
const comparedIn = (text: string): string[] =>
  [
    ...besidesNull(text).matchAll(
      /([\w$]+(?:\.[\w$]+)+)\)* [!=]== |(?<= [!=]== \(*)([\w$]+(?:\.[\w$]+)+)/g,
    ),
  ].map((m) => (m[1] ?? m[2])!);

/** The statements of `gates` in order: none for one that always holds, and the bare refusal
 *  for one that never does.  Each other one is widened to `boolean` until the module is
 *  finished (`settleGates`). */
export function gateStatements(gates: readonly GateText[]): string[] {
  return gates.flatMap(({ when = [], holds, refuse }) => {
    const plain = tsPlain(holds);
    if (plain === "true") return [];
    if (plain === "false")
      return [when.length > 0 ? `if (${when.join(" && ")}) ${refuse}` : refuse];
    const guard = when.map((w) => `${w} && `).join("");
    return [`if (${guard}!((${plain}) as boolean)) ${refuse}`];
  });
}

const WIDENED = /^( *)if \((.*?)!\(\((.*)\) as boolean\)\) (throw new .*)$/;

/** `line`, a gate, as it stands in a finished function whose lines `later` follow it.
 *
 *  A condition on a property that a later one compares stays widened to `boolean`: past
 *  the throw TypeScript narrows the property, and the later comparison would not compile
 *  (TS2367).  A test for null narrows too, and the code behind it may count on that. */
function settled(line: string, later: string): string {
  const [, indent, guard = "", holds = "", refuse] = WIDENED.exec(line)!;
  const read = new Set(besidesNull(holds).match(PATH));
  if (comparedIn(later).some((path) => read.has(path))) return line;
  const refuses = tsRefuses(holds);
  const test = guard && joined(refuses).op === "||" ? `(${refuses})` : refuses;
  return `${indent}if (${guard}${test}) ${refuse}`;
}

/** The lines of `module` with each gate in its shortest form, and undefined for one behind
 *  a refusal every caller meets, which nothing runs. */
export function settledLines(module: string): readonly (string | undefined)[] {
  const lines = withoutRefused(module);
  return lines.map((line, i) => {
    if (line === undefined || !WIDENED.test(line)) return line;
    const indent = line.search(/\S/);
    const rest = lines.slice(i + 1).filter((l) => l !== undefined);
    const end = rest.findIndex((l) => l !== "" && l.search(/\S/) < indent);
    return settled(line, rest.slice(0, end < 0 ? rest.length : end).join("\n"));
  });
}

/** `module` with its gates in their final form (`settledLines`). */
export const settleGates = (module: string): string =>
  module.includes("throw new ")
    ? settledLines(module)
        .filter((l) => l !== undefined)
        .join("\n")
    : module;

const REFUSED = new RegExp(
  `^( *)throw new ${OPEN}[^${CLOSE}]*ForbiddenError[^${CLOSE}]*${CLOSE}\\(`,
);
const FUNCTION = /^( *(?:export )?(?:async )?function .*\)) \{$/;

/** The lines of `module`, undefined for the code behind a refusal every caller meets.  A
 *  function that is left without its `return` says that it answers nothing, which
 *  TypeScript reads as `void` otherwise. */
function withoutRefused(module: string): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  /** The indent of the refusal whose followers are left out. */
  let refused: number | undefined;
  /** The line of the function around it. */
  let head = -1;
  for (const line of module.split("\n")) {
    const indent = line.search(/\S/);
    if (refused !== undefined && indent >= 0 && indent < refused) refused = undefined;
    if (refused !== undefined) {
      const answers = indent === refused && /^ *return [^;]/.test(line);
      const signature = answers && FUNCTION.exec(out[head] ?? "");
      if (signature) {
        const never = signature[1]!.includes("async function") ? "Promise<never>" : "never";
        out[head] = `${signature[1]}: ${never} {`;
      }
      out.push(undefined);
      continue;
    }
    if (REFUSED.test(line)) {
      refused = indent;
      head = out.reduce(
        (at, l, i) => (l !== undefined && l !== "" && l.search(/\S/) < indent ? i : at),
        -1,
      );
    }
    out.push(line);
  }
  return out;
}
