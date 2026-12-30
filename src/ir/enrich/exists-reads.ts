import { PLAIN_FIND_FLAGS } from "../types/loom-ir.js";

// Phase ⑥ — `exists <Agg> [for write] as <row> where …` beyond the plain read.
//
// Two derivations, both pure functions of facts enrichment already holds:
//
// 1. WRITE SCOPE.  `exists X for write as x where p` quantifies over the rows
//    the caller may write: X's read scope AND X's write scope
//    (`writeScopeFilter`), the pair every instance mutation's command load
//    applies.  The write scope is a predicate over `this`; it is rebound to the
//    quantified row and ANDed onto `where`, so every renderer — the correlated
//    SQL EXISTS of a query position and the synthesized read below — sees one
//    plain predicate over the row.  An aggregate with no write scope is
//    writable wherever it is readable, so `for write` adds nothing there.
//
// 2. IN-APP READ.  A `requires` gate or an operation `when` is evaluated in the
//    application layer before any query, so its `exists` cannot be a subquery.
//    It becomes a call to a synthesized single-row find on the quantified
//    aggregate's repository (the key-lookup-find pattern: `synthesized`, never
//    a route): the find's filter is `where` with the row as `this`, and every
//    subterm that does not read the row — an operation parameter, a field of
//    the gated row, a principal claim — is lifted into a find parameter whose
//    argument the gate passes.  The find applies the quantified aggregate's
//    read scope like any read of it, so a gate sees exactly the rows the same
//    `exists` sees in a query position.  The node records the call as `read`.
//
// The nodes are updated in place: an `exists` node is one lowered object that
// the IR may reference from more than one site (a criterion inlined twice, a
// filter carried onto a projection), and every reference must see the same
// derived facts.  `DERIVED` keeps a second enrichment of the same lowered
// model from ANDing the write scope twice.

