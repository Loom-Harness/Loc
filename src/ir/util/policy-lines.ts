// The `policy { read X requires … }` and `policy { write X requires … }` gates
// that hold for an aggregate: the lines that name it, and the lines that name an
// abstract base above it, at any depth.  A `Van` is a `Vehicle`, so a line on the
// base holds for every subtype, and a subtype's own line is added to it ("and"),
// never put in its place (D-INHERITED-CAPABILITIES).
//
// The context keeps the lines as written (`policyReadGates`,
// `policyWriteGates`); who asks what one aggregate answers to asks here.
// `test/system/policy-line-census.test.ts` refuses a reader that looks a line up
// by its aggregate's name itself.

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  PolicyReadGateIR,
  PolicyWriteGateIR,
  TypeIR,
} from "../types/loom-ir.js";
import { ancestorsOf, concretesBelow } from "./inheritance.js";

type GateLine = PolicyReadGateIR | PolicyWriteGateIR;
type GatedAggregate = Pick<AggregateIR, "name" | "extendsAggregate" | "isAbstract">;
type ReadLines = {
  readonly aggregates: readonly GatedAggregate[];
  readonly policyReadGates?: BoundedContextIR["policyReadGates"];
};
type WriteLines = {
  readonly aggregates: readonly GatedAggregate[];
  readonly policyWriteGates?: BoundedContextIR["policyWriteGates"];
};

const BOOL: TypeIR = { kind: "primitive", name: "bool" };

const key = (e: ExprIR): string =>
  JSON.stringify(e, (k, v) => (k === "origin" ? undefined : v)) ?? "";

/** The text behind `read X requires …` / `write X requires …`. */
const predicateText = (line: GateLine): string =>
  line.source.replace(/^[\s\S]*?\brequires\s+/, "").trim();

/** One line for `aggregate` that asks every one of `lines`, the base's first. */
function allOf<L extends GateLine>(
  aggregate: string,
  verb: "read" | "write",
  lines: readonly L[],
): L | undefined {
  const distinct = lines.filter(
    (l, i) => !lines.slice(0, i).some((b) => key(b.gate) === key(l.gate)),
  );
  const last = distinct.at(-1);
  if (!last) return undefined;
  if (distinct.length === 1) return last.aggregate === aggregate ? last : { ...last, aggregate };
  return {
    ...last,
    aggregate,
    gate: distinct
      .map((l) => structuredClone(l.gate))
      .reduce((left, right) => ({
        kind: "binary",
        op: "&&",
        left,
        right,
        leftType: BOOL,
        rightType: BOOL,
        resultType: BOOL,
      })),
    source: `${verb} ${aggregate} requires ${distinct.map((l) => `(${predicateText(l)})`).join(" and ")}`,
  };
}

/** Each aggregate or resource a line covers, with one line for all it asks. */
function effective<L extends GateLine>(
  lines: readonly L[] | undefined,
  aggregates: readonly GatedAggregate[],
  verb: "read" | "write",
): L[] {
  if (!lines || lines.length === 0) return [];
  // First line wins; a second for the same aggregate is
  // `loom.policy-duplicate-target` in phase ⑦.
  const written = new Map<string, L>();
  for (const l of lines) if (!written.has(l.aggregate)) written.set(l.aggregate, l);
  const out = new Map(written);
  for (const agg of aggregates) {
    const all = [...ancestorsOf(agg, aggregates).reverse(), agg].flatMap(
      (a) => written.get(a.name) ?? [],
    );
    const line = allOf(agg.name, verb, all);
    if (line) out.set(agg.name, line);
  }
  return [...out.values()];
}

/** The read gate of every aggregate (and resource) of `ctx` that has one, a
 *  base's included. */
export const readGateLines = (ctx: ReadLines): PolicyReadGateIR[] =>
  effective(ctx.policyReadGates, ctx.aggregates, "read");

/** The read gate a caller passes to read a row of `aggregate`. */
export const readGateLine = (
  ctx: ReadLines,
  aggregate: string | undefined,
): PolicyReadGateIR | undefined => readGateLines(ctx).find((g) => g.aggregate === aggregate);

/** The write gate of every aggregate of `ctx` that has one, a base's included. */
export const writeGateLines = (ctx: WriteLines): PolicyWriteGateIR[] =>
  effective(ctx.policyWriteGates, ctx.aggregates, "write");

/** The write gate a caller passes to write a row of `aggregate`. */
export const writeGateLine = (ctx: WriteLines, aggregate: string): PolicyWriteGateIR | undefined =>
  writeGateLines(ctx).find((g) => g.aggregate === aggregate);

/** The read gate of each name of `ctx` as a question about its rows asks it.  A
 *  row of an abstract base is a row of some subtype, so a base asks the gate of
 *  every concrete below it too. */
export function rowReadGateLines(ctx: ReadLines): PolicyReadGateIR[] {
  const lines = readGateLines(ctx);
  const of = (name: string) => lines.filter((g) => g.aggregate === name);
  const bases = ctx.aggregates.filter((a) => a.isAbstract);
  const asked = new Map(lines.map((g) => [g.aggregate, g] as const));
  for (const base of bases) {
    const line = allOf(base.name, "read", [
      ...of(base.name),
      ...concretesBelow(base.name, ctx.aggregates).flatMap((a) => of(a.name)),
    ]);
    if (line) asked.set(base.name, line);
  }
  return [...asked.values()];
}
