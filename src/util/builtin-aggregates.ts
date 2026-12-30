// The built-in aggregates — the runtime's own rows, read and acted on through
// the ordinary aggregate surface (`policy`, routes, handlers, pages).
//
// A built-in aggregate has no `.ddd` source: it is a member of a built-in
// library (`src/language/builtin-libraries.ts`), seen by a context that uses
// its feature, and it cannot be unfolded, declared, extended or written from
// Loom code.  Its rows are written by the machinery (the delivery relay parks
// a dead letter), and its operations' effects are supplied by the runtime.
//
// This descriptor is the one statement of each built-in's shape.  The library
// AST, the stdlib reference table (`docs/stdlib.md`) and each live backend's
// reader are all built from it, so the three cannot drift.  A built-in's shape
// is frozen by `version 1`: a later change adds fields, never renames or
// removes one.
//
// Pure data, zero dependencies beyond the name lists.

import {
  ACCESS_RECORD,
  ACCESS_RECORD_REPOSITORY,
  ACCESS_RECORD_RESPONSE,
  AUDIT_ENTRY_AGGREGATE,
  AUDIT_ENTRY_REPOSITORY,
  AUDIT_ENTRY_RESPONSE,
  AUDIT_KIND,
  DEAD_LETTER,
  DEAD_LETTER_REPOSITORY,
  DEAD_LETTER_RESPONSE,
} from "./builtin-type-names.js";
import { TENANT_COLUMN } from "./tenant-names.js";

/** A field's type: a scalar, as the `.ddd` type keyword, or `enum` — a
 *  built-in enum named by the field's `enumName`. */
export type BuiltinFieldType = "string" | "int" | "datetime" | "json" | "enum";

/** One field of a built-in aggregate: its wire name and type, and the runtime
 *  table column it reads. */
export interface BuiltinField {
  readonly name: string;
  readonly type: BuiltinFieldType;
  /** True when the column can be null on a row the aggregate shows. */
  readonly optional: boolean;
  readonly column: string;
  readonly doc: string;
  /** For an `enum` field: the built-in enum typing it. */
  readonly enumName?: string;
  /** For a `json` field: top-level keys the runtime keeps in the column for
   *  itself, dropped on read. */
  readonly hiddenKeys?: readonly string[];
}

/** What an operation does to the aggregate's row in its runtime table: set
 *  columns (each to SQL `NULL` or an integer), or delete the row.  Every live
 *  backend applies exactly this, in the operation's transaction, to the one row
 *  the operation loaded. */
export type BuiltinEffect =
  | { readonly kind: "update"; readonly set: Readonly<Record<string, null | number>> }
  | { readonly kind: "delete" };

/** One operation of a built-in aggregate: a runtime-supplied effect. */
export interface BuiltinOperation {
  readonly name: string;
  /** What the runtime does, for the stdlib reference. */
  readonly doc: string;
  readonly effect: BuiltinEffect;
}

/** Where a built-in's rows live.
 *
 *  - `outbox`: rows of a runtime table the machinery owns, picked out by a scope
 *    — the aggregate derives no table of its own.
 *  - `context`: a table of its own in the context's schema — rows the machinery
 *    appends, read and migrated exactly as an authored aggregate's. */
export type BuiltinStore =
  | {
      readonly kind: "outbox";
      /** The system table, by role: the deployable's own (`systemTablesOf` in
       *  `src/ir/plan/system-tables.ts`). */
      readonly table: "outbox";
      /** The field whose column is set exactly on this aggregate's rows of
       *  `table` (a dead letter is a parked row: `dead_at` is set). */
      readonly presentWhen: string;
      /** The field naming the event a row delivers: a row belongs to the
       *  context that declares that event, so each context sees only its own. */
      readonly eventField: string;
      /** Under a system with a tenancy: the column holding a row's tenant, so a
       *  read takes the tenant floor like any `tenantOwned` aggregate. */
      readonly tenantColumn: string;
    }
  | {
      readonly kind: "context";
      /** Non-unique indexes over the table, as lists of field names. */
      readonly indexes: readonly (readonly string[])[];
    };

/** Every built-in is refused (403) until a `policy` line gates it, whatever the
 *  system's `enforcement:`: reads until a `read <Name> requires …`, operations
 *  until a `write <Name> requires …`. */
export interface BuiltinAggregate {
  readonly name: string;
  /** The repository its reads lower to.  No source spells it: a read is written
   *  `DeadLetter.all()`. */
  readonly repository: string;
  /** Its read record, `<Name>Response`. */
  readonly response: string;
  /** Which contexts see it, for the stdlib reference. */
  readonly seenBy: string;
  /** Where its rows live. */
  readonly store: BuiltinStore;
  /** Whether several contexts of a project can hold it, each with its own rows and
   *  its own read gate.  Its served names and paths then say whose rows they are:
   *  `GET /audit_entries/<context>`, `List<Context>AuditEntries`. */
  readonly perContext: boolean;
  /** Capabilities its declaration carries (prelude names): `appendOnly` makes
   *  its save refuse every update and delete. */
  readonly capabilities: readonly string[];
  /** Set where a stored row is a record nobody may alter, yet the runtime moves some
   *  of its fields: these, and nothing else of the row.  The database holds it. */
  readonly movedFields?: readonly string[];
  readonly fields: readonly BuiltinField[];
  readonly operations: readonly BuiltinOperation[];
}

