import { listEqualityPlan } from "../../ir/plan/list-equality.js";
import { numericOpPlan } from "../../ir/plan/numeric-op.js";
import { sortKeyOf } from "../../ir/plan/sort-order.js";
import { unionInstanceName } from "../../ir/stdlib/unions.js";
import type { EnrichedAggregateIR, ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { idColumnVsOperatingTenant } from "../../ir/util/current-tenant.js";
import { existsReadsIn } from "../../ir/util/in-app-exists.js";
import { refCollectionFieldName } from "../../ir/util/ref-collection.js";
import { durationCtorOperand } from "../../ir/util/temporal.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { formatTokens, patternFromRenderedLiteral } from "../../util/format-pattern.js";
import { intrinsicKey } from "../../util/intrinsics.js";
import { escapeCsharpIdent, lowerFirst, plural, upperFirst } from "../../util/naming.js";
import type { RepoOp } from "../../util/repository-contract.js";
import { checkedBinaryKind, checkedUnaryKind } from "../_expr/checked-int.js";
import { nullishOperand } from "../_expr/coalesce.js";
import { csCodePointLength, csCodePointSubstring } from "../_expr/code-point.js";
import {
  type BinaryExpr,
  type CallExpr,
  type ExprTarget,
  type MemberExpr,
  type MethodCallExpr,
  type NewExpr,
  type RefExpr,
  renderExprWith,
} from "../_expr/target.js";
import type { UnionMember } from "../_payload/union-wire.js";
import { renderTypeWith, type TypeTarget } from "../_type/target.js";
import {
  type CsBclReceiver,
  type CsMemberScope,
  csBcl,
  csParamIdent,
  csProjectType,
  csSystemRoot,
} from "./bcl-collision.js";
import { reservedLocal } from "./cs-names.js";
import { CS, CS_NAME } from "./cs-symbols.js";
import { joinDbSetName, joinFkPropName } from "./emit/join-entities.js";
import { csStateHolderOf } from "./emit/state-holder.js";
import { csFindMethodName } from "./find-method-name.js";
import { ROLE_ROOT } from "./layout.js";
import { csFilterBypassArg, csReadOwnParams } from "./local-names.js";
import { csNotFoundException } from "./wire-policy-cs.js";

// ---------------------------------------------------------------------------
// Expression renderer for the .NET / C# backend.
//
// Same shape as the TypeScript renderer — consumes fully-resolved Loom
// ExprIR.  Output is idiomatic C# 12.  The 17-arm dispatch + recursion live
// in `../_expr/target.ts`; this file is the C# leaf table (`CS_TARGET`) plus
// the thin `renderCsExpr` entry point.
//
// `renderCsExpr` accepts an optional context that controls how `this`-rooted
// references are printed.  Default emits `this.Foo`.  In LINQ predicate
// contexts (`.Where(x => …)`), pass `{ thisName: "x" }` so the same
// expression IR renders against the lambda parameter without textual
// rewrites.
// ---------------------------------------------------------------------------

export interface CsRenderContext {
  /** Variant-`match` binding side-channel — maps a bound name to the text
   *  its arm reads it as (the pattern variable, or its scalar `value`). */
  matchBindings?: ReadonlyMap<string, string>;
  /** Rendered name for the implicit receiver (`this` by default). */
  thisName: string;
  /** Aggregate whose finds/derived bodies we're lowering.  Required
   * for `this.<refColl>.contains(param)` membership predicates, which
   * lower to a subquery against the field's join entity DbSet
   * (`_db.<JoinDbSet>.Any(...)`).  When unset, the contains
   * predicate falls back to the in-memory `Contains(value)` shape —
   * the validator only admits the membership form inside repository
   * `where` clauses, so other emission contexts (derived, invariant)
   * shouldn't reach it. */
  agg?: EnrichedAggregateIR;
  /** EF-translated expression position (find `Where`, `HasQueryFilter`,
   *  criteria Specifications): scalar intrinsics render their EF-translatable
   *  spelling (see CS_INTRINSIC_QUERY_RENDERERS) instead of the domain form. */
  efQuery?: boolean;
  /** How an EF query reaches the DbContext for an `exists <Agg> …` subquery
   *  (`<db>.Set<Agg>()`): the repository's `_db` field by default, `this`
   *  inside the DbContext's own `OnModelCreating` query filters. */
  dbContextExpr?: string;
  /** Resource-op call routing: resourceName → static C# helper class
   *  name (e.g. `salesFiles` → `S3Resources`).  Set on the workflow
   *  render context; a `resource-op` call renders to
   *  `<class>.<Resource>_<Verb>(args)`.  When unset, a resource-op
   *  throws at emit (non-resource render contexts never see one). */
  resourceClasses?: Map<string, string>;
  /** Exception-less operation return (exception-less.md): the Domain union the
   *  enclosing method returns.  `name` is the Domain union type; `members` give
   *  each variant's tag + field order so a tagged `return` constructs the right
   *  `<name>_<Tag>(...)` variant record positionally.  Unset outside a
   *  union-returning operation body. */
  returnUnion?: {
    name: string;
    members: UnionMember[];
    selfArgs?: string;
    /** Encodes a domain value into a record variant's field, for a union
     *  whose records are typed at their wire shape (an aggregate operation's
     *  — the controller copies them into the response 1:1).  Absent for a
     *  domain-typed union (a domain service's), whose fields take the domain
     *  value as is. */
    encode?: (domainExpr: string, t: TypeIR) => string;
  };
  /** TPC abstract-base derived bodies (aggregate-inheritance.md, `ownTable`):
   *  the base owns no typed `Id` property (each concrete carries its own
   *  strongly-typed id), so an `id` read in a base derived member (e.g. the
   *  synthesized `inspect`) must go through the loosely-typed boxed accessor
   *  the concretes override (`public override object IdBoxed => Id;`).  When
   *  set, an `id` expr renders `this.<idAccessor>` instead of `this.Id`. */
  idAccessor?: string;
  /** Static-position principal resolution (tenancy).  An EF Core query filter
   *  lambda is built once in `OnModelCreating` and cannot close over a
   *  request-scoped `currentUser` local the way an operation/workflow body can.
   *  When set, the `current-user` arm renders this expression instead of the
   *  bare `currentUser` token, so a capability `filter this.x == currentUser.x`
   *  resolves through the ambient accessor (`RequestContext.Current!.CurrentUser!`)
   *  the read side already uses — one currentUser resolution for the whole
   *  backend.  Unset everywhere a `currentUser` local is actually in scope. */
  currentUserExpr?: string;
  /** Text an operation-PARAMETER ref renders as, overriding the default bare
   *  parameter name.  A hoisted `requires` gate (op-gates.ts) is evaluated by
   *  the CALLER, where the operation's arguments are not locals — they live on
   *  the command record (`command.<Name>`) or, at a workflow's inline op-call,
   *  in the caller's own expressions.  Unset everywhere the parameters really
   *  are in scope. */
  paramExpr?: (name: string) => string | undefined;
  /** Read-repo handle resolver for a `reading`-tier domain-service body
   *  (domain-services.md rev. 4).  A `repo-read` Call
   *  (`Accounts.byHolder(holder)`, lowered to `callKind: "repo-read"`) renders
   *  against the repository the service has INJECTED — on .NET / EF a `reading`
   *  service is a DI'd `sealed class` whose ctor takes one `I<Aggregate>Repository`
   *  per read-repo, stored as `_<repo>`.  Given the `repoRead.repo` name
   *  (`Accounts`), this returns the field expression to read through
   *  (`_accounts`).  Only the service-body render context sets it; unset
   *  everywhere else (a `repo-read` reaching a non-service context is a
   *  validator-caught bug). */
  repoReadHandle?: (repo: string) => string;
  /** The declared parameter names of the context retrieval `name` — a
   *  criterion read renders against `<Query>Async`, whose own trailing
   *  `cancellationToken` yields to a same-named retrieval param
   *  (`csReadOwnParams`), so the named token argument must use that name.  Set
   *  alongside `repoReadHandle`. */
  retrievalParamNames?: (name: string) => readonly string[];
  /** The method stem that runs a retrieval (`csQueryMethodStem`).  Set wherever
   *  `repoReadHandle` is. */
  queryMethod?: (retrieval: string) => string;
  /** Injected-service call resolver for a `reading`-tier domain-service call
   *  (domain-services.md rev. 4).  On .NET a `reading` service is a
   *  DI'd `sealed class`, so the orchestrating workflow injects it (`_registration`)
   *  and the call site is `await _registration.IsEmailAvailableAsync(holder, ct)` —
   *  NOT the static `Registration.IsEmailAvailable(holder)` a PURE service emits.
   *  Given the resolved `{ service, op }`, this returns the injected receiver +
   *  the async method name when the op is reading (so the `domain-service` arm
   *  awaits it and passes `cancellationToken`), or `undefined` for a PURE op
   *  (which then stays byte-identical, rendering the static `Service.Op(args)`).
   *  Only the workflow-handler render context sets it. */
  domainServiceReadingCall?: (
    service: string,
    op: string,
  ) => { receiver: string; method: string } | undefined;
  /** The member names of the class the expression renders inside (a domain
   *  entity / value object / workflow-state class).  A member spelled like a
   *  static receiver the emitter writes in expression position (`Math`,
   *  `Regex`, `DateTime`, `DomainLog`, a domain service, the `System`
   *  namespace root, …) shadows it there, so that receiver renders
   *  `global::`-qualified (see bcl-collision.ts).  Without a collision — or
   *  with the scope unset — every receiver renders bare (byte-identical). */
  memberScope?: CsMemberScope;
}

/** The ambient request-scoped principal accessor on the .NET read side. Every
 *  static-position `currentUser` query predicate — the EF `HasQueryFilter`
 *  capability filters AND the reified retrieval `Specification<T>` `where` —
 *  resolves the principal through this one expression, so the backend has a
 *  single principal source (the `currentUser`-is-an-ambient-operand reframe of
 *  `reified-criteria.md`). Pass it as `currentUserExpr` when rendering a
 *  predicate that has no in-scope `currentUser` local. */
export const AMBIENT_CURRENT_USER = `${CS_NAME.RequestContext}.Current!.CurrentUser!`;

const DEFAULT: CsRenderContext = { thisName: "this" };

/** Project namespaces a rendered domain expression reaches into: a
 *  domain-service call's `<ns>.Domain.Services`.  The call leaf has no root
 *  namespace to write a `ref` with, so file emitters call this over the same
 *  expressions they render to build their `using` header.  Walking the whole
 *  tree is safe — the renderer always renders the whole tree, so a call
 *  anywhere is rendered (and thus needs the namespace) exactly when this
 *  finds it.  BCL namespaces are not collected: their leaves write `ref`
 *  (`CS.Regex`), and the unit's finalizer derives the line. */
export function collectCsExprUsings(
  e: ExprIR,
  into: Set<string>,
  /** Project root namespace — a `domain-service` call adds
   *  `${ns}.Domain.Services` so the hosting file resolves the static class
   *  the call leaf emits (`Pricing.Quote(...)`).  **Required**, not optional:
   *  no collector can assume it never sits beside a domain-service call — a
   *  `requires` gate on a `destroy`, a value-object invariant and a projection
   *  gate all admit `Svc.Op(...)`, and without the using each ships C# that
   *  does not compile (CS0103).  Every emitter that renders an expression
   *  knows its own root namespace. */
  ns: string,
): Set<string> {
  // Rides `walkExprDeep` rather than a hand-rolled switch: a shallow walk
  // skips a block-body lambda's statements, so a `matches`/domain-service call
  // hidden inside one would never trigger its `using`.
  walkExprDeep(e, (x) => addCsExprUsing(x, into, ns));
  return into;
}

/** The per-kind side effect `collectCsExprUsings` applies at each node —
 *  factored out (no recursion of its own) so `collectCsStmtUsings` can drive
 *  it from `walkStmtExprsDeep`'s single traversal instead of visiting every
 *  sub-expression twice. */
export function addCsExprUsing(x: ExprIR, into: Set<string>, ns: string): void {
  switch (x.kind) {
    case "call":
      // A domain-service member call (`Pricing.Quote(...)`) reaches into
      // the generated `Domain.Services` namespace — the call leaf renders
      // the class name unqualified, so the file must import it.
      if (x.callKind === "domain-service") {
        into.add(`${ns}.${ROLE_ROOT.Domain}.Services`);
      }
      break;
    case "exists":
      // `<db>.Set<Agg>()` names the quantified aggregate's class unqualified.
      into.add(`${ns}.${ROLE_ROOT.Domain}.${plural(x.aggregate)}`);
      break;
    // No using needed for the node ITSELF.  This is a PER-NODE callback, not a
    // traversal: both call sites drive it with `walkExprDeep` /
    // `walkStmtExprsDeep`, so every sub-expression of every kind below is
    // delivered here in its own right and a nested `matches` / domain-service
    // call is still seen.  Named rather than left to a `default:` so a new
    // `ExprIR` kind that DOES need a namespace is a `tsc` error here.
    case "action-ref":
    case "authz-filter":
    case "binary":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "match":
    case "member":
    // `string.matches(...)` writes `Regex` through `ref` (`CS.Regex`), so its
    // using is derived from the rendered text.
    case "method-call":
    case "new":
    case "object":
    case "paren":
    case "ref":
    case "coalesce":
    case "ternary":
    case "this":
    case "unary":
      break;
    default: {
      const _exhaustive: never = x;
      void _exhaustive;
    }
  }
}

/** The TYPE-side twin of {@link collectCsExprUsings}: the non-implicit
 *  namespaces a rendered `TypeIR` names.
 *
 *  `renderCsType` emits enum and id types UNQUALIFIED (`Country`,
 *  `OrderId`) — they live in `<ns>.Domain.Enums` / `<ns>.Domain.Ids`, so a
 *  file that renders one and does not import that namespace does not compile
 *  (CS0246).  Most .NET emitters paper over this with an unconditional
 *  `using <ns>.Domain.Enums;` header (safe because `Domain/Enums/_namespace.cs`
 *  guarantees the namespace resolves), but the ones that cannot afford an
 *  unused using — anything under `/warnaserror` where CS8019 bites — need the
 *  precise set.  This computes it.
 *
 *  Value-object and entity type names are NOT collected: a value object's own
 *  file already declares `namespace <ns>.Domain.ValueObjects`, and entities are
 *  emitted per-aggregate into namespaces no shared type reaches. */
export function collectCsTypeUsings(t: TypeIR, into: Set<string>, ns: string): Set<string> {
  switch (t.kind) {
    case "enum":
      into.add(`${ns}.${ROLE_ROOT.Domain}.Enums`);
      return into;
    case "id":
      into.add(`${ns}.${ROLE_ROOT.Domain}.Ids`);
      return into;
    case "array":
      return collectCsTypeUsings(t.element, into, ns);
    case "optional":
      return collectCsTypeUsings(t.inner, into, ns);
    case "genericInstance":
      return collectCsTypeUsings(t.arg, into, ns);
    case "union":
      for (const v of t.variants) collectCsTypeUsings(v, into, ns);
      return into;
    default:
      // primitive | valueobject | entity | none | slot | action — either
      // rendered fully qualified, or resolved by the file's own namespace.
      return into;
  }
}

const CS_TARGET: ExprTarget<CsRenderContext> = {
  // C# double-quoted string literals don't interpolate (that needs a `$"…"`
  // prefix the emitter never uses for a splice) — JSON's escaping is already
  // correct C# syntax (_expr/target.ts).
  escapeStringLiteral: (value) => JSON.stringify(value),
  literal: (lit, value, ctx) => renderLiteral(lit, value, ctx),
  id: (ctx) => `${ctx.thisName}.${ctx.idAccessor ?? "Id"}`,
  ref: renderRef,
  member: (recv, e) => renderMember(recv, e),
  methodCall: renderMethodCall,
  call: renderCall,
  domainServiceCall(args, serviceRef, ctx) {
    // `Pricing.Quote(cart, customer)` — generated `public static class`.
    return `${csDomainService(serviceRef.service, ctx)}.${upperFirst(serviceRef.op)}(${args.join(", ")})`;
  },
  lambda(param, body) {
    // Lambdas always introduce their own parameter; the body is rendered
    // with the outer `this` still pointing at the same receiver (lambdas in
    // DSL are pure expressions).
    //
    // Lambda body is now optional.  .NET render contexts shouldn't see block
    // bodies — those are React-emitter territory — but stay total to keep the
    // build happy.
    const p = escapeCsharpIdent(param);
    if (body !== undefined) return `${p} => ${body}`;
    return `${p} => { /* block-body lambda — not C#-renderable */ }`;
  },
  newPart: renderNew,
  // Bare object literals only appear in e2e contexts; in operation bodies
  // this branch is unreachable (the validator rejects them).
  object: (fields) =>
    `new { ${fields.map((f) => `${upperFirst(f.name)} = ${f.value}`).join(", ")} }`,
  // RS-48: integer `+ - *` and unary `-` are `checked(...)` so an int32 / int64
  // overflow throws `OverflowException` (the exception filter answers the domain
  // floor's 422) instead of wrapping.  The EF-query target below stays unchecked.
  unary: (op, operand, e) =>
    op === "-" && checkedUnaryKind(e) !== null ? `checked(${op}${operand})` : `${op}${operand}`,
  binary: (left, right, e, ctx) => renderCsBinary(left, right, e, false, ctx.memberScope),
  ternary: (cond, then, otherwise, e, ctx) => {
    const narrowed = e && ctx ? narrowedNullableBranch(e, then, otherwise, ctx) : undefined;
    if (narrowed === "then") then = `${then}.Value`;
    if (narrowed === "otherwise") otherwise = `${otherwise}.Value`;
    // The same proof reaches a one-element list of the operand (`x == null ?
    // [] : [x]`): its element unwraps too, or a `List<T>` slot gets a `T?`.
    const listed = e && ctx ? narrowedNullableBranch(e, then, otherwise, ctx, true) : undefined;
    if (listed === "then") then = `[${then.slice(1, -1)}.Value]`;
    if (listed === "otherwise") otherwise = `[${otherwise.slice(1, -1)}.Value]`;
    // `c ? null : <value-typed T>` has no natural C# type (CS0173 in a `var`
    // — `avg` desugars to exactly this): the null takes `T?`.
    if (e) {
      const isNull = (x: ExprIR): boolean => x.kind === "literal" && x.lit === "null";
      const valueTyped = (x: ExprIR): TypeIR | undefined => {
        const t = bodyTypeOf(x);
        return t && t.kind !== "optional" && isCsValueType(t) ? t : undefined;
      };
      const thenT = isNull(e.then) ? valueTyped(e.otherwise) : undefined;
      const elseT = isNull(e.otherwise) ? valueTyped(e.then) : undefined;
      if (thenT) then = `(${renderCsType(thenT)}?)null`;
      if (elseT) otherwise = `(${renderCsType(elseT)}?)null`;
    }
    return `${cond} ? ${then} : ${otherwise}`;
  },
  // `??` evaluates the left once and yields `T` for a `T?` left (value-typed
  // nullables included), so no `.Value` unwrapping is needed.
  coalesce: (left, fallback) => `(${nullishOperand(left)} ?? ${nullishOperand(fallback)})`,
  convert: (value, e, ctx) =>
    renderCsConvert(
      e.target,
      e.from,
      value,
      nullableValueOperand(e),
      csSystemRoot(ctx.memberScope),
    ),
  // Transparent i18n wrapper — drop the format, emit the operand.
  i18nFormat: (inner) => inner,
  // A5 temporal: a Loom ABSOLUTE duration value is a `TimeSpan` on this
  // backend, so `duration ± duration` / `duration * int` fall through to
  // native TimeSpan operators and `datetime ± duration` to the native
  // `DateTime ± TimeSpan` operators in `renderCsBinary`.
  //
  // EF-translated positions (`ctx.efQuery` — find `Where`,
  // `HasQueryFilter`, criteria Specifications) render the bare count for
  // EVERY unit: the queryable gate admits ONLY the direct constructor
  // operand of a `datetime ± duration` shift there, and the EF binary arm
  // (CS_TARGET_EF) consumes the count via `DateTime.Add{Days,Hours,Minutes}`
  // — the forms EF Core/Npgsql translate to SQL interval arithmetic (a bare
  // `DateTime ± TimeSpan` operator is not reliably translatable).
  duration: (unit, amount, _e, ctx) => {
    if (ctx.efQuery) return `(${amount})`;
    switch (unit) {
      case "days":
        return `${csBcl("TimeSpan", ctx.memberScope)}.FromDays(${amount})`;
      case "hours":
        return `${csBcl("TimeSpan", ctx.memberScope)}.FromHours(${amount})`;
      case "minutes":
        return `${csBcl("TimeSpan", ctx.memberScope)}.FromMinutes(${amount})`;
    }
  },
  match(arms, otherwise) {
    // Lower a match expression to a chained C# ternary so it can appear
    // inside `derived` bodies and other C#-rendered expression
    // positions.  Same right-fold semantics as the TS renderer.
    let out = otherwise ?? "null";
    for (const arm of [...arms].reverse()) {
      out = `(${arm.cond} ? ${arm.value} : ${out})`;
    }
    return out;
  },
  // Variant-`match` (variant-match.md) — C# switch expression over the
  // polymorphic Domain union.  Each variant's carrier is the record
  // `${unionName}_${tag}` (the same `<name>_<Tag>` form a union return
  // constructs), so `${Union}_${tag} b => …` binds the narrowed record and
  // `b.Field` reads it.  A `_` discard arm always trails so a non-exhaustive
  // match (validator *warns*, never errors) stays a total switch expression.
  matchVariant(m) {
    const unmatched = 'throw new System.InvalidOperationException("unmatched variant")';
    // EVERY arm renders as its `<Union>_<Tag>` carrier pattern, error variants
    // included — an `error` arm binds a real payload (`NotFound n => n.Resource`)
    // exactly as a success arm does.  This leaf once collapsed the shape "one
    // non-error variant + error variant(s)" to `_ => <errorValue>` on the
    // theory that it was a repository union find's OPTIONAL TWIN (`Agg?`, see
    // `domainFindShape`), for which no carrier records are emitted.
    // That test was an arity guess, and it misfired on every REAL union of one
    // success + one error: the discard declares nothing, so the arm's bound
    // name was left undefined (CS0103 — audit F59).
    //
    // A genuine optional twin cannot reach here.  Lowering stamps
    // `subjectShape: "absence"` on a match over a union-find let and the shared
    // dispatcher answers that with a presence ternary BEFORE calling this leaf
    // (`dotnet-showcase-compile-regressions.test.ts` pins the
    // `outcome is not null ? … : …` emission), and `loom.match-non-union-subject`
    // refuses a call subject, so a twin can only arrive through such a let.
    // What is left here is always a real DU, whose carriers do exist.
    const arms = m.arms.map((a) => {
      const carrier = `${m.unionName}_${a.tag}`;
      const binder = a.binding ?? "_unused";
      return `        ${carrier} ${binder} => ${a.value},`;
    });
    // C# can't prove a polymorphic switch exhaustive, so a discard arm is
    // mandatory.  With an `else`, use it; without one, throw on the
    // (validator-warned) unmatched variant rather than return `null` — which
    // would trip nullable-reference-types under `/warnaserror` for a
    // non-nullable return, and a missed variant *should* fail loudly.
    const tail = `        _ => ${m.otherwise ?? unmatched},`;
    return `${m.subject} switch\n    {\n${arms.join("\n")}\n${tail}\n    }`;
  },
  bindingRefText: (binding) => binding,
  scalarVariantValue: (carrier) => `${carrier}.Value`,
  // Union-find repos return `Agg?` (payloads.md §Union finds).
  absenceCheck: (subject) => `${subject} is not null`,
  // A C# 12 collection expression, not `new[] { … }`, which is wrong in BOTH
  // directions:
  //
  //   - empty    → CS0826, no element type to infer from `new[] {  }`;
  //   - NON-empty → CS0029, `new[] { "a" }` is a `string[]`, but a collection
  //                 property lowers to `List<string>` — the implicit array
  //                 does not convert.
  //
  // The leaf receives only rendered element strings, never the element TYPE,
  // so neither `Array.Empty<T>()` nor `new List<T> { … }` is reachable here.
  // C# 12's collection expression is TARGET-TYPED — it takes its shape from
  // the assignment target — so one spelling serves `T[]`, `List<T>` and
  // `IReadOnlyList<T>`, empty or not.
  // An empty literal with a known element type names it: a collection
  // expression has no natural type, so `c ? [] : [x]` (both branches
  // collection expressions) is CS0173.
  list: (elements, e) =>
    elements.length === 0 && e.elementType
      ? `new List<${renderCsType(e.elementType)}>()`
      : `[${elements.join(", ")}]`,
  // An in-app `exists`: the handler holding the gate has the quantified
  // aggregate's repository injected (`csExistsReadDeps`).
  existsRead: (e, args) =>
    `((await ${csExistsReadField(e.aggregate)}.${csFindMethodName(e.read.find)}(${[...args, "cancellationToken"].join(", ")})) != null)`,
};

/** The handler field an in-app `exists` over `aggregate` reads through. */
function csExistsReadField(aggregate: string): string {
  return `_${lowerFirst(aggregate)}Reads`;
}

/** The repositories the in-app `exists` reads inside `exprs` need injected.
 *  (Their interfaces' namespaces come from `collectCsExprUsings`, which every
 *  gate site already runs over its predicates.) */
export function csExistsReadDeps(
  exprs: readonly (ExprIR | undefined)[],
): { type: string; field: string }[] {
  const aggs = [...new Set(exprs.flatMap((e) => existsReadsIn(e).map((x) => x.aggregate)))];
  return aggs.map((a) => ({ type: `I${a}Repository`, field: csExistsReadField(a) }));
}

/** EF-translated-position twin of `CS_TARGET` (find `Where`,
 *  `HasQueryFilter`, criteria Specifications — `ctx.efQuery`).  The efQuery
 *  flag rides on the target table (the `binary` leaf's ctx is read only for
 *  the member-scope qualification): `renderCsExpr` picks this table
 *  whenever the render context is an EF query, and the only divergence is
 *  the temporal-binary arm (`DateTime.Add{Days,…}` instead of native
 *  `DateTime ± TimeSpan` operators — see `renderCsTemporalBinary`). */
const CS_TARGET_EF: ExprTarget<CsRenderContext> = {
  ...CS_TARGET,
  member: (recv, e) => renderMember(recv, e, true),
  binary: (left, right, e, ctx) => renderCsBinary(left, right, e, true, ctx.memberScope),
  // `exists <Agg> as s where p` → `<db>.Set<Agg>().Any(s => p)`, which EF
  // translates to a correlated `EXISTS` subquery.  EF applies the quantified
  // entity's own query filters to the `Set<Agg>()` it reads, so the subquery
  // carries that aggregate's read scope with no help from here.
  exists: (e, ctx) =>
    `${ctx.dbContextExpr ?? "_db"}.Set<${e.aggregate}>().Any(${csRowParam(e.binding)} => ${renderCsExpr(e.where, ctx)})`,
};

/** The lambda parameter an `exists … as <row>` binding renders as — reserved,
 *  so it is respelled where it would shadow the enclosing query's own
 *  parameter (`x`). */
function csRowParam(binding: string): string {
  return reservedLocal(binding, "exists");
}

export function renderCsExpr(e: ExprIR, ctx: CsRenderContext = DEFAULT): string {
  // Authorization/tenancy filter sentinels must be intercepted BEFORE
  // the shared `renderExprWith` dispatch — which throws on the `authz-filter`
  // kind (it is not a domain expression).  A discriminated node so a missing
  // arm is a `tsc` error here, not a silent authorization bypass.
  if (e.kind === "authz-filter") return renderCsAuthzFilter(e, ctx);
  // `ctx.efQuery` IS this renderer's declared `QueryEmissionMode` (§F2, Wave
  // 2 packet 2.4): `"linq-efcore"` when set, `"app"` (unrestricted) when not.
  // Unlike JPQL/Drizzle/SQLAlchemy/raw-SQL, `linq-efcore`'s vocabulary is
  // `ALL_EXPR_KINDS` — EF Core's LINQ translator covers nearly the whole
  // domain-logic surface `CS_TARGET` already emits, so there is no narrower
  // per-kind refusal here; `firstNonQueryableNode` at the IR-validate phase
  // is what actually keeps a `.ddd` program off constructs EF can't
  // translate (see `QUERY_EMISSION_VOCABULARY["linq-efcore"]`).
  return renderExprWith(e, ctx.efQuery ? CS_TARGET_EF : CS_TARGET, ctx);
}

/** The `authz-filter` sentinels as EF-query-filter-expressible C#. */
function renderCsAuthzFilter(
  e: Extract<ExprIR, { kind: "authz-filter" }>,
  _ctx: CsRenderContext,
): string {
  const kind = e.filter.kind;
  switch (kind) {
    // DENY carve-out (authorization — deny-wins).  An always-false EF
    // query-filter predicate; EF Core translates `Where(_ => false)` to no rows.
    case "deny":
      return "false";
    default: {
      const _exhaustive: never = kind;
      throw new Error(`unhandled authz-filter kind: ${String(_exhaustive)}`);
    }
  }
}

function renderCsBinary(
  left: string,
  right: string,
  e: BinaryExpr,
  efQuery: boolean,
  scope: CsMemberScope | undefined,
): string {
  // An id column against the operating tenant (see `idColumnVsOperatingTenant`):
  // the principal's `OperatingTenantId` is the claim parsed to the registry's id
  // type, null when it is no id — and a null never matches.
  {
    const orgCmp = idColumnVsOperatingTenant(e);
    if (orgCmp) {
      const orgOnLeft = orgCmp.org === e.left;
      const org = `${orgOnLeft ? left : right}Id`;
      const col = orgOnLeft ? right : left;
      return orgCmp.negated
        ? `(${org} == null || ${col} != ${org})`
        : `(${org} != null && ${col} == ${org})`;
    }
  }
  // A5 temporal — the datetime-involving `+`/`-` arms.  `duration ± duration`
  // and `duration * int` stay native TimeSpan operator arithmetic and fall
  // through to the default operator path below.
  if (e.op === "+" || e.op === "-") {
    const temporal = renderCsTemporalBinary(left, right, e, efQuery);
    if (temporal !== null) return temporal;
  }
  // Self-id vs scalar comparison (`this.id == currentUser.<claim>` — the
  // derived tenancy registry self-scope).  The entity's `Id` is
  // the strongly-typed `<Agg>Id` record struct, so a raw scalar operand
  // must be lifted into it: same-typed claims wrap directly
  // (`new OrgId(claim)`), a `string` claim against a guid id parses first
  // (`new OrgId(Guid.Parse(claim))`).  Inside an EF query filter the
  // wrapped side references no lambda parameter, so EF funcletizes it into
  // a query parameter and translates the comparison through the id's
  // `HasConversion` — exactly like `GetByIdAsync`'s `x.Id == id`.  Scoped
  // to the aggregate's OWN key (`this.id`) so `<Agg>Id` is guaranteed to
  // exist; id-typed reference FIELDS are untouched.
  if (e.op === "==" || e.op === "!=") {
    // A row's own key against `null` (the `deny write` scope of an
    // `exists … for write`): the `<Agg>Id` record struct is never null, and C#
    // refuses the comparison as always-false (CS8073), so it is decided here.
    if (isKeyNullTest(e.left, e.right) || isKeyNullTest(e.right, e.left)) {
      return e.op === "==" ? "false" : "true";
    }
    const liftedRight = liftScalarToSelfId(e.left, e.right, right, scope);
    if (liftedRight) return `${left} ${e.op} ${liftedRight}`;
    const liftedLeft = liftScalarToSelfId(e.right, e.left, left, scope);
    if (liftedLeft) return `${liftedLeft} ${e.op} ${right}`;
  }
  // Integer division widened to decimal (`int / int` → decimal): C# `int / int`
  // truncates, so cast the numerator to `decimal` to force fractional division.
  // `==` / `!=` between two lists, element by element (ruling 456): a
  // `List<T>` `==` compares references.  `SequenceEqual` uses each element's
  // own equality, which is already by value for a C# `decimal` (scale-agnostic),
  // a `DateTime`, a string and a value-object record.
  const list = listEqualityPlan(e);
  if (list) {
    const eq = `System.Linq.Enumerable.SequenceEqual(${left}, ${right})`;
    const guarded =
      list.leftOptional || list.rightOptional
        ? `(${left} == null || ${right} == null ? ${left} == ${right} : ${eq})`
        : eq;
    return e.op === "!=" ? `!${guarded}` : guarded;
  }
  const plan = numericOpPlan(e);
  if (plan.kind === "decimal-arithmetic" && plan.intDivWidened) {
    return `(decimal)(${left}) / ${right}`;
  }
  if (!efQuery && checkedBinaryKind(e) !== null) return `checked(${left} ${e.op} ${right})`;
  return `${left} ${e.op} ${right}`;
}

function isKeyNullTest(key: ExprIR, other: ExprIR): boolean {
  return (
    key.kind === "member" &&
    key.member === "id" &&
    key.memberType.kind === "id" &&
    other.kind === "literal" &&
    other.lit === "null"
  );
}

/** `DateTime.Add<Unit>` method per duration unit (A5 temporal) — the EF
 *  where-position spelling.  EF Core/Npgsql translate all three to SQL
 *  interval arithmetic (`make_interval`). */
const CS_ADD_METHOD: Record<"days" | "hours" | "minutes", string> = {
  days: "AddDays",
  hours: "AddHours",
  minutes: "AddMinutes",
};

/** The datetime-involving `+`/`-` arms (A5 temporal), or null to fall
 *  through to native operator rendering.
 *
 *  In-memory (`efQuery === false`), dispatch is type-driven off the
 *  lowering's `leftType`/`resultType` stamps, mirroring the TS renderer:
 *    datetime − datetime → duration   ⇒ native `DateTime - DateTime` (TimeSpan) — fall-through
 *    datetime ± duration → datetime   ⇒ native `DateTime ± TimeSpan` — fall-through
 *    duration + datetime → datetime   ⇒ operand swap (`dt + span`; C# defines
 *                                       `DateTime + TimeSpan` but not the commuted form)
 *
 *  EF query position (`efQuery === true`): the queryable gate
 *  (`firstNonQueryableNode`) admits ONLY the direct constructor operand —
 *  paren-transparent, on EITHER side of the shift (`this.due + days(1) < q`,
 *  `q + hours(6) > this.due`) — so the `duration` leaf rendered the bare
 *  count for every unit and this arm spells the shift as
 *  `(dt).Add<Unit>(n)`, the form EF Core/Npgsql translate to SQL interval
 *  arithmetic.  Loom `datetime - datetime` in where-position is NOT lowered
 *  — the gate rejects it, so no arm is needed here. */
function renderCsTemporalBinary(
  left: string,
  right: string,
  e: BinaryExpr,
  efQuery: boolean,
): string | null {
  if (e.op !== "+" && e.op !== "-") return null;
  if (efQuery) {
    // Structural probe, mirroring exactly what the queryable gate admits
    // (and the Drizzle lowerer translates): a direct ctor operand whose
    // OTHER side is not itself a duration ctor.
    const rightDur = durationCtorOperand(e.right);
    if (rightDur && !durationCtorOperand(e.left)) {
      const amount = e.op === "-" ? `-${right}` : right;
      return `(${left}).${CS_ADD_METHOD[rightDur.unit]}(${amount})`;
    }
    const leftDur = e.op === "+" ? durationCtorOperand(e.left) : null;
    if (leftDur && !durationCtorOperand(e.right)) {
      return `(${right}).${CS_ADD_METHOD[leftDur.unit]}(${left})`;
    }
    return null;
  }
  const prim = (t: TypeIR | undefined): string | null => (t?.kind === "primitive" ? t.name : null);
  const lt = prim(e.leftType);
  const rt = prim(e.resultType);
  // duration + datetime (commuted form; `duration - datetime` never types).
  if (lt === "duration" && e.op === "+" && rt === "datetime") {
    return `${right} + ${left}`;
  }
  return null;
}

/** When `idSide` is the aggregate's own key (`this.id`, id-typed) and
 *  `scalarSide` is a raw `guid` scalar — or a `string`, parsed — return the
 *  scalar's rendered text lifted into the strongly-typed `<Agg>Id`; else null
 *  (no rewrite). */
function liftScalarToSelfId(
  idSide: ExprIR,
  scalarSide: ExprIR,
  renderedScalar: string,
  scope: CsMemberScope | undefined,
): string | null {
  const idType = selfIdTypeOf(idSide);
  if (!idType) return null;
  const scalarType = staticScalarTypeOf(scalarSide);
  if (!scalarType) return null;
  if (scalarType === "guid") return `new ${idType.targetName}Id(${renderedScalar})`;
  if (scalarType === "string")
    return `new ${idType.targetName}Id(${csBcl("Guid", scope)}.Parse(${renderedScalar}))`;
  return null;
}

/** The id TypeIR of a `this.id` member access (the aggregate's own key), or
 *  null for any other shape. */
function selfIdTypeOf(e: ExprIR): Extract<TypeIR, { kind: "id" }> | null {
  if (e.kind === "paren") return selfIdTypeOf(e.inner);
  if (
    e.kind === "member" &&
    e.receiver.kind === "this" &&
    e.member === "id" &&
    e.memberType.kind === "id"
  ) {
    return e.memberType;
  }
  return null;
}

/** The static primitive-type NAME of an expression, when statically known
 *  and primitive (member → memberType, ref → declared type); else null. */
function staticScalarTypeOf(e: ExprIR): string | null {
  if (e.kind === "paren") return staticScalarTypeOf(e.inner);
  const t = e.kind === "member" ? e.memberType : e.kind === "ref" ? e.type : undefined;
  return t?.kind === "primitive" ? t.name : null;
}

/**
 * Render an explicit conversion expression (`string(age)`,
 * `money(decimalField)`, etc.) for the .NET backend.  Per-(from,
 * target) pair so each emit matches C# idiom:
 *   string(x: numeric)        → `x.ToString(CultureInfo.InvariantCulture)`
 *   string(x: bool)           → `x.ToString()` (bool is culture-stable)
 *   string(x: datetime)       → `x.ToString("O", CultureInfo.InvariantCulture)`
 *                               (ISO 8601 round-trip; CA1305-clean)
 *   long(x: int)              → `(long)x`
 *   decimal(x: int|long)      → `(decimal)x`
 *   decimal(x: money)         → `x`               (money IS decimal in C#)
 *   money(x: int|long)        → `(decimal)x`
 *   money(x: decimal)         → `x`               (no-op)
 */
/** The declared IR type of an access-shaped operand, where the node carries
 *  one.  Only used to spot a NULLABLE operand below; anything else answers
 *  `undefined` and the conversion renders unchanged. */
function operandType(e: ExprIR): TypeIR | undefined {
  if (e.kind === "ref") return e.type;
  if (e.kind === "member") return e.memberType;
  if (e.kind === "paren") return operandType(e.inner);
  return undefined;
}

/** Which branch of a null-testing ternary reads, as its WHOLE value, the very
 *  operand the condition proved non-null — and so must unwrap a `Nullable<T>`.
 *
 *  The language narrows that branch (`x != null ? x : y` — docs/language.md
 *  "Null narrowing"; `x ?? y` desugars to `x == null ? y : x`), so the value
 *  type-checks into a non-optional `T` slot.  C# does not narrow a
 *  `Nullable<T>`: for a VALUE-typed `T` (ids are `readonly record struct`s,
 *  enums, numerics, …) the conditional's type stays `T?`, and passing it where
 *  a `T` is expected is CS1503 (`Ticket.Create(…, requester:
 *  currentUser.CustomerId != null ? currentUser.CustomerId : …)`).  `.Value` on
 *  the proven branch makes the conditional a `T`.
 *
 *  Reference-typed `T` (`string`, value objects) needs nothing — `T?` there is
 *  only an annotation.  A bare `null` on the other branch keeps the
 *  conditional optional on purpose, so it is left alone (`T` vs `null` has no
 *  natural C# type).  Operand and branch are matched by their rendered C#,
 *  the same spelling-equality the language's narrowing uses. */
function narrowedNullableBranch(
  e: Extract<ExprIR, { kind: "ternary" }>,
  then: string,
  otherwise: string,
  ctx: CsRenderContext,
  /** Match a branch that is the one-element list `[<operand>]` instead. */
  asListElement = false,
): "then" | "otherwise" | undefined {
  let cond = e.cond;
  while (cond.kind === "paren") cond = cond.inner;
  if (cond.kind !== "binary" || (cond.op !== "==" && cond.op !== "!=")) return undefined;
  const isNull = (x: ExprIR): boolean => x.kind === "literal" && x.lit === "null";
  const tested = isNull(cond.right) ? cond.left : isNull(cond.left) ? cond.right : undefined;
  if (!tested) return undefined;
  const t = operandType(tested);
  if (t?.kind !== "optional") return undefined;
  // A `currentUser.<T? claim>` lowers as `optional(optional(T))`.
  let inner: TypeIR = t.inner;
  while (inner.kind === "optional") inner = inner.inner;
  if (!isCsValueType(inner)) return undefined;
  const side = cond.op === "!=" ? "then" : "otherwise";
  const [branch, other] = side === "then" ? [then, e.otherwise] : [otherwise, e.then];
  if (isNull(other)) return undefined;
  const operand = renderCsExpr(tested, ctx);
  return branch === (asListElement ? `[${operand}]` : operand) ? side : undefined;
}

/** Is this `convert` reading an OPTIONAL operand that C# models as
 *  `Nullable<T>`, on one of the arms below that passes an `IFormatProvider`?
 *
 *  `Nullable<T>` forwards `ToString()` but NOT `ToString(IFormatProvider)` —
 *  that overload lives on the underlying value type, so `someInt.ToString(inv)`
 *  on an `int?` is **CS1501: No overload for method 'ToString' takes 1
 *  arguments** and the project does not build.  Unwrapping with `.Value` is
 *  sound because every emitter that converts an optional to a string does it
 *  inside a presence guard (the synthesized `inspect` ternary is the first);
 *  reaching it with a null means the guard is broken, which should throw rather
 *  than print an empty string.
 *
 *  Reference-typed arms (`string`, id records, enums) are excluded: they take
 *  the bare `ToString()` path, which `Nullable<T>` does forward, and `string?`
 *  has no `.Value` at all. */
function nullableValueOperand(e: Extract<ExprIR, { kind: "convert" }>): boolean {
  if (e.target !== "string") return false;
  if (
    e.from !== "decimal" &&
    e.from !== "money" &&
    e.from !== "int" &&
    e.from !== "long" &&
    e.from !== "datetime" &&
    e.from !== "date"
  ) {
    return false;
  }
  return operandType(e.value)?.kind === "optional";
}

function renderCsConvert(
  target: string,
  from: string | undefined,
  v: string,
  nullableValue = false,
  /** `System` normally; `global::System` when a member named `System`
   *  shadows the namespace in the emission scope (`csSystemRoot`). */
  sys = "System",
): string {
  if (nullableValue) v = `${v}.Value`;
  if (target === "string") {
    // CA1305: numeric / decimal / datetime ToString needs an IFormatProvider
    // so generated code doesn't drift on a non-en-US machine.  Other types
    // (id records, enums, custom value-objects) either lack the IFormatProvider
    // overload (records' default ToString) or render it obsolete (Enum.ToString
    // since .NET 8) — keep their bare ToString.
    if (from === "decimal" || from === "money") {
      return `${v}.ToString(${sys}.Globalization.CultureInfo.InvariantCulture)`;
    }
    if (from === "int" || from === "long") {
      return `${v}.ToString(${sys}.Globalization.CultureInfo.InvariantCulture)`;
    }
    if (from === "datetime") {
      // ISO 8601 round-trip — "O" is the only format that preserves DateTime
      // precision losslessly, and IFormatProvider keeps the literal stable.
      return `${v}.ToString("O", ${sys}.Globalization.CultureInfo.InvariantCulture)`;
    }
    if (from === "date") {
      return `${v}.ToString("yyyy'-'MM'-'dd", System.Globalization.CultureInfo.InvariantCulture)`;
    }
    return `${v}.ToString()`;
  }
  if (target === "long") {
    return `(long)${v}`;
  }
  if (target === "decimal") {
    // money is already C# `decimal` — explicit cast is redundant.
    if (from === "money" || from === "decimal") return v;
    return `(decimal)${v}`;
  }
  if (target === "money") {
    // money is C# `decimal` — coerce int/long to decimal; same-type
    // is a no-op.
    if (from === "decimal" || from === "money") return v;
    return `(decimal)${v}`;
  }
  return v;
}

function renderLiteral(lit: string, value: string, ctx?: CsRenderContext): string {
  if (lit === "string") return JSON.stringify(value);
  if (lit === "now") return `${csBcl("DateTime", ctx?.memberScope)}.UtcNow`;
  if (lit === "null") return "null";
  if (lit === "decimal") return `${value}m`;
  // long literals emit with the `L` suffix.  Without it, large
  // values (e.g. `9999999999`) parse as int in C# and overflow at
  // compile time — `long big = 9999999999;` errors with CS1021.
  // The `lowerExprInContext` seam elaborates a bare IntLit in a
  // long context to `lit("long", ...)`; this is the matching emit
  // side.
  if (lit === "long") return `${value}L`;
  // money literals carry a precise-decimal source string.  C#'s
  // `decimal` parses precision-preserving from the same source form
  // — `10.50m` — so the suffix is identical to `decimal`'s.  The
  // wire serialiser (per-property `JsonNumberHandling`) is what makes
  // money distinct on the JSON boundary.
  if (lit === "money") return `${value}m`;
  return value;
}

function renderRef(e: RefExpr, ctx: CsRenderContext): string {
  switch (e.refKind) {
    case "match-binding":
      // The arm's pattern variable — read through its scalar carrier's
      // `Value` when the variant is scalar (installed in `ctx.matchBindings`).
      return ctx.matchBindings?.get(e.name) ?? escapeCsharpIdent(e.name);
    case "let":
    case "lambda":
      // Locals introduced inside the body; escape keyword collisions so the
      // use matches the (also-escaped) binding (`let base` → `@base`).
      return escapeCsharpIdent(e.name);
    case "param":
      // Same rule as `let`/`lambda`: a `.ddd` param named after a C# keyword
      // (`case`, `do`, `lock`, …) reaches the generated signature as a
      // verbatim identifier, so its USES have to match it.
      // A param spelled like a member of the enclosing class is renamed at
      // its declaration (`csParamIdent`, bcl-collision.ts) — follow it here.
      return ctx.paramExpr?.(e.name) ?? csParamIdent(e.name, ctx.memberScope);
    case "this-prop":
    case "this-vo-prop":
    case "this-derived":
      return `${ctx.thisName}.${upperFirst(e.name)}`;
    case "helper-fn":
      return `${ctx.thisName}.${upperFirst(e.name)}`;
    case "workflow-fn":
      // Bare reference to a workflow helper — the static method group on the
      // shared `<Wf>Functions` class.
      return `${csWorkflowFunctions(e.wfScope!, ctx)}.${upperFirst(e.name)}`;
    case "enum-value":
      return `${e.enumName}.${escapeCsharpIdent(e.name)}`;
    case "row":
      return csRowParam(e.name);
    case "current-user":
      // Magic identifier for the system's `user { ... }` shape.  The
      // emitter for each per-request context (operation, workflow)
      // materialises a local / parameter named
      // `currentUser` typed as `User`; this rendering keeps member
      // access (`currentUser.role`) idiomatic on both backends.  In a
      // static EF query-filter lambda no such local exists — `ctx.currentUserExpr`
      // redirects to the ambient accessor the read side already uses.
      return ctx.currentUserExpr ?? "currentUser";
    default:
      // `refKind === "unknown"` is intentional for some positions
      // (e2e test bodies, member-chain receivers like `Order.byId(...)`
      // where `Order` is rendered verbatim and the surrounding member
      // node carries the resolved semantics — see
      // `src/ir/lower/lower-expr.ts:606-608`).  Workflow-position
      // unknowns ARE bugs and the IR validator catches those at
      // `src/ir/validate/validate.ts:1098`.
      return e.name;
  }
}

function renderMember(recv: string, e: MemberExpr, inQuery = false): string {
  // Arrays lower to `List<T>` which has `.Count` (not `.Length`).  The
  // DSL admits both `.count` and `.length` on arrays; map both to .Count.
  if (e.receiverType.kind === "array" && (e.member === "count" || e.member === "length")) {
    return `${recv}.Count`;
  }
  // `distinct` is property-style (no parens, like `count`) — route the
  // member-node form through the shared collection-op table.
  if (e.receiverType.kind === "array" && e.member === "distinct") {
    return CS_COLLECTION_RENDERERS.distinct!(recv, []);
  }
  if (
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    e.member === "length"
  ) {
    // CODE POINTS, not `string.Length`'s UTF-16 code units — see
    // src/generator/_expr/code-point.ts.
    return csCodePointLength(recv);
  }
  // A folded projection row's columns are nullable, but a required field is
  // set on every row (the fold's row seed, D-PROJECTION-ROW-SEED), so it reads
  // as its declared type.
  // Only a handler's `let`-bound row (`let one = P.get(k)`); a query's own
  // row variable and an EF query compare the column itself.
  if (
    !inQuery &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "let" &&
    e.receiverType.kind === "entity" &&
    e.receiverType.declKind === "projection" &&
    e.memberType.kind !== "optional"
  ) {
    const valueType =
      e.memberType.kind === "enum" ||
      (e.memberType.kind === "primitive" &&
        ["int", "long", "decimal", "money", "bool", "datetime", "date", "guid"].includes(
          e.memberType.name,
        ));
    return valueType
      ? `${recv}.${upperFirst(e.member)}!.Value`
      : `${recv}.${upperFirst(e.member)}!`;
  }
  return `${recv}.${upperFirst(e.member)}`;
}

/** A scalar-intrinsic snippet.  `q` spells a BCL static receiver (`Math`,
 *  `MidpointRounding`, `StringComparison`) for the emission scope — bare by
 *  default, `global::`-qualified when a same-named member shadows it
 *  (`csBcl`).  Defaulted so a caller without a scope (the completeness tests)
 *  gets the plain spelling. */
export type CsIntrinsicRenderer = (
  recv: string,
  args: string[],
  q?: (name: CsBclReceiver) => string,
) => string;

const bareCsBcl = (name: CsBclReceiver): string => name;

/** A pure domain service's static class (`<ns>.Domain.Services.<Svc>`), as an
 *  expression-position receiver in `ctx`'s scope. */
function csDomainService(service: string, ctx: CsRenderContext): string {
  return csProjectType(upperFirst(service), `${ROLE_ROOT.Domain}.Services`, ctx.memberScope);
}

/** A workflow's shared `<Wf>Functions` static class
 *  (`<ns>.Application.Workflows`), as an expression-position receiver. */
function csWorkflowFunctions(wfScope: string, ctx: CsRenderContext): string {
  return csProjectType(
    `${upperFirst(wfScope)}Functions`,
    `${ROLE_ROOT.Application}.Workflows`,
    ctx.memberScope,
  );
}

/** The C# `char` literal for a RENDERED string literal of exactly one UTF-16
 *  code unit (`"x"` → `'x'`, `"'"` → `'\''`); null for anything else — a
 *  longer or empty literal, a surrogate pair, or a non-literal argument.  The
 *  string leaf renders through `JSON.stringify` (`escapeStringLiteral`), so a
 *  literal argument is recognisable from its text alone. */
export function csSingleCharLiteral(rendered: string): string | null {
  if (!/^"(?:[^"\\]|\\.)*"$/.test(rendered)) return null;
  let value: unknown;
  try {
    value = JSON.parse(rendered);
  } catch {
    return null;
  }
  if (typeof value !== "string" || value.length !== 1) return null;
  // JSON's escapes (\n, \t, \", \\, \uXXXX) are all valid C# char escapes;
  // only the single quote needs one in a char literal.
  return `'${JSON.stringify(value).slice(1, -1).replace(/'/g, "\\'")}'`;
}

