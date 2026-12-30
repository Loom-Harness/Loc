import type {
  CallArg,
  Expression,
  LoadPath,
  PostfixChain,
  PostfixSuffix,
  VariantArm,
  VariantStmtArm,
} from "../generated/ast.js";
import { isCallSuffix, isMemberSuffix } from "../generated/ast.js";
import { intLiteralValue } from "../int-literal.js";
import { printPrimitive } from "./print-type.js";

// ---------------------------------------------------------------------------
// AST → `.ddd` source printer for expressions.
//
// The Builders edit the model visually and write `.ddd` text back; this
// re-emits an expression sub-tree as source.  Because the input AST came from
// the parser, its nesting already reflects operator precedence and explicit
// `ParenExpr` nodes capture any grouping the author wrote — so flat structural
// printing re-parses to the identical tree.  Binary operators are
// always surrounded by spaces, the house style.
//
// Statements (lambda block bodies) are printed by `print-stmt.ts`, which this
// module imports lazily through a setter to avoid an import cycle.
// ---------------------------------------------------------------------------

let printStatement: ((stmt: unknown) => string) | null = null;

/** Wired once by `print-stmt.ts` to break the expr↔stmt import cycle. */
export function registerStatementPrinter(fn: (stmt: unknown) => string): void {
  printStatement = fn;
}

// A scaffolded page `body:` is a deeply nested tree of `BuilderCall`/call
// arguments (widgets calling widgets) — printed flat, it collapses onto one
// illegibly long line. Past `LINE_WIDTH`, `wrapArgList` breaks the argument
// list onto its own indented, comma-joined lines (mirroring
// `print-structural.ts`'s `block`/`indent`, duplicated here rather than
// imported to avoid an import cycle with that module).
const LINE_WIDTH = 100;
const INDENT = "  ";

function indent(s: string): string {
  return s
    .split("\n")
    .map((l) => (l.length > 0 ? INDENT + l : l))
    .join("\n");
}

/** Indent EVERY line of a nested block by one level.  Exported so
 *  `print-stmt.ts` shares the one implementation — a first-line-only `"  " + …`
 *  prefix leaves a multi-line child's continuation lines and closing brace at
 *  the parent's depth, which is the bug this replaces. */
export const indentBlock = indent;

// ---------------------------------------------------------------------------
// The ambient print column.
//
// `wrapArgList` must not measure the one-line form from column 0: its result
// is then indented — by `print-structural.ts`'s `block`, by an enclosing
// wrapped call, and again by the unfold code action's `memberIndent` — so a
// widget call measuring 95 columns lands at 105.  Tracking the column ambiently
// rather than threading it through
// ~60 printer signatures keeps the call sites readable; the printers are pure
// and single-threaded, and every mutation is `finally`-restored.
//
// The budget is exact, not a guess.  A nested item is always printed at
// `currentCol + 2` — the position it occupies IF its parent wraps.  If the item
// came back multi-line the parent is forced to wrap (the `includes("\n")`
// rule), so that is where it really lands; if it came back single-line the
// parent's own check bounds the whole line.  Either way no line exceeds the
// budget.
let currentCol = 0;

/** Print `fn`'s output as if it sat `delta` columns further right. */
export function withColumn<T>(delta: number, fn: () => T): T {
  currentCol += delta;
  try {
    return fn();
  } finally {
    currentCol -= delta;
  }
}

/** Print `fn`'s output one indent level deeper — the nested-item case. */
export function withIndent<T>(fn: () => T): T {
  return withColumn(INDENT.length, fn);
}

/** Print `fn`'s output as if the whole sub-tree started at column `col`.  The
 *  entry point for a caller that splices printed text in at a known indent
 *  (the unfold code action). */
export function atColumn<T>(col: number, fn: () => T): T {
  const prev = currentCol;
  currentCol = col;
  try {
    return fn();
  } finally {
    currentCol = prev;
  }
}

/** True when `oneLine` still fits at the current print column. */
function fitsOnOneLine(oneLine: string): boolean {
  return !oneLine.includes("\n") && currentCol + oneLine.length <= LINE_WIDTH;
}

/** `<prefix><open><items, comma-joined><close>`, wrapped onto indented lines
 *  once the one-line form would exceed `LINE_WIDTH` *at the current print
 *  column* or an item already spans multiple lines (an inner call already
 *  wrapped). `<prefix><open><close>` when there are no items. Exported so
 *  `print-stmt.ts` can wrap `LValue` call args / `emit` fields the same way —
 *  the flat single-line join is the same bug for any argument list, not just
 *  expression call chains. */
