// Where an aggregate keeps its `File` values: the paths of its wire shape that
// end in one, and the stored columns that hold them.
//
// Two readers must agree on the columns: the lookup that finds the rows holding
// a key (`files-store-builder.ts`) and the index that keeps it off a table scan
// (`migrations-builder.ts`).  An index on a column the lookup does not ask, or
// asked in another form, is a cost with no use, and Postgres reports neither.

import {
  aggregateTableName,
  partTableName,
  projectionTableName,
  workflowStateTable,
} from "../enrich/storage-names.js";
import type {
  DeployableIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedSystemIR,
  FieldIR,
  SystemIR,
  TypeIR,
} from "../types/loom-ir.js";
import { columnOf, ownerKeyColumn, valueColumn } from "../util/column-name.js";
import { type FileHolderContext, holdsFiles, typeIsFile } from "../util/file-field.js";
import { tableOwnerName } from "../util/inheritance.js";
import { foreignValueObjects } from "../util/reachable-types.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../util/resolve-datasource.js";
import { isValueCollectionType, valueCollectionsFor } from "../util/value-collections.js";
import { workflowEmits } from "../util/walk.js";
import { commandStarts } from "../util/workflow-command-route.js";
import { eventLogTable, foldedEventNames, workflowStreamType } from "./event-log.js";
import { foldTables } from "./fold-parts.js";
import { partKeys } from "./part-keys.js";
import { raisedBy } from "./row-ruled-events.js";
import { voLeaves } from "./value-object-columns.js";

/** One member on the way to a `File`; `many` when it holds a list. */
export interface FileStep {
  readonly name: string;
  readonly many: boolean;
}
export type FilePath = readonly FileStep[];

type ValueObjectsOf = Pick<EnrichedBoundedContextIR, "valueObjects" | "foreignTypes">;

/** The ways to a `File` inside a value of type `t`: whether the value itself is
 *  a list, and the members below it (none when the value is the file). */
function filesInType(
  t: TypeIR,
  ctx: ValueObjectsOf,
  open: readonly string[] = [],
): { many: boolean; below: FilePath }[] {
  if (t.kind === "optional") return filesInType(t.inner, ctx, open);
  if (t.kind === "array") {
    return filesInType(t.element, ctx, open).map((f) => ({ ...f, many: true }));
  }
  if (typeIsFile(t)) return [{ many: false, below: [] }];
  if (t.kind !== "valueobject" || open.includes(t.name)) return [];
  const vo = [...ctx.valueObjects, ...foreignValueObjects(ctx)].find((v) => v.name === t.name);
  return filesInFields(vo?.fields ?? [], ctx, [...open, t.name]).map((below) => ({
    many: false,
    below,
  }));
}

function filesInFields(
  fields: readonly Pick<FieldIR, "name" | "type">[],
  ctx: ValueObjectsOf,
  open: readonly string[] = [],
): FilePath[] {
  return fields.flatMap((f) =>
    filesInType(f.type, ctx, open).map(({ many, below }) => [{ name: f.name, many }, ...below]),
  );
}

/** Every `File` in the parts `owner` contains, at any depth. */
function filesInParts(
  agg: EnrichedAggregateIR,
  owner: Pick<EnrichedAggregateIR, "contains">,
  ctx: EnrichedBoundedContextIR,
  open: readonly string[] = [],
): FilePath[] {
  return owner.contains.flatMap((c) => {
    const part = agg.parts.find((p) => p.name === c.partName);
    if (!part || open.includes(part.name)) return [];
    const step = { name: c.name, many: c.collection };
    return [
      ...filesInFields(part.fields, ctx),
      ...filesInParts(agg, part, ctx, [...open, part.name]),
    ].map((below) => [step, ...below]);
  });
}

/** Every `File` an aggregate holds: in its fields, their value objects and its
 *  contained parts. */
export function filePaths(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): FilePath[] {
  return [...filesInFields(agg.fields, ctx), ...filesInParts(agg, agg, ctx)];
}

/** Every `File` in an event the save of `agg` can send on, by event name.  An
 *  `extern` operation is written by hand and may raise any event of its context. */