// Scalar-intrinsic snippet table (src/util/intrinsics.ts) — one arm per
// catalogue row, keyed `<receiver>.<name>`.  Exported so the intrinsic
// completeness test can pin that every catalogue row has a C# arm.
export const CS_INTRINSIC_RENDERERS: Record<string, CsIntrinsicRenderer> = {
  "string.uncheckedInt": (recv) =>
    `int.Parse(${recv}, global::System.Globalization.CultureInfo.InvariantCulture)`,
  "string.uncheckedLong": (recv) =>
    `long.Parse(${recv}, global::System.Globalization.CultureInfo.InvariantCulture)`,
  "string.uncheckedDecimal": (recv) =>
    `decimal.Parse(${recv}, global::System.Globalization.CultureInfo.InvariantCulture)`,
  "string.uncheckedDate": (recv) =>
    `global::System.DateOnly.Parse(${recv}, global::System.Globalization.CultureInfo.InvariantCulture)`,
  "string.trim": (recv) => `${recv}.Trim()`,
  // Invariant forms — the catalogue contract is culture-free case mapping,
  // and the culture-sensitive ToUpper()/ToLower() trip CA1304/CA1311 under
  // the generated project's /warnaserror.  EF Core (≥9) translates the
  // Invariant forms to SQL upper()/lower(), so the query position keeps
  // working through the same LINQ path (verified via ToQueryString).
  //
  // This table is the SINGLE domain-position spelling, and there is exactly one
  // other place `ToUpper()` may legitimately appear: the EF-query override
  // below.  A `ToUpper()` in a DOMAIN body is never a second opinion — it is
  // the fallback at the bottom of `renderMethodCall` (`upperFirst(e.member)`)
  // firing because the intrinsic table was not consulted at all.  A guarded
  // optional receiver (`x != null ? x.toUpper() : …`) is the trap: if the
  // lowerer stamps `receiverType` as `optional`, the `kind === "primitive"`
  // check below says no and the call silently becomes culture-sensitive.
  // `unwrapGuardedIntrinsicReceiver` in `src/ir/lower/lower-expr.ts` unwraps
  // it, so both forms land here.
  //
  // `ToUpperInvariant` is a SIMPLE (one char to one char) mapping, so it keeps
  // `ß`, where node, java, python and elixir apply the full Unicode mapping and
  // answer "SS" ("straße" → "STRASSE").  The ordinal replace completes it for
  // the one full-mapping expansion that is not a ligature or polytonic Greek
  // (see the catalogue contract in `src/util/intrinsics.ts`).
  "string.toUpper": (recv, _args, q = bareCsBcl) =>
    `${recv}.ToUpperInvariant().Replace("\\u00DF", "SS", ${q("StringComparison")}.Ordinal)`,
  "string.toLower": (recv) => `${recv}.ToLowerInvariant()`,
  // 0-based, CLAMPING, counted in CODE POINTS like `.length` (the catalogue
  // contract; `_expr/code-point.ts`) — `Substring` counts UTF-16 units and
  // throws out of range, so neither half of it fits.  The LINQ it rides is in
  // the SDK's <ImplicitUsings>.
  "string.substring": (recv, args) => csCodePointSubstring(recv, args[0]!, args[1]),
  // A ONE-character literal argument takes the `char` overload instead: Roslyn's
  // CA1865 rejects `StartsWith("x", StringComparison.Ordinal)` under the
  // generated project's /warnaserror, and `StartsWith(char)` IS an ordinal
  // test, so the catalogue contract is unchanged.  (Not `contains`: CA1865
  // does not cover it, and CA1847 — its char-overload twin — is NoWarn'd.)
  "string.startsWith": (recv, args, q = bareCsBcl) => {
    const ch = csSingleCharLiteral(args[0]!);
    return ch
      ? `${recv}.StartsWith(${ch})`
      : `${recv}.StartsWith(${args[0]}, ${q("StringComparison")}.Ordinal)`;
  },
  "string.endsWith": (recv, args, q = bareCsBcl) => {
    const ch = csSingleCharLiteral(args[0]!);
    return ch
      ? `${recv}.EndsWith(${ch})`
      : `${recv}.EndsWith(${args[0]}, ${q("StringComparison")}.Ordinal)`;
  },
  "string.contains": (recv, args, q = bareCsBcl) =>
    `${recv}.Contains(${args[0]}, ${q("StringComparison")}.Ordinal)`,
  "string.replace": (recv, args) => `${recv}.Replace(${args[0]}, ${args[1]})`,
  // Materialized to a List: Loom `string[]` renders as List<T> on this
  // backend, and the collection-op renderer emits the List API (`.Count`,
  // LINQ) — a raw string[] would not compose (CS0428 on `.Count`).
  "string.split": (recv, args) => `${recv}.Split(${args[0]}).ToList()`,
  // ---- numerics (A3 math batch) -------------------------------------------
  // Loom money AND decimal both map to C# `decimal` (money is a bare precise
  // scalar, no currency); int→int, long→long — so the System.Math overloads
  // resolve per receiver with no casts.  `Math` is in `System`, covered by
  // the SDK's <ImplicitUsings>.
  "int.abs": (recv, _args, q = bareCsBcl) => `${q("Math")}.Abs(${recv})`,
  "long.abs": (recv, _args, q = bareCsBcl) => `${q("Math")}.Abs(${recv})`,
  "decimal.abs": (recv, _args, q = bareCsBcl) => `${q("Math")}.Abs(${recv})`,
  "money.abs": (recv, _args, q = bareCsBcl) => `${q("Math")}.Abs(${recv})`,
  // Truncating integer division (toward zero) — C# `int`/`long` `/` truncates natively.
  "int.divTrunc": (recv, args) => `${recv} / ${args[0]}`,
  "long.divTrunc": (recv, args) => `${recv} / ${args[0]}`,
  // Two-value LEAST/GREATEST (the catalogue contract), not the LINQ
  // aggregates.
  "int.min": (recv, args, q = bareCsBcl) => `${q("Math")}.Min(${recv}, ${args[0]})`,
  "long.min": (recv, args, q = bareCsBcl) => `${q("Math")}.Min(${recv}, ${args[0]})`,
  "decimal.min": (recv, args, q = bareCsBcl) => `${q("Math")}.Min(${recv}, ${args[0]})`,
  "money.min": (recv, args, q = bareCsBcl) => `${q("Math")}.Min(${recv}, ${args[0]})`,
  "int.max": (recv, args, q = bareCsBcl) => `${q("Math")}.Max(${recv}, ${args[0]})`,
  "long.max": (recv, args, q = bareCsBcl) => `${q("Math")}.Max(${recv}, ${args[0]})`,
  "decimal.max": (recv, args, q = bareCsBcl) => `${q("Math")}.Max(${recv}, ${args[0]})`,
  "money.max": (recv, args, q = bareCsBcl) => `${q("Math")}.Max(${recv}, ${args[0]})`,
  // HALF-EVEN rounding per the catalogue contract, spelled out rather than
  // left to `Math.Round`'s default.
  // `places` defaults to 0 (the parameterless ${q("Math")}.Round overload).
  "decimal.round": (recv, args, q = bareCsBcl) =>
    args.length > 0
      ? `${q("Math")}.Round(${recv}, ${args[0]}, ${q("MidpointRounding")}.ToEven)`
      : `${q("Math")}.Round(${recv}, ${q("MidpointRounding")}.ToEven)`,
  "money.round": (recv, args, q = bareCsBcl) =>
    args.length > 0
      ? `${q("Math")}.Round(${recv}, ${args[0]}, ${q("MidpointRounding")}.ToEven)`
      : `${q("Math")}.Round(${recv}, ${q("MidpointRounding")}.ToEven)`,
  // floor/ceil keep the receiver type (whole-valued decimal, not int) — the
  // decimal overloads of ${q("Math")}.Floor/Ceiling do exactly that.
  "decimal.floor": (recv, _args, q = bareCsBcl) => `${q("Math")}.Floor(${recv})`,
  "money.floor": (recv, _args, q = bareCsBcl) => `${q("Math")}.Floor(${recv})`,
  "decimal.ceil": (recv, _args, q = bareCsBcl) => `${q("Math")}.Ceiling(${recv})`,
  "money.ceil": (recv, _args, q = bareCsBcl) => `${q("Math")}.Ceiling(${recv})`,
  // ---- datetime — midnight of the receiver's day.  Every DateTime on this
  // backend is UTC (`DateTime.UtcNow` binds, `timestamptz` columns read back
  // Kind=Utc through Npgsql), so `.Date` IS the midnight-UTC bucket, and EF
  // Core translates the `DateTime.Date` member to SQL `date_trunc('day', …)`
  // — the query position rides the same LINQ path (hence no SQL-table row).
  "datetime.startOfDay": (recv) => `${recv}.Date`,
  // Every DateTime here is UTC (above), so its calendar date IS the UTC date.
  "datetime.toDate": (recv) => `DateOnly.FromDateTime(${recv})`,
  // ---- date — a `DateOnly`; `DayNumber` is the proleptic day count, so the
  // difference is exact whole days with no zone in play.
  "date.year": (recv) => `${recv}.Year`,
  "date.month": (recv) => `${recv}.Month`,
  "date.day": (recv) => `${recv}.Day`,
  "date.daysUntil": (recv, args) => `((${args[0]}).DayNumber - (${recv}).DayNumber)`,
  // Calendar arithmetic — `DateOnly.AddMonths` / `AddYears` already clamp the
  // day to the target month's last day (the catalogue's end-of-month rule).
  "date.addDays": (recv, args) => `(${recv}).AddDays(${args[0]})`,
  "date.addMonths": (recv, args) => `(${recv}).AddMonths(${args[0]})`,
  "date.addYears": (recv, args) => `(${recv}).AddYears(${args[0]})`,
  "date.startOfMonth": (recv) => `new System.DateOnly((${recv}).Year, (${recv}).Month, 1)`,
  "date.endOfMonth": (recv) =>
    `new System.DateOnly((${recv}).Year, (${recv}).Month, System.DateTime.DaysInMonth((${recv}).Year, (${recv}).Month))`,
  "date.monthsUntil": (recv, args) => {
    const b = `(${args[0]})`;
    const a = `(${recv})`;
    const m = `((${b}.Year - ${a}.Year) * 12 + ${b}.Month - ${a}.Month)`;
    const c = `System.Math.Min(${a}.Day, System.DateTime.DaysInMonth(${b}.Year, ${b}.Month))`;
    return `(${m} - (${m} > 0 && ${c} > ${b}.Day ? 1 : 0) + (${m} < 0 && ${c} < ${b}.Day ? 1 : 0))`;
  },
  // ---- duration — a `TimeSpan`; integer division of its ticks truncates
  // toward zero (the catalogue contract), with no floating-point step.
  "duration.toDays": (recv) => `((${recv}).Ticks / global::System.TimeSpan.TicksPerDay)`,
  "duration.toHours": (recv) => `((${recv}).Ticks / global::System.TimeSpan.TicksPerHour)`,
  "duration.toMinutes": (recv) => `((${recv}).Ticks / global::System.TimeSpan.TicksPerMinute)`,
  // ---- formatting — invariant text (the catalogue contract).
  "string.padStart": (recv, args) => `(${csPadFill(recv, args[0]!, args[1]!)} + (${recv}))`,
  "string.padEnd": (recv, args) => `((${recv}) + ${csPadFill(recv, args[0]!, args[1]!)})`,
  "date.format": (recv, args) =>
    `(${recv}).ToString(${csDatePattern(args[0]!)}, global::System.Globalization.CultureInfo.InvariantCulture)`,
  "datetime.format": (recv, args) =>
    `(${recv}).ToString(${csDatePattern(args[0]!)}, global::System.Globalization.CultureInfo.InvariantCulture)`,
  "decimal.format": (recv, args) => csFixed(recv, args[0]!),
  "money.format": (recv, args) => csFixed(recv, args[0]!),
};