import type {
  AggregateIR,
  EnrichedBoundedContextIR,
  EnrichedSubdomainIR,
  ExistsReadIR,
  ExprIR,
  FindIR,
  OperationIR,
  ParamIR,
  RepositoryIR,
  TypeIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { findUsesCurrentUser } from "../types/queries.js";
import { homeOf } from "../util/home-of.js";
import { inAppExists } from "../util/in-app-exists.js";
import { forEachContextExpr } from "../util/model-exprs.js";
import { isDenyFilter } from "../util/tenant-stance.js";
import { mapExprChildren, walkExprDeep } from "../util/walk.js";
import { withoutOrigin } from "./mask-flow.js";

type ExistsIR = Extract<ExprIR, { kind: "exists" }>;

const BOOL: TypeIR = { kind: "primitive", name: "bool" };

const CURRENT_USER: ExprIR = {
  kind: "ref",
  name: "currentUser",
  refKind: "current-user",
  type: { kind: "entity", name: "__User__", declKind: "principal" },
};

/** Nodes whose write scope has been ANDed in, with the `where` each was written
 *  with. */
const DERIVED = new WeakMap<ExistsIR, ExprIR>();

/** Both derivations over every context of one system.  A quantified aggregate
 *  is found in the context the `exists` names (one across contexts that share a
 *  database is admitted by `exists-checks.ts`); the synthesized find lands on the repository of the
 *  context that declares the aggregate. */
export function applyExistsDerivations(subdomains: EnrichedSubdomainIR[]): EnrichedSubdomainIR[] {
  const contexts = subdomains.flatMap((m) => m.contexts);
  /** context name → repository name → finds to add. */
  const additions = new Map<string, Map<string, FindIR[]>>();
  for (const ctx of contexts) deriveContext(ctx, contexts, additions);
  if (additions.size === 0) return subdomains;
  return subdomains.map((m) => ({
    ...m,
    contexts: m.contexts.map((ctx) => withFinds(ctx, additions.get(ctx.name))),
  }));
}

function deriveContext(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly EnrichedBoundedContextIR[],
  additions: Map<string, Map<string, FindIR[]>>,
): void {
  const aggregateOf = (x: ExistsIR): AggregateIR | undefined =>
    homeOf(x, ctx, contexts)?.aggregates.find((a) => a.name === x.aggregate);
  let any = false;
  forEachContextExpr(ctx, ({ expr }) => {
    if (expr.kind !== "exists") return;
    any = true;
    if (!expr.forWrite || DERIVED.has(expr)) return;
    const target = aggregateOf(expr);
    const stored = target && loweredAggregate(target).writeScopeFilter;
    if (stored) {
      DERIVED.set(expr, expr.where);
      expr.where = and(expr.where, rebindThis(stored, expr, ctx.name));
    }
  });
  if (!any) return;

  for (const host of ctx.aggregates) {
    for (const op of membersOf(host)) {
      for (const x of inAppExists(op)) {
        const target = aggregateOf(x);
        const owner = homeOf(x, ctx, contexts);
        const repo = owner?.repositories.find((r) => r.aggregateName === x.aggregate);
        if (!target || !owner || !repo) continue;
        const byRepo = additions.get(owner.name) ?? new Map<string, FindIR[]>();
        const list = byRepo.get(repo.name) ?? [];
        const draft = existsFind("", x, target);
        if (!draft) continue;
        const filter = draft.find.filter && movedTo(owner.name, draft.find.filter, ctx.name);
        const derived = {
          ...draft,
          find: named(
            { ...draft.find, filter },
            [matchedName(x, target), `findFor${host.name}${pascal(op.name)}`],
            [...repo.finds, ...list],
          ),
        };
        // A find whose filter keeps a principal term takes the request
        // principal as its last parameter, like every principal-reading find.
        const args = findUsesCurrentUser(derived.find)
          ? [...derived.args, CURRENT_USER]
          : derived.args;
        x.read = {
          repository: repo.name,
          find: derived.find.name,
          args,
        } satisfies ExistsReadIR;
        if (!list.includes(derived.find)) list.push(derived.find);
        byRepo.set(repo.name, list);
        additions.set(owner.name, byRepo);
      }
    }
  }
}

/** `ctx` with the synthesized finds its repositories gained. */
function withFinds(
  ctx: EnrichedBoundedContextIR,
  byRepo: ReadonlyMap<string, FindIR[]> | undefined,
): EnrichedBoundedContextIR {
  if (!byRepo) return ctx;
  const repositories: RepositoryIR[] = ctx.repositories.map((r) => {
    const add = (byRepo.get(r.name) ?? []).filter((f) => !r.finds.some((g) => g.name === f.name));
    return add.length ? { ...r, finds: [...r.finds, ...add] } : r;
  });
  return { ...ctx, repositories };
}

/** `find` under the first of the names `wants` that is free.  A read already on
 *  the repository with the same parameters and filter is that read; one with
 *  another filter keeps the name, and this one takes the next: the last name is
 *  numbered from its second use. */
function named(
  find: FindIR,
  wants: readonly [string | undefined, string],
  existing: readonly FindIR[],
): FindIR {
  const names = wants.filter((name) => name !== undefined);
  for (let n = 0; ; n++) {
    const name = names[n] ?? `${wants[1]}${n - names.length + 2}`;
    const holder = existing.find((f) => f.name === name);
    if (!holder) return { ...find, name };
    if (holder.synthesized && sameRead(holder, find)) return holder;
  }
}

/** The name an `exists` reads by: the fields it matches
 *  (`findByTargetAndGrantee`), among the rows the caller may write
 *  (`findWritableById`) when it asks for those.  Undefined when its condition is
 *  more than a few matches, or is the repository's own `findById`. */
function matchedName(x: ExistsIR, target: AggregateIR): string | undefined {
  const written = DERIVED.get(x);
  const asked = written ? existsFind("", { ...x, where: written }, target) : undefined;
  const fields = matchedFields((asked ?? existsFind("", x, target))?.find.filter);
  if (!fields) return undefined;
  const by = fields.map(pascal).join("And");
  if (written) return `findWritableBy${by}`;
  return by === "Id" ? undefined : `findBy${by}`;
}

const MATCHED_FIELDS_IN_A_NAME = 3;

/** The fields a conjunction of `this.<field> == <value>` compares, or
 *  undefined when the filter is anything else. */
function matchedFields(filter: ExprIR | undefined): string[] | undefined {
  const fields: string[] = [];
  const visit = (e: ExprIR | undefined): boolean => {
    if (e?.kind === "paren") return visit(e.inner);
    if (e?.kind !== "binary") return false;
    if (e.op === "&&") return visit(e.left) && visit(e.right);
    if (e.op !== "==") return false;
    const sides = [e.left, e.right].map(ownField);
    // A field against a field is no lookup value.
    if ((sides[0] === undefined) === (sides[1] === undefined)) return false;
    fields.push((sides[0] ?? sides[1])!);
    return true;
  };
  if (!visit(filter) || fields.length > MATCHED_FIELDS_IN_A_NAME) return undefined;
  return new Set(fields).size === fields.length ? fields : undefined;
}

function ownField(e: ExprIR): string | undefined {
  if (e.kind === "paren") return ownField(e.inner);
  return e.kind === "member" && e.receiver.kind === "this" ? e.member : undefined;
}

/** Two reads that ask the same, wherever each is written. */
function sameRead(a: FindIR, b: FindIR): boolean {
  const read = (f: FindIR): string => JSON.stringify({ ...f, name: "" }, withoutOrigin);
  return read(a) === read(b);
}

/** The members whose gates the application layer evaluates. */
function membersOf(agg: AggregateIR): OperationIR[] {
  // A private operation has no handler of its own: its caller is in-app.
  return [
    ...agg.creates,
    ...agg.operations.filter((o) => o.visibility !== "private"),
    ...agg.destroys,
  ];
}

/** The synthesized find behind one in-app `exists`, or undefined when a
 *  row-free subterm has no type to declare its parameter with. */
function existsFind(
  name: string,
  x: ExistsIR,
  target: AggregateIR,
): { find: FindIR; args: ExprIR[] } | undefined {
  const params: ParamIR[] = [];
  const args: ExprIR[] = [];
  let ok = true;
  /** The name `e` reads by, when it is a plain read. */
  const nameOf = (e: ExprIR | undefined): string | undefined =>
    e?.kind === "member"
      ? e.member
      : e?.kind === "ref" && (e.refKind === "this-prop" || e.refKind === "param")
        ? e.name
        : undefined;
  const taken = (name: string): boolean => params.some((p) => p.name === name);
  /** A parameter is called after the field it is compared with; a second one
   *  on that field, after the value passed for it. */
  const paramName = (compared: ExprIR | undefined, passed: ExprIR): string => {
    const field = nameOf(compared) ?? "value";
    if (!taken(field)) return field;
    const value = nameOf(passed);
    if (value !== undefined && !taken(value)) return value;
    let n = 2;
    while (taken(`${field}${n}`)) n++;
    return `${field}${n}`;
  };
  const lift = (e: ExprIR, hint: TypeIR | undefined, compared?: ExprIR): ExprIR => {
    if (!readsAnyRow(e)) {
      // A term that reads only the request principal (`currentUser.role ==
      // "manager"`, `currentTenant`) stays in the find: every find
      // renderer binds it from the principal exactly as a read scope does,
      // including the operating-tenant-vs-id-column text comparison an argument
      // of type `string` would lose.
      if (isInline(e) || readsOnlyPrincipal(e)) return e;
      const type = typeOf(e) ?? hint;
      if (!type) {
        ok = false;
        return e;
      }
      const p = paramName(compared, e);
      params.push({ name: p, type });
      args.push(e);
      return { kind: "ref", name: p, refKind: "param", type };
    }
    if (e.kind === "ref" && e.refKind === "row" && e.name === x.binding) return { kind: "this" };
    if (e.kind === "binary") {
      return {
        ...e,
        left: lift(e.left, typeOf(e.right) ?? e.rightType, e.right),
        right: lift(e.right, typeOf(e.left) ?? e.leftType, e.left),
      };
    }
    return mapExprChildren(e, (c) => lift(c, undefined));
  };
  const filter = lift(x.where, undefined);
  if (!ok) return undefined;
  const entity: TypeIR = { kind: "entity", name: target.name, declKind: "aggregate" };
  return {
    find: {
      ...PLAIN_FIND_FLAGS,
      name,
      params,
      returnType: { kind: "optional", inner: entity },
      filter,
      takeFirst: true,
      synthesized: true,
    },
    args,
  };
}

/** Subterms a find filter keeps as they are: constants, which read nothing
 *  from the gate's scope. */
function isInline(e: ExprIR): boolean {
  let reads = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "this" || x.kind === "id") reads = true;
    if (x.kind === "ref" && x.refKind !== "enum-value") reads = true;
  });
  return !reads;
}