/** A delivery the relay gave up on: one `_outbox` row parked after the retry
 *  policy was spent (or written before the row had a destination). */
export const DEAD_LETTER_AGGREGATE: BuiltinAggregate = {
  name: DEAD_LETTER,
  repository: DEAD_LETTER_REPOSITORY,
  response: DEAD_LETTER_RESPONSE,
  seenBy: "a context that declares a durable channel (`retention: log` or `work`)",
  store: {
    kind: "outbox",
    table: "outbox",
    presentWhen: "deadAt",
    eventField: "type",
    tenantColumn: TENANT_COLUMN,
  },
  perContext: true,
  capabilities: [],
  fields: [
    {
      name: "type",
      type: "string",
      optional: false,
      column: "type",
      doc: "the event type the row delivers",
    },
    {
      name: "destination",
      type: "string",
      optional: true,
      column: "destination",
      doc: "the listener or broker channel it was owed to; absent on a row written before rows had one",
    },
    {
      name: "payload",
      type: "json",
      optional: false,
      column: "payload",
      doc: "the event's wire JSON; each event field declared `mask unless` is null for a caller its predicate does not admit, and an `internal` or `secret` one is left out (the stored row keeps it, so `retry` delivers it)",
      // The delivery row's origin snapshot (`DELIVERY_ENVELOPE.originKey`):
      // the relay's, not the event's.
      hiddenKeys: ["__origin"],
    },
    {
      name: "attempts",
      type: "int",
      optional: false,
      column: "attempts",
      doc: "delivery attempts spent",
    },
    {
      name: "error",
      type: "string",
      optional: true,
      column: "last_error",
      doc: "the last attempt's error",
    },
    {
      name: "occurredAt",
      type: "datetime",
      optional: false,
      column: "occurred_at",
      doc: "when the event was raised",
    },
    {
      name: "deadAt",
      type: "datetime",
      optional: false,
      column: "dead_at",
      doc: "when the relay parked it",
    },
  ],
  operations: [
    {
      name: "retry",
      doc: "makes the row deliverable again with a fresh attempt budget; the relay then delivers it as its original origin",
      effect: { kind: "update", set: { dead_at: null, next_attempt_at: null, attempts: 0 } },
    },
    {
      name: "discard",
      doc: "drops the row; later rows it held back for its destination and key are delivered",
      effect: { kind: "delete" },
    },
  ],
};

/** The audit store: one row per audit line — a change to a row, a read of one,
 *  a disclosure of one, an entry into another tenant — in the context's own `audit_entries` table.  Rows are
 *  written once (`appendOnly`) and by the machinery only.  `before`, `after`
 *  and `actor` are the wire JSON the line recorded; `fields` is the list of
 *  changed field names. */
export const AUDIT_STORE: BuiltinAggregate = {
  name: AUDIT_ENTRY_AGGREGATE,
  repository: AUDIT_ENTRY_REPOSITORY,
  response: AUDIT_ENTRY_RESPONSE,
  seenBy: "a context that names `AuditEntry`",
  store: {
    kind: "context",
    indexes: [
      ["targetType", "targetId"],
      ["subjectType", "subjectId"],
    ],
  },
  perContext: true,
  capabilities: ["appendOnly"],
  fields: [
    {
      name: "kind",
      type: "enum",
      enumName: AUDIT_KIND,
      optional: false,
      column: "kind",
      doc: "what the line records: a change, a read, a disclosure or an override",
    },
    {
      name: "targetType",
      type: "string",
      optional: false,
      column: "target_type",
      doc: "the aggregate the line is about",
    },
    {
      name: "targetId",
      type: "string",
      optional: false,
      column: "target_id",
      doc: "the row the line is about",
    },
    {
      name: "action",
      type: "string",
      optional: false,
      column: "action",
      doc: "what happened to the row",
    },
    {
      name: "commandId",
      type: "string",
      optional: false,
      column: "command_id",
      doc: "the command the line was written under",
    },
    {
      name: "before",
      type: "json",
      optional: true,
      column: "before",
      doc: "the row before the change; absent on a create and on a read",
    },
    {
      name: "after",
      type: "json",
      optional: true,
      column: "after",
      doc: "the row after the change; absent on a destroy and on a read",
    },
    {
      name: "fields",
      type: "json",
      optional: true,
      column: "fields",
      doc: "the names of the fields the change touched, or the read served, as a JSON list",
    },
    {
      name: "subjectType",
      type: "string",
      optional: true,
      column: "subject_type",
      doc: "the aggregate of the row whose data was disclosed; on a disclosure only",
    },
    {
      name: "subjectId",
      type: "string",
      optional: true,
      column: "subject_id",
      doc: "the row whose data was disclosed; on a disclosure only",
    },
    {
      name: "actor",
      type: "json",
      optional: true,
      column: "actor",
      doc: "the principal as recorded at command time",
    },
    {
      name: "operatingTenant",
      type: "string",
      optional: true,
      column: "operating_tenant",
      doc: "the tenant the actor operated in",
    },
    {
      name: "correlationId",
      type: "string",
      optional: true,
      column: "correlation_id",
      doc: "the request the line was written in, as the logs name it",
    },
    {
      name: "at",
      type: "datetime",
      optional: false,
      column: "at",
      doc: "when the line was written",
    },
  ],
  operations: [],
};

