// -------------------------------------------------------------------------
// Query checks — `find` where-clause queryable-subset selectability and
// `retrieval` validation.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { builtinAggregate } from "../../../util/builtin-aggregates.js";
import { DEAD_LETTER } from "../../../util/builtin-type-names.js";
import { nearestName } from "../../../util/edit-distance.js";
import { verbsForKind } from "../../../util/resource-verbs.js";
import { liveHostedContexts } from "../../enrich/builtin-hosting.js";
import { contextHasOutbox, unlistedLetters } from "../../plan/channel-plan.js";
import { isMoneyType } from "../../plan/money-ops.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  EntityPartIR,
  ExprIR,
  RefKind,
  SystemIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { loweredAggregate, loweredProjectionQuery, loweredWorkflow } from "../../types/lowered.js";
import { heardKey } from "../../util/event-key.js";
import { sourceOperator } from "../../util/source-operator.js";
import { contextView } from "../../util/tenancy-view.js";
import { TENANT_OWNED_CAPABILITY } from "../../util/tenant-stance.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import {
  aggregateHasMember,
  bareColumnPredicateLeaf,
  firstColumnVsColumn,
  firstNonQueryablePredicate,
  firstUnknownColumnRef,
  nearestAggregateMember,
} from "./shared.js";

// ---------------------------------------------------------------------------
// QueryExpr enforcement.  Every repository `find` declared with a
// `where ...` clause must restrict that clause to the queryable
// expression sublanguage — comparisons, `and`, `or`, `not`, parenthesised
// groups, and references to the aggregate root's columns / find
// parameters.  Anything richer (collection ops, lambdas, member
// access into parts, value-object constructors, calls) cannot lower
// to SQL, so the Drizzle backend would have had to skip it.  We
// reject these at the IR layer instead, with a message pointing the
// user at the supported subset.
// ---------------------------------------------------------------------------

