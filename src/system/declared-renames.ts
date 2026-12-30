import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  RenameIntentIR,
  TableRenameIntentIR,
} from "../ir/types/loom-ir.js";
import type { ColumnShape, SchemaSnapshot, TableShape } from "../ir/types/migrations-ir.js";
import { columnOf, valueColumn } from "../ir/util/column-name.js";
import { snake } from "../util/naming.js";
import { type RenameStep, replayRenames } from "./rename-replay.js";
import type { RecordedColumnRename } from "./snapshot.js";

// ---------------------------------------------------------------------------
// Which declared field renames (`Agg.old -> new`) a generation still owes.
//
// A rename whose old name left the model needs no history: the baseline holds
// the old column until the rename runs, and not after.  While the model still
// has a field of the old name — `cust` renamed to `buyer`, and a new `cust`
// declared beside it — the old column is there before AND after, so the
// columns cannot say whether the step has run.  Those steps are read in
// declaration order: one a later step undoes (`x -> y`, then `y -> x`) moves
// nothing, and one an earlier generation settled does not run again.  Settled
// steps are recorded in the snapshot's `appliedDataMigrations` ledger; the
// `renameColumn` steps of the chain answer for entries recorded without a key.
// ---------------------------------------------------------------------------

/** A declared rename as this generation has to make it. */
export interface PendingRename extends RenameIntentIR {
  /** The old name is still stored after this generation, as a new column. */
  readonly kept?: true;
  /** The subtypes sharing the table whose own field is stored in the old
   *  column: moving the column would take their values along. */
  readonly sharedWith?: readonly string[];
}

/** A declared rename no single migration can make. */
export interface UnmadeRename {
  readonly aggregate: string;
  /** Another value is still under the new name (`taken`), or the values end up under each
   *  other's names (`circle`). */
  readonly why:
    | { readonly taken: { readonly from: string; readonly to: string } }
    | { readonly circle: readonly string[] };
}

export interface RenameEnv {
  contexts: readonly EnrichedBoundedContextIR[];
  baseline: SchemaSnapshot | null;
  /** The schema after this generation. */
  next: SchemaSnapshot;
  tableOf(
    agg: EnrichedAggregateIR,
    ctx: EnrichedBoundedContextIR,
  ): { schema: string | undefined; name: string };
  /** The place the baseline and the chain know a table under. */
  before(t: { schema: string | undefined; name: string }): {
    schema: string | undefined;
    name: string;
  };
  tableRenameIntents: readonly TableRenameIntentIR[];
  /** The recorded table of the entity part `name`. */
  partTable(name: string): string;
  recorded: readonly RecordedColumnRename[];
}

/** The ledger key of a settled declared rename. */
export const renameKey = (r: RenameIntentIR, aggregate: string): string =>
  `${r.migration}#rename:${aggregate}.${r.from}->${r.to}`;

/** The column a declared rename of `agg` moves under `name`, its old, new or a
 *  passing name.  The value has one type on the way, that of the field it ends
 *  in: a field declared again under the old name says nothing of it.  Only the
 *  old name is a field where a later step has undone this one, and of a field
 *  that is gone only its name is left. */
export function renamedColumn(
  agg: Pick<AggregateIR, "fields">,
  r: Pick<RenameIntentIR, "from" | "to">,
  name: string,
): string {
  const field =
    agg.fields.find((f) => f.name === r.to) ?? agg.fields.find((f) => f.name === r.from);
  return field ? columnOf({ name, type: field.type }) : valueColumn(name);
}

/** The declared renames still to be made, and the ledger keys of the ones that
 *  are settled once this generation is recorded. */