/** The access record: what a switch of the operating tenant into a tenant other
 *  than the caller's home tenant leaves behind, in the operating tenant's own
 *  `access_records` table.  One row per actor, reason and UTC day: the switch
 *  gate inserts the day's first row and moves `lastSeen` and `count` on every
 *  repeat. */
export const ACCESS_RECORD_AGGREGATE: BuiltinAggregate = {
  name: ACCESS_RECORD,
  repository: ACCESS_RECORD_REPOSITORY,
  response: ACCESS_RECORD_RESPONSE,
  seenBy:
    "the tenancy registry's context, where the registry rung (`allow on <Registry> when …`) lets a caller switch into a foreign tenant",
  store: { kind: "context", indexes: [["actor", "reason"]] },
  perContext: false,
  capabilities: [],
  movedFields: ["lastSeen", "count"],
  fields: [
    {
      name: "actor",
      type: "string",
      optional: false,
      column: "actor",
      doc: "the principal id of the caller who switched",
    },
    {
      name: "reason",
      type: "string",
      optional: false,
      column: "reason",
      doc: "the access reason the caller gave (`x-access-reason`)",
    },
    {
      name: "firstSeen",
      type: "datetime",
      optional: false,
      column: "first_seen",
      doc: "the day's first switch for this actor and reason",
    },
    {
      name: "lastSeen",
      type: "datetime",
      optional: false,
      column: "last_seen",
      doc: "the day's latest switch for this actor and reason",
    },
    {
      name: "count",
      type: "int",
      optional: false,
      column: "count",
      doc: "the switches that day for this actor and reason",
    },
  ],
  operations: [],
};

/** Every built-in aggregate, in a stable order. */
export const BUILTIN_AGGREGATES: readonly BuiltinAggregate[] = [
  DEAD_LETTER_AGGREGATE,
  AUDIT_STORE,
  ACCESS_RECORD_AGGREGATE,
];

/** The descriptor of the built-in aggregate whose rows live in a runtime table
 *  (`store.kind === "outbox"`): a view over that table rather than a table of
 *  its own. */
export function runtimeTableStore(
  name: string,
): Extract<BuiltinStore, { kind: "outbox" }> | undefined {
  const store = builtinAggregate(name)?.store;
  return store?.kind === "outbox" ? store : undefined;
}

/** The field of `agg` that holds a stored event's wire (a dead letter's
 *  `payload`): what it answers is the event's fields, not one value. */
export function storedEventField(agg: {
  readonly name: string;
  readonly builtin?: boolean;
}): string | undefined {
  if (!keepsRowsInRuntimeTable(agg)) return undefined;
  return builtinAggregate(agg.name)?.fields.find((f) => f.type === "json")?.name;
}

/** Whether `agg` keeps its rows in a runtime table (a built-in over the
 *  outbox): it derives no table of its own.  The migration builder and the
 *  persisted-table check both ask this, so they list the same tables. */
export function keepsRowsInRuntimeTable(agg: {
  readonly name: string;
  readonly builtin?: boolean;
}): boolean {
  return agg.builtin === true && runtimeTableStore(agg.name) !== undefined;
}

/** The built-in aggregate named `name`, if it is one. */
export function builtinAggregate(name: string): BuiltinAggregate | undefined {
  return BUILTIN_AGGREGATES.find((b) => b.name === name);
}

/** The descriptor of a built-in aggregate the IR marks `builtin`.  Lowering
 *  marks an aggregate built-in only when this list names it, so a marked
 *  aggregate always has one. */
export function builtinDescriptor(name: string): BuiltinAggregate {
  const b = builtinAggregate(name);
  if (!b) throw new Error(`'${name}' is marked built-in but no built-in aggregate is named so`);
  return b;
}

/** Whether several contexts can hold `agg` (`BuiltinAggregate.perContext`): it is
 *  served at each holder's own address by written routes alone, since the address
 *  an aggregate's routes are derived from (`/audit_entries`) names no one
 *  context's rows. */
export function servedPerContext(agg: {
  readonly name: string;
  readonly builtin?: boolean;
}): boolean {
  return agg.builtin === true && builtinDescriptor(agg.name).perContext;
}

/** The indexes a built-in aggregate with a table of its own declares, as the
 *  manual indexes of an authored one: the migration creates them and an ORM
 *  schema declares them. */
export function builtinIndexesOf(agg: {
  readonly name: string;
  readonly builtin?: unknown;
}): { entity: string; columns: readonly string[] }[] {
  const store = agg.builtin ? builtinAggregate(agg.name)?.store : undefined;
  if (store?.kind !== "context") return [];
  return store.indexes.map((columns) => ({ entity: agg.name, columns }));
}
