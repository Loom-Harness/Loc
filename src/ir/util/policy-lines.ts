// The `policy { read X requires … }` and `policy { write X requires … }` gates and
// the `policy { deny … on X }` lines that hold for an aggregate: the lines that name it, and the lines that name an
// abstract base above it, at any depth.  A `Van` is a `Vehicle`, so a line on the
// base holds for every subtype, and a subtype's own line is added to it ("and"),
// never put in its place (D-INHERITED-CAPABILITIES).
//
// The context keeps the lines as written (`policyReadGates`,
// `policyWriteGates`, `policyDenies`); who asks what one aggregate answers to asks here.
// `test/system/policy-line-census.test.ts` refuses a reader that looks a line up
// by its aggregate's name itself.

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  PolicyDenyIR,
  PolicyReadGateIR,
  PolicyWriteGateIR,
  TypeIR,
} from "../types/loom-ir.js";
import { ancestorsOf } from "./inheritance.js";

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

/** The `deny` lines of `ctx` with one for every aggregate below a denied base. */
export function denyLines(ctx: {
  readonly aggregates: readonly GatedAggregate[];
  readonly policyDenies?: BoundedContextIR["policyDenies"];
}): PolicyDenyIR[] {
  const written = ctx.policyDenies ?? [];
  if (written.length === 0) return [];
  const names = new Set(ctx.aggregates.map((a) => a.name));
  return [
    ...written.filter((d) => !names.has(d.aggregate)),
    ...ctx.aggregates.flatMap((agg) => {
      const held = [agg, ...ancestorsOf(agg, ctx.aggregates)].map((a) => a.name);
      return (["read", "write"] as const).flatMap((access) => {
        const line = written.find((d) => d.access === access && held.includes(d.aggregate));
        return line ? [{ ...line, aggregate: agg.name }] : [];
      });
    }),
  ];
}