export function pendingRenames(
  intents: readonly RenameIntentIR[],
  env: RenameEnv,
): { pending: PendingRename[]; settled: string[]; unmade: UnmadeRename[] } {
  const ledger = new Set(env.baseline?.appliedDataMigrations ?? []);
  const pending: PendingRename[] = [];
  const settledKeys: string[] = [];
  const unmade: UnmadeRename[] = [];
  const byAggregate = new Map<string, Owed[]>();
  for (const [i, r] of intents.entries()) {
    const ctx = env.contexts.find((c) => c.name === r.context);
    const agg = ctx?.aggregates.find((a) => a.name === r.aggregate);
    if (!ctx || !agg) {
      pending.push(r);
      continue;
    }
    const place = env.tableOf(agg, ctx);
    const was = env.before(place);
    const find = (s: SchemaSnapshot | null, at: typeof place): TableShape | undefined =>
      s?.tables.find((t) => t.name === at.name && t.schema === at.schema);
    const column = (name: string): string => renamedColumn(agg, r, name);
    // A step of an entity part, whose rows are a table of their own.
    if (agg.parts.some((p) => p.name === r.to)) {
      const holds = (name: string): boolean =>
        find(env.baseline, { schema: place.schema, name: env.partTable(name) }) !== undefined;
      const made = formerNames(r, env.tableRenameIntents).some((n) => ledger.has(renameKey(r, n)));
      settledKeys.push(renameKey(r, r.aggregate));
      if (made || !holds(r.from)) continue;
      if (holds(r.to)) unmade.push({ aggregate: r.aggregate, why: { taken: r } });
      else pending.push(r);
      continue;
    }

    // Every name the value goes through, this step's and the later ones'.
    const hops = [r.to];
    for (const later of intents.slice(i + 1)) {
      if (later.context !== r.context || later.aggregate !== r.aggregate) continue;
      if (later.from === hops.at(-1)) hops.push(later.to);
    }
    // The step of a `contains` clause, whose name stands on the rows of its part.
    const ofClause = agg.contains.some((c) => hops.includes(c.name));
    const live = (name: string): boolean =>
      (ofClause && agg.contains.some((c) => c.name === name)) ||
      agg.fields.some((f) => f.name === name) ||
      holdsColumn(find(env.next, place), column(name));
    const stored = (name: string): boolean =>
      holdsColumn(find(env.baseline, was), column(name)) ||
      (ofClause && storesClause(env.baseline, was, name)) ||
      (env.baseline?.storedJson ?? []).some(
        (j) =>
          j.table === was.name &&
          j.schema === was.schema &&
          j.column === "data" &&
          j.type.kind === "record" &&
          j.type.fields.some((f) => f.name === name),
      );

    const settled =
      formerNames(r, env.tableRenameIntents).some((name) => ledger.has(renameKey(r, name))) ||
      env.recorded.some(
        (d) =>
          d.table === was.name &&
          d.schema === was.schema &&
          recordedBy(d, r, intents, hops, column),
      );
    if (settled || env.baseline === null || hops.some(live) || (stored(r.to) && !stored(r.from))) {
      settledKeys.push(renameKey(r, r.aggregate));
    }

    if (settled) {
      if (!live(r.from)) pending.push(r);
      continue;
    }
    const key = `${r.context}.${r.aggregate}`;
    if (!byAggregate.has(key)) byAggregate.set(key, []);
    byAggregate.get(key)!.push({
      block: r.migration,
      from: r.from,
      to: r.to,
      intent: r,
      hops,
      live,
      stored,
      storedAnywhere: (name) =>
        stored(name) ||
        storesClause(env.baseline, was, name) ||
        formerNames(r, env.tableRenameIntents).some(
          (owner) =>
            find(env.baseline, {
              schema: was.schema,
              name: `${snake(owner)}_${snake(name)}`,
            }) !== undefined,
        ),
      column: (name) => {
        const [before, after] = [find(env.baseline, was), find(env.next, place)].map((t) =>
          t?.columns.find((c) => c.name === column(name)),
        );
        return before && after ? before : undefined;
      },
      sharedWith: () => sharers(r, agg, ctx, intents, env),
    });
  }

  for (const owed of byAggregate.values()) {
    const { paths, taken, circles } = replayRenames(owed, owed[0]!.storedAnywhere);
    const aggregate = owed[0]!.intent.aggregate;
    if (taken) unmade.push({ aggregate, why: { taken } });
    for (const circle of circles)
      if (!tradesColumns(circle, owed)) unmade.push({ aggregate, why: { circle } });
    if (env.baseline === null) {
      pending.push(...owed.filter((o) => !o.live(o.from)).map((o) => o.intent));
      continue;
    }
    for (const o of owed) {
      const { intent: r, live, stored } = o;
      if (!live(r.from)) {
        pending.push(r);
        continue;
      }
      const hops = paths.get(o) ?? o.hops;
      if (hops.at(-1) === r.from || circles.some((c) => c.includes(r.from))) continue;
      const free = (name: string): boolean =>
        !stored(name) ||
        intents.some(
          (o) => o.context === r.context && o.aggregate === r.aggregate && o.from === name,
        );
      const to = hops.filter((h) => live(h) && free(h)).at(-1);
      if (to === undefined) continue;
      const sharedWith = o.sharedWith();
      pending.push({ ...r, to, kept: true, ...(sharedWith.length > 0 ? { sharedWith } : {}) });
    }
  }
  return { pending, settled: settledKeys, unmade };
}

