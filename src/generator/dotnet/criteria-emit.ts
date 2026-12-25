// criteria-emit — reified `criterion` declarations as Domain-layer
// `Criterion<T>` specifications (the *evaluate* face: `IsSatisfiedBy`).
//
// .NET-only.  Criteria are inlined at lowering with no use-site provenance
// (see `inlineCriterion` in `src/ir/lower/lower-expr.ts`), so this only
// *emits* the reified specification classes: invariants / preconditions are
// NOT rewired onto them (that needs a `criterion-ref` `ExprIR` node), and
// there is no query face (`ToExpression()` / EF `Specification<T>`). The
// classes compile under `dotnet build /warnaserror`.
//
// Eligibility: entity-candidate criteria whose body does not reference
// `currentUser`. Ambient (`of bool`) criteria and principal-referencing
// ones are skipped — their binding belongs in the spec *factory*, a later
// slice — so the emitted set always compiles.

import type { BoundedContextIR, CriterionIR, ExprIR } from "../../ir/types/loom-ir.js";
import { refCollectionFieldName } from "../../ir/util/ref-collection.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { firstNonQueryableNode } from "../../ir/validate/validate.js";
import { lines } from "../../util/code-builder.js";
import { escapeCsharpIdent, plural, upperFirst } from "../../util/naming.js";
import { csUsing } from "../_imports/dotnet.js";
import { BCL_COLLIDING_TYPE_NAMES } from "./bcl-collision.js";
import { CS } from "./cs-symbols.js";
import { ROLE_ROOT } from "./layout.js";
import { collectCsExprUsings, renderCsExpr, renderCsType } from "./render-expr.js";

/** The `IsSatisfiedBy` parameter name — matches the abstract base
 *  declaration verbatim so the analyzer (CA1725) is happy.  Criterion
 *  parameters are stored as constructor-injected fields on the subclass
 *  (not as method parameters), so no collision with this identifier
 *  is possible from the user's DSL surface. */
const CANDIDATE = "candidate";

/** The field a criterion stores its parameter `name` in. */
const criterionField = (name: string): string => `_${name}`;

export function emitCriteria(ctx: BoundedContextIR, ns: string, out: Map<string, string>): void {
  const eligible = ctx.criteria.filter((c) => candidateName(c, ctx) !== undefined);
  if (eligible.length === 0) return;
  out.set(`${ROLE_ROOT.Domain}/Common/Criterion.cs`, renderCriterionBase(ns));
  for (const c of eligible) {
    out.set(
      `${ROLE_ROOT.Domain}/Criteria/${upperFirst(c.name)}Criterion.cs`,
      renderCriterion(c, candidateName(c, ctx)!, ns),
    );
  }
}

/** Does `criterionName` have an emitted `Criterion<aggName>` class *with* a
 *  `ToExpression()` query face? — i.e. it's Slice-1a eligible (entity
 *  candidate named `aggName`, no `currentUser`) and in the queryable subset.
 *  Lets the retrieval/find emitters decide whether to consume `ToExpression()`
 *  (reified) or fall back to the inlined predicate. */
export function canEmitToExpressionFor(
  criterionName: string,
  ctx: BoundedContextIR,
  aggName: string,
): boolean {
  const crit = ctx.criteria.find((c) => c.name === criterionName);
  if (!crit) return false;
  if (candidateName(crit, ctx) !== aggName) return false;
  return hasQueryFace(crit.body);
}

/** True when `e` holds an `exists` quantifier. */
export function quantifies(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "exists") found = true;
  });
  return found;
}

/** Does a criterion body get the EF `ToExpression()` query face?  It must be
 *  in the queryable subset AND read no reference collection: a
 *  `this.<refColl>.contains(x)` membership lives in a join table EF `Ignore`s on
 *  the owner, so the only translatable form is a subquery against the
 *  DbContext's join set, which a Domain-layer expression cannot name.  Such a
 *  read is filtered by the repository instead (`retrievalWhereInRepository`). */
