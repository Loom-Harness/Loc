// -------------------------------------------------------------------------
// Shared check helpers — the generic ExprIR walker and the column /
// queryable-subset predicate helpers, used across several check modules.
// -------------------------------------------------------------------------

import { nearestName } from "../../../util/edit-distance.js";
import { intrinsicFor, intrinsicReturnType } from "../../../util/intrinsics.js";
import {
  type BackendConstruct,
  platformBackendOwnedBy,
} from "../../../util/target-capabilities.js";
import { MATCHES_FN } from "../../../util/word-search.js";
import type { AggregateIR, BoundedContextIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { listMembership } from "../../util/list-membership.js";
import { isParamTerm } from "../../util/param-term.js";
import { principalMembership, principalTerm } from "../../util/principal-term.js";
import { durationCtorOperand, isDatetimeTypedIR } from "../../util/temporal.js";
import { walkExprDeep } from "../../util/walk.js";
import { isStoredField, wordSearch } from "../../util/word-search.js";
import { writtenName } from "../../util/written-name.js";

/** True when `name` is a stored field, containment, or derived property
 *  of the aggregate — the set of members a `sort` / `loads` path may
 *  root at. */
export function aggregateHasMember(agg: AggregateIR, name: string): boolean {
  return (
    agg.fields.some((f) => f.name === name) ||
    agg.contains.some((c) => c.name === name) ||
    agg.derived.some((d) => d.name === name)
  );
}

/** The nearest stored field to `name` on `agg` — the "did you mean" for an
 *  unknown `sort` head.  Stored fields first so a near miss lands on a column
 *  before it lands on a containment / derived property. */
export function nearestAggregateMember(agg: AggregateIR, name: string): string | undefined {
  return nearestName(name, [
    ...agg.fields.map((f) => f.name),
    ...agg.contains.map((c) => c.name),
    ...agg.derived.map((d) => d.name),
  ]);
}

/** An unknown column reference: `text` is the quoted offending path (with the
 *  reason when the member exists but is not a column), `suggestion` the
 *  nearest real column path when there is a near miss. */
export interface UnknownColumnRef {
  text: string;
  suggestion?: string;
}

/** The refusal of a contained part read as a query operand (`spare == null`), in either
 *  spelling: no storage shape has a column for one that a query could test. */
function containedPart(
  name: string,
  agg: Pick<AggregateIR, "contains">,
): UnknownColumnRef | undefined {
  return agg.contains.some((c) => c.name === name)
    ? {
        text:
          `'this.${name}' (a contained part is no column, so a query cannot test it: ` +
          `keep what the condition asks in a field that the operations set)`,
      }
    : undefined;
}

/** Walk an already-queryable expression and return the first
 * `this.<X>` member access whose `<X>` doesn't correspond to a real
 * aggregate field.  Returns null if every column reference resolves
 * cleanly. */
export function firstUnknownColumnRef(
  e: ExprIR,
  // Structural column source — an aggregate (fields + containments + derived)
  // or a workflow's instance state (`stateFields` only; no containments /
  // derived).  AggregateIR satisfies this directly; a workflow source passes
  // `{ fields: wf.stateFields, contains: [], derived: [] }`
  // (workflow-instance-views.md).
  agg: Pick<AggregateIR, "fields" | "contains" | "derived">,
  ctx: BoundedContextIR,
  opts?: {
    /** Admit `this.id` (the aggregate's own key) as a known column.  Set by
     *  the capability-filter selectability loop only: a filter predicate is
     *  always AGGREGATE-rooted, where `id` is a real stored column on every
     *  backend — the derived tenancy registry self-scope (`this.id ==
     *  currentUser.<claim>`) is the motivating shape.  Find /
     *  retrieval `where`s keep the strict field-list check (a
     *  workflow-instance read-model source has no `id` column, so admitting it
     *  there would emit SQL against a missing column). */
    allowSelfId?: boolean;
  },
): UnknownColumnRef | null {
  switch (e.kind) {
    case "literal":
    case "this":
    case "id":
      return null;
    case "ref":
      return (e.refKind === "this-prop" && containedPart(e.name, agg)) || null;
    case "paren":
      return firstUnknownColumnRef(e.inner, agg, ctx, opts);
    case "unary":
      return firstUnknownColumnRef(e.operand, agg, ctx, opts);
    case "binary":
      return (
        firstUnknownColumnRef(e.left, agg, ctx, opts) ??
        firstUnknownColumnRef(e.right, agg, ctx, opts)
      );
    case "member": {
      // `this.X` — direct column.  Verify X is on the aggregate.
      if (e.receiver.kind === "this") {
        if (opts?.allowSelfId && e.member === "id" && e.memberType.kind === "id") return null;
        const fld = agg.fields.find((f) => f.name === e.member);
        if (fld) return null;
        const derived = agg.derived.find((d) => d.name === e.member);
        if (derived) {
          // Derived isn't a stored column — emitting SQL against it
          // would also fail.  Reject with a more specific message.
          return {
            text: `'this.${e.member}' (derived properties are computed, not stored as columns)`,
          };
        }
        const contained = containedPart(e.member, agg);
        if (contained) return contained;
        const columns = agg.fields.map((f) => f.name);
        if (opts?.allowSelfId) columns.push("id");
        const near = nearestName(e.member, columns);
        return { text: `'this.${e.member}'`, suggestion: near ? `this.${near}` : undefined };
      }
      // `this.vo.sub` — value-object flattened column.  Verify vo
      // is a VO-typed field AND sub is a field on the VO.
      if (
        e.receiver.kind === "member" &&
        e.receiver.receiver.kind === "this" &&
        e.receiver.memberType.kind === "valueobject"
      ) {
        const voField = agg.fields.find(
          (f) => f.name === (e.receiver as { member: string }).member,
        );
        const voMember = (e.receiver as { member: string }).member;
        if (!voField) {
          const near = nearestName(
            voMember,
            agg.fields.map((f) => f.name),
          );
          return { text: `'this.${voMember}'`, suggestion: near ? `this.${near}` : undefined };
        }
        const voName =
          e.receiver.memberType.kind === "valueobject" ? e.receiver.memberType.name : "";
        const vo = ctx.valueObjects.find((v) => v.name === voName);
        if (vo?.fields.some((f) => f.name === e.member)) return null;
        const near = vo
          ? nearestName(
              e.member,
              vo.fields.map((f) => f.name),
            )
          : undefined;
        return {
          text: `'this.${voMember}.${e.member}'`,
          suggestion: near ? `this.${voMember}.${near}` : undefined,
        };
      }
      return null;
    }
    case "method-call":
      // Membership query (`this.<refColl>.contains(x)`) — verify the
      // collection field itself exists; the argument is a parameter,
      // not a column.
      return firstUnknownColumnRef(e.receiver, agg, ctx);
    case "duration":
      // A5 temporal: `createdAt > now() - days(n)` IS queryable
      // (`firstNonQueryableNode` admits the direct constructor form and
      // recurses into its amount), so the amount can name a column and has to
      // be verified like any other operand.  The hand-rolled switch had no arm
      // for it and answered "no unknown column" for `days(this.typo)`.
      return firstUnknownColumnRef(e.amount, agg, ctx, opts);
    // Not reachable from a `where`: `firstNonQueryableNode` refuses every kind
    // below outright (a call, a match, a list, a ctor, a conversion, a lambda,
    // an i18n hole, an authz sentinel, an action reference, a ternary), so
    // there is no column reference here to leave unverified.  Named rather than
    // left to a `default:` so a new `ExprIR` kind is a decision taken in the
    // queryability gate and here together.
    case "exists": {
      // The enclosing row's columns (`this.x`) are checked against `agg`; the
      // quantified row's (`s.x`) against its own aggregate.
      const outer = firstUnknownColumnRef(e.where, agg, ctx, opts);
      if (outer) return outer;
      const quantified =
        e.context === undefined && ctx.aggregates.find((a) => a.name === e.aggregate);
      return quantified ? firstUnknownRowColumn(e.where, e.binding, quantified) : null;
    }
    case "action-ref":
    case "authz-filter":
    case "call":
    case "convert":
    case "i18nFormat":
    case "modelText":
    case "lambda":
    case "list":
    case "match":
    case "new":
    case "object":
    case "coalesce":
    case "ternary":
      return null;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      return null;
    }
  }
}