/** A step of a field or a clause not made yet, with what its aggregate stores. */
interface Owed extends RenameStep {
  readonly intent: RenameIntentIR;
  readonly hops: readonly string[];
  readonly live: (name: string) => boolean;
  readonly stored: (name: string) => boolean;
  /** Also in a table of its own: a clause's parts, a list of references. */
  readonly storedAnywhere: (name: string) => boolean;
  /** The one column of a field that is there before and after. */
  readonly column: (name: string) => ColumnShape | undefined;
  readonly sharedWith: () => readonly string[];
}

/** Whether a circle is two plain columns of one shape that one block trades: their values
 *  change places in one statement (`swappedFieldFixups`). */
function tradesColumns(circle: readonly string[], owed: readonly Owed[]): boolean {
  const [a, b] = circle;
  const at = (from?: string, to?: string) => owed.find((o) => o.from === from && o.to === to);
  const [there, back] = [at(a, b), at(b, a)];
  if (circle.length !== 2 || !there || !back || there.block !== back.block) return false;
  const [x, y] = [there.column(a!), there.column(b!)];
  return (
    x !== undefined &&
    y !== undefined &&
    x.nullable === y.nullable &&
    JSON.stringify(x.type) === JSON.stringify(y.type)
  );
}

/** Whether `root`'s own `contains` clause `name` holds parts in the recorded schema. */
function storesClause(
  baseline: SchemaSnapshot | null,
  root: { schema: string | undefined; name: string },
  name: string,
): boolean {
  return (
    baseline?.tables.some(
      (t) =>
        t.schema === root.schema &&
        t.containedBy?.some(
          (o) =>
            o.clauses.includes(name) &&
            t.foreignKeys.some((fk) => fk.column === o.column && fk.refTable === root.name),
        ),
    ) ?? false
  );
}

/** Whether `table` stores the field of `column`: in that column, or — a value
 *  object — in one column per leaf. */
function holdsColumn(table: TableShape | undefined, column: string): boolean {
  return table?.columns.some((c) => c.name === column || c.voGroup === column) ?? false;
}

/** Whether the recorded rename `d` carried out the step `r`: alone, or as part
 *  of a path of steps one generation made in a single rename. */
function recordedBy(
  d: RecordedColumnRename,
  r: RenameIntentIR,
  intents: readonly RenameIntentIR[],
  hops: readonly string[],
  column: (name: string) => string,
): boolean {
  // The names a value reaches `r.from` through, `r.from` first.
  const origins = [r.from];
  for (;;) {
    const earlier = intents.find(
      (o) =>
        o.context === r.context &&
        o.aggregate === r.aggregate &&
        o.to === origins.at(-1) &&
        !origins.includes(o.from),
    );
    if (!earlier) break;
    origins.push(earlier.from);
  }
  return origins.some((from) =>
    hops.some((to) => from !== to && renames(d, column(from), column(to))),
  );
}

/** A column, or one leaf column of a value object. */
function renames(d: RecordedColumnRename, from: string, to: string): boolean {
  if (d.from === from && d.to === to) return true;
  const leaf = d.from.startsWith(`${from}_`) ? d.from.slice(from.length) : undefined;
  return leaf !== undefined && d.to === `${to}${leaf}`;
}

/** The aggregate's name and the ones it had: a key recorded before the
 *  aggregate was renamed spells the old one. */
function formerNames(r: RenameIntentIR, tables: readonly TableRenameIntentIR[]): string[] {
  const names = [r.aggregate];
  for (;;) {
    const step = tables.find((t) => t.to === names.at(-1) && !names.includes(t.from));
    if (!step) return names;
    names.push(step.from);
  }
}

/** The other aggregates whose rows keep the old column.  A base's step speaks
 *  for its subtypes, and a subtype declaring the same step moves with it. */
function sharers(
  r: RenameIntentIR,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  intents: readonly RenameIntentIR[],
  env: RenameEnv,
): string[] {
  const table = env.tableOf(agg, ctx).name;
  const column = renamedColumn(agg, r, r.from);
  const extendsStepOwner = (a: AggregateIR | undefined): boolean =>
    a?.extendsAggregate !== undefined &&
    (a.extendsAggregate === agg.name ||
      extendsStepOwner(ctx.aggregates.find((b) => b.name === a.extendsAggregate)));
  return ctx.aggregates
    .filter(
      (a) =>
        a.name !== agg.name &&
        env.tableOf(a, ctx).name === table &&
        !extendsStepOwner(a) &&
        a.fields.some((f) => column === columnOf(f) || column.startsWith(`${columnOf(f)}_`)) &&
        !intents.some(
          (o) =>
            o.context === r.context && o.aggregate === a.name && o.from === r.from && o.to === r.to,
        ),
    )
    .map((a) => a.name);
}