export function wrapArgList(prefix: string, open: string, close: string, items: string[]): string {
  if (items.length === 0) return `${prefix}${open}${close}`;
  const oneLine = `${prefix}${open}${items.join(", ")}${close}`;
  if (fitsOnOneLine(oneLine)) return oneLine;
  return `${prefix}${open}\n${indent(items.join(",\n"))}\n${close}`;
}

/** `<prefix>{ <items, comma-joined> }`, spaced-brace form (builder calls,
 *  object literals, `emit` field lists) — wrapped onto indented lines under
 *  the same rule as `wrapArgList`. `<prefix>{}` when there are no items. */
export function wrapBraced(prefix: string, items: string[]): string {
  if (items.length === 0) return `${prefix}{}`;
  const oneLine = `${prefix}{ ${items.join(", ")} }`;
  if (fitsOnOneLine(oneLine)) return oneLine;
  return `${prefix}{\n${indent(items.join(",\n"))}\n}`;
}

/** The condition of a gate or an `if`, which a body's `{` follows.  The grammar
 *  takes `CondExpr` there, so a condition that holds a ternary, a `match`, a
 *  lambda or a `Name { … }` outside its own parentheses prints in parentheses. */
export function printCond(node: Expression): string {
  return fitsCond(node) ? printExpr(node) : `(${printExpr(node)})`;
}

function fitsCond(e: Expression): boolean {
  switch (e.$type) {
    case "TernaryExpr":
    case "MatchExpr":
    case "Lambda":
    case "BuilderCall":
    case "ObjectLit":
    case "CanExpr":
      return false;
    case "BinaryChain":
      return fitsCond(e.head) && e.rest.every(fitsCond);
    case "UnaryExpr":
      return fitsCond(e.operand);
    case "PostfixChain":
      return fitsCond(e.head);
    case "WithExpr":
      return fitsCond(e.value);
    case "ExistsExpr":
      return fitsCond(e.where);
    default:
      return true;
  }
}

export function printExpr(node: Expression): string {
  switch (node.$type) {
    case "StringLit":
      return JSON.stringify(node.value);
    case "TemplateStr": {
      // A6 — reassemble `` `seg0{hole0}seg1…` ``.  `strings` hold the
      // delimiter-stripped, unescaped segments (value converter), so re-escape
      // the template-significant chars on the way back out.
      let out = "`";
      for (let i = 0; i < node.strings.length; i++) {
        out += escapeTemplateSegment(node.strings[i] ?? "");
        const hole = node.holes[i];
        // A hole is `value` plus an optional raw ICU `format` suffix (i18n,
        // M-T1.11); `format` already carries its leading comma + spacing, so it
        // re-emits verbatim for a byte-exact round-trip (`{total, number}`).
        if (hole) out += `{${printExpr(hole.value)}${hole.format ?? ""}}`;
      }
      return `${out}\``;
    }
    case "IntLit":
      return String(intLiteralValue(node));
    case "DecLit":
      return node.value;
    // No `MoneyLit` case: `money("10.50")` is a `PrimitiveConversion` over a
    // `StringLit` now (one grammar path for `money(` — see
    // src/language/money-literal.ts), and that case below re-emits it
    // byte-identically, `JSON.stringify` on the string included.
    case "BoolLit":
      return node.value;
    case "NullLit":
      return "null";
    case "NowExpr":
      return "now()";
    case "ModelText":
      return `${node.kind ?? "label"}(${node.path.join(".")})`;
    case "ThisRef":
      return "this";
    case "IdRef":
      return "id";
    case "NameRef":
      return (node as { $sourceName?: string }).$sourceName ?? node.name;
    case "ParenExpr":
      return `${node.exposed ? "exposed" : ""}(${printExpr(node.inner)})`;
    case "UnaryExpr":
      return node.op === "not" ? `not ${printExpr(node.operand)}` : `-${printExpr(node.operand)}`;
    case "AwaitExpr":
      return `await ${printExpr(node.inner)}`;
    case "BinaryChain":
      return printBinaryChain(node);
    case "TernaryExpr":
      return `${printExpr(node.cond)} ? ${printExpr(node.thenExpr)} : ${printExpr(node.elseExpr)}`;
    case "PostfixChain":
      return printPostfixChain(node);
    case "WithExpr":
      return [
        printExpr(node.value),
        ...node.changes.map((c) =>
          wrapBraced(
            "with ",
            withIndent(() => c.fields.map((f) => `${f.name}: ${printExpr(f.value)}`)),
          ),
        ),
      ].join(" ");
    case "Lambda":
      return printLambda(node);
    case "BuilderCall":
      return printBuilderCall(node.type, node.entries);
    case "ObjectLit":
      return wrapBraced(
        "",
        withIndent(() => node.fields.map((f) => `${f.name}: ${printExpr(f.value)}`)),
      );
    case "ListLit": {
      // An empty list prints as `[ ]` (spaced) — the bare `[]` token is lexed
      // as the array-type marker, so an adjacent form wouldn't re-parse.
      const elems = node.elements ?? [];
      if (elems.length === 0) return "[ ]";
      return `[${withIndent(() => elems.map((e) => printExpr(e))).join(", ")}]`;
    }
    case "MatchExpr":
      return printMatch(node);
    case "CanExpr":
      return printCall(`can ${printExpr(node.receiver)}.${node.op}`, node.args);
    case "ExistsExpr":
      return `exists ${node.aggregate.$refText}${node.forWrite ? " for write" : ""} as ${node.binding} where ${printExpr(node.where)}`;
    case "PrimitiveConversion":
      // value is `Expression | undefined` in the generated AST (the
      // grammar's `value=Expression` doesn't force presence — a
      // parser error mid-construction yields undefined).  Render an
      // empty paren in that case; the validator will have surfaced
      // the parse error elsewhere.
      return node.value ? `${node.target}(${printExpr(node.value)})` : `${node.target}()`;
    default: {
      // Exhaustiveness guard — a new Expression node kind must be handled.
      const exhaustive: never = node;
      throw new Error(`printExpr: unhandled node ${(exhaustive as { $type: string }).$type}`);
    }
  }
}