/** A reference to the row an `exists … as <row>` binds. */
function isRowRef(e: ExprIR): boolean {
  return e.kind === "ref" && e.refKind === "row";
}

/** `<row>.<col>` / `<row>.<vo>.<sub>` — a column of a quantified row.  Only the
 *  direct read: an intrinsic or date arithmetic over one is refused by
 *  `firstNonQueryableNode`, so every renderer handles exactly these two. */
function isRowColumn(e: ExprIR): boolean {
  if (e.kind === "paren") return isRowColumn(e.inner);
  if (e.kind !== "member") return false;
  if (isRowRef(e.receiver)) return true;
  return e.receiver.kind === "member" && isRowRef(e.receiver.receiver);
}

/** True when `e` reads an `exists` row anywhere inside it. */
function readsRow(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    if (isRowRef(x)) found = true;
  });
  return found;
}

function isBoolTyped(e: ExprIR): boolean {
  const x = e.kind === "paren" ? e.inner : e;
  const t = x.kind === "member" ? x.memberType : x.kind === "ref" ? x.type : undefined;
  return t?.kind === "primitive" && t.name === "bool";
}

/** The first `<row>.<x>` read inside an `exists` predicate whose `<x>` is not a
 *  stored column of the quantified aggregate (an unknown name, a derived, a
 *  containment).  `id` is the quantified table's primary key and always a
 *  column. */
function firstUnknownRowColumn(
  e: ExprIR,
  binding: string,
  agg: Pick<AggregateIR, "fields" | "contains" | "derived">,
): UnknownColumnRef | null {
  let found: UnknownColumnRef | null = null;
  walkExprDeep(e, (x) => {
    if (found || x.kind !== "member") return;
    if (x.receiver.kind !== "ref" || x.receiver.refKind !== "row" || x.receiver.name !== binding)
      return;
    if (x.member === "id" || agg.fields.some((f) => f.name === x.member)) return;
    const columns = ["id", ...agg.fields.map((f) => f.name)];
    const near = nearestName(x.member, columns);
    found = {
      text: `'${binding}.${x.member}'`,
      suggestion: near ? `${binding}.${near}` : undefined,
    };
  });
  return found;
}

/** Returns a description of the first binary comparison whose two
 * sides are BOTH column references, or null if none exists. */
export function firstColumnVsColumn(e: ExprIR): string | null {
  if (e.kind === "binary") {
    if (
      ["==", "!=", "<", "<=", ">", ">="].includes(e.op) &&
      isColumnRef(e.left) &&
      isColumnRef(e.right)
    ) {
      return `${describeColumnRef(e.left)} vs ${describeColumnRef(e.right)}`;
    }
    return firstColumnVsColumn(e.left) ?? firstColumnVsColumn(e.right);
  }
  if (e.kind === "paren") return firstColumnVsColumn(e.inner);
  if (e.kind === "unary") return firstColumnVsColumn(e.operand);
  return null;
}