export function raisedFilePaths(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): Record<string, FilePath[]> {
  const raised = raisedBy(agg);
  const any = agg.operations.some((o) => o.extern);
  return Object.fromEntries(
    ctx.events
      .filter((e) => any || raised.has(e.name))
      .map((e) => [e.name, filesInFields(e.fields, ctx)] as const)
      .filter(([, paths]) => paths.length > 0),
  );
}

/** Every `File` in an event a body of `ctx` raises itself on a caller's behalf, by
 *  event name: a command handler, or a workflow's start.  No save sends such an
 *  event, so none checks its files.  A hand-written command handler may raise any
 *  event of its context.  A reaction is not among them: its values come from rows
 *  and events that were checked on the way in. */
export function bodyRaisedFilePaths(
  ctx: ValueObjectsOf & Pick<EnrichedBoundedContextIR, "commandHandlers" | "workflows" | "events">,
): Record<string, FilePath[]> {
  const handlers = ctx.commandHandlers ?? [];
  const any = handlers.some((h) => h.extern);
  const raised = new Set(
    [
      ...handlers.map((h) => h.statements),
      ...ctx.workflows.flatMap(commandStarts).map((s) => s.wf.statements),
    ].flatMap((body) => workflowEmits(body).map((e) => e.eventName)),
  );
  return Object.fromEntries(
    ctx.events
      .filter((e) => any || raised.has(e.name))
      .map((e) => [e.name, filesInFields(e.fields, ctx)] as const)
      .filter(([, paths]) => paths.length > 0),
  );
}

/** Whether an event of `ctx` carries a `File`. */
export const eventsCarryFiles = (
  ctx: Pick<EnrichedBoundedContextIR, "events" | "valueObjects" | "foreignTypes">,
): boolean => ctx.events.some((e) => filesInFields(e.fields, ctx).length > 0);

/** One `File` in a stored column. */
export interface StoredFile {
  readonly column: string;
  /** The column's value is a list. */
  readonly many: boolean;
  /** The members between the column's value (or one of its elements) and the
   *  file. */
  readonly below: FilePath;
  /** How the value is stored:
   *   - `json`: one JSON value;
   *   - `json-array`: a Postgres array of JSON values (`jsonb[]`), which no GIN
   *     operator class for containment accepts, and whose conversion to one
   *     JSON value is not immutable, so an expression index is refused too;
   *   - `row-member`: a value object at the root of an embedded aggregate.  The
   *     migration and the row type name its columns differently, so it is
   *     looked up in the row as a whole: a column that is not there holds
   *     nothing, where naming it would fail the lookup for every holder. */
  readonly as: "json" | "json-array" | "row-member";
  /** On an event log: the event whose rows hold it. */
  readonly event?: string;
}

/** The `File`s one table holds for one aggregate. */
export interface FileTable {
  readonly name: string;
  readonly schema: string | undefined;
  readonly files: readonly StoredFile[];
  /** How a row leads to its root: it is the root's own row, a stream entry, or
   *  a child row, by one of `keys`: the column `fk` holds the id of a row of
   *  `parent` (an entity part, or the root).  Of several exactly one is set. */
  readonly rows:
    | { readonly of: "root" }
    | { readonly of: "stream" }
    | { readonly of: "parent"; readonly keys: readonly FileRowKey[] };
}

export interface FileRowKey {
  readonly parent: string;
  readonly fk: string;
}

/** Whether an index keeps the lookup in `t` off a table scan.  The lookup asks
 *  for a row where any of the columns holds the key, so one column that cannot
 *  be indexed makes it read the whole table, and an index on the others would
 *  only cost writes. */
const lookupIndexable = (t: FileTable): boolean => t.files.every((f) => f.as === "json");

