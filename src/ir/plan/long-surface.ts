// ---------------------------------------------------------------------------
// Where a context or a ui declares a `long` that leaves it: a field, a record,
// a request parameter or a folded row, whose wire form is a decimal string
// (`codecFor`).  A `long` inside one body (`(b - a).toDays()`) is not one: it
// never reaches the wire.
//
// A literal past 2^53 counts too, wherever it is written: a host that holds a
// `long` as a double cannot spell it.
// ---------------------------------------------------------------------------

import { SAFE_INTEGER_MAX } from "../../util/numeric-range.js";
import type { BoundedContextIR, OperationIR, TypeIR, UiIR, UserIR } from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";
import { forEachContextExpr, forEachUiExpr } from "../util/model-exprs.js";
import { holdsLong } from "./long-widening.js";

export interface LongUse {
  /** `context.Decl.member`, as the source names it. */
  readonly where: string;
  readonly origin?: OriginRef;
}

interface Typed {
  readonly name: string;
  readonly type: TypeIR;
  readonly origin?: OriginRef;
}

const holdsLongType = (t: TypeIR | undefined): boolean => t !== undefined && holdsLong(t);

const typed = (owner: string, rows: readonly Typed[]): LongUse[] =>
  rows
    .filter((r) => holdsLongType(r.type))
    .map((r) => ({ where: `${owner}.${r.name}`, ...(r.origin ? { origin: r.origin } : {}) }));

const answer = (owner: string, t: TypeIR | undefined): LongUse[] =>
  holdsLongType(t) ? [{ where: owner }] : [];

/** The declared `long`s of a context that reach its wire, and its literals past
 *  2^53. */
export function longUsesOf(ctx: BoundedContextIR): LongUse[] {
  const at = (name: string) => `${ctx.name}.${name}`;
  const operations = (owner: string, ops: readonly OperationIR[]): LongUse[] =>
    ops.flatMap((o) => [
      ...typed(at(`${owner}.${o.name}`), o.params),
      ...answer(at(`${owner}.${o.name}`), o.returnType),
    ]);
  const uses: LongUse[] = [
    ...ctx.aggregates.flatMap((a) => [
      ...typed(at(a.name), [...a.fields, ...a.derived]),
      ...a.parts.flatMap((p) => [
        ...typed(at(p.name), [...p.fields, ...p.derived]),
        ...operations(p.name, p.operations),
      ]),
      ...operations(a.name, [...a.creates, ...a.operations, ...a.destroys]),
    ]),
    ...ctx.valueObjects.flatMap((v) => typed(at(v.name), [...v.fields, ...v.derived])),
    ...ctx.events.flatMap((e) => typed(at(e.name), e.fields)),
    ...ctx.payloads.flatMap((p) => [
      ...(p.kind === "event" ? [] : typed(at(p.name), p.fields)),
      ...(p.variants ?? []).flatMap((v) => answer(at(p.name), v)),
    ]),
    ...ctx.repositories.flatMap((r) => r.finds.flatMap((f) => typed(at(f.name), f.params))),
    ...ctx.retrievals.flatMap((r) => typed(at(r.name), r.params)),
    ...ctx.workflows.flatMap((w) => [
      ...typed(at(w.name), [...w.params, ...w.stateFields]),
      ...w.creates.flatMap((c) => typed(at(w.name), c.params)),
    ]),
    ...[...ctx.commandHandlers, ...ctx.queryHandlers].flatMap((h) => [
      ...typed(at(h.name), h.params),
      ...answer(at(h.name), h.returnType),
    ]),
    ...ctx.projections.flatMap((p) => typed(at(p.name), p.stateFields)),
  ];
  forEachContextExpr(ctx, ({ expr, source }) => {
    if (isWideLiteral(expr)) uses.push({ where: source, origin: expr.origin });
  });
  return firstPerMember(uses);
}

/** The `long`s a ui holds itself: its parameters, its state, its functions and
 *  its literals past 2^53. */
export function longUsesOfUi(ui: UiIR): LongUse[] {
  const at = (name: string) => `${ui.name}.${name}`;
  const uses: LongUse[] = [
    ...[...ui.pages, ...ui.components].flatMap((h) =>
      typed(at(h.name), [...h.params, ...h.state, ...h.derived]),
    ),
    ...ui.stores.flatMap((s) => typed(at(s.name), s.state)),
    ...ui.functions.flatMap((f) => [
      ...typed(at(f.name), f.params),
      ...answer(at(f.name), f.returnType),
    ]),
  ];
  forEachUiExpr(ui, ({ expr, source }) => {
    if (isWideLiteral(expr)) uses.push({ where: source, origin: expr.origin });
  });
  return firstPerMember(uses);
}

/** The `long` claims of the signed-in user, which the session probe answers. */
export function longClaimsOf(user: UserIR | undefined): LongUse[] {
  return typed("user", user?.fields ?? []);
}

/** Whether an integer literal is past what a double holds exactly. */
function isWideLiteral(e: { kind: string; lit?: string; value?: unknown }): boolean {
  if (e.kind !== "literal" || typeof e.value !== "string" || !/^-?[0-9]+$/.test(e.value))
    return false;
  if (e.lit !== "long" && e.lit !== "decimal") return false;
  const v = BigInt(e.value);
  return (v < 0n ? -v : v) > BigInt(SAFE_INTEGER_MAX);
}

/** The first use per member: a field's `long` reaches the records and requests
 *  that carry the field under the same name, and one refusal says it. */
function firstPerMember(uses: readonly LongUse[]): LongUse[] {
  const seen = new Set<string>();
  return uses.filter((u) => {
    const member = u.where.slice(u.where.lastIndexOf(".") + 1);
    if (seen.has(member)) return false;
    seen.add(member);
    return true;
  });
}