function hasQueryFace(body: ExprIR): boolean {
  if (firstNonQueryableNode(body) !== null) return false;
  let readsRefColl = false;
  walkExprDeep(body, (e) => {
    if (
      e.kind === "method-call" &&
      e.member === "contains" &&
      e.receiverType.kind === "array" &&
      e.receiverType.element.kind === "id" &&
      refCollectionFieldName(e.receiver) !== null
    ) {
      readsRefColl = true;
    }
  });
  return !readsRefColl;
}

/** The aggregate name a criterion is a `Criterion<T>` over, or `undefined`
 *  when it isn't eligible for Slice-1 emission: ambient (`of bool`)
 *  criteria have no candidate, a missing aggregate can't be referenced,
 *  and a body that reads `currentUser` needs the (not-yet-emitted) factory
 *  to bind the principal. */
function candidateName(c: CriterionIR, ctx: BoundedContextIR): string | undefined {
  if (c.targetType.kind !== "entity") return undefined;
  const name = c.targetType.name;
  if (!ctx.aggregates.some((a) => a.name === name)) return undefined;
  if (refsCurrentUser(c.body)) return undefined;
  // An `exists` quantifier reads another entity set through the DbContext, so
  // it has neither an in-memory `IsSatisfiedBy` face nor a Domain-layer
  // expression face; its uses inline against the repository's `_db`.
  if (quantifies(c.body)) return undefined;
  return name;
}

function renderCriterionBase(ns: string): string {
  return lines(
    "// Auto-generated.",
    `namespace ${ns}.${ROLE_ROOT.Domain}.Common;`,
    "",
    "/// <summary>",
    "/// Reified specification predicate — Evans's <c>Specification&lt;T&gt;.isSatisfiedBy</c>,",
    "/// the in-memory *evaluate* face of a Loom <c>criterion</c>. Generated from",
    "/// <c>criterion</c> declarations. Queryable criteria additionally carry a",
    "/// <c>ToExpression()</c> *query* face (<c>Expression&lt;Func&lt;T,bool&gt;&gt;</c>) for EF;",
    "/// use-site consumption (find/view/filter) lands in a later slice.",
    "/// </summary>",
    "public abstract class Criterion<T>",
    "{",
    "    public abstract bool IsSatisfiedBy(T candidate);",
    "}",
  );
}

