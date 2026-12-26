import type { ExprIR } from "../types/expr.js";
import type { ProjectionIR } from "../types/projection.js";
import { walkExprDeep } from "./walk.js";

// ---------------------------------------------------------------------------
// The wire fields a query-time projection reads THROUGH a `join` alias
// (`select customerName = c.name` under `join Customer as c on …`).
//
// RS-34: a join is LEFT, so when the target is absent from its own bulk-load
// (soft-deleted, out of tenant, dangling) the source row still ships and every
// such field is wire `null`.  A masked field of the target is null for a caller
// who may not see it, too.  Every description of the row therefore has to ADMIT
// null on exactly these members — a non-nullable one turns the LEFT JOIN into a
// 500 (FastAPI response validation, a java `int` unboxing `null`), into a
// type's zero value (.NET `default!` on an `int` reads `0`), or into a client
// that rejects the answer.  One derivation, read by the row models, the served
// and reference schemas and the frontend contract, so they cannot disagree
// about which members are nullable.
// ---------------------------------------------------------------------------

/** The `select` field names whose expression reads a member off a join alias,
 *  at any depth.  Empty when the projection declares no `join`. */
export function joinReadFieldNames(proj: ProjectionIR): ReadonlySet<string> {
  const aliases = new Set((proj.query?.joins ?? []).map((j) => j.alias));
  const names = new Set<string>();
  if (aliases.size === 0) return names;
  for (const s of proj.query?.selects ?? []) {
    walkExprDeep(s.expr, (e) => {
      if (e.kind === "member" && e.receiver.kind === "ref" && aliases.has(e.receiver.name))
        names.add(s.field);
    });
  }
  return names;
}

/** The `select` field names a row may answer null whatever the field declares:
 *  one read through a join, and one a mask hides from the caller. */
export function nullableSelectFields(proj: ProjectionIR): ReadonlySet<string> {
  return new Set([
    ...joinReadFieldNames(proj),
    ...(proj.query?.rowMasks ?? []).map((m) => m.field),
  ]);
}

/** The earlier join whose row a join's key is read off (`join Region as r on
 *  c.region`), by alias; undefined for a key on the source row.  `aliases` are
 *  the joins declared before it. */
export function chainedJoinAlias(
  idRef: ExprIR,
  aliases: { has(alias: string): boolean },
): string | undefined {
  let from: string | undefined;
  walkExprDeep(idRef, (e) => {
    if (e.kind === "ref" && aliases.has(e.name)) from = e.name;
  });
  return from;
}

/** True when a join of `proj` reads its key off another join's row. */
export function chainsJoins(proj: ProjectionIR): boolean {
  const joins = proj.query?.joins ?? [];
  const aliases = new Set(joins.map((j) => j.alias));
  return joins.some((j) => chainedJoinAlias(j.idRef, aliases) !== undefined);
}