// EF-query-position overrides (sparse).  EF Core translates ONLY the
// culture-sensitive parameterless ToUpper()/ToLower() to SQL upper()/lower()
// — the Invariant forms throw "could not be translated" (verified against
// EF Core 10 + Npgsql via ToQueryString).  Since the SQL functions are
// culture-free, the semantics stay the catalogue's invariant contract; the
// culture-default C# SPELLING never actually executes.  CA1304/CA1311 are
// NoWarn'd in the generated csproj for exactly this line of code.
export const CS_INTRINSIC_QUERY_RENDERERS: Record<string, CsIntrinsicRenderer> = {
  "string.toUpper": (recv) => `${recv}.ToUpper()`,
  "string.toLower": (recv) => `${recv}.ToLower()`,
  // The `StringComparison` overloads are NOT translatable either — the domain
  // form (`StartsWith(p, ${q("StringComparison")}.Ordinal)`) throws "could not be
  // translated", while the bare one-argument overload is EF Core's canonical
  // prefix translation (a parameterized pattern lowers to an anchored
  // `left(col, length(@p)) = @p`, not a `LIKE`, so a `%`/`_` in the value
  // matches literally — the same escaping-free contract the other four
  // backends render via `strpos`/`locate`).  Ordinality is the SQL collation's
  // business here, so the culture-default C# SPELLING never executes; the
  // catalogue's ordinal contract still holds.  (One exception, pre-existing and
  // shared with the two rows above: a reified `criterion` renders ONE body for
  // both of its faces — `criteria-emit.ts` passes `efQuery: true` even for the
  // in-memory `IsSatisfiedBy`, so THAT face does run the culture-default
  // spelling.  Splitting the two faces is its own change.)
  "string.startsWith": (recv, args) => `${recv}.StartsWith(${args[0]})`,
  // Npgsql translates the single-argument `Contains` to `strpos(col, arg) > 0`
  // (ordinal, case-sensitive) — the `StringComparison` overload of the
  // in-memory arm is not translatable.
  "string.contains": (recv, args) => `${recv}.Contains(${args[0]})`,
  // The MidpointRounding overloads of ${q("Math")}.Round are NOT translatable — only
  // the bare ${q("Math")}.Round(x) / ${q("Math")}.Round(x, n) forms lower to SQL round()
  // (verified against EF Core 10.0.9 + Npgsql 10.0.2 via ToQueryString).
  // Postgres round(numeric[, n]) is half-away-from-zero: a pushed-down `round`
  // differs from the in-memory half-even on an exact half (a listed known
  // difference of this frozen backend).  (${q("Math")}.Abs/Min/Max/Floor/Ceiling all
  // translate as-is — abs()/LEAST()/GREATEST()/floor()/ceiling() — so no
  // other numeric row needs a query override.)
  "decimal.round": (recv, args, q = bareCsBcl) => `${q("Math")}.Round(${recv}, ${args[0] ?? "0"})`,
  "money.round": (recv, args, q = bareCsBcl) => `${q("Math")}.Round(${recv}, ${args[0] ?? "0"})`,
};