function renderCriterion(c: CriterionIR, candidate: string, ns: string): string {
  // Only fields the body actually reads — an unused private field is a
  // CS0169 warning, which `/warnaserror` would turn into a build failure.
  const usedParams = c.params.filter((p) => refsParam(c.body, p.name));
  const className = `${upperFirst(c.name)}Criterion`;
  const ctorParams = c.params
    .map((p) => `${renderCsType(p.type)} ${escapeCsharpIdent(p.name)}`)
    .join(", ");
  // Candidate fields render against `__candidate` (this-prop → `__candidate.Prop`);
  // parameters render as the fields below.  The
  // same rendered body serves both faces — `IsSatisfiedBy(c) => body` and the
  // `c => body` lambda of `ToExpression()`.
  const body = renderCsExpr(c.body, {
    thisName: CANDIDATE,
    efQuery: true,
    paramExpr: criterionField,
  });
  // The *query* face is emitted only for criteria in the queryable subset —
  // `ToExpression()` is meant for EF `IQueryable`/`Where`, so a body that
  // can't translate to SQL gets the evaluate face only.
  const queryable = hasQueryFace(c.body);
  // Project namespaces the body reaches into (a domain-service call); the
  // BCL ones (`Regex`, `Expression`) are written through `ref` and land in
  // their slots below.
  const usings = new Set<string>([
    `${ns}.${ROLE_ROOT.Domain}.Common`,
    `${ns}.${ROLE_ROOT.Domain}.${plural(candidate)}`,
    `${ns}.${ROLE_ROOT.Domain}.Enums`,
    `${ns}.${ROLE_ROOT.Domain}.ValueObjects`,
    `${ns}.${ROLE_ROOT.Domain}.Ids`,
    "System.Linq",
  ]);
  collectCsExprUsings(c.body, usings, ns);
  return lines(
    "// Auto-generated.",
    ...[...usings].map((u) => `using ${u};`),
    csUsing("System.Text.RegularExpressions"),
    csUsing("System.Linq.Expressions"),
    // The candidate aggregate's name may be a BCL type this file's usings also
    // bring into scope (`criterion … of Task` → CS0104 against
    // `System.Threading.Tasks.Task`, which is what the shipped dotnet starter
    // hit). A file-scoped alias outranks the wildcard import; no-op otherwise.
    BCL_COLLIDING_TYPE_NAMES.has(candidate)
      ? `using ${candidate} = ${ns}.${ROLE_ROOT.Domain}.${plural(candidate)}.${candidate};`
      : null,
    "",
    `namespace ${ns}.${ROLE_ROOT.Domain}.Criteria;`,
    "",
    `public sealed class ${className} : Criterion<${candidate}>`,
    "{",
    ...usedParams.map(
      (p) => `    private readonly ${renderCsType(p.type)} ${criterionField(p.name)};`,
    ),
    c.params.length > 0 ? `    public ${className}(${ctorParams})` : null,
    c.params.length > 0 ? "    {" : null,
    ...usedParams.map((p) => `        ${criterionField(p.name)} = ${escapeCsharpIdent(p.name)};`),
    c.params.length > 0 ? "    }" : null,
    c.params.length > 0 ? "" : null,
    `    public override bool IsSatisfiedBy(${candidate} ${CANDIDATE}) => ${body};`,
    // Query face — for `find`/`filter`/`retrieval` consumption (a
    // later slice). Selectability decides: only queryable criteria carry it.
    queryable ? "" : null,
    queryable
      ? `    public ${CS.Expression}<Func<${candidate}, bool>> ToExpression() => ${CANDIDATE} => ${body};`
      : null,
    "}",
  );
}

// --- tiny ExprIR ref walk (mirrors collectCsExprUsings in render-expr.ts) --

export function refsCurrentUser(e: ExprIR): boolean {
  // `currentUser` is the magic principal identifier. With a `user { … }`
  // block it lowers to `refKind: "current-user"`; without one it falls
  // through to an `unknown` ref still *named* `currentUser` (the lowering's
  // own guard, lower-expr.ts). Match both — either way `IsSatisfiedBy` has
  // no `currentUser` in scope, so a principal criterion is excluded from
  // `Criterion<T>` reification. The reified-retrieval spec consumes the SAME
  // predicate to decide when to bind the ambient principal in its inline
  // `where` (spec-emit.ts), so the skip-here / bind-there decisions stay
  // coupled — a criterion this excludes always gets its principal bound there.
  return anyRef(e, (r) => r.refKind === "current-user" || r.name === "currentUser");
}

function refsParam(e: ExprIR, name: string): boolean {
  return anyRef(e, (r) => r.refKind === "param" && r.name === name);
}

type RefNode = Extract<ExprIR, { kind: "ref" }>;

function anyRef(e: ExprIR, pred: (r: RefNode) => boolean): boolean {
  // Rides `walkExprDeep` — the sanctioned traversal.  The hand-rolled
  // enumeration this replaces had no arm for `duration` (its `amount`) or
  // `i18nFormat` (its hole), nor for a `call`'s `style:` entries or a
  // block-bodied lambda's statements, so a `currentUser` or a parameter read
  // hidden in any of them was invisible — and the two callers use exactly that
  // answer to decide whether a criterion is emittable as a reified
  // `Criterion<T>` at all.  A missed `currentUser` therefore emitted a
  // specification class referencing a principal that is not in scope.
  let found = false;
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && pred(n)) found = true;
  });
  return found;
}
