// ---------------------------------------------------------------------------
// The initial fill of a folded projection — what `P := from A as x … select …`
// in a `migration` block copies, resolved once for the phase-⑦ check that
// refuses a bad step and the phase-⑨ builder that renders the good one.
//
// A folded projection sees events from the deployment that adds it on, so the
// rows already there have to come from current state: one projection row per
// source row, and every field of the projection is named: one left empty is
// written `null`, so no column is missed by omission.  The vocabulary is the migration backfill's
// (`sqlRenderableExpr`), over the source aggregate's scalar fields.
// ---------------------------------------------------------------------------

import { foldTenancyFor } from "../enrich/fold-tenancy.js";
import type {
  BoundedContextIR,
  ExprIR,
  ProjectionFillIntentIR,
  ProjectionIR,
  TypeIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import { sqlRenderableExpr } from "../util/sql-renderable-expr.js";
import { mapExprChildren, walkExprDeep } from "../util/walk.js";
import { foldParts } from "./fold-parts.js";

export type ProjectionFillProblem =
  | { slug: "word"; word: string }
  | { slug: "unknown-projection" }
  | { slug: "ambiguous-projection" }
  | { slug: "not-folded" }
  | { slug: "source-storage"; source: string }
  | { slug: "unknown-field"; field: string }
  | { slug: "field-shape"; field: string }
  | { slug: "duplicate-field"; field: string }
  | { slug: "unlisted-field"; field: string }
  | { slug: "shared-field"; field: string }
  | { slug: "required-null"; field: string }
  | { slug: "expression"; field: string }
  | { slug: "type"; field: string }
  | { slug: "tenant"; source: string };

export interface ProjectionFillPlan<C extends BoundedContextIR> {
  ctx: C;
  projection: ProjectionIR;
  /** Absent on `empty`. */
  fill?: {
    sourceCtx: C;
    source: string;
    /** Projection field → the value over the source row's `this-prop`s. */
    columns: { field: string; value: ExprIR }[];
    filter?: ExprIR;
    /** A tenant-scoped fold's rows carry their source row's tenant: the columns
     *  both tables name alike (`fold-tenancy.ts`). */
    tenantColumns: readonly string[];
  };
}

export type ProjectionFillResolution<C extends BoundedContextIR> =
  | { ok: true; plan: ProjectionFillPlan<C> }
  | { ok: false; problem: ProjectionFillProblem };

const scalarName = (t: TypeIR): string | undefined => {
  if (t.kind === "optional") return scalarName(t.inner);
  if (t.kind === "primitive") return t.name;
  if (t.kind === "enum") return `enum ${t.name}`;
  if (t.kind === "id") return `${t.targetName} id`;
  return undefined;
};

const mapDeep = (e: ExprIR, f: (e: ExprIR) => ExprIR): ExprIR =>
  f(mapExprChildren(e, (c) => mapDeep(c, f)));

/** A read of the source row (`x.total`, `x.id`) as the column reference the
 *  SQL renderer takes. */
function asColumnRead(e: ExprIR): ExprIR {
  if (e.kind === "member" && e.receiver.kind === "this") {
    return { kind: "ref", name: e.member, refKind: "this-prop", type: e.memberType };
  }
  if (e.kind === "id") {
    return {
      kind: "ref",
      name: "id",
      refKind: "this-prop",
      type: { kind: "primitive", name: "string" },
    };
  }
  return e;
}

export function resolveProjectionFill<C extends BoundedContextIR>(
  contexts: readonly C[],
  intent: ProjectionFillIntentIR,
): ProjectionFillResolution<C> {
  const no = (problem: ProjectionFillProblem) => ({ ok: false as const, problem });
  if (intent.word !== undefined && intent.word !== "empty") {
    return no({ slug: "word", word: intent.word });
  }
  const found = contexts.flatMap((ctx) =>
    ctx.projections
      .filter((p) => p.name === intent.projection)
      .map((projection) => ({ ctx, projection })),
  );
  if (found.length === 0) return no({ slug: "unknown-projection" });
  if (found.length > 1) return no({ slug: "ambiguous-projection" });
  const { ctx, projection } = found[0]!;
  if (!isMaterializedProjection(projection)) return no({ slug: "not-folded" });
  if (!intent.fill) return { ok: true, plan: { ctx, projection } };

  const sourceCtx = contexts.find((c) => c.name === intent.fill!.sourceContext);
  const source = sourceCtx?.aggregates.find((a) => a.name === intent.fill!.source);
  // The fill reads one table of scalar columns.
  if (
    !sourceCtx ||
    !source ||
    source.persistedAs === "eventLog" ||
    source.isAbstract ||
    source.extendsAggregate
  ) {
    return no({ slug: "source-storage", source: intent.fill.source });
  }
  const sourceType = (name: string): string | undefined => {
    if (name === "id") return `${source.name} id`;
    const f = source.fields.find((x) => x.name === name);
    return f && scalarName(f.type);
  };
  const admitted = (e: ExprIR): ExprIR | undefined => {
    const rewritten = mapDeep(e, asColumnRead);
    let readable = true;
    walkExprDeep(rewritten, (n) => {
      if (n.kind === "ref" && n.refKind === "this-prop" && sourceType(n.name) === undefined) {
        readable = false;
      }
    });
    return readable && sqlRenderableExpr(rewritten) ? rewritten : undefined;
  };

  const columns: { field: string; value: ExprIR }[] = [];
  const seen = new Set<string>();
  // The rows a fill writes are tenants': what shared events fill is not in them.
  const { own, shared } = foldParts(projection);
  for (const s of intent.fill.selects) {
    if (s.field !== own.correlationField && shared?.stateFields.some((f) => f.name === s.field))
      return no({ slug: "shared-field", field: s.field });
    const target = projection.stateFields.find((f) => f.name === s.field);
    if (!target) return no({ slug: "unknown-field", field: s.field });
    if (seen.has(s.field)) return no({ slug: "duplicate-field", field: s.field });
    seen.add(s.field);
    // `null` leaves the column empty, whatever its shape.
    if (s.value.kind === "literal" && s.value.lit === "null") {
      if (!target.optional && target.type.kind !== "optional") {
        return no({ slug: "required-null", field: s.field });
      }
      continue;
    }
    const want = scalarName(target.type);
    if (want === undefined) return no({ slug: "field-shape", field: s.field });
    const value = admitted(s.value);
    if (!value) return no({ slug: "expression", field: s.field });
    // A plain column copy has a known type; anything computed is Postgres's to
    // check when the migration runs.
    if (value.kind === "ref" && value.refKind === "this-prop" && sourceType(value.name) !== want) {
      return no({ slug: "type", field: s.field });
    }
    columns.push({ field: s.field, value });
  }
  const unlisted = own.stateFields.find((f) => !seen.has(f.name));
  if (unlisted) return no({ slug: "unlisted-field", field: unlisted.name });
  let filter: ExprIR | undefined;
  if (intent.fill.filter) {
    filter = admitted(intent.fill.filter);
    if (!filter) return no({ slug: "expression", field: "where" });
  }
  const tenancy = foldTenancyFor(projection);
  if (tenancy && !tenancy.metadata.every((m) => source.fields.some((f) => f.name === m.field))) {
    return no({ slug: "tenant", source: source.name });
  }
  return {
    ok: true,
    plan: {
      ctx,
      projection,
      fill: {
        tenantColumns: tenancy?.metadata.map((m) => m.column) ?? [],
        sourceCtx,
        source: source.name,
        columns,
        ...(filter ? { filter } : {}),
      },
    },
  };
}