function renderMethodCall(
  recv: string,
  args: string[],
  e: MethodCallExpr,
  ctx: CsRenderContext,
): string {
  // (The DENY authorization filter sentinel is the discriminated
  // `authz-filter` kind — handled by `renderCsAuthzFilter` before the shared
  // dispatch, not a `method-call` marker here.)
  // `this.<refColl>.contains(x)` — membership over a reference
  // collection.  Lowers to a join-table subquery, mirroring TS's
  // `inArray(roots.id, ...)` shape.  Detection is structural: the
  // method-call's receiverType is `array<id>`, the receiver chains
  // through `this.<field>`, and we can resolve the field's
  // AssociationIR on `ctx.agg`.  All-in-context conditions guard
  // against firing on regular collection `.contains(x)` calls.
  if (
    e.member === "contains" &&
    e.receiverType.kind === "array" &&
    e.receiverType.element.kind === "id" &&
    e.args.length === 1 &&
    ctx.agg
  ) {
    const fieldName = refCollectionFieldName(e.receiver);
    if (fieldName) {
      const assoc = ctx.agg.associations.find((a) => a.fieldName === fieldName);
      if (assoc) {
        const dbSet = joinDbSetName(assoc);
        const owner = joinFkPropName(assoc.ownerFk);
        const target = joinFkPropName(assoc.targetFk);
        return `_db.${dbSet}.Any(__link => __link.${owner} == ${ctx.thisName}.Id && __link.${target} == ${args[0]})`;
      }
    }
  }
  if (e.isCollectionOp) {
    return renderCollectionOp(`(${recv})`, e.member, args, e);
  }
  // `string.matches(literal)` — domain rendering lowers to
  // Regex.IsMatch from System.Text.RegularExpressions.  Wire-boundary
  // FluentValidation rendering is handled separately via the
  // `regex` SingleFieldPattern.
  if (
    e.member === "matches" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    args.length === 1
  ) {
    // Written through `ref` when bare, so the unit's `using` is derived from
    // this call; the `global::` spelling needs none.
    const regex = csBcl("Regex", ctx.memberScope);
    return `${regex === "Regex" ? CS.Regex : regex}.IsMatch(${recv}, ${args[0]})`;
  }
  if (e.receiverType.kind === "primitive") {
    const key = intrinsicKey(e.receiverType.name, e.member);
    // EF-translated positions (find Where, HasQueryFilter, criteria
    // Specifications) may need a different C# spelling than domain bodies —
    // the sparse query table wins there, falling back to the main table.
    const intrinsic =
      (ctx.efQuery ? CS_INTRINSIC_QUERY_RENDERERS[key] : undefined) ?? CS_INTRINSIC_RENDERERS[key];
    if (intrinsic) return intrinsic(recv, args, (n) => csBcl(n, ctx.memberScope));
  }
  return `${recv}.${upperFirst(e.member)}(${args.join(", ")})`;
}

