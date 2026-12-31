import type { ExprIR } from "../types/expr.js";
import type { ProjectionIR } from "../types/projection.js";
import { walkExprChildren, walkExprDeep } from "./walk.js";

// ---------------------------------------------------------------------------
// Which row, and which member of it, an expression of a query-time projection
// reads.
//
// A projection gathers its `from` row (`this`) and each row it joins (a local
// named by the alias).  `rowReads` is the one reading of that: the loads, the
// serializers, the records and the descriptions of the row all take it from
// here, so a member counts the same in every spelling (`a.name`, `(a).name`,
// `(c ? a : b).name`, `Peek.name(a)`), and a lambda's parameter named like an
// alias is the lambda's.
//
// RS-34: a join is LEFT, so when the target is absent from its own bulk-load
// (soft-deleted, out of tenant, dangling) the source row still ships and every
// field read through it is wire `null`.  A field computed from a masked member is
// null for a caller who may not see it, too.  Every description of the row
// therefore has to ADMIT null on exactly these fields — a non-nullable one turns
// the LEFT JOIN into a 500 (FastAPI response validation, a java `int` unboxing
// `null`), into a type's zero value (.NET `default!` on an `int` reads `0`), or
// into a client that rejects the answer.
// ---------------------------------------------------------------------------

/** The names of a projection's joins. */
type Aliases = { has(alias: string): boolean };

/** One read of a row a projection gathers. */
export interface RowRead {
  /** The join it is read through; absent for the `from` row. */
  readonly alias?: string;
  /** The member read, and whether it is called; absent where the row itself is taken as
   *  a value (an argument of a domain service, an element of a list). */
  readonly member?: string;
  readonly call: boolean;
  /** The read, with what is read out of its value (`p.home.street`). */
  readonly expr: ExprIR;
}

/** The alias `e` names the joined row of.  Only a join binds a `let` in a
 *  projection. */
export function joinedRow(e: ExprIR, aliases: Aliases): string | undefined {
  return e.kind === "ref" && e.refKind === "let" && aliases.has(e.name) ? e.name : undefined;
}

/** What `e` is when it is a gathered row, or one of several: each row, and what else is
 *  read to choose it. */
function rowsIn(
  e: ExprIR,
  aliases: Aliases,
): { rows: { alias?: string }[]; beside: ExprIR[] } | undefined {
  if (e.kind === "this") return { rows: [{}], beside: [] };
  const alias = joinedRow(e, aliases);
  if (alias !== undefined) return { rows: [{ alias }], beside: [] };
  if (e.kind === "paren") return rowsIn(e.inner, aliases);
  const either = (arms: readonly ExprIR[], beside: ExprIR[]) => {
    const found = arms.map((a) => rowsIn(a, aliases));
    if (found.every((r) => r === undefined)) return undefined;
    return {
      rows: found.flatMap((r) => r?.rows ?? []),
      beside: [...beside, ...found.flatMap((r, i) => r?.beside ?? [arms[i]!])],
    };
  };
  if (e.kind === "ternary") return either([e.then, e.otherwise], [e.cond]);
  if (e.kind === "coalesce") return either([e.left, e.fallback], []);
  if (e.kind === "match") {
    const arms = [...e.arms, ...e.variantArms].map((a) => a.value);
    return either(
      [...arms, ...(e.otherwise ? [e.otherwise] : [])],
      [...(e.subject ? [e.subject] : []), ...e.arms.map((a) => a.cond)],
    );
  }
  return undefined;
}

/** Every read `e` makes of the rows a projection with the joins `aliases` gathers. */
export function rowReads(e: ExprIR, aliases: Aliases): RowRead[] {
  const out: RowRead[] = [];
  const visit = (x: ExprIR, expr: ExprIR): void => {
    if (x.kind === "id") {
      out.push({ member: "id", call: false, expr });
      return;
    }
    if (x.kind === "ref" && x.refKind === "this-prop") {
      out.push({ member: x.name, call: false, expr });
      return;
    }
    if (x.kind === "member" || x.kind === "method-call") {
      const call = x.kind === "method-call";
      const found = rowsIn(x.receiver, aliases);
      for (const row of found?.rows ?? []) out.push({ ...row, member: x.member, call, expr });
      if (!found) visit(x.receiver, expr);
      for (const b of found?.beside ?? []) visit(b, b);
      if (call) for (const a of x.args) visit(a, a);
      return;
    }
    const taken = rowsIn(x, aliases);
    if (taken) {
      for (const row of taken.rows) out.push({ ...row, call: false, expr });
      for (const b of taken.beside) visit(b, b);
      return;
    }
    walkExprChildren(x, { expr: (c) => visit(c, c) });
  };
  visit(e, e);
  return out;
}

const aliasesOf = (proj: ProjectionIR): ReadonlySet<string> =>
  new Set((proj.query?.joins ?? []).map((j) => j.alias));

/** The `select` field names whose expression reads a joined row.  Empty when the
 *  projection declares no `join`. */
export function joinReadFieldNames(proj: ProjectionIR): ReadonlySet<string> {
  const aliases = aliasesOf(proj);
  if (aliases.size === 0) return new Set();
  return new Set(
    (proj.query?.selects ?? [])
      .filter((s) => rowReads(s.expr, aliases).some((r) => r.alias !== undefined))
      .map((s) => s.field),
  );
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
export function chainedJoinAlias(idRef: ExprIR, aliases: Aliases): string | undefined {
  let from: string | undefined;
  walkExprDeep(idRef, (e) => {
    from = joinedRow(e, aliases) ?? from;
  });
  return from;
}

/** True when a join of `proj` reads its key off another join's row. */
export function chainsJoins(proj: ProjectionIR): boolean {
  const aliases = aliasesOf(proj);
  return (proj.query?.joins ?? []).some((j) => chainedJoinAlias(j.idRef, aliases) !== undefined);
}
