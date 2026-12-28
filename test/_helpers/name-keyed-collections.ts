// Finds a Map or Set that spans several contexts and is keyed by a declaration's
// bare name: `new Map(contexts.flatMap((c) => c.events).map((e) => [e.name, e]))`,
// or a `.set(e.name, …)` / `.add(e.name)` in a loop over the contexts.  Two
// contexts may declare one name, so such a collection answers with one of them.
//
// Syntactic: the key's variable is followed to what it iterates over, and that to
// the context list.  A key a helper returns is not followed.

import ts from "typescript";

const DECLARATIONS = new Set([
  "aggregates",
  "channels",
  "enums",
  "events",
  "payloads",
  "projections",
  "valueObjects",
  "workflows",
]);
/** What a listener, a channel or a ui spells an event's name with. */
const EVENT_NAMES = new Set(["event", "eventRef", "eventType"]);
const LISTENERS = new Set(["creates", "handlers", "notifications", "subscriptions"]);

/** `e` without the wrappers that leave its value alone. */
function bare(e: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e))
    return bare(e.expression);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    return bare(e.left);
  return e;
}

/** The receiver of `e` when it is a call of one of `methods`. */
function receiverOf(e: ts.Node, ...methods: string[]): ts.Expression | undefined {
  return ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    methods.includes(e.expression.name.text)
    ? e.expression.expression
    : undefined;
}

/** What the variable `id` iterates over: the subject of its `for … of`, or the
 *  list whose callback takes it. */
function iteratedOver(id: ts.Identifier): ts.Expression | undefined {
  for (let n: ts.Node = id; n.parent; n = n.parent) {
    const p = n.parent;
    if (
      ts.isForOfStatement(p) &&
      n === p.statement &&
      ts.isVariableDeclarationList(p.initializer) &&
      p.initializer.declarations[0]?.name.getText() === id.text
    )
      return p.expression;
    if (ts.isFunctionLike(p) && p.parameters.some((q) => q.name.getText() === id.text)) {
      const call = p.parent;
      return ts.isCallExpression(call) &&
        ts.isPropertyAccessExpression(call.expression) &&
        call.arguments[0] === p &&
        p.parameters[0]?.name.getText() === id.text
        ? call.expression.expression
        : undefined;
    }
  }
  return undefined;
}

/** Whether `list` holds members, called one of `members`, of several owners. */
function ofSeveral(list: ts.Expression, members: ReadonlySet<string>): boolean {
  const e = bare(list);
  const filtered = receiverOf(e, "filter");
  if (filtered) return ofSeveral(filtered, members);
  if (ts.isPropertyAccessExpression(e)) {
    const owner = bare(e.expression);
    const over = ts.isIdentifier(owner) ? iteratedOver(owner) : undefined;
    if (!over || !members.has(e.name.text)) return false;
    // `c.projections` → `p.handlers`: the owner of a listener or a channel is one
    // of several contexts only if it is itself a member of several.
    return ts.isPropertyAccessExpression(bare(over)) &&
      DECLARATIONS.has((bare(over) as ts.PropertyAccessExpression).name.text)
      ? ofSeveral(over, DECLARATIONS)
      : true;
  }
  if (receiverOf(e, "flatMap")) {
    const f = (e as ts.CallExpression).arguments[0];
    if (!f || !ts.isArrowFunction(f) || ts.isBlock(f.body)) return false;
    let body = bare(f.body);
    for (let r = receiverOf(body, "filter"); r; r = receiverOf(body, "filter")) body = bare(r);
    return ts.isPropertyAccessExpression(body) && members.has(body.name.text);
  }
  return false;
}

const CARRIED = new Set(["carries"]);

function isBareName(key: ts.Expression): boolean {
  const k = bare(key);
  if (ts.isIdentifier(k)) {
    const over = iteratedOver(k);
    return over !== undefined && ofSeveral(over, CARRIED);
  }
  if (!ts.isPropertyAccessExpression(k) || !ts.isIdentifier(k.expression)) return false;
  const over = iteratedOver(k.expression);
  if (!over) return false;
  if (EVENT_NAMES.has(k.name.text)) return ofSeveral(over, LISTENERS);
  return k.name.text === "name" && ofSeveral(over, DECLARATIONS);
}

/** Whether `n` stands in the list a `new Map(…)` / `new Set(…)` is made of. */
function buildsCollection(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n.parent; p && !ts.isStatement(p); p = p.parent)
    if (ts.isNewExpression(p) && ["Map", "Set"].includes(p.expression.getText())) return true;
  return false;
}

/** The lines (from 1) of `text` that key a Map or Set over several contexts by a
 *  bare name. */
export function nameKeyedLines(text: string): number[] {
  const file = ts.createSourceFile("scan.ts", text, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (n: ts.Node): void => {
    let key: ts.Expression | undefined;
    if (receiverOf(n, "set", "add")) key = (n as ts.CallExpression).arguments[0];
    else if (
      ts.isArrowFunction(n) &&
      !ts.isBlock(n.body) &&
      receiverOf(n.parent, "map") &&
      buildsCollection(n)
    ) {
      const body = bare(n.body);
      key = ts.isArrayLiteralExpression(body) ? body.elements[0] : body;
    }
    if (key && isBareName(key))
      lines.push(file.getLineAndCharacterOfPosition(n.getStart()).line + 1);
    ts.forEachChild(n, visit);
  };
  visit(file);
  return lines;
}