/** Re-escape a template segment's literal text for backtick-source output —
 *  the inverse of `DddValueConverter`'s unescape.  Backtick / `{` / `}` /
 *  backslash are template-significant; control chars print as escapes for
 *  readability (they round-trip either way). */
function escapeTemplateSegment(s: string): string {
  return s.replace(/[\\`{}\n\r\t]/g, (c) => {
    switch (c) {
      case "\\":
        return "\\\\";
      case "`":
        return "\\`";
      case "{":
        return "\\{";
      case "}":
        return "\\}";
      case "\n":
        return "\\n";
      case "\r":
        return "\\r";
      case "\t":
        return "\\t";
      default:
        return c;
    }
  });
}

function printBinaryChain(node: Extract<Expression, { $type: "BinaryChain" }>): string {
  // `not` binds weaker than a comparison, so beside one it needs its own parentheses.
  const joins = node.ops.every((op) => op === "and" || op === "or" || op === "??");
  const operand = (e: Expression): string =>
    !joins && e.$type === "UnaryExpr" && e.op === "not" ? `(${printExpr(e)})` : printExpr(e);
  let out = operand(node.head);
  for (let i = 0; i < node.ops.length; i++) {
    out = `${out} ${node.ops[i]} ${operand(node.rest[i]!)}`;
  }
  return out;
}

function printPostfixChain(node: PostfixChain): string {
  let out = printExpr(node.head);
  for (const s of node.suffixes) {
    out = appendSuffix(out, s);
  }
  // Trailing `ignoring` filter-bypass clause (named-filter-bypass.md §11) on an
  // inline read (`Repo.all(...) ignoring softDeletable` / `... ignoring *`).
  if (node.bypassAll) out += " ignoring *";
  else if (node.bypass.length > 0) out += ` ignoring ${node.bypass.join(", ")}`;
  return out;
}

function appendSuffix(base: string, s: PostfixSuffix): string {
  if (isMemberSuffix(s)) {
    const head = `${base}.${s.member}`;
    if (!s.call) return head;
    if (!s.sorted) return printCall(head, s.args);
    // The `sort:` slot of a repository `all(…)` prints after the positional
    // argument, ahead of the named ones (`Orders.all(C, sort: […], page: …)`).
    const path = (p: LoadPath): string =>
      p.segments.map((g) => `${g.name}${g.collection ? "[]" : ""}`).join(".");
    const sort = `sort: [${s.sort.map((i) => `${path(i.path)}${i.direction ? ` ${i.direction}` : ""}`).join(", ")}]`;
    const positional = s.args.filter((a) => !a.name);
    const named = s.args.filter((a) => a.name);
    const items = withIndent(() => [
      ...positional.map((a) => printExpr(a.value)),
      sort,
      ...named.map((a) => `${a.name}: ${printExpr(a.value)}`),
    ]);
    return wrapArgList(head, "(", ")", items);
  }
  if (isCallSuffix(s)) {
    return printCall(base, s.args);
  }
  return base;
}

