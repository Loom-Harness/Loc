// The `state` family of the diagnostic-message catalog: the fields of a workflow's state.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { assignInApply, DIFFERS_PER_LOAD, firstValueAdvice, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["state"] as const;

export const messages = {
  // src/ir/validate/checks/constructibility-checks.ts
  "loom.state-field-no-start": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    perLoad: boolean;
    token: boolean;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' has no first value: '${p.create}' does not assign it on every path. ` +
    (p.perLoad ? `Its default reads the caller, and an event has none. ` : "") +
    firstValueAdvice({ field: p.field, perLoad: p.perLoad, token: p.token }, [
      `assign it in the 'create' ('${p.field} := …')`,
    ]),
  "loom.state-field-no-start#stream": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    events: unknown;
    perLoad: boolean;
    token: boolean;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' has no first value after '${p.create}': ` +
    (p.events
      ? `no 'apply' of what it emits (${p.events}) assigns the field on every path. `
      : `it emits no event, and the event that starts it is not folded. `) +
    (p.perLoad ? DIFFERS_PER_LOAD : "") +
    firstValueAdvice({ field: p.field, perLoad: p.perLoad, token: p.token }, [assignInApply(p)]),
  "loom.state-field-no-start#read-early": (p: { name: unknown; field: unknown; create: unknown }) =>
    `state field '${p.field}' of workflow '${p.name}' is read before '${p.create}' gives it a value. ` +
    `Give it a default ('${p.field}: … = <expr>'), or assign it first.`,
} as const satisfies Record<string, MessageEntry>;
