// Whether a generated node store narrows its rows to the scope it is opened with.
//
//   openPlanViews(work).all()
//
// Three things together make the rows one tenant's, and each is read here: the
// store takes a scope, alone or as the caller of a `work`, every query in it uses
// that scope, and whoever opens it hands over one a maker made.  `tsc` holds the first call to the second, but
// not a query that ignores its scope, nor a store that stopped asking for one.

import ts from "typescript";
import { type Body, calledName, isFunction, type NodeCalls } from "./node-calls.js";

const isStore = (file: string): boolean => /\.(?:store|repository)\.ts$/.test(file);

/** The scopes that name whose rows; `SystemScope` says why nobody's. */
const NARROWS = new Set(["PrincipalScope", "ReactionScope", "TenantScope", "Caller", "Actor"]);
const typeName = (p: ts.ParameterDeclaration): string =>
  p.type && ts.isTypeReferenceNode(p.type) ? p.type.typeName.getText() : "";
/** A parameter typed as a scope, or as a choice between scopes that all narrow. */
const isScope = (p: ts.ParameterDeclaration): boolean =>
  p.type !== undefined &&
  (ts.isUnionTypeNode(p.type) ? [...p.type.types] : [p.type]).every(
    (t) => ts.isTypeReferenceNode(t) && NARROWS.has(t.typeName.getText()),
  );
/** A parameter `work: Work<StoreCaller>`: the scope is its caller. */
const isWork = (p: ts.ParameterDeclaration): boolean => typeName(p) === "Work" && !saysSystem(p);
/** `SystemScope` or `Work<SystemScope>`: the store says it works on every tenant's rows,
 *  and `tsc` refuses it the work of any narrower caller. */
const saysSystem = (p: ts.ParameterDeclaration): boolean =>
  typeName(p) === "SystemScope" ||
  (typeName(p) === "Work" &&
    p.type !== undefined &&
    ts.isTypeReferenceNode(p.type) &&
    p.type.typeArguments?.length === 1 &&
    p.type.typeArguments[0]!.getText() === "SystemScope");
/** The capture of what a commit owes: it only inserts, and each row names the tenant its
 *  event was raised in, which need not be the caller's. */
const CAPTURE = "platform/outbox.store.ts#recordOutbox";

/** A query of the store: where it is, and the table or entity it names. */
interface Query {
  readonly at: ts.CallExpression;
  readonly table: ts.Node;
}

function queriesOf(body: Body, calls: NodeCalls): Query[] {
  const out: Query[] = [];
  for (const { node } of body.calls) {
    const verb = calledName(node)?.getText() ?? "";
    const table = node.arguments[0];
    if (!table || !QUERY_VERBS.has(verb)) continue;
    const name = ts.isPropertyAccessExpression(table) ? table.name : table;
    if (ts.isIdentifier(name) && hasTenant(name, calls)) out.push({ at: node, table: name });
  }
  return out;
}
const QUERY_VERBS = new Set([
  // drizzle
  ...["from", "update", "delete", "insert"],
  // MikroORM
  ...["find", "findOne", "findOneOrFail", "count", "findAndCount", "createQueryBuilder"],
  ...["nativeUpdate", "nativeDelete", "upsert"],
]);

/** Whether the table's rows belong to a tenant: its declaration has the column. */
const hasTenant = (table: ts.Node, calls: NodeCalls): boolean =>
  calls
    .declarationsOf(table)
    .some(
      (d) => ts.isVariableDeclaration(d) && /\btenant(Id)?: /.test(d.initializer?.getText() ?? ""),
    );