/** True iff `e.args[1]` is the boolean literal `true` (a `sortBy(λ, true)`
 *  descending flag — the only collection op carrying a 2nd arg). */
function isDescendingSort(e: Extract<ExprIR, { kind: "method-call" }>): boolean {
  const flag = e.args[1];
  return flag?.kind === "literal" && flag.lit === "bool" && flag.value === "true";
}

/** Keyed renderer table — one entry per collection op (see the completeness
 *  pin `test/generator/collection-op-completeness.test.ts`). */
export const CS_COLLECTION_RENDERERS: Record<
  string,
  (recv: string, args: string[], e?: Extract<ExprIR, { kind: "method-call" }>) => string
> = {
  // Every collection-typed C# value (`List<T>`, `IReadOnlyList<T>`, an EF
  // owned/primitive collection) has a `Count` property, and LINQ's `Count()`
  // over one is CA1829 — an error under `/warnaserror`.  EF translates the
  // property in a query position too.  (`min`/`max` below read `.Count` for
  // the same receivers.)
  count: (recv) => `${recv}.Count`,
  sum: (recv, args) => (args.length === 1 ? `${recv}.Sum(${args[0]})` : `${recv}.Sum()`),
  all: (recv, args) => `${recv}.All(${args[0] ?? "_ => true"})`,
  any: (recv, args) => `${recv}.Any(${args[0] ?? "_ => true"})`,
  // Membership: maps to LINQ's `Contains(value)` overload.  The single arg
  // is the candidate value (rendered already).
  contains: (recv, args, e) => {
    // A nullable value-type candidate (`s.tenant` with `tenant: Org id?`) against a list of the bare id:
    // the list is lifted to the candidate's nullable type, so EF binds it as
    // one array parameter mapped like the column (a null is in no list).
    const arg = e?.args[0];
    const argType =
      arg?.kind === "member" ? arg.memberType : arg?.kind === "ref" ? arg.type : undefined;
    if (args[0] && argType?.kind === "optional" && argType.inner.kind === "id") {
      return `${recv}.Cast<${argType.inner.targetName}Id?>().Contains(${args[0]})`;
    }
    return `${recv}.Contains(${args[0] ?? "default!"})`;
  },
  where: (recv, args) => `${recv}.Where(${args[0] ?? "_ => true"}).ToList()`,
  first: (recv) => `${recv}.First()`,
  // `.FirstOrDefault()` over a VALUE-type element yields `default(T)` — `0`,
  // `false`, `DateTime.MinValue`, a zeroed id struct — which widens into `T?`
  // as NON-null and so masks emptiness: `firstOrNull` must mean "null when
  // empty" everywhere (TS/Python/Java all return null/None).  Projecting to the
  // nullable element type first makes `default` an honest `null`.  Reference
  // elements (string / value objects / entities / FileRef) already default to
  // null, so they keep the plain call.
  firstOrNull: (recv, _args, e) => {
    const elem = collectionElementType(e);
    if (!elem || !isCsValueType(elem)) return `${recv}.FirstOrDefault()`;
    const nullable = renderCsType({ kind: "optional", inner: elem });
    return `${recv}.Select(__e => (${nullable})__e).FirstOrDefault()`;
  },
  map: (recv, args) => `${recv}.Select(${args[0]}).ToList()`,
  // The one sort order (`src/ir/plan/sort-order.ts`): LINQ's OrderBy is stable
  // and OrderByDescending keeps ties in order; text compares by code point
  // (UTF-8 byte order is code-point order — the culture-aware default and
  // UTF-16 ordinal both differ), an enum by its member name, and an absent key
  // sorts last ascending (the same comparer under OrderByDescending puts it
  // first).
  sortBy: (recv, args, e) => {
    const by = e && isDescendingSort(e) ? "OrderByDescending" : "OrderBy";
    const keyType = e ? collectionOpKeyType(e) : undefined;
    const cmp = csSortComparer(keyType);
    return cmp
      ? `${recv}.${by}(${args[0]}, ${cmp}).ToList()`
      : `${recv}.${by}(${args[0]}).ToList()`;
  },
  distinct: (recv) => `${recv}.Distinct().ToList()`,
  take: (recv, args) => `${recv}.Take(${args[0]}).ToList()`,
  skip: (recv, args) => `${recv}.Skip(${args[0]}).ToList()`,
  join: (recv, args) => `string.Join(${args[0]}, ${recv})`,
  // min/max return the PROJECTED value, empty → null.  LINQ `.Min`/`.Max`
  // throw on an empty sequence, so guard on `.Count == 0` and spell the
  // nullable body-type for the `null` branch (bodyTypeOf on the lambda body).
  min: (recv, args, e) => {
    const bodyT = projectionBodyType(e);
    const nullSpell = bodyT ? `(${renderCsType({ kind: "optional", inner: bodyT })})null` : "null";
    return `(${recv}.Count == 0 ? ${nullSpell} : ${recv}.Min(${args[0]}))`;
  },
  max: (recv, args, e) => {
    const bodyT = projectionBodyType(e);
    const nullSpell = bodyT ? `(${renderCsType({ kind: "optional", inner: bodyT })})null` : "null";
    return `(${recv}.Count == 0 ? ${nullSpell} : ${recv}.Max(${args[0]}))`;
  },
};