function isColumnRef(e: ExprIR): boolean {
  if (e.kind === "paren") return isColumnRef(e.inner);
  if (e.kind === "ref" && e.refKind === "this-prop") return true;
  if (e.kind === "member" && e.receiver.kind === "this") return true;
  if (e.kind === "member" && e.receiver.kind === "member" && e.receiver.receiver.kind === "this")
    return true;
  // A queryable scalar intrinsic over a column is still column-side —
  // `this.name.trim()` renders as SQL over the column, so a comparison
  // against another column must trip the column-vs-column gate too.
  if (
    e.kind === "method-call" &&
    e.receiverType.kind === "primitive" &&
    intrinsicFor(e.receiverType.name, e.member)?.queryable
  ) {
    return isColumnRef(e.receiver);
  }
  return false;
}

function describeColumnRef(e: ExprIR): string {
  if (e.kind === "paren") return describeColumnRef(e.inner);
  if (e.kind === "ref" && e.refKind === "this-prop") return `'this.${e.name}'`;
  if (e.kind === "member" && e.receiver.kind === "this") return `'this.${e.member}'`;
  if (e.kind === "member" && e.receiver.kind === "member" && e.receiver.receiver.kind === "this")
    return `'this.${e.receiver.member}.${e.member}'`;
  if (e.kind === "method-call") return `${describeColumnRef(e.receiver)}.${e.member}()`;
  return "<column>";
}

/** `isColumnRef`, plus the one column-side shape that is a `binary` node: the
 *  A5 temporal `this.due ± days(n)` form, which every backend renders as SQL
 *  interval arithmetic over the column (drizzle's `renderColumnRef` opens with
 *  exactly this arm).  Kept separate from `isColumnRef` because that helper
 *  feeds the column-vs-column gate, whose subject is a different question. */
function isColumnRooted(e: ExprIR): boolean {
  if (e.kind === "paren") return isColumnRooted(e.inner);
  if (e.kind === "binary" && (e.op === "+" || e.op === "-")) {
    const rightDur = durationCtorOperand(e.right);
    const leftDur = e.op === "+" ? durationCtorOperand(e.left) : null;
    const dur = rightDur ?? leftDur;
    const other = rightDur ? e.left : leftDur ? e.right : null;
    return dur !== null && other !== null && isColumnRooted(other);
  }
  return isColumnRef(e);
}

/** `this.<col>` / `this.<vo>.<sub>` read directly, with nothing computed over
 *  it. */
function isPlainColumn(e: ExprIR): boolean {
  if (e.kind === "paren") return isPlainColumn(e.inner);
  return e.kind !== "method-call" && isColumnRef(e);
}

/** A column-rooted expression whose value is the primitive `bool` — the one
 *  shape that is a whole predicate on its own (`where this.active`,
 *  `where this.flags.active`).  A NON-column boolean (a `bool` parameter, a
 *  `currentUser.<claim>`, a literal) is deliberately excluded: see
 *  {@link firstNonQueryablePredicate}. */
function isColumnRootedBool(e: ExprIR): boolean {
  if (e.kind === "paren") return isColumnRootedBool(e.inner);
  const isBool = (t: { kind: string; name?: string } | undefined): boolean =>
    t?.kind === "primitive" && t.name === "bool";
  if (e.kind === "member" && isColumnRef(e)) return isBool(e.memberType);
  if (e.kind === "ref" && e.refKind === "this-prop") return isBool(e.type);
  return false;
}

/** Names the offending leaf in a `firstNonQueryablePredicate` refusal.  Kept
 *  apart from `describeColumnRef`, whose fall-through is `<column>` — the
 *  whole point of this message is that the leaf is NOT one. */
function describePredicateLeaf(e: ExprIR): string {
  if (e.kind === "paren") return describePredicateLeaf(e.inner);
  if (e.kind === "literal") return `the literal '${String(e.value)}'`;
  if (e.kind === "ref") return `'${writtenName(e)}' (a ${e.refKind})`;
  if (e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "current-user")
    return `'currentUser.${e.member}'`;
  if (e.kind === "member") return `'${describeColumnRef(e)}'`;
  if (e.kind === "method-call") return `'.${e.member}(...)'`;
  return `a '${e.kind}' expression`;
}

/** Options for {@link firstNonQueryablePredicate}. */
export type PredicateGateOptions = {
  /** Set by the capability-`filter` call site: a column-free `==` / `!=` over
   *  principal-side values (`currentUser.role == agent`) is admitted there,
   *  because every backend's filter renderer evaluates it against the request
   *  principal and drops the constant into the query (`principalTerm`).  A
   *  `find` / criterion `where` keeps refusing it — a per-read principal test
   *  is what `requires` is for. */
  readonly admitPrincipalTerms?: boolean;
  /** Set for the tenant registry's filter where the registry rung is declared:
   *  the rung's `when` may ask the caller's permissions
   *  (`principalMembership`), and only a backend that renders the rung sees it. */
  readonly admitPrincipalMembership?: boolean;
};

const PREDICATE_COMPARE_OPS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">="]);