/** The names in `body` whose value comes from `param`, of a `work` from its caller. */
function derivedFrom(
  param: ts.ParameterDeclaration,
  body: Body,
  calls: NodeCalls,
): ReadonlySet<ts.Node> {
  const from = new Set<ts.Node>(isWork(param) ? [] : [param]);
  /** `work.caller`, and `{ caller }` taken out of `work`. */
  const isCaller = (n: ts.Node): boolean =>
    isWork(param) &&
    (ts.isPropertyAccessExpression(n)
      ? n.name.text === "caller" &&
        ts.isIdentifier(n.expression) &&
        calls.declarationsOf(n.expression).includes(param)
      : ts.isBindingElement(n) &&
        (n.propertyName ?? n.name).getText() === "caller" &&
        ts.isVariableDeclaration(n.parent.parent) &&
        n.parent.parent.initializer !== undefined &&
        ts.isIdentifier(n.parent.parent.initializer) &&
        calls.declarationsOf(n.parent.parent.initializer).includes(param));
  let grew = true;
  while (grew) {
    grew = false;
    const visit = (n: ts.Node): void => {
      if (isCaller(n) && !from.has(n)) {
        from.add(n);
        grew = true;
      }
      if (ts.isVariableDeclaration(n) && !from.has(n) && n.initializer) {
        // A function, or a handle queried through, is not a value of the scope.
        if (!isFunction(n.initializer) && uses(n.initializer, from, calls)) {
          from.add(n);
          // `const { tenant } = caller`: the names it takes out are declared by the elements.
          if (ts.isObjectBindingPattern(n.name)) for (const e of n.name.elements) from.add(e);
          grew = true;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(body.node);
  }
  return from;
}

function uses(node: ts.Node, from: ReadonlySet<ts.Node>, calls: NodeCalls): boolean {
  if (from.has(node)) return true;
  if (ts.isIdentifier(node) && calls.declarationsOf(node).some((d) => from.has(d))) return true;
  return ts.forEachChild(node, (c) => uses(c, from, calls) || undefined) ?? false;
}

/** The whole chain a query is part of: `conn.select().from(t).where(…).limit(1)`. */
function chainOf(call: ts.Node): ts.Node {
  let n = call;
  while (
    (ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n) ||
    (ts.isCallExpression(n.parent) && n.parent.expression === n)
  )
    n = n.parent;
  return n;
}

/** Whether a condition of the chain, or a term of its `and(…)`, is one `holds`. */
function conditionedBy(chain: ts.Node, holds: (e: ts.CallExpression) => boolean): boolean {
  const met = (e: ts.Node): boolean =>
    ts.isCallExpression(e) &&
    (holds(e) || (e.expression.getText() === "and" && e.arguments.some(met)));
  for (let n = chain; ts.isCallExpression(n) || ts.isPropertyAccessExpression(n); n = n.expression)
    if (ts.isCallExpression(n) && calledName(n)?.getText() === "where" && n.arguments.some(met))
      return true;
  return false;
}

/** Called with nothing it should drop: no argument, or only whose rows. */
const dropsNothing = (args: readonly ts.Expression[]): boolean =>
  args.every(
    (a) =>
      ts.isObjectLiteralExpression(a) &&
      a.properties.every(
        (p) =>
          (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
          p.name.getText() === "by",
      ),
  );

/** The table's own row scope, as a repository reads it: a function of
 *  `read-scopes.ts` that compares the tenant of this very table. */
const behindReadScope = (q: Query, calls: NodeCalls): boolean =>
  conditionedBy(
    chainOf(q.at),
    (e) =>
      dropsNothing(e.arguments) &&
      calls
        .declarationsOf(e.expression)
        .some(
          (d) =>
            d.getSourceFile().fileName.endsWith("/read-scopes.ts") &&
            comparesTenantOf(d, new Set(calls.declarationsOf(q.table)), calls),
        ),
  );

/** `eq(<table>.tenant, …)` somewhere in `scope`; a runtime table spells it `tenantId`. */
function comparesTenantOf(scope: ts.Node, table: ReadonlySet<ts.Node>, calls: NodeCalls): boolean {
  if (ts.isCallExpression(scope) && scope.expression.getText() === "eq") {
    const column = scope.arguments[0];
    if (
      column &&
      ts.isPropertyAccessExpression(column) &&
      (column.name.text === "tenant" || column.name.text === "tenantId") &&
      calls
        .declarationsOf(
          ts.isPropertyAccessExpression(column.expression)
            ? column.expression.name
            : column.expression,
        )
        .some((d) => table.has(d))
    )
      return true;
  }
  return ts.forEachChild(scope, (c) => comparesTenantOf(c, table, calls) || undefined) ?? false;
}

/** A row only a repository or a gated function answers: a marked type of a gates module.
 *  The class, or the read-only row without its mark, is no proof that a read admitted it. */
const isHeldRow = (p: ts.ParameterDeclaration, calls: NodeCalls): boolean =>
  p.type !== undefined &&
  (ts.isUnionTypeNode(p.type) ? [...p.type.types] : [p.type]).every(
    (t) =>
      ts.isTypeReferenceNode(t) &&
      /^(?:Loaded|Changed|New|Stored)/.test(t.typeName.getText()) &&
      calls
        .declarationsOf(t.typeName)
        .some((d) => d.getSourceFile().fileName.endsWith(".gates.ts")),
  );

/** Whether a query keeps to a row its method was handed: it reads by that row's id,
 *  or writes what the row says. */
function keepsToHeldRow(q: Query, calls: NodeCalls): boolean {
  let method: ts.Node | undefined = q.at.parent;
  while (method && !ts.isFunctionLike(method)) method = method.parent;
  if (!method) return false;
  const held = new Set<ts.Node>(method.parameters.filter((p) => isHeldRow(p, calls)));
  if (held.size === 0) return false;
  const chain = chainOf(q.at);
  if (calledName(q.at)?.getText() === "insert") return uses(chain, held, calls);
  // `held.id` itself: `held.customer.id` names another row.
  const isId = (n: ts.Node): boolean =>
    (ts.isPropertyAccessExpression(n) &&
      n.name.text === "id" &&
      ts.isIdentifier(n.expression) &&
      calls.declarationsOf(n.expression).some((d) => held.has(d))) ||
    (ts.forEachChild(n, (c) => isId(c) || undefined) ?? false);
  return conditionedBy(
    chain,
    (e) => e.expression.getText() === "eq" && e.arguments[1] !== undefined && isId(e.arguments[1]),
  );
}

/** Whether a function answers only a yes or no that it compares with the scope: the
 *  rows it reads stay in it.  Every `return` of its own uses the scope or is a constant. */
function answersOfScope(
  fn: ts.FunctionDeclaration,
  from: ReadonlySet<ts.Node>,
  calls: NodeCalls,
): boolean {
  if (fn.type?.getText().replace(/\s/g, "") !== "Promise<boolean>") return false;
  const answers: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n) && n.expression) answers.push(n.expression);
    ts.forEachChild(n, visit);
  };
  if (fn.body) visit(fn.body);
  const constant = (e: ts.Expression): boolean =>
    e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword;
  const compared = answers.filter((e) => !constant(e));
  return compared.length > 0 && compared.every((e) => uses(e, from, calls));
}

/** Whether an argument is a value with its type cast away. */
function castAway(node: ts.Node): boolean {
  if (ts.isAsExpression(node) && /^(?:any|never|unknown)$/.test(node.type.getText())) return true;
  return ts.isCallExpression(node)
    ? false
    : (ts.forEachChild(node, (c) => castAway(c) || undefined) ?? false);
}

export interface StoreScopes {
  /** The scoped store functions the app calls, `file#function`. */
  readonly opened: readonly string[];
  readonly findings: readonly string[];
}

/** `unscoped`: the functions the model lets read past the scope. */
export function storeScopes(
  calls: NodeCalls,
  unscoped: ReadonlySet<string> = new Set(),
): StoreScopes {
  const opened = new Set<string>();
  const findings = new Set<string>();
  const scoped = new Map<Body, number>();
  for (const body of calls.bodies) {
    // A repository's scope is the ambient caller's: the read sweep judges it.
    if (!isStore(body.file) || !ts.isFunctionDeclaration(body.node)) continue;
    const at = `${body.file}#${body.label}`;
    const queries = queriesOf(body, calls);
    // A query behind the table's read scope is narrowed as a repository's is, and one
    // about a row the caller holds as that row was.
    const narrowed = (q: Query): boolean => behindReadScope(q, calls) || keepsToHeldRow(q, calls);
    const index = body.node.parameters.findIndex((p) => isScope(p) || isWork(p));
    if (index < 0) {
      const says = at === CAPTURE || body.node.parameters.some(saysSystem);
      const open = queries.filter((q) => !narrowed(q));
      if (open.length > 0 && !says && opensHandle(body.node))
        findings.add(`${at}: queries tenant rows and takes no scope`);
      continue;
    }
    scoped.set(body, index);
    const from = derivedFrom(body.node.parameters[index]!, body, calls);
    if (unscoped.has(body.label) || answersOfScope(body.node, from, calls)) continue;
    for (const q of queries) {
      const chain = chainOf(q.at);
      if (!uses(chain, from, calls) && !narrowed(q))
        findings.add(`${at}: a query of ${q.table.getText()} does not use the scope`);
    }
  }
  for (const body of calls.bodies) {
    if (!calls.reached(body)) continue;
    for (const { node, targets } of body.calls) {
      for (const d of targets) {
        const store = calls.bodyOf(d);
        const index = store && scoped.get(store);
        if (store === undefined || index === undefined) continue;
        opened.add(`${store.file}#${store.label}`);
        const scope = node.arguments[index];
        if (!scope || castAway(scope))
          findings.add(`${body.file}#${body.label}: opens ${store.label} without a scope`);
      }
    }
  }
  return { opened: [...opened].sort(), findings: [...findings].sort() };
}

/** The row scopes a store builds and no query takes: `file#function: orderScope`.
 *  The read sweep reads a query's window, where a scope left lying counts too. */
export function droppedScopes(calls: NodeCalls): string[] {
  const out = new Set<string>();
  for (const body of calls.bodies) {
    if (body.file.endsWith("/read-scopes.ts")) continue;
    for (const { node, targets } of body.calls) {
      if (!targets.some((d) => d.getSourceFile?.().fileName.endsWith("/read-scopes.ts"))) continue;
      if (!narrowsAQuery(node, body, calls))
        out.add(`${body.file}#${body.label}: ${node.expression.getText()}`);
    }
  }
  return [...out].sort();
}

/** The calls that take a condition. */
const CONDITIONS = new Set([
  "where",
  "having",
  "on",
  "leftJoin",
  "innerJoin",
  "rightJoin",
  "fullJoin",
]);

function narrowsAQuery(node: ts.Node, body: Body, calls: NodeCalls): boolean {
  /** Whether some use of `declared` in `inside` narrows a query. */
  const usedIn = (declared: ts.Declaration, inside: Body): boolean => {
    let used = false;
    const visit = (x: ts.Node): void => {
      if (used) return;
      if (
        ts.isIdentifier(x) &&
        x !== (declared as ts.NamedDeclaration).name &&
        calls.declarationsOf(x).includes(declared)
      )
        used = narrowsAQuery(x, inside, calls);
      ts.forEachChild(x, visit);
    };
    visit(inside.node);
    return used;
  };
  for (let n = node; n !== body.node && n.parent; n = n.parent) {
    const p = n.parent;
    if (ts.isCallExpression(p) && p.expression !== n) {
      const callee = calledName(p);
      if (CONDITIONS.has(callee?.getText() ?? "")) return true;
      // Handed to another function: what that one does with the parameter.
      const at = p.arguments.indexOf(n as ts.Expression);
      const takers = callee && at >= 0 ? calls.declarationsOf(callee) : [];
      const params = takers.flatMap((d) => {
        const taker = calls.bodyOf(d);
        const param = ts.isFunctionLike(d) ? d.parameters[at] : undefined;
        return taker && param && taker !== body ? [{ taker, param }] : [];
      });
      if (params.length > 0) return params.every(({ taker, param }) => usedIn(param, taker));
    } else if ((ts.isVariableDeclaration(p) || ts.isParameter(p)) && p.initializer === n) {
      return usedIn(p, body);
    } else if (ts.isExpressionStatement(p) || ts.isVoidExpression(p)) return false;
  }
  return false;
}

/** Whether a function takes the database: `db: Db`. */
const opensHandle = (fn: ts.FunctionDeclaration): boolean =>
  fn.parameters.some((p) => typeName(p) === "Db");
