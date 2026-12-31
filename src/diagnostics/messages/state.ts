// The `state` family of the diagnostic-message catalog: the fields of a workflow's state.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["state"] as const;

export const messages = {
  // src/ir/validate/checks/constructibility-checks.ts
  "loom.state-field-no-start": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    perLoad: boolean;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' has no first value: '${p.create}' does not assign it on every path. ` +
    (p.perLoad
      ? `Its default reads the caller, and an event has none. Assign the field in the 'create', `
      : `Give it a default ('${p.field}: … = <expr>'), assign it in the 'create' ('${p.field} := …'), `) +
    `or make it optional ('${p.field}: …?').`,
  "loom.state-field-no-start#stream": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    events: unknown;
    perLoad: boolean;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' has no first value after '${p.create}': ` +
    (p.events
      ? `no 'apply' of what it emits (${p.events}) assigns the field on every path. `
      : `it emits no event, and the event that starts it is not folded. `) +
    (p.perLoad
      ? `Its default reads the clock or the caller, so it would differ on every load of the stream. `
      : `Give it a default ('${p.field}: … = <expr>'), `) +
    `${p.perLoad ? "Assign" : "assign"} it in the 'apply' of an event that '${p.create}' always emits ` +
    `('apply(e: ${String(p.events || "Started").split(", ")[0]}) { ${p.field} := … }'), ` +
    `or make it optional ('${p.field}: …?').`,
  "loom.state-field-no-start#read-early": (p: { name: unknown; field: unknown; create: unknown }) =>
    `state field '${p.field}' of workflow '${p.name}' is read before '${p.create}' gives it a value. ` +
    `Give it a default ('${p.field}: … = <expr>'), or assign it first.`,
} as const satisfies Record<string, MessageEntry>;