/** Returns null if `e` is a queryable expression IN PREDICATE POSITION;
 *  otherwise a short label describing the first offending node.
 *
 *  `firstNonQueryableNode` is position-BLIND — it walks a value tree and asks
 *  only "could this node reach SQL at all".  That is the right question for a
 *  comparison OPERAND and the wrong one for the predicate itself, because
 *  every relational lowerer's output vocabulary is `<fn>(<column>, <value>)`:
 *  there is no left-hand value position and no bare-value position.  So a
 *  predicate with NO column in it — `where true`, `where f` (a `bool`
 *  parameter), `where currentUser.isAdmin`, `where 1 == 1` — is admitted by
 *  the value oracle and then has nowhere to go: drizzle's find builder throws
 *  `QueryEmissionRefusal … the IR validator should have rejected this filter`
 *  (measured on all four shapes), MikroORM refuses it per-adapter through
 *  a per-adapter `loom.*-unsupported` code (now deleted), and EF Core / JPA /
 *  SQLAlchemy each emit
 *  a host-language boolean into a `WHERE`, which is a different query from the
 *  one that was written.  Four outcomes for one source, none of them a
 *  diagnostic — the same shape as the `contains(<column>)` crash, and closed
 *  the same way: target-neutrally, here, where every site and every backend
 *  consults it.
 *
 *  A predicate leaf must therefore be one of:
 *    - a comparison with at least one COLUMN-rooted operand,
 *    - a column-rooted `bool` standing alone (`where this.active`),
 *    - `this.<refColl>.contains(<value>)` membership,
 *    - `<list parameter>.contains(this.<col>)` membership,
 *    - a bool-returning queryable intrinsic (`where this.path.startsWith(p)`),
 *    - a word search over the row's text fields (`where matches(q, this.title)`),
 *    - an authorization / tenancy filter sentinel,
 *  combined with `and` / `or` / `not` / parentheses.  Everything inside those
 *  leaves is still judged by `firstNonQueryableNode`. */
export function firstNonQueryablePredicate(
  e: ExprIR,
  opts: PredicateGateOptions = {},
): string | null {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind === "binary") {
    if (inner.op === "&&" || inner.op === "||") {
      return (
        firstNonQueryablePredicate(inner.left, opts) ??
        firstNonQueryablePredicate(inner.right, opts)
      );
    }
    if (PREDICATE_COMPARE_OPS.has(inner.op)) {
      const bad = firstNonQueryableNode(inner);
      if (bad) return bad;
      if (isParamTerm(inner)) return null;
      const hasColumn = (x: ExprIR) => isColumnRooted(x) || isRowColumn(x);
      if (!hasColumn(inner.left) && !hasColumn(inner.right)) {
        if (opts.admitPrincipalTerms && principalTerm(inner)) return null;
        return (
          `a comparison with no column on either side ('${inner.op}') — a query predicate is ` +
          `lowered as '<column> ${inner.op} <value>' on every adapter, so one side must read ` +
          `'this.<field>'` +
          (opts.admitPrincipalTerms
            ? ` (the one column-free comparison a capability filter admits is '==' / '!=' ` +
              `between 'currentUser.<claim>' and another claim, a literal or an enum value)`
            : "")
        );
      }
      return null;
    }
    // Arithmetic standing alone as the whole predicate — not a boolean.
    return `arithmetic '${inner.op}' in predicate position`;
  }
  if (inner.kind === "unary") {
    if (inner.op === "!") return firstNonQueryablePredicate(inner.operand, opts);
    return `unary '${inner.op}' in predicate position`;
  }
  if (inner.kind === "authz-filter") return null;
  if (opts.admitPrincipalMembership && principalMembership(inner)) return null;
  // `exists <Agg> as s where p` is a whole predicate; its body is one too.
  if (inner.kind === "exists") return firstNonQueryablePredicate(inner.where, opts);
  if (isColumnRootedBool(inner)) return null;
  if (isParamTerm(inner)) return null;
  if (isRowColumn(inner) && isBoolTyped(inner)) return null;
  if (listMembership(inner) || wordSearch(inner)) return firstNonQueryableNode(inner);
  if (inner.kind === "method-call") {
    // `this.<refColl>.contains(x)` membership and a bool-returning queryable
    // intrinsic are both whole predicates; `firstNonQueryableNode` owns the
    // shape rules for each (including the argument / receiver position
    // checks), so defer to it rather than restating them.
    const isMembership =
      inner.member === "contains" &&
      inner.receiverType.kind === "array" &&
      inner.receiverType.element.kind === "id";
    const sig =
      inner.receiverType.kind === "primitive"
        ? intrinsicFor(inner.receiverType.name, inner.member)
        : undefined;
    const isBoolIntrinsic =
      sig?.queryable === true &&
      inner.receiverType.kind === "primitive" &&
      intrinsicReturnType(sig, inner.receiverType.name) === "bool";
    if (isMembership || isBoolIntrinsic) return firstNonQueryableNode(inner);
  }
  const bad = firstNonQueryableNode(inner);
  if (bad) return bad;
  // A `this`-rooted COLUMN standing alone is the one refusal this gate cannot
  // tell apart from a MISSING column: the lowerer types an undeclared
  // `this.isDeleted` as `primitive string`, byte-identical to a real `string`
  // field (measured).  So DEFER it — the caller runs `firstUnknownColumnRef`
  // first, whose "unknown field" is the better answer when the column does not
  // exist, and falls back to {@link bareColumnPredicateLeaf} when it does.
  // Deferring only this ONE shape is what keeps the gate's own verdicts
  // (`collection op '.any'`, `lambda`, arithmetic, a comparison with no column)
  // authoritative: those are never a missing-column report.
  if (isBareColumnLeaf(inner)) return null;
  return notAPredicate(inner);
}

/** A `this`-rooted column reached as a plain member / bare `this-prop` ref —
 *  NOT a method-call over one.  `this.code.startsWith(p)` is column-rooted too,
 *  but it is a bool-returning intrinsic and therefore a whole predicate, so it
 *  must never reach the deferral. */
function isBareColumnLeaf(e: ExprIR): boolean {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind !== "member" && inner.kind !== "ref") return false;
  return isColumnRef(inner);
}

/** The refusal {@link firstNonQueryablePredicate} defers: a `this`-rooted
 *  column standing alone in predicate position that is NOT a boolean
 *  (`where this.code`).  Call it after `firstUnknownColumnRef` has declined —
 *  at that point the column exists, so the shape really is the problem. */