/** The ELEMENT type of a collection-op receiver — `undefined` when the receiver
 *  isn't typed as an array. */
function collectionElementType(e?: Extract<ExprIR, { kind: "method-call" }>): TypeIR | undefined {
  const rt = e?.receiverType;
  const unwrapped = rt?.kind === "optional" ? rt.inner : rt;
  return unwrapped?.kind === "array" ? unwrapped.element : undefined;
}

/** True iff the type renders as a C# VALUE type, i.e. one whose `default` is a
 *  zero value rather than `null`: every primitive except `string` and `File`
 *  (a `FileRef` record), plus ids (`readonly record struct <T>Id`) and enums.
 *  Value objects, entities and unions are records — reference types. */
function isCsValueType(t: TypeIR): boolean {
  if (t.kind === "id" || t.kind === "enum") return true;
  if (t.kind !== "primitive") return false;
  return t.name !== "string" && t.name !== "File";
}

/** The projected body type of a `min`/`max` reduction's lambda, used to spell
 *  the nullable `null` branch — `undefined` when it can't be typed cheaply. */
function projectionBodyType(e?: Extract<ExprIR, { kind: "method-call" }>): TypeIR | undefined {
  const lam = e?.args[0];
  return lam?.kind === "lambda" && lam.body ? bodyTypeOf(lam.body) : undefined;
}