/** True when `e` reads a quantified row — the outer one or one bound by an
 *  `exists` nested in it (a write scope's share rule).  Such a subterm stays in
 *  the find's filter: only the gate's own scope can be lifted into an argument. */
/** True when `e` reads the request principal and nothing else of the gate's
 *  scope (constants aside). */
function readsOnlyPrincipal(e: ExprIR): boolean {
  let principal = false;
  let other = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "this" || x.kind === "id") other = true;
    if (x.kind === "ref") {
      if (x.refKind === "current-user") principal = true;
      else if (x.refKind !== "enum-value") other = true;
    }
  });
  return principal && !other;
}

function readsAnyRow(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "row") found = true;
  });
  return found;
}

function typeOf(e: ExprIR): TypeIR | undefined {
  switch (e.kind) {
    case "member":
      return e.memberType;
    case "ref":
      return e.type;
    case "paren":
      return typeOf(e.inner);
    case "binary":
      return e.resultType;
    case "unary":
      return e.op === "!" ? BOOL : typeOf(e.operand);
    // No type on the node itself: the lift falls back to the comparison's
    // other side, and refuses the gate when there is none.
    case "literal":
    case "this":
    case "id":
    case "action-ref":
    case "authz-filter":
    case "call":
    case "convert":
    case "duration":
    case "exists":
    case "i18nFormat":
    case "lambda":
    case "list":
    case "match":
    case "method-call":
    case "modelText":
    case "new":
    case "object":
    case "coalesce":
    case "ternary":
      return undefined;
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** `p`, written in context `from`, as context `to` holds it: an `exists` over
 *  another context names it, one over `to` itself names none. */
function movedTo(to: string, p: ExprIR, from: string): ExprIR {
  if (from === to) return p;
  const go = (e: ExprIR): ExprIR => {
    const moved = mapExprChildren(e, go);
    if (moved.kind !== "exists") return moved;
    const { context = from, ...rest } = moved;
    return context === to ? rest : { ...rest, context };
  };
  return go(p);
}

/** `p`, written in the quantified aggregate's context, with its `this` (and bare
 *  fields) rebound to the quantified row, for the body `x` stands in, in context
 *  `here`. */
function rebindThis(p: ExprIR, x: ExistsIR, here: string): ExprIR {
  const from = x.context === undefined ? {} : { context: x.context };
  const rowType: TypeIR = {
    kind: "entity",
    name: x.aggregate,
    declKind: "aggregate",
    ...from,
  };
  const row: ExprIR = { kind: "ref", name: x.binding, refKind: "row", type: rowType };
  const rowId: ExprIR = {
    kind: "member",
    receiver: row,
    member: "id",
    receiverType: rowType,
    memberType: { kind: "id", targetName: x.aggregate, ...from },
  };
  const go = (e: ExprIR): ExprIR => {
    // `deny write`: no row is writable.  Spelled as a test of the row (its
    // never-null key) because a query predicate must test a column — a bare
    // `false` is not one.
    if (isDenyFilter(e)) {
      return {
        kind: "binary",
        op: "==",
        left: rowId,
        right: { kind: "literal", lit: "null", value: "null" },
        leftType: { kind: "id", targetName: x.aggregate, ...from },
        resultType: BOOL,
      };
    }
    if (e.kind === "this") return row;
    if (e.kind === "id") return rowId;
    if (e.kind === "ref" && e.refKind === "this-prop") {
      return {
        kind: "member",
        receiver: row,
        member: e.name,
        receiverType: rowType,
        memberType: e.type ?? { kind: "primitive", name: "string" },
      };
    }
    // Inside a nested quantifier `this` still names the write-scoped row, so
    // the rebinding recurses into it too.
    return mapExprChildren(e, go);
  };
  return go(movedTo(here, p, x.context ?? here));
}

function and(l: ExprIR, r: ExprIR): ExprIR {
  return {
    kind: "binary",
    op: "&&",
    left: { kind: "paren", inner: l },
    right: { kind: "paren", inner: r },
    leftType: BOOL,
    rightType: BOOL,
    resultType: BOOL,
  };
}

function pascal(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}