export function bareColumnPredicateLeaf(e: ExprIR): string | null {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind === "binary") {
    if (inner.op === "&&" || inner.op === "||") {
      return bareColumnPredicateLeaf(inner.left) ?? bareColumnPredicateLeaf(inner.right);
    }
    return null;
  }
  if (inner.kind === "unary" && inner.op === "!") return bareColumnPredicateLeaf(inner.operand);
  if (isColumnRootedBool(inner)) return null;
  if (isBareColumnLeaf(inner)) return notAPredicate(inner);
  return null;
}

function notAPredicate(inner: ExprIR): string {
  return (
    `${describePredicateLeaf(inner)} is not a predicate — a query filter must TEST a column ` +
    `(a comparison, a boolean column, a '.contains(...)' membership, or a combination of them ` +
    `with 'and' / 'or' / 'not'), not evaluate to a value the database never sees`
  );
}

/** A WHOLE value-object field read as a query operand (`this.ref == r`,
 *  `this.addr == null`) — refused, or null for any other type.  A value object
 *  has no column of its own: the relational adapters flatten it to one column
 *  per leaf (`ref_code`), .NET EF maps it as an owned type, and Dapper / Ecto
 *  keep it in one jsonb column, so no single comparison is right on all of
 *  them (python and node named a `ref` column that does not exist, EF cannot
 *  compare an owned type).  The queryable form is a leaf: `this.ref.code`. */
function wholeValueObjectColumn(field: string, type: TypeIR): string | null {
  const inner = type.kind === "optional" ? type.inner : type;
  if (inner.kind !== "valueobject") return null;
  return (
    `whole value object 'this.${field}' (${inner.name}) — a value object is stored as its ` +
    `fields, not as one column, so compare a field instead ('this.${field}.<field> == …', ` +
    `with a criterion parameter of that field's type)`
  );
}

/** A WHOLE `<VO>[]` or `<Agg> id[]` field read as a query operand
 *  (`this.tags == t`) — refused, or null for any other type.  Such a list is
 *  stored in a child or join table, so the aggregate's own table has no column
 *  to compare.  A reference list is queried by membership
 *  (`this.refs.contains(x)`). */
function wholeStoredApartList(field: string, type: TypeIR): string | null {
  const inner = type.kind === "optional" ? type.inner : type;
  if (inner.kind !== "array") return null;
  const element = inner.element.kind;
  if (element !== "valueobject" && element !== "id") return null;
  const rewrite =
    element === "id" ? `; test membership instead ('this.${field}.contains(<id>)')` : "";
  return (
    `whole list 'this.${field}' — its elements are stored in their own table, not in a column ` +
    `of the aggregate's${rewrite}`
  );
}

/** A WHOLE value object nested inside a value-object field
 *  (`this.meta.inner == i`) — refused, or null for any other leaf type.  The
 *  query surface reaches exactly one level below a value-object field
 *  (`this.meta.<field>`, one flattened column), and a nested value object is
 *  itself several columns (node and python named a `meta_inner` column that
 *  does not exist, JPA compared an embeddable, Dapper refused at generate). */
function nestedWholeValueObject(vo: string, field: string, type: TypeIR): string | null {
  const inner = type.kind === "optional" ? type.inner : type;
  if (inner.kind !== "valueobject") return null;
  return (
    `whole value object 'this.${vo}.${field}' (${inner.name}) nested in a value object — a ` +
    `query reaches one level below a value-object field ('this.${vo}.<field>'), and a nested ` +
    `value object is stored as several columns, not one; compare a scalar field of '${vo}' ` +
    `instead, or move ${inner.name}'s fields onto the outer value object`
  );
}

/** Returns null if the expression is fully queryable; otherwise a
 * short label describing the first non-queryable node encountered.
 * The label is human-readable (`"collection op .where"`,
 * `"lambda"`, `"call to function 'X'"`) so the diagnostic message
 * can be specific. */