function renderCollectionOp(
  recv: string,
  name: string,
  args: string[],
  e: Extract<ExprIR, { kind: "method-call" }>,
): string {
  const render = CS_COLLECTION_RENDERERS[name];
  if (render) return render(recv, args, e);
  return `${recv}.${upperFirst(name)}(${args.join(", ")})`;
}

function renderCall(args: string[], e: CallExpr, ctx: CsRenderContext): string {
  const argList = args.join(", ");
  switch (e.callKind) {
    case "value-object-ctor":
      return `new ${upperFirst(e.name)}(${argList})`;
    case "function":
    case "private-operation":
      return `${ctx.thisName}.${upperFirst(e.name)}(${argList})`;
    case "workflow-fn":
      // A workflow's own `function` — a `public static` method on the shared
      // `<Wf>Functions` helper class (the workflow body renders into several
      // handler/reactor classes, so a static class avoids a receiver + dupes).
      return `${csWorkflowFunctions(e.wfScope!, ctx)}.${upperFirst(e.name)}(${argList})`;
    case "remote-api-op": {
      // A typed in-system call.  `Resources/ApiClients.cs` exposes one
      // `<Resource>_<OperationId>` static per operation the callee exposes.
      // Self-awaiting and parenthesised — like `repo-read` — so it composes in
      // any expression position without every await site having to know about
      // this call kind (the enclosing workflow handler is already `async`).
      const op = e.remoteApiOp!;
      // An id ARGUMENT needs an explicit `.ToString()`.  C# ids are
      // `readonly record struct OrderId(Guid Value)` with `ToString()`
      // overridden to the raw value, while the client's parameter is the WIRE
      // type (`string`).  TS and Python get this for free — their branded ids
      // ARE strings — so the coercion is .NET-specific.
      //
      // Keyed off the argument's resolved type, not the callee's parameter
      // type: a path id rides the wire as `guid`/`string`, so the parameter
      // side cannot tell an id apart from a plain string.
      const coerced = args.map((a, i) => (isIdTyped(e.args[i]) ? `${a}.ToString()` : a));
      return `(await ${API_CLIENT_CLASS}.${upperFirst(op.resourceName)}_${upperFirst(op.operationId)}(${coerced.join(", ")}))`;
    }
    case "resource-op": {
      // Resource-op → `<Class>.<Resource>_<Verb>(args)`, an
      // async static helper the .NET ResourceAdapter emits.  Awaited by
      // the statement renderer.  The class is routed by sourceType via
      // `ctx.resourceClasses`; a missing entry means this render context
      // shouldn't carry a resource-op.
      const op = e.resourceOp!;
      const cls = ctx.resourceClasses?.get(op.resourceName);
      if (!cls) {
        throw new Error(
          `Resource operation '${op.resourceName}.${op.verb}' reached the .NET renderer without a resource class mapping.`,
        );
      }
      return `${cls}.${upperFirst(op.resourceName)}_${upperFirst(op.verb)}(${argList})`;
    }
    case "domain-service": {
      // A domain-service member call.  A PURE service is a `public static class`,
      // so the call is the static `Pricing.Quote(cart, customer)` (op name
      // PascalCased).  A `reading`-tier service (domain-services.md rev. 4) is a
      // DI'd `sealed class` the orchestrating workflow has INJECTED, so the call
      // routes through the injected receiver and awaits the async method —
      // `await _registration.IsEmailAvailableAsync(holder, cancellationToken)`.
      // `ctx.domainServiceReadingCall` returns the receiver + async method name
      // for a reading op, or undefined for a pure op (→ the static call, which
      // stays byte-identical).  Only the workflow-handler context sets the
      // resolver; everywhere else a pure call is the only shape that can appear.
      const ref = e.serviceRef!;
      const reading = ctx.domainServiceReadingCall?.(ref.service, ref.op);
      if (reading) {
        const ctArg = argList.length > 0 ? `${argList}, cancellationToken` : "cancellationToken";
        return `(await ${reading.receiver}.${reading.method}(${ctArg}))`;
      }
      return `${csDomainService(ref.service, ctx)}.${upperFirst(ref.op)}(${argList})`;
    }
    case "repo-read": {
      // A read-only repository query in a `reading` domain-service body
      // (domain-services.md rev. 4).  Renders against the INJECTED
      // repository the service holds — `ctx.repoReadHandle(repo)` resolves the
      // field (`Accounts` → `_accounts`), and the method is the resolved repo
      // method (the .NET method name shape, no re-recognition).  `await`-wrapped
      // in parens so it composes in any expression position (`(await …) == null`,
      // a precondition).  Awaiting plus the `cancellationToken` pass-through makes
      // the enclosing service method async (the declaration emitter wraps the
      // return in Task<…> when ports are present).  Defensive fall-through to a
      // static-shaped call if no handle is wired (validator-unreachable).
      const read = e.repoRead!;
      const handle = ctx.repoReadHandle?.(read.repo);
      if (handle) {
        // A criterion / retrieval read (`find`/`findAll`/`run`) renders against
        // the synthesized `<Query>Async` retrieval method — the same
        // one the workflow `repo-run` uses — so the criterion actually filters
        // the query instead of dropping to the whole-table `All()`.  The token
        // is passed NAMED (an optional `page` sits ahead of it), and a
        // single-result `find` takes the first row or null.  The run method
        // returns an `IReadOnlyList<T>`, where LINQ's `FirstOrDefault()` is
        // CA1826 (an error under `/warnaserror`), so the first row is read by
        // a list pattern — its variable is scoped to its own arm, so two finds
        // in one expression cannot collide.
        if (read.retrievalName) {
          const method = `${ctx.queryMethod!(read.retrievalName)}Async`;
          const own = csReadOwnParams(ctx.retrievalParamNames?.(read.retrievalName) ?? []);
          // A widened list read passes its stance; the retrieval applies only
          // the bypass its caller hands it.
          const bypassArg = csFilterBypassArg(own.bypass, read);
          const callArgs = [
            ...(argList.length > 0 ? [argList] : []),
            ...(bypassArg ? [bypassArg] : []),
            `${own.ct}: cancellationToken`,
          ].join(", ");
          const call = `${handle}.${method}(${callArgs})`;
          return read.op === "select-one"
            ? `((await ${call}) switch { [var __first, ..] => __first, _ => null })`
            : `(await ${call})`;
        }
        const method = csRepoReadMethod(read.op, read.method, read.bypassRead !== undefined);
        const ctArg = argList.length > 0 ? `${argList}, cancellationToken` : "cancellationToken";
        // `getById` is contractually NON-NULL — it throws rather than returning
        // absent (`findById` is the read that answers absence), which is what
        // `repoReadResultType` types it as (a bare entity, not `T?`).  On node/java/python the read PORT carries that
        // contract in its own signature (`Promise<Owner>` / `Owner getById` /
        // `-> Owner`, each with a nullable `findById` sibling).  .NET has no
        // `findById` sibling: the single `GetByIdAsync` member IS the
        // load-or-null primitive (`Task<T?>`), and CQRS query handlers depend on
        // that null (`found is null ? null : project(found)` 404s without an
        // exception).  So on .NET the contract is upheld HERE, at the
        // dereference — exactly as the workflow tier does it
        // (`workflow-emit.ts`'s `repoLet`: "Without the guard the deref is a
        // CS8602 under /warnaserror") and as every generated command handler
        // does.  `AggregateNotFoundException` maps to 404 in
        // `Api/DomainExceptionFilter.cs`, so "throws → 404" is literally true.
        // A declared find keeps its own declared nullability.
        const call = `await ${handle}.${method}(${ctArg})`;
        if (read.op === "load") {
          const idArg = argList.length > 0 ? ` {${argList}}` : "";
          return `(${call} ?? throw ${csNotFoundException(null, `${read.aggregate}${idArg}`)})`;
        }
        return `(${call})`;
      }
      return `${upperFirst(e.name)}(${argList})`;
    }
    case "action":
    // Sibling action call (Proposal A Stage 1) — frontend-only; never lowered
    // into a backend domain expression.  Plain call keeps the switch total.
    case "page-api-op":
    // A page api call — frontend-only; never lowered into a backend domain expression.
    case "part-operation":
    // An operation of a part — refused on this target (`loom.target-frozen-unsupported`),
    // as the next one is.
    case "port-op":
    // A port call — refused on this target (`loom.target-frozen-unsupported`); the
    // plain-call fall-through keeps the switch total.
    case "store-action":
    // `<Store>.<action>()` call (Stage 5) — frontend-only; plain-call fall-through.
    case "free":
      return `${upperFirst(e.name)}(${argList})`;
  }
}