/** Print each item of a wrapped list.  Every item but the last is followed by
 *  a `,` once the list wraps, so it is printed with that column reserved —
 *  otherwise an item that exactly fills the budget overflows it by its comma. */
function printListItems<T>(items: readonly T[], print: (item: T) => string): string[] {
  return withIndent(() =>
    items.map((item, i) => (i < items.length - 1 ? withColumn(1, () => print(item)) : print(item))),
  );
}

/** `name: value`, the value printed as far right as its name pushes it. */
function printNamed(item: { name?: string; value: Expression }): string {
  if (!item.name) return printExpr(item.value);
  const label = `${item.name}: `;
  return `${label}${withColumn(label.length, () => printExpr(item.value))}`;
}

export function printCall(prefix: string, args: CallArg[]): string {
  const items = printListItems(args, printNamed);
  return wrapArgList(prefix, "(", ")", items);
}

function printBuilderCall(type: string, entries: { name?: string; value: Expression }[]): string {
  const items = printListItems(entries, printNamed);
  return wrapBraced(`${type} `, items);
}

function printLambda(node: Extract<Expression, { $type: "Lambda" }>): string {
  if (node.body) return `${node.param} => ${printExpr(node.body)}`;
  if (!printStatement) {
    throw new Error("printExpr: statement printer not registered for lambda block body");
  }
  if (node.stmts.length === 0) return `${node.param} => {}`;
  const body = indent(withIndent(() => node.stmts.map((s) => printStatement!(s))).join("\n"));
  return `${node.param} => {\n${body}\n}`;
}

function printMatch(node: Extract<Expression, { $type: "MatchExpr" }>): string {
  // Variant form (variant-match.md): a subject present ⇒ the arms are
  // `VariantType binding => value` rows over `node.varArms`.
  if (node.subject) {
    const arms = withIndent(() => {
      const rows = node.varArms.map((arm) => {
        return `${printArmHead(arm)} => ${printExpr(arm.value)}`;
      });
      if (node.elseExpr) rows.push(`else => ${printExpr(node.elseExpr)}`);
      return rows;
    });
    return `match ${printExpr(node.subject)} {\n${indent(arms.join(",\n"))}\n}`;
  }
  const arms = withIndent(() => {
    const rows = node.arms.map((arm) => `${printExpr(arm.cond)} => ${printExpr(arm.value)}`);
    if (node.elseExpr) rows.push(`else => ${printExpr(node.elseExpr)}`);
    return rows;
  });
  // Comma-separate arms: without separators a match-arm value expression
  // greedily consumes the next arm's condition (e.g. `... + name` followed
  // by `(visibility == ...)` parses as a call), so the printed form would
  // not round-trip.  The grammar accepts an optional comma between arms.
  return `match {\n${indent(arms.join(",\n"))}\n}`;
}

/** What stands before an arm's `=>`: a variant type with its binding, or, over
 *  an enum value, the value's name or `null`. */
export function printArmHead(arm: VariantArm | VariantStmtArm): string {
  if (!arm.varType) return arm.absent ? "null" : (arm.valueName ?? "");
  return `${printTypeAtomLite(arm.varType)}${arm.binding ? ` ${arm.binding}` : ""}`;
}

/** Minimal `TypeAtom` printer for a variant-match arm's type — inlined here
 *  (rather than imported from print-structural) to avoid an import cycle.
 *  Variant atoms are named carriers / id refs / primitives plus the postfix
 *  ctor / array / optional markers, which is all a union variant may be. */
function printTypeAtomLite(node: import("../generated/ast.js").TypeAtom): string {
  const base = node.base;
  let s: string;
  switch (base.$type) {
    case "PrimitiveType":
      s = printPrimitive(base);
      break;
    case "SlotType":
      s = "slot";
      break;
    case "ActionType":
      s = "action";
      break;
    case "SelfType":
      s = "Self id";
      break;
    case "IdType":
      s = `${base.target.$refText} id`;
      break;
    case "NamedType":
      s = base.target.$refText;
      break;
    default:
      s = "";
  }
  for (const c of node.ctors ?? []) s = `${s} ${c}`;
  if (node.array) s = `${s}[]`;
  if (node.optional) s = `${s}?`;
  return s;
}