/** The tables holding the `File`s of `agg`. */
export function fileTables(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR,
): FileTable[] {
  const ds = resolveDataSourceConfig(agg, ctx, sys);
  if (agg.persistedAs === "eventLog") {
    const folded = new Set(foldedEventNames(agg));
    const files = ctx.events
      .filter((e) => folded.has(e.name))
      .flatMap((e) =>
        filesInFields(e.fields, ctx).map(
          (below): StoredFile => ({
            column: "data",
            many: false,
            below,
            as: "json",
            event: e.name,
          }),
        ),
      );
    return some({
      name: eventLogTable(ctx.name),
      schema: resolveContextSchema(ctx, sys),
      files,
      rows: { of: "stream" },
    });
  }
  const root = { name: aggregateTableName(agg, ctx.aggregates), schema: ds?.schema };
  const shape = effectiveSavingShape(agg, ds);
  if (shape === "document") {
    const files = filePaths(agg, ctx).map(
      (below): StoredFile => ({ column: "data", many: false, below, as: "json" }),
    );
    return some({ ...root, files, rows: { of: "root" } });
  }
  if (shape === "embedded") {
    const own = agg.fields.flatMap((f): StoredFile[] => {
      const leaves = voLeaves(f.name, f.type, ctx);
      if (leaves.length === 0 && !isValueCollectionType(f.type)) return columnsOf([f], ctx);
      const members =
        leaves.length > 0
          ? leaves.map((l) => ({ column: l.column, type: l.type }))
          : [{ column: columnOf(f), type: f.type }];
      return members.flatMap(({ column, type }) =>
        filesInType(type, ctx).map((file) => ({ column, ...file, as: "row-member" as const })),
      );
    });
    // Each containment is one JSON column.
    const parts = filesInParts(agg, agg, ctx).map(
      ([step, ...below]): StoredFile => ({
        column: valueColumn(step!.name),
        many: step!.many,
        below,
        as: "json",
      }),
    );
    return some({ ...root, files: [...own, ...parts], rows: { of: "root" } });
  }
  const owner = tableOwnerName(agg, ctx.aggregates);
  // A list of value objects names its columns with no field prefix.
  const element = (fields: readonly FieldIR[], name: string): StoredFile[] => {
    const list = fields.find((f) => f.name === name)!.type;
    const of = list.kind === "optional" ? list.inner : list;
    return of.kind === "array"
      ? voLeaves("", of.element, ctx).flatMap((l) =>
          columnsOf([{ name: l.column, type: l.type }], ctx),
        )
      : [];
  };
  const child = (
    name: string,
    keys: readonly FileRowKey[],
    files: readonly StoredFile[],
  ): FileTable[] => some({ name, schema: ds?.schema, files, rows: { of: "parent", keys } });
  return [
    ...some({ ...root, files: columnsOf(agg.fields, ctx), rows: { of: "root" } }),
    ...agg.parts.flatMap((part) =>
      child(partTableName(part), partRowKeys(agg, part.name, ctx), columnsOf(part.fields, ctx)),
    ),
    ...valueCollectionsFor(agg).flatMap((vc) =>
      child(
        vc.childTable,
        [{ parent: owner, fk: ownerKeyColumn(owner) }],
        element(agg.fields, vc.fieldName),
      ),
    ),
    ...agg.parts.flatMap((part) =>
      valueCollectionsFor(part).flatMap((vc) =>
        child(
          vc.childTable,
          [{ parent: part.name, fk: vc.parentFk }],
          element(part.fields, vc.fieldName),
        ),
      ),
    ),
  ];
}

const some = (t: FileTable): FileTable[] => (t.files.length > 0 ? [t] : []);

/** The columns of a part's table naming the row that contains it. */
export function partRowKeys(
  agg: EnrichedAggregateIR,
  partName: string,
  ctx: EnrichedBoundedContextIR,
): FileRowKey[] {
  return partKeys(agg, partName, tableOwnerName(agg, ctx.aggregates)).owners.map((o) => ({
    parent: o.references,
    fk: o.column,
  }));
}

/** The `File`s of `fields` stored as columns of their own.  A value object is
 *  one column per leaf; a list of value objects is a child table. */
function columnsOf(
  fields: readonly Pick<FieldIR, "name" | "type">[],
  ctx: EnrichedBoundedContextIR,
): StoredFile[] {
  const at = (column: string, type: TypeIR): StoredFile[] =>
    filesInType(type, ctx).map((file) => ({
      column,
      ...file,
      as: file.many ? ("json-array" as const) : ("json" as const),
    }));
  return fields.flatMap((f) => {
    if (isValueCollectionType(f.type)) return [];
    const leaves = voLeaves(f.name, f.type, ctx);
    return leaves.length > 0
      ? leaves.flatMap((l) => at(l.column, l.type))
      : at(columnOf(f), f.type);
  });
}

/** The deployable mounts the file routes: it hosts an aggregate with a `File`
 *  field, its own or a value object's, and binds an objectStore for its bytes. */