// Exported for the queryable-subset parity test
// (`test/ir/queryable-subset-parity.test.ts`), which pins the invariant
// that everything this gate admits, `lowerToDrizzle` can lower.
export function firstNonQueryableNode(e: ExprIR): string | null {
  switch (e.kind) {
    case "literal":
      return null;
    // CR1-f (wave CR1, audit row P0-2b).  `this` and `id` used to be admitted
    // alongside `literal`, and NO query renderer emits either: `find byThis(q:
    // Customer): Customer[] where this == q` and `find byId2(q: Customer id):
    // Customer[] where id == q` both reported `0 error(s), 0 warning(s)` and
    // then aborted `ddd generate system` with a `QueryEmissionRefusal`
    // (`loom.query-emission-invalid`, whose own contract says reaching it is "a
    // validator gap or a compiler bug, never a user mistake") — measured on
    // this HEAD for drizzle, and the same arm is missing from the Dapper, JPQL
    // and `@SQLRestriction` renderers.  Both are now refused here, where the
    // author gets a source location and a rewrite.
    case "this":
      return (
        `bare 'this' (the whole row) — a query predicate compares COLUMNS, so ` +
        `name one ('this.<field>'), not the aggregate itself`
      );
    case "id":
      return (
        `bare 'id' — no backend's query renderer emits the primary-key column in ` +
        `a find / criterion predicate; filter on a declared field, or load by ` +
        `key through '<Repo>.get(...)'`
      );
    case "ref":
      if (e.refKind === "row") {
        return (
          `bare '${e.name}' (the whole quantified row) — compare its fields ` +
          `('${e.name}.<field>'), not the row itself`
        );
      }
      // Refs the lowering produces that translate cleanly to SQL —
      // `param`/`let`/`lambda` are bare identifiers, `this-prop`
      // becomes `tableName.col`, `enum-value` becomes a literal
      // string.  `current-user` is a closure-captured value; the
      // renderer threads a `currentUser` parameter through the repo
      // method and the ref / its member accesses become plain JS / C#
      // value references.
      //
      // NOTE: `this-vo-prop` is deliberately NOT admitted here.  A
      // value-object sub-property is queryable only in its
      // `this.<vo>.<sub>` MEMBER form (handled by the `member` case
      // below, which Drizzle flattens to a `<vo>_<sub>` column).  A
      // *bare* `this-vo-prop` ref carries only the sub-property name,
      // not its parent VO field, so it cannot form the flattened
      // column — `lowerToDrizzle` returns null for it.  (It is only
      // produced inside a value-object's own body, never in an
      // aggregate find/retrieval `where`, so this rejects an
      // unreachable shape rather than a real one — but admitting it
      // would let an internal-error throw replace a clean diagnostic
      // if it ever became reachable.)
      if (e.refKind === "this-prop" && e.type) {
        const whole =
          wholeValueObjectColumn(e.name, e.type) ?? wholeStoredApartList(e.name, e.type);
        if (whole) return whole;
      }
      if (
        e.refKind === "param" ||
        e.refKind === "let" ||
        e.refKind === "lambda" ||
        e.refKind === "this-prop" ||
        e.refKind === "enum-value" ||
        e.refKind === "current-user"
      )
        return null;
      return `ref to '${writtenName(e)}' (${e.refKind})`;
    case "paren":
      return firstNonQueryableNode(e.inner);
    case "unary":
      if (e.op === "!") return firstNonQueryableNode(e.operand);
      return `unary '${e.op}'`;
    case "binary":
      switch (e.op) {
        case "==":
        case "!=":
        case "<":
        case "<=":
        case ">":
        case ">=":
        case "&&":
        case "||":
          return firstNonQueryableNode(e.left) ?? firstNonQueryableNode(e.right);
        default: {
          // A5 temporal: `datetime ± days/hours/minutes(n)` IS
          // queryable — the Drizzle lowerer renders SQL interval arithmetic
          // (`col ± make_interval(days => n)`), and the other backends'
          // universal renderers translate it natively.  Only the DIRECT
          // constructor form is admitted (paren-transparent); a duration-
          // typed `let` / a `duration ± duration` composite stays rejected —
          // exactly the subset `lowerToDrizzle` lowers (see the parity test).
          // Loom `datetime - datetime` in where-position also stays rejected
          // (falls through: neither operand is a duration constructor).
          if (e.op === "+" || e.op === "-") {
            const rightDur = durationCtorOperand(e.right);
            const leftDur = e.op === "+" ? durationCtorOperand(e.left) : null;
            const dur = rightDur ?? leftDur;
            const other = rightDur ? e.left : leftDur ? e.right : null;
            if (dur && other && !durationCtorOperand(other) && isDatetimeTypedIR(other)) {
              if (readsRow(other) || readsRow(dur.amount))
                return `date arithmetic over an 'exists' row's column`;
              return firstNonQueryableNode(other) ?? firstNonQueryableNode(dur.amount);
            }
          }
          return `arithmetic '${e.op}'`;
        }
      }
    case "member":
      // Reject any member access whose receiver evaluates to a
      // collection — `.count`, `.first`, `.length`, etc. are
      // projections that need a SQL subquery to express, which
      // the queryable sublanguage doesn't support.
      if (e.receiverType.kind === "array") {
        return `collection projection '.${e.member}' on a list`;
      }
      // Allowed member-access shapes:
      //   - `this.col`               — direct column
      //   - `this.vo.sub`            — value-object's flattened column
      //   - `currentUser.<field>`    — row-level filter; the
      //                                renderer threads a `currentUser`
      //                                parameter so the access becomes
      //                                a plain JS / C# value reference.
      if (e.receiver.kind === "this")
        return (
          wholeValueObjectColumn(e.member, e.memberType) ??
          wholeStoredApartList(e.member, e.memberType)
        );
      if (
        e.receiver.kind === "member" &&
        e.receiver.receiver.kind === "this" &&
        e.receiver.memberType.kind === "valueobject"
      )
        return nestedWholeValueObject(e.receiver.member, e.member, e.memberType);
      if (e.receiver.kind === "ref" && e.receiver.refKind === "current-user") return null;
      // `s.col` / `s.vo.sub` on an `exists … as s` row — a column of the
      // quantified aggregate's table, under the same value-object rules as
      // `this.col`.
      if (isRowRef(e.receiver)) return wholeValueObjectColumn(e.member, e.memberType);
      if (
        e.receiver.kind === "member" &&
        isRowRef(e.receiver.receiver) &&
        e.receiver.memberType.kind === "valueobject"
      )
        return nestedWholeValueObject(e.receiver.member, e.member, e.memberType);
      return "member access not rooted at 'this' or beyond a flattened value object";
    case "method-call":
      // (The `deep` / DENY authorization filter sentinels are NOT `method-call`
      // nodes — they are the discriminated `authz-filter` kind, admitted in its
      // own arm below.)
      // `ids.contains(this.<col>)` — membership of a column in a list
      // parameter, `<col> IN (…)`.
      {
        const listed = listMembership(e);
        if (listed) {
          if (isRowColumn(listed.value) || isPlainColumn(listed.value))
            return firstNonQueryableNode(listed.value);
          return (
            `'${listed.list.name}.contains(…)' on something other than a column — a list ` +
            `membership is '<column> IN (…)', so it reads 'this.<field>'`
          );
        }
      }
      // Membership over a reference collection — `this.<refColl>.contains(x)`
      // — is the one collection op over a column we admit: it lowers to an EXISTS-style
      // subquery against the field's join table.  Everything else
      // (`.count`, `.any`, `.where`, …) still needs richer SQL we don't
      // emit, so stays rejected.
      if (
        e.member === "contains" &&
        e.receiverType.kind === "array" &&
        e.receiverType.element.kind === "id" &&
        isColumnRef(e.receiver) &&
        e.args.length === 1
      ) {
        // The ARGUMENT is BOUND, on every adapter: the subquery is
        // `<targetFk> = ?` (drizzle `inArray`, Dapper / MikroORM a raw
        // fragment, EF Core `Any(...)` over a closed-over value), so a COLUMN
        // there has nowhere to go.  `firstNonQueryableNode` alone admits it —
        // a column is perfectly queryable in a general predicate — which is why
        // this is a POSITION check, the same shape as the `startsWith` receiver
        // check below.
        //
        // Reachable only from a query-time `projection … where`, which has no
        // parameters to bind: `where o.tags.contains(o.id)` validated clean on a
        // bare `platform: node` deployable and then CRASHED codegen ("internal:
        // where-clause for projection 'X' could not lower to Drizzle, but the
        // validator should have caught this") — the adapter gate that refuses it
        // under `persistence: mikroorm` keys on `dep.persistence`, which a
        // deployable using the DEFAULT adapter does not carry, so it never ran
        // (ledger `drizzle-projection-membership-column-arg-crash`).  The shape
        // is unlowerable on all five, so the refusal is target-neutral and lands
        // here rather than in a per-adapter descriptor.
        const arg = e.args[0]!;
        const argInner = arg.kind === "paren" ? arg.inner : arg;
        if (isColumnRef(argInner)) {
          return (
            `'.contains(<column>)' — a reference-collection membership binds its ` +
            `argument as a query parameter on every adapter, so it must be a value ` +
            `(a parameter, a literal, or a 'currentUser' claim), not another column`
          );
        }
        return firstNonQueryableNode(arg);
      }
      // Queryable scalar intrinsics (src/util/intrinsics.ts) — an op the
      // catalogue marks `queryable` is admitted when its receiver and every
      // argument are themselves queryable (every backend's predicate
      // renderer carries a matching SQL arm, pinned by the intrinsic
      // completeness test).  A non-queryable intrinsic reports itself by
      // name so `loom.find-where-not-queryable` stays actionable.
      if (e.receiverType.kind === "primitive") {
        const sig = intrinsicFor(e.receiverType.name, e.member);
        if (sig?.queryable && (readsRow(e.receiver) || e.args.some(readsRow)))
          return `intrinsic '.${e.member}' over an 'exists' row's column`;
        if (sig?.queryable) {
          // A BOOL-returning queryable intrinsic (`startsWith`) is a whole
          // PREDICATE, not a comparison operand, so its receiver has to be the
          // COLUMN — every backend renders it as `<sqlfn>(col, value)`, reaching
          // its snippet table from the column-position renderer.  Swap the sides
          // (`p.startsWith(this.path)` — the ancestor mirror of the subtree read)
          // and the receiver is a value: drizzle's `renderColumnRef` returns null
          // → the find builder throws its internal "validator should have caught
          // this", Java's Criteria arm throws `unsupported`, and Python renders
          // the HOST `p.startswith(...)` against a column attribute — a runtime
          // TypeError, not a predicate.  Three outcomes for one source, none of
          // them a diagnostic, all freshly reachable when `startsWith` became
          // queryable, and exactly the crash class this operator's PR fixed for
          // Dapper.  So reject the shape HERE, where the two throwing backends
          // both say it should have been rejected.
          //
          // Scalar intrinsics are unaffected: they only ever appear as comparison
          // operands, where a value receiver (`this.name == q.trim()`) is
          // legitimate and renders host-side.  Supporting the swapped-side form
          // would mean teaching three renderers to bind a value receiver against
          // a column argument — a real feature, with its own runtime fixture,
          // not a validator relaxation.
          if (
            intrinsicReturnType(sig, e.receiverType.name) === "bool" &&
            !isColumnRef(e.receiver)
          ) {
            return (
              `intrinsic '.${e.member}' on a non-column receiver ` +
              `(a bool-returning queryable intrinsic is the whole predicate, so it must read ` +
              `'this.<column>.${e.member}(<value>)')`
            );
          }
          const recv = firstNonQueryableNode(e.receiver);
          if (recv) return recv;
          for (const a of e.args) {
            const bad = firstNonQueryableNode(a);
            if (bad) return bad;
          }
          return null;
        }
        if (sig) return `non-queryable intrinsic '.${e.member}'`;
      }
      // A part collection is the usual cause: its rows are not columns of the
      // row the query reads.
      if (e.receiverType.kind === "array" && e.receiverType.element.kind === "entity") {
        const part = e.receiverType.element.name;
        return (
          `collection op '.${e.member}' over the '${part}' part rows — a query reads the row's ` +
          `own columns, never its parts; model '${part}' as an aggregate that holds the owner's ` +
          `id and test it with 'exists ${part} as x where x.<ownerId> == this.id and …'`
        );
      }
      return `collection op '.${e.member}'`;
    case "lambda":
      return "lambda";
    case "call": {
      const search = wordSearch(e);
      if (!search) return `call to '${e.name}' (${e.callKind})`;
      const other = search.fields.find((f) => !isStoredField(f));
      if (other) return `'${MATCHES_FN}(…)' over something other than a field of the row`;
      let readsColumn = false;
      walkExprDeep(search.asked, (x) => {
        if (isStoredField(x)) readsColumn = true;
      });
      if (readsColumn) return `a '${MATCHES_FN}(…)' that asks for a field of the row`;
      return firstNonQueryableNode(search.asked);
    }
    case "new":
      return `'new ${e.partName}' construction`;
    case "object":
      return "object literal";
    case "ternary":
      return "ternary";
    case "coalesce":
      return "`??` (coalesce)";
    case "convert":
      // Primitive conversions don't lower to SQL — they're per-
      // host coercions (`String(x)`, `Decimal.to_string`, etc.).
      // Reject in queryable contexts; the user should restructure
      // the query to avoid the conversion (e.g. cast on the DB
      // side via a `derived` projection if needed).
      return `conversion to '${e.target}'`;
    case "duration":
      // A5 temporal: a duration constructor is queryable ONLY in the
      // `datetime ± days/hours/minutes(n)` position, and that position is
      // destructured by the `binary` arm above — which recurses into the
      // duration's AMOUNT (`firstNonQueryableNode(dur.amount)`), never into
      // the duration NODE.  So this arm is reached only by a duration
      // STANDING ALONE in predicate position, which no query renderer emits.
      //
      // CR1-f (wave CR1, audit row P0-2b): it used to `return
      // firstNonQueryableNode(e.amount)` — admitting exactly that shape.
      // `find byDur(): Customer[] where days(7) == days(3)` reported `0
      // error(s), 0 warning(s)` and then aborted `ddd generate system` with a
      // `QueryEmissionRefusal` (`loom.query-emission-invalid`, the code whose
      // own contract says reaching it is a validator gap).  Measured on this
      // HEAD for drizzle; the Dapper / JPQL / `@SQLRestriction` renderers
      // have no `duration` arm either.
      return (
        `duration constructor '${e.unit}(…)' outside a 'datetime ± ${e.unit}(n)' ` +
        `comparison — a bare duration is not a column or a bindable value`
      );
    case "i18nFormat":
      // Transparent i18n wrapper (M-T1.11) — a display-formatting node that
      // only rides user-visible templates, never a find `where`; queryability
      // follows the wrapped value.
      return firstNonQueryableNode(e.inner);
    case "match":
      // `match { ... }` is a value-producing expression but contains
      // arbitrary arm conditions / values; it doesn't translate to a
      // single SQL fragment.  Same posture as ternary in v22 — reject
      // from the queryable sublanguage; full match semantics live in
      // the application layer / generator.
      return "match expression";
    case "list":
      // Bracketed list literals are walker-config sugar (e.g. responsive
      // Grid cols) — never queryable.
      return "list literal";
    case "action-ref":
      // A named-action reference is a UI-handler-arg form — never queryable
      // (it only appears in a page/component body, not a find `where`).
      return "action reference";
    case "modelText":
      // `label(…)` / `plural(…)` — translated display text, UI-only
      // (`loom.model-text-outside-ui`); never a column or a bindable value.
      return "model text";
    case "exists":
      // `exists <Agg> as s where p` renders as a correlated EXISTS subquery on
      // every backend; it is queryable exactly when its predicate is.
      return firstNonQueryableNode(e.where);
    case "authz-filter":
      // The authorization/tenancy filter sentinels (M-T9.9) — both the `deny`
      // carve-out and the `scope` subtree predicate.  Every backend renders
      // them to a native query fragment (see `DEEP_SCOPE_SEMANTICS` / the
      // always-false fragments), so they are queryable by construction — admit
      // them rather than have the tenant-floor rewrite trip the selectability
      // gate.
      return null;
    default: {
      // Wave 2 packet 2.3 — every `ExprIR` kind is already listed above;
      // this turns that into a compile-time guarantee.
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** Visit `e` and every sub-expression.  Thin alias over the shared, exhaustive
 *  {@link walkExprDeep} (`src/ir/util/walk.ts`) — kept as a named re-export so
 *  the many `checks/*` call sites need no churn.  A hand-rolled copy here would
 *  drift on `convert.value`, `list.elements`, and block-body lambda
 *  statements. */
export const walkExpr = walkExprDeep;

/** repository name → the OTHER context that declares it (first wins).  Names
 *  `ctx` itself declares are EXCLUDED, so a locally-resolving read is never a
 *  candidate and a same-name repository in two contexts keeps resolving
 *  locally.
 *
 *  Shared by the two gates that reject a body reaching across the context
 *  boundary for a repository — `loom.domain-service-cross-context-read`
 *  (`domain-service-checks.ts`) and `loom.workflow-cross-context-repository`
 *  (`workflow-checks.ts`).  Both rest on the same mechanism: the lowerer indexes
 *  the repositories it resolves reads against from the ENCLOSING context's
 *  members alone, so a foreign name never resolves and survives into the IR as a
 *  `ref` with `refKind: "unknown"`. */
export function foreignRepositoryOwners(
  ctx: BoundedContextIR,
  allCtxs: readonly BoundedContextIR[],
): ReadonlyMap<string, string> {
  const local = new Set(ctx.repositories.map((r) => r.name));
  const owners = new Map<string, string>();
  for (const other of allCtxs) {
    if (other.name === ctx.name) continue;
    for (const repo of other.repositories) {
      if (local.has(repo.name) || owners.has(repo.name)) continue;
      owners.set(repo.name, other.name);
    }
  }
  return owners;
}

/** Context name → the first deployable whose platform hands `construct` to the
 *  check raising `code`. */
export function ownerHosts(
  deployables: readonly { name: string; platform: string; contextNames: readonly string[] }[],
  construct: BackendConstruct,
  code: string,
): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const dep of deployables) {
    if (!platformBackendOwnedBy(dep.platform, construct, code)) continue;
    for (const cn of dep.contextNames) if (!hosts.has(cn)) hosts.set(cn, dep.name);
  }
  return hosts;
}
