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

import { DEAD_LETTER, DEAD_LETTER_RESPONSE, DEAD_LETTERS } from "./builtin-type-names.js";
import { RUNTIME_TABLES } from "./runtime-tables.js";

/** A field's scalar type, as the `.ddd` type keyword. */
export type BuiltinFieldType = "string" | "int" | "datetime" | "json";

/** One field of a built-in aggregate: its wire name and type, and the runtime
 *  table column it reads. */
export interface BuiltinField {
  readonly name: string;
  readonly type: BuiltinFieldType;
  /** True when the column can be null on a row the aggregate shows. */
  readonly optional: boolean;
  readonly column: string;
  readonly doc: string;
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

export interface BuiltinAggregate {
  readonly name: string;
  /** The ambient repository a handler reads it through. */
  readonly repository: string;
  /** Its read record, `<Name>Response`. */
  readonly response: string;
  /** Which contexts see it, for the stdlib reference. */
  readonly seenBy: string;
  /** The runtime table its rows live in (a `RUNTIME_TABLES` value). */
  readonly table: string;
  /** The field whose column is set exactly on this aggregate's rows of
   *  `table` (a dead letter is a parked row: `dead_at` is set). */
  readonly presentWhen: string;
  /** The field naming the event a row delivers: a row belongs to the context
   *  that declares that event, so each context sees only its own. */
  readonly eventField: string;
  /** Under a `tenancy by` system: the column holding a row's tenant, so a
   *  read takes the tenant floor like any `tenantOwned` aggregate. */
  readonly tenantColumn: string;
  readonly fields: readonly BuiltinField[];
  readonly operations: readonly BuiltinOperation[];
}

/** A delivery the relay gave up on: one `_outbox` row parked after the retry
 *  policy was spent (or written before the row had a destination). */
export const DEAD_LETTER_AGGREGATE: BuiltinAggregate = {
  name: DEAD_LETTER,
  repository: DEAD_LETTERS,
  response: DEAD_LETTER_RESPONSE,
  seenBy: "a context that declares a durable channel (`retention: log` or `work`)",
  table: RUNTIME_TABLES.outbox,
  presentWhen: "deadAt",
  eventField: "type",
  tenantColumn: "tenant",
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
      doc: "the event's wire JSON; each event field declared `mask unless` is null for a caller its predicate does not admit",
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

/** Every built-in aggregate, in a stable order. */
export const BUILTIN_AGGREGATES: readonly BuiltinAggregate[] = [DEAD_LETTER_AGGREGATE];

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