/** The .NET repository method name a `repo-read` (`callKind: "repo-read"`)
 *  called by name in a `reading` domain-service body resolves to
 *  (domain-services.md rev. 4).  Mirrors the names the repository emitter
 *  generates: both by-id reads (`load`, `load-optional`) → `GetByIdAsync` (the
 *  built-in load-or-null — `load` guards its null at the call site,
 *  which carries the `Async` suffix, like the workflow `repoLet`); any other
 *  read called by name (a declared find such as `byHolder`, the enriched `all`)
 *  → `csFindMethodName` (declared finds get no `Async` suffix — `Task<Account?>
 *  ByHolder(...)` — and are escaped when they would collide with a built-in
 *  method).  A criterion / retrieval read never reaches here: it
 *  carries a `retrievalName` and renders the retrieval method.  A widened read
 *  (`findById(id) ignoring …`) calls its own derived method. */
function csRepoReadMethod(op: RepoOp, method: string, widened: boolean): string {
  if (widened) return csFindMethodName(method);
  return op === "load" || op === "load-optional" ? "GetByIdAsync" : csFindMethodName(method);
}

function renderNew(
  fields: { name: string; value: string }[],
  e: NewExpr,
  ctx: CsRenderContext,
): string {
  // A NESTED part's enclosing parent has no id yet at construction — EF stamps
  // the owned FK from graph position on save — so omit the construction-time
  // ParentId (the ambient `this.Id` would be the wrong-typed root id).  A
  // root-level part keeps it (byte-identical); State.ParentId is `= default!`,
  // so an omitted init is valid.
  const inits = [
    `Id = ${e.partName}Id.New()`,
    ...(e.nested ? [] : [`ParentId = ${ctx.thisName}.Id`]),
    ...fields.map((f) => `${upperFirst(f.name)} = ${f.value}`),
  ];
  return `${e.partName}._Create(new ${csStateHolderOf(e.partName)} { ${inits.join(", ")} })`;
}

// ---------------------------------------------------------------------------
// Type printing
// ---------------------------------------------------------------------------

// Type printing leaf table — the .NET arm of the shared `TypeTarget` dispatch
// (`../_type/target.ts`).  C# has no boxing axis, so the `mode` arg is ignored.
const CS_TYPE_TARGET: TypeTarget = {
  primitive(name) {
    switch (name) {
      case "int":
        return "int";
      case "long":
        return "long";
      case "decimal":
        return "decimal";
      case "money":
        // C# `decimal` is already precise — money differs from
        // decimal only at the JSON wire boundary, where the per-
        // property `[JsonNumberHandling]` attribute (emitted by
        // dto-mapping.ts) forces a string encoding.
        return "decimal";
      case "string":
        return "string";
      case "bool":
        return "bool";
      case "datetime":
        return CS_NAME.DateTime;
      case "date":
        return "DateOnly";
      case "guid":
        return "Guid";
      case "json":
        return "System.Text.Json.JsonElement";
      case "File":
        // Passive wire-only leaf — the shared FileRef reference record
        // (emitted once per project; see the wire/DTO emitter).
        return "FileRef";
      case "AuditEntry":
        // The entry record the history route serves
        // (`Application/Common/AuditHistory.cs`).
        return "AuditEntry";
      case "duration":
        // A5 temporal — absolute duration as a native TimeSpan.
        // Expression-only (never a field / wire type);
        // reachable for duration-typed locals in operation bodies.
        return "TimeSpan";
    }
  },
  id: (targetName) => `${targetName}Id`,
  array: (element) => `List<${element}>`,
  optional: (inner) => `${inner}?`,
  // Carrier-bounded generic (`order paged`) → an idiomatic C# generic
  // record (`Paged<Order>`),
  // defined once in the shared runtime (P3b).  Domain-side render: an
  // entity arg stays the domain class; the controller maps it to the
  // response record when serializing.
  genericInstance: (t, recur) => `${upperFirst(t.ctor)}<${recur(t.arg)}>`,
  // Discriminated union → the polymorphic base record name (P4c).  The
  // emitter (`emitUnionDtos`) declares it `[JsonPolymorphic("type")]` with
  // one `[JsonDerivedType]` per variant, so the wire matches the TS
  // `z.discriminatedUnion("type", …)` byte-for-byte.
  union: (t) => unionInstanceName(t.variants),
  // `none` only ever appears inside an option's union (rendered by the
  // union DTO emitter), never as a standalone C# type — defensive.
  none: () => "object",
};

/** The static class `Resources/ApiClients.cs` declares — the call target for a
 *  typed in-system api call.  Declared here rather than in the emitter so the
 *  emitter (which imports `renderCsType`) and this renderer are not mutually
 *  importing. */
/** True when an argument expression is statically an aggregate id.  Covers the
 *  shapes an id actually arrives in — a `let`/param ref, a member read, and the
 *  bare `id` of the enclosing aggregate — and answers `false` when the IR
 *  carries no resolved type rather than guessing. */
function isIdTyped(e: ExprIR | undefined): boolean {
  if (!e) return false;
  if (e.kind === "id") return true;
  if (e.kind === "ref") return e.type?.kind === "id";
  if (e.kind === "member") return e.memberType.kind === "id";
  return false;
}

export const API_CLIENT_CLASS = "ApiClients";

export function renderCsType(t: TypeIR): string {
  return renderTypeWith(t, CS_TYPE_TARGET);
}

/** The CLR type a strong id wraps — every identity is a guid. */
export function csValueTypeForId(): string {
  return "Guid";
}

/** A fresh id value: UUIDv7 (time-ordered) — native on net9+; better index
 *  locality than the random v4. */
export function csNewIdValue(
  /** The emitting class's member scope — `global::System.Guid` when a member
   *  named `Guid` shadows the type there (bcl-collision.ts). */
  scope?: CsMemberScope,
): string {
  return `${csBcl("Guid", scope)}.CreateVersion7()`;
}

/** The fill a pad needs: `fill` repeated and cut to the missing number of
 *  code points (runes), none when the receiver is already long enough. */
function csPadFill(s: string, n: string, fill: string): string {
  const k = `global::System.Math.Max(0, (${n}) - ${csCodePointLength(`(${s})`)})`;
  return `string.Concat(global::System.Linq.Enumerable.Take(global::System.Linq.Enumerable.Select(string.Concat(global::System.Linq.Enumerable.Repeat(${fill}, ${k})).EnumerateRunes(), r => r.ToString()), ${k}))`;
}

/** A Loom pattern as a .NET custom format string: .NET's custom date format
 *  reads Loom's field tokens with the same meaning, so each is kept as written,
 *  and every literal run is quoted (`'` itself escaped) so no
 *  culture-sensitive separator (`/`, `:`) is read as one. */
function csDatePattern(pattern: string): string {
  const net = formatTokens(patternFromRenderedLiteral(pattern))
    .map((t) =>
      t.kind === "field"
        ? t.run
        : t.text
            .split("'")
            .map((run) => (run ? `'${run}'` : ""))
            .join("\\\\'"),
    )
    .join("");
  return `"${net}"`;
}

/** Fixed-point text: half-even, invariant, no negative zero. */
function csFixed(x: string, places: string): string {
  const p = `global::System.Math.Max(0, ${places})`;
  const r = `global::System.Math.Round(${x}, ${p}, global::System.MidpointRounding.ToEven)`;
  return `(${r} == 0m ? 0m : ${r}).ToString("F" + ${p}, global::System.Globalization.CultureInfo.InvariantCulture)`;
}

/** The type a collection op's lambda projects (its key). */
function collectionOpKeyType(e: Extract<ExprIR, { kind: "method-call" }>): TypeIR | undefined {
  const lam = e.args[0];
  return lam?.kind === "lambda" && lam.body ? bodyTypeOf(lam.body) : undefined;
}

/** A `Comparer<K>` for the one sort order, or undefined when the default
 *  comparer already is it (a required number, money or instant). */
export function csSortComparer(keyType: TypeIR | undefined): string | undefined {
  if (!keyType) return undefined;
  const key = sortKeyOf(keyType);
  const k = renderCsType(keyType);
  const present =
    key.cls === "text"
      ? "global::System.Text.Encoding.UTF8.GetBytes(a).AsSpan().SequenceCompareTo(global::System.Text.Encoding.UTF8.GetBytes(b))"
      : key.cls === "enum"
        ? "string.CompareOrdinal(a.ToString(), b.ToString())"
        : undefined;
  if (!present && !key.optional) return undefined;
  const value =
    present ?? `global::System.Collections.Generic.Comparer<${k}>.Default.Compare(a, b)`;
  const body = key.optional ? `a is null ? (b is null ? 0 : 1) : b is null ? -1 : ${value}` : value;
  return `global::System.Collections.Generic.Comparer<${k}>.Create((a, b) => ${body})`;
}