export function validateQueryableWheres(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const repo of ctx.repositories) {
    const agg = ctx.aggregates.find((a) => a.name === repo.aggregateName);
    for (const find of repo.finds) {
      if (!find.filter) continue;
      // A find copied from a retrieval's condition is judged as that
      // retrieval, which names what the author wrote.
      if (find.synthesized && ctx.retrievals.some((r) => r.where === find.filter)) continue;
      const refuse = (offending: string): void => {
        diags.push({
          severity: "error",
          code: "loom.find-where-not-queryable",
          message: diagMessage("loom.find-where-not-queryable", {
            name: repo.name,
            findName: find.name,
            offending,
          }),
          source: `${ctx.name}/${repo.name}.${find.name}`,
          origin: repo.origin,
        });
      };
      // A synthesized in-app `exists` read keeps the one principal term its
      // gate cannot lift into an argument — the operating tenant's lineage tested
      // against a row column, from a share rule of the quantified aggregate's
      // write scope — and renders it the way that scope renders on any read.
      const offending = firstNonQueryablePredicate(find.filter, {
        admitPrincipalTerms: find.synthesized === true,
      });
      if (offending) {
        refuse(offending);
        continue;
      }
      // Beyond grammar-level queryability: each `this.<X>` reference
      // must resolve to a real aggregate field.  Without this check
      // the generator emits SQL against a non-existent column and
      // the runtime fails (or silently returns nothing).
      if (agg) {
        // `allowSelfId`: `agg` came out of `ctx.aggregates`, and every aggregate
        // carries an implicit `<Name> id` that IS a stored column on every
        // backend — so `this.id` here is not the read-model case the option's
        // strictness was written for (a workflow-instance source has no id
        // column, but it is not an aggregate either, so `agg` would not have
        // resolved and this branch would not run).
        //
        // Without it the language contradicted itself: `criterion ById(i: Part
        // id) of Part = this.id == i` VALIDATES — the criterion-side check
        // admits `this.id` in as many words — and then every way of USING it
        // was refused.  You could declare the predicate and not call it (F-003).
        const unknown = firstUnknownColumnRef(find.filter, agg, ctx, { allowSelfId: true });
        if (unknown) {
          diags.push({
            severity: "error",
            code: "loom.find-where-unknown-field",
            message: diagMessage("loom.find-where-unknown-field", {
              name: repo.name,
              findName: find.name,
              unknown: unknown.text,
              suggestion: unknown.suggestion,
              aggName: agg.name,
            }),
            source: `${ctx.name}/${repo.name}.${find.name}`,
            origin: repo.origin,
          });
          continue;
        }
      }
      // The ONE refusal the shape gate DEFERS (`bareColumnPredicateLeaf`): a
      // non-boolean `this`-rooted column standing alone.  Reported only once
      // the column is known to EXIST, because an undeclared `this.x` lowers
      // with the same `primitive string` type a real string field does
      // (measured) — and "unknown field" is the better answer for that one.
      const bareLeaf = bareColumnPredicateLeaf(find.filter);
      if (bareLeaf) {
        refuse(bareLeaf);
        continue;
      }
      // And: every binary comparison must compare ONE column against
      // ONE value (parameter, literal, enum-value).  Drizzle's
      // `eq(col, val)` doesn't model column-vs-column comparisons —
      // they'd need raw SQL.  Our generator errors out at lowering
      // when both sides are columns; rejecting at validation surfaces
      // the issue earlier and with a clearer message.
      const bothCols = firstColumnVsColumn(find.filter);
      if (bothCols) {
        diags.push({
          severity: "error",
          code: "loom.find-where-column-column",
          message: diagMessage("loom.find-where-column-column", {
            name: repo.name,
            findName: find.name,
            bothCols,
          }),
          source: `${ctx.name}/${repo.name}.${find.name}`,
          origin: repo.origin,
        });
      }
    }
  }
  // `filter <expr>` capability predicates (lowered to
  // `agg.contextFilters`) are a SELECTION position too: every backend
  // installs them at the query layer (.NET `HasQueryFilter`, Drizzle
  // read-site conjunction, Ecto base-query helper), so they must lower
  // to the same queryable subset as a `find` `where`.  Until now
  // they bypassed this check — an unselectable capability filter would
  // silently emit nothing (Drizzle/Ecto) or fail at C# render (.NET).
  // `currentUser.<scalar>` is admitted here exactly as in find filters:
  // the backend threads the request principal in (row-level
  // soft-delete / tenancy filters are the motivating case).  Unlike a find,
  // a capability filter also admits a column-free principal term
  // (`currentUser.role == agent`, see `principalTerm`): it is the only
  // place a per-role row split can be written, and it covers the
  // synthesised by-id read that no `requires` can reach.
  // The `tenantOwned` slot is compiler-built: the floor, or the composite of
  // the floor and the context's policy rules, whose author-written parts are
  // judged rule by rule (`policy-scope-checks.ts`).
  for (const agg of ctx.aggregates) {
    const filters = loweredAggregate(agg).contextFilters;
    const rung = (ctx.policyReadLevels ?? []).some(
      (l) => l.aggregate === agg.name && l.level === "crossTenant",
    );
    for (const [i, predicate] of filters.entries()) {
      if (loweredAggregate(agg).contextFilterOrigins[i] === TENANT_OWNED_CAPABILITY) continue;
      const offending = firstNonQueryablePredicate(predicate, {
        admitPrincipalTerms: true,
        admitPrincipalMembership: rung,
      });
      if (offending) {
        diags.push({
          severity: "error",
          message: diagMessage("loom.criterion-not-selectable#not-selectable", {
            name: agg.name,
            offending,
          }),
          source: `${ctx.name}/${agg.name}`,
          origin: agg.origin,
          code: "loom.criterion-not-selectable",
        });
        continue;
      }
      // `this.id` is admitted: a capability filter is aggregate-rooted, and
      // the key is a real stored column on every backend — the derived
      // tenancy registry self-scope (`this.id == currentUser.<claim>`,
      // is exactly this shape.
      //
      // The shape gate above judges the column leaf's type against the host
      // aggregate; this catches a column the host does not declare.
      const unknown = firstUnknownColumnRef(predicate, agg, ctx, { allowSelfId: true });
      if (unknown) {
        diags.push({
          severity: "error",
          message: diagMessage("loom.criterion-not-selectable#unknown-field", {
            name: agg.name,
            unknown: unknown.text,
            suggestion: unknown.suggestion,
          }),
          source: `${ctx.name}/${agg.name}`,
          origin: agg.origin,
          code: "loom.criterion-not-selectable",
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Raw-seed column value gate (Bucket V / P4).  A `seed raw { … }` row is a
// direct Postgres INSERT (sql-pg.ts `renderSeedRowInsert` / `seedSqlLiteral`):
// each column value must be a scalar / enum / id literal — or `now()`.  Any
// other resolved expression (a member access, an arithmetic, a function call,
// a reference to another column) throws at generate time
// ("raw seed: unsupported column value of kind …").  We reject those at
// validation so the throw is unreachable from valid input.
//
// The allowed shapes mirror `seedSqlLiteral` exactly:
//   - any `literal` (string / int / long / decimal / money / bool / null /
//     now);
//   - an `enum-value` ref (`Status.Draft` → its stored text).
// Value-object / nested-record columns on a raw row are already rejected by
// the AST seed validator (`loom.seed-raw-column-invalid`); this catches
// the remaining non-literal expressions that AST validator lets through.
// ---------------------------------------------------------------------------

/** True when a resolved seed column value is a Postgres literal the raw-seed
 *  INSERT renderer accepts (scalar / enum / id literal or `now()`). */
function isRawSeedLiteral(e: ExprIR): boolean {
  if (e.kind === "literal") return true;
  if (e.kind === "ref" && e.refKind === "enum-value") return true;
  return false;
}

export function validateRawSeedColumns(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const seed of ctx.seeds ?? []) {
    if (seed.path !== "raw") continue;
    for (const row of seed.rows) {
      for (const f of row.fields) {
        if (!isRawSeedLiteral(f.value)) {
          diags.push({
            severity: "error",
            code: "loom.seed-raw-non-literal-column",
            message: diagMessage("loom.seed-raw-non-literal-column", {
              aggregate: row.aggregate,
              name: f.name,
              value: describeSeedValue(f.value),
            }),
            source: `${ctx.name}/seed ${seed.dataset}`,
            origin: ctx.origin,
          });
        }
      }
    }
  }
}

/** A seed row names only members its aggregate has: a field, a containment,
 *  `id` and the TPH `kind` discriminator (both refused or required elsewhere
 *  by path), or a parameter of an event-sourced aggregate's `create`.  Every
 *  backend's seeder reads the row's fields by the aggregate's own names, so
 *  any other name is dropped without a trace. */
export function validateSeedFieldNames(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const seed of ctx.seeds ?? []) {
    for (const row of seed.rows) {
      const agg = ctx.aggregates.find((a) => a.name === row.aggregate);
      if (!agg) continue;
      const known = [
        ...agg.fields.map((f) => f.name),
        ...agg.contains.map((c) => c.name),
        ...(agg.creates ?? []).flatMap((c) => c.params.map((p) => p.name)),
      ];
      for (const f of row.fields) {
        if (f.name === "id" || f.name === "kind" || known.includes(f.name)) continue;
        diags.push({
          severity: "error",
          code: "loom.seed-unknown-field",
          message: diagMessage("loom.seed-unknown-field", {
            aggregate: row.aggregate,
            name: f.name,
            suggestion: nearestName(f.name, known),
          }),
          source: `${ctx.name}/seed ${seed.dataset}`,
          origin: ctx.origin,
        });
      }
    }
  }
}

/** A short label for a rejected (non-literal) raw-seed column value. */
function describeSeedValue(e: ExprIR): string {
  switch (e.kind) {
    case "ref":
      return `${e.name} (${e.refKind})`;
    case "member":
      return `member access '.${e.member}'`;
    case "method-call":
      return `call '.${e.member}(…)'`;
    case "call":
      return `call to '${e.name}'`;
    case "binary":
      return `'${sourceOperator(e.op)}' expression`;
    case "new":
      return `'new ${e.partName}'`;
    case "object":
      return "object literal";
    // Everything else is described by its bare kind — this function only builds
    // the human half of a diagnostic that has ALREADY been decided, so a kind
    // with no prettier spelling degrades to a correct-but-terse one.  Named
    // rather than left to a `default:` so a new `ExprIR` kind prompts the
    // author to add a phrase for it.
    case "action-ref":
    case "authz-filter":
    case "exists":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "match":
    case "paren":
    case "coalesce":
    case "ternary":
    case "this":
    case "unary":
      return e.kind;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      return (e as { kind: string }).kind;
    }
  }
}

// ---------------------------------------------------------------------------
// Retrieval validation (retrieval.md).  A `retrieval`'s `where` is a
// selection position — same queryable-subset contract as a `find …
// where` (reuses the oracle above).  Its `sort` and `loads` slots carry
// structural paths that must resolve against the candidate aggregate.
// `page` cannot appear here (the grammar forbids a page slot), so there
// is nothing to check for it.
// ---------------------------------------------------------------------------

/** The literal `true` as a whole `where` — the match-everything filter. */
function isMatchAll(e: ExprIR): boolean {
  const inner = e.kind === "paren" ? isMatchAll(e.inner) : false;
  return inner || (e.kind === "literal" && e.lit === "bool" && e.value === "true");
}

export function validateRetrievals(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // One verdict per condition: a widened or reshaped read copies it.
  const judged = new Set<ExprIR>();
  for (const r of ctx.retrievals) {
    if (judged.has(r.where)) continue;
    judged.add(r.where);
    const targetName = r.targetType.kind === "entity" ? r.targetType.name : undefined;
    const agg = targetName ? ctx.aggregates.find((a) => a.name === targetName) : undefined;
    // A retrieval enrichment derives from a criterion read has no declaration
    // of its own: the condition to fix is the criterion's.
    const criterion =
      !r.origin && r.criterionRef
        ? ctx.criteria.find((c) => c.name === r.criterionRef?.name)
        : undefined;
    const src = criterion
      ? `${ctx.name}/criterion ${criterion.name}`
      : `${ctx.name}/retrieval ${r.name}`;
    const origin = criterion ? criterion.origin : r.origin;

    // `where` — same queryable-subset enforcement as find filters.  The bare
    // literal `true` (`criterion All of T = true`) is the match-everything
    // filter: it tests no column, and is admitted as the read of every row.
    const offending = isMatchAll(r.where) ? null : firstNonQueryablePredicate(r.where);
    if (offending) {
      diags.push({
        severity: "error",
        code: "loom.retrieval-where-not-queryable",
        message: criterion
          ? diagMessage("loom.retrieval-where-not-queryable#criterion", {
              name: criterion.name,
              offending: offending,
            })
          : diagMessage("loom.retrieval-where-not-queryable", {
              name: r.name,
              offending: offending,
            }),
        source: src,
        origin,
      });
    } else if (agg) {
      // Same reasoning as the find site above — `agg` is an ordinary aggregate,
      // so its id is a real column.  A criterion admitted at its declaration
      // must remain admitted through the retrieval derived from it.
      const unknown = firstUnknownColumnRef(r.where, agg, ctx, { allowSelfId: true });
      if (unknown) {
        diags.push({
          severity: "error",
          code: "loom.retrieval-where-unknown-field",
          message: diagMessage("loom.retrieval-where-unknown-field", {
            name: r.name,
            unknown: unknown.text,
            suggestion: unknown.suggestion,
            aggName: agg.name,
          }),
          source: src,
          origin,
        });
      }
      // The refusal the shape gate defers until the column is known to exist
      // (`bareColumnPredicateLeaf`): a non-boolean column standing alone in
      // predicate position (`criterion C of T = this.code`).
      const bareLeaf = unknown ? null : bareColumnPredicateLeaf(r.where);
      if (bareLeaf) {
        diags.push({
          severity: "error",
          code: "loom.retrieval-where-not-queryable",
          message: criterion
            ? diagMessage("loom.retrieval-where-not-queryable#criterion", {
                name: criterion.name,
                offending: bareLeaf,
              })
            : diagMessage("loom.retrieval-where-not-queryable", {
                name: r.name,
                offending: bareLeaf,
              }),
          source: src,
          origin,
        });
      }
      const bothCols = firstColumnVsColumn(r.where);
      if (bothCols) {
        diags.push({
          severity: "error",
          code: "loom.retrieval-where-column-column",
          message: diagMessage("loom.retrieval-where-column-column", { name: r.name, bothCols }),
          source: src,
          origin: r.origin,
        });
      }
    }

    if (!agg) continue;

    // `sort` — each term's path must start at a real aggregate field.
    for (const term of r.sort) {
      const head = term.path[0];
      if (head && !aggregateHasMember(agg, head.name)) {
        diags.push({
          severity: "error",
          code: "loom.retrieval-sort-unknown-field",
          message: diagMessage("loom.retrieval-sort-unknown-field", {
            name: r.name,
            headName: head.name,
            aggName: agg.name,
            suggestion: nearestAggregateMember(agg, head.name),
          }),
          source: src,
          origin: r.origin,
        });
        continue;
      }
      const bad = head ? unknownSortTail(term.path, agg, ctx) : null;
      if (bad) {
        diags.push({
          severity: "error",
          code: "loom.retrieval-sort-unknown-field",
          message: diagMessage("loom.retrieval-sort-unknown-field#segment", {
            name: r.name,
            path: term.path.map((s) => s.name).join("."),
            segment: bad.segment,
            owner: bad.owner,
            suggestion: bad.suggestion,
          }),
          source: src,
          origin: r.origin,
        });
      }
    }

    // A `Money` amount that no earlier `<money>.currency` term has split by
    // currency orders rows of different currencies by number alone.
    const splitByCurrency = new Set<string>();
    for (const term of r.sort) {
      const names = term.path.map((seg) => seg.name);
      const field = agg.fields.find((f) => f.name === names[0]);
      if (!field || !isMoneyType(field.type) || names.length > 2) continue;
      if (names[1] === "currency") {
        splitByCurrency.add(field.name);
        continue;
      }
      if (splitByCurrency.has(field.name)) continue;
      diags.push({
        severity: "warning",
        code: "loom.money-sort-mixed-currency",
        message: diagMessage("loom.money-sort-mixed-currency", {
          name: r.name,
          path: names.join("."),
          field: field.name,
        }),
        source: src,
        origin: r.origin,
      });
      break;
    }

    // `loads` — explicit eager-load specs are not supported yet.  Every
    // retrieval loads the *whole* aggregate (all owned containments).  The
    // planned replacement is per-operation autoload: derive the load set
    // from the expressions an operation's body uses, so it's sufficient by
    // construction (no `loads`-sufficiency validator needed).  Until then a
    // narrowing `loads:` would silently under-fetch on Phoenix (a
    // `%NotLoaded{}` crash in a downstream for-loop op) while being inert
    // on Hono/.NET (owned parts always materialise) — so it is rejected
    // outright rather than honoured inconsistently across backends.  See
    // load-specifications.md.
    if (r.loadPlan.kind === "explicit") {
      diags.push({
        severity: "error",
        code: "loom.retrieval-loads-unsupported",
        message: diagMessage("loom.retrieval-loads-unsupported", { name: r.name }),
        source: src,
        origin: r.origin,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Read `requires` gate (D-AUTH-OIDC / default-deny).  A read gate (the policy
// `read X requires <expr>`, a projection's `requires`) is evaluated against
// `currentUser` *before* the query runs — failure → 403.  Because no row exists
// at gate time, the gate may reference only `currentUser` (+ constants), never
// the source row.  Reject row-state references (this-prop / this-vo-prop /
// this-derived) with a message steering the author to `where` for row scoping.
// ---------------------------------------------------------------------------

// Allowlist (not denylist): the gate is lowered in the bare context env, so a
// source-field reference doesn't resolve to `this-prop` — it lowers to an
// `unknown` ref.  An allowlist catches that (and any future refKind): only
// `current-user`, `enum-value`, and internally-bound refs (`lambda` params,
// pure `helper-fn`s) are legal in a gate.
export const GATE_ALLOWED_REFS: ReadonlySet<RefKind> = new Set<RefKind>([
  "current-user",
  "enum-value",
  "lambda",
  "helper-fn",
]);

// A listener's delivery that is given up on parks.  Its context lists it only once a
// `policy` line names `DeadLetter`, so without one nobody is told but the log.  A system
// without a `user` could write the line for everybody only, so it is not asked to.
export function validateLettersListed(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  sys?: SystemIR,
): void {
  if (sys?.user === undefined) return;
  const events = unlistedLetters(ctx, sys).map((h) => heardKey(h, ctx.name));
  if (events.length === 0) return;
  diags.push({
    severity: "warning",
    code: "loom.listener-letters-unlisted",
    message: diagMessage("loom.listener-letters-unlisted", {
      name: ctx.name,
      events: events.join(", "),
    }),
    source: ctx.name,
    origin: ctx.origin,
  });
}

// The policy read gate (`policy { read X requires <expr> }`).  It runs before
// the load; because no row exists yet it may reference only `currentUser`
// (+ constants), never the source row (which lowers to an `unknown` ref in the
// bare gate env).  It also must name an aggregate of this context, once.
export function validatePolicyReadGates(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  sys?: DeclaredSystemIR,
): void {
  // A `read` gate may also name a resource of this context with verbs
  // (`policy { read jobs requires … }`): it covers the resource's read verbs.
  const resources = new Set(
    (sys?.dataSources ?? [])
      .filter((d) => d.contextName === ctx.name && verbsForKind(d.kind).length > 0)
      .map((d) => d.name),
  );
  const gates = [
    ...(ctx.policyReadGates ?? []).map((g) => ({ verb: "read", rule: g })),
    ...(ctx.policyWriteGates ?? []).map((g) => ({ verb: "write", rule: g })),
  ];
  const seenGate = new Set<string>();
  for (const { verb, rule } of gates) {
    const source = `${ctx.name}/policy/${verb} ${rule.aggregate}`;
    if (seenGate.has(`${verb} ${rule.aggregate}`)) {
      diags.push({
        severity: "error",
        code: "loom.policy-duplicate-target",
        message: diagMessage("loom.policy-duplicate-target#read-gate", {
          name: ctx.name,
          verb,
          aggregate: rule.aggregate,
        }),
        source,
        origin: rule.origin ?? ctx.origin,
      });
      continue;
    }
    seenGate.add(`${verb} ${rule.aggregate}`);
    const isResource = verb === "read" && resources.has(rule.aggregate);
    // A built-in exists only where a live backend serves it; a context no live
    // backend hosts dropped it, and the freeze refuses the use
    // (`loom.target-frozen-unsupported`).
    const droppedBuiltin =
      sys !== undefined &&
      builtinAggregate(rule.aggregate) !== undefined &&
      !liveHostedContexts(sys).has(ctx.name);
    if (!isResource && !droppedBuiltin && !ctx.aggregates.some((a) => a.name === rule.aggregate)) {
      diags.push({
        severity: "error",
        code: "loom.policy-unknown-aggregate",
        message: diagMessage("loom.policy-unknown-aggregate#read-gate", {
          name: ctx.name,
          verb,
          aggregate: rule.aggregate,
        }),
        source,
        origin: rule.origin ?? ctx.origin,
      });
      continue;
    }
    if (
      rule.aggregate === DEAD_LETTER &&
      sys !== undefined &&
      !droppedBuiltin &&
      !contextHasOutbox(ctx, contextView(sys, ctx.name))
    ) {
      diags.push({
        severity: "error",
        code: "loom.policy-unknown-aggregate",
        message: diagMessage("loom.policy-unknown-aggregate#nothing-parks", {
          name: ctx.name,
          verb,
        }),
        source,
        origin: rule.origin ?? ctx.origin,
      });
      continue;
    }
    const offending = firstNonGateRef(rule.gate, GATE_ALLOWED_REFS);
    if (offending !== null) {
      diags.push({
        severity: "error",
        code: "loom.policy-read-gate-not-current-user",
        message: diagMessage("loom.policy-read-gate-not-current-user", {
          name: ctx.name,
          verb,
          aggregate: rule.aggregate,
          offending,
        }),
        source,
        origin: rule.origin ?? ctx.origin,
      });
    }
  }
}

// Projection `requires` gate — the projection twin of the policy read gate.  The gate
// runs before the read; because no row exists yet it may reference only
// `currentUser` (+ constants), never the projection row or the source row.
//
// It applies to BOTH projection kinds.  A query-time projection evaluates it
// before the comprehension runs; a folded (materialized) projection evaluates it
// on its read-model routes (`GET /projections/<p>` and `.../{key}`), which are
// just as client-reachable.  The folded case is NOT exempt: a folded
// projection protects a table of rows, it can spell a gate, and every backend
// emits one.
export function validateProjectionGates(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const proj of ctx.projections) {
    const gate = proj.query && loweredProjectionQuery(proj.query).requires;
    if (!gate) continue;
    const offending = firstNonGateRef(gate, GATE_ALLOWED_REFS);
    if (offending !== null) {
      diags.push({
        severity: "error",
        code: "loom.projection-gate-not-current-user",
        message: diagMessage("loom.projection-gate-not-current-user", {
          name: proj.name,
          offending,
        }),
        source: `projection/${proj.name}`,
        origin: proj.origin,
      });
    }
  }
}

// Workflow instance-READ gate (`workflow X requires <expr> { … }`) — the third
// member of the same family as the find and projection gates, and constrained
// the same way for the same reason: it runs before
// `GET /workflows/<wf>/instances[/{id}]` executes, so no instance row is bound
// and only `currentUser` (+ constants) is in scope.
//
// The gate is lowered in the BARE context env (`lower-workflow.ts`) precisely so
// a `this.<state field>` reference cannot silently resolve to the workflow
// instance — this check is what turns that into a diagnostic the author can act
// on rather than an expression that type-checks and has no value at run time.
export function validateWorkflowInstanceReadGates(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  for (const wf of ctx.workflows) {
    const gate = loweredWorkflow(wf).instanceReadGate;
    if (!gate) continue;
    const offending = firstNonGateRef(gate, GATE_ALLOWED_REFS);
    if (offending !== null) {
      diags.push({
        severity: "error",
        code: "loom.workflow-gate-not-current-user",
        message: diagMessage("loom.workflow-gate-not-current-user", {
          name: wf.name,
          offending,
        }),
        source: `workflow/${wf.name}`,
        origin: wf.origin,
      });
    }
  }
}

/** The name of the first reference in an expression tree that isn't in the
 *  gate's `allowed` refKind set, or null when the expression touches only
 *  allowed refs / constants / operators. */
export function firstNonGateRef(e: ExprIR, allowed: ReadonlySet<RefKind>): string | null {
  // Every reachable node, so a ref under any kind (an i18n format hole, a
  // `.display`, a block lambda) is seen the same as one under a binary.
  let found: string | null = null;
  walkExprDeep(e, (n) => {
    if (found !== null) return;
    if (n.kind === "ref" && !allowed.has(n.refKind)) found = n.name;
    // A bare `id` and `this` read the row a gate runs without.
    if (n.kind === "id" || n.kind === "this") found = n.kind;
  });
  return found;
}

/** The members a sort path may step into after one segment: a value object's
 *  fields, a contained part's fields / containments / derived properties.
 *  `null` names a leaf (a primitive, enum or id) that has no members; an
 *  `undefined` result is a type this check cannot see into, so it stops. */
type SortStep = {
  owner: string;
  members: string[];
  next: (n: string) => SortStep | null | undefined;
};

type MemberHolder = Pick<EntityPartIR, "name" | "fields" | "contains" | "derived">;

function partStep(part: MemberHolder, ctx: BoundedContextIR, agg: AggregateIR): SortStep {
  return {
    owner: part.name,
    members: [...part.fields, ...part.contains, ...part.derived].map((m) => m.name),
    next: (n) => {
      const f = part.fields.find((x) => x.name === n);
      if (f) return typeStep(f.type, ctx, agg);
      const c = part.contains.find((x) => x.name === n);
      if (c) {
        const p = agg.parts.find((x) => x.name === c.partName);
        return p ? partStep(p, ctx, agg) : undefined;
      }
      return undefined;
    },
  };
}

function typeStep(t: TypeIR, ctx: BoundedContextIR, agg: AggregateIR): SortStep | null | undefined {
  if (t.kind === "optional") return typeStep(t.inner, ctx, agg);
  if (t.kind === "primitive" || t.kind === "enum" || t.kind === "id") return null;
  if (t.kind !== "valueobject") return undefined;
  const vo = ctx.valueObjects.find((v) => v.name === t.name);
  if (!vo) return undefined;
  return {
    owner: vo.name,
    members: vo.fields.map((f) => f.name),
    next: (n) => {
      const f = vo.fields.find((x) => x.name === n);
      return f ? typeStep(f.type, ctx, agg) : undefined;
    },
  };
}

/** The first segment after the head of a sort path that names no member of
 *  the value object or part the path has reached, or that steps past a leaf
 *  column.  The head itself is checked against the aggregate by the caller. */
function unknownSortTail(
  path: readonly { name: string }[],
  agg: AggregateIR,
  ctx: BoundedContextIR,
): { segment: string; owner: string; suggestion?: string } | null {
  let step = partStep(agg, ctx, agg).next(path[0]!.name);
  let prev = path[0]!.name;
  for (const seg of path.slice(1)) {
    if (step === undefined) return null;
    if (step === null) return { segment: seg.name, owner: `column '${prev}'` };
    if (!step.members.includes(seg.name)) {
      return {
        segment: seg.name,
        owner: `'${step.owner}'`,
        suggestion: nearestName(seg.name, step.members),
      };
    }
    step = step.next(seg.name);
    prev = seg.name;
  }
  return null;
}
