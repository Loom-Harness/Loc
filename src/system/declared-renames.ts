import { partTableName } from "../ir/enrich/storage-names.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  RenameIntentIR,
  TableRenameIntentIR,
} from "../ir/types/loom-ir.js";
import type { SchemaSnapshot, TableShape } from "../ir/types/migrations-ir.js";
import { columnOf, valueColumn } from "../ir/util/column-name.js";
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
): { pending: PendingRename[]; settled: string[] } {
  const ledger = new Set(env.baseline?.appliedDataMigrations ?? []);
  const pending: PendingRename[] = [];
  const settledKeys: string[] = [];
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
      (ofClause &&
        agg.parts.some((p) =>
          find(env.baseline, {
            schema: place.schema,
            name: partTableName(p),
          })?.containedBy?.some((o) => o.clauses.includes(name)),
        )) ||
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

    if (!live(r.from)) {
      pending.push(r);
      continue;
    }
    if (settled || hops.at(-1) === r.from) continue;
    const free = (name: string): boolean =>
      !stored(name) ||
      intents.some(
        (o) => o.context === r.context && o.aggregate === r.aggregate && o.from === name,
      );
    const to = hops.filter((h) => live(h) && free(h)).at(-1);
    if (to === undefined) continue;
    const sharedWith = sharers(r, agg, ctx, intents, env);
    pending.push({ ...r, to, kept: true, ...(sharedWith.length > 0 ? { sharedWith } : {}) });
  }
  return { pending, settled: settledKeys };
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