export function servesFiles(
  d: Pick<DeployableIR, "dataSourceNames">,
  contexts: readonly FileHolderContext[],
  sys: Pick<SystemIR, "dataSources" | "storages">,
): boolean {
  if (!contexts.some((c) => c.aggregates.some((a) => holdsFiles(a, c)))) return false;
  const wired = new Set(d.dataSourceNames);
  const store = sys.dataSources.find((r) => wired.has(r.name) && r.kind === "objectStore");
  return !!store && sys.storages.some((s) => s.name === store.storageName);
}

/** Whether a value of type `t` can carry a `File`.  A type this does not know is
 *  taken to: the answer decides what a cleanup must look at, so it may only err
 *  towards looking. */
function mayHoldFile(t: TypeIR, ctx: EnrichedBoundedContextIR): boolean {
  switch (t.kind) {
    case "optional":
      return mayHoldFile(t.inner, ctx);
    case "array":
      return mayHoldFile(t.element, ctx);
    case "primitive":
      return t.name === "File";
    case "id":
    case "enum":
      return false;
    case "valueobject":
      return filesInType(t, ctx).length > 0;
    default:
      return true;
  }
}

/** A table outside the aggregates' own whose rows can hold a file: a workflow's
 *  state, a folded projection, or the event stream of an event-sourced workflow.
 *  A file is looked for in a whole row, because these tables are only asked by
 *  the cleanup of unheld uploads, which runs seldom and must not miss a shape.
 *  They have no file index for the same reason. */
export interface DerivedFileTable {
  readonly name: string;
  readonly schema: string | undefined;
  /** On an event log: the workflow whose stream it is. */
  readonly stream?: string;
}

/** The tables of `ctx` other than its aggregates' that can hold a file. */
export function derivedFileTables(
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR,
): DerivedFileTable[] {
  const schema = resolveContextSchema(ctx, sys);
  const holds = (fields: readonly Pick<FieldIR, "type">[]): boolean =>
    fields.some((f) => mayHoldFile(f.type, ctx));
  return [
    ...ctx.workflows.flatMap((w): DerivedFileTable[] => {
      if (w.eventSourced) {
        const folded = new Set(foldedEventNames(w));
        return ctx.events.some((e) => folded.has(e.name) && holds(e.fields))
          ? [{ name: eventLogTable(ctx.name), schema, stream: workflowStreamType(w) }]
          : [];
      }
      return w.correlationField !== undefined && holds(w.stateFields ?? [])
        ? [{ name: workflowStateTable(w), schema }]
        : [];
    }),
    ...foldTables(ctx.projections)
      .filter((p) => holds(p.stateFields ?? []))
      .map((p) => ({ name: projectionTableName(p), schema })),
  ];
}

/** An index the lookup of a file's holders reads. */
export interface FileIndex {
  readonly table: string;
  readonly schema: string | undefined;
  readonly column: string;
  /** On an event log: the events whose rows hold a file, the only rows worth
   *  an entry. */
  readonly events?: readonly string[];
}

/** The indexes behind the holder lookup in the tables of `ctx`, which `host`
 *  migrates.  A frozen host has none, because it asks no such question: its
 *  download is answered from the key alone. */
export function fileIndexes(
  ctx: EnrichedBoundedContextIR,
  deployment: {
    sys: EnrichedSystemIR;
    host: DeployableIR;
    /** The host's target is frozen (`TargetFacts.frozen`). */
    frozen: boolean;
  },
): FileIndex[] {
  const { sys, host, frozen } = deployment;
  const hosted = sys.subdomains
    .flatMap((sd) => sd.contexts)
    .filter((c) => host.contextNames.includes(c.name));
  if (frozen || !servesFiles(host, hosted, sys)) return [];
  const out = new Map<string, FileIndex>();
  for (const agg of ctx.aggregates.filter((a) => !a.isAbstract)) {
    for (const t of fileTables(agg, ctx, sys).filter(lookupIndexable)) {
      for (const f of t.files) {
        const key = JSON.stringify([t.schema, t.name, f.column]);
        const events = f.event === undefined ? [] : [...(out.get(key)?.events ?? []), f.event];
        out.set(key, {
          table: t.name,
          schema: t.schema,
          column: f.column,
          ...(events.length > 0 ? { events: [...new Set(events)].sort() } : {}),
        });
      }
    }
  }
  return [...out.values()];
}
