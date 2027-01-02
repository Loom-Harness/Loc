// The `state` family of the diagnostic-message catalog: the fields of a workflow's state and of a page's.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { assignInApply, DIFFERS_PER_LOAD, firstValueAdvice, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["state"] as const;

export const messages = {
  // src/language/validators/state-persist.ts
  "loom.state-persist-invalid#value": (p: { value: unknown }) =>
    `unknown place '${p.value}': \`state persist:\` accepts \`url\`, which keeps the fields in ` +
    `the page's address. State that outlives the page belongs in a \`store\`.`,
  "loom.state-persist-invalid#host": (p: { host: unknown }) =>
    `\`persist: url\` belongs on the \`state\` of a page: a ${p.host} has no address. ` +
    `Keep the fields on the page and pass them in, or declare \`store … persist: url\`.`,

  // src/ir/validate/checks/url-state-checks.ts
  "loom.state-url-field-invalid": (p: { name: unknown }) =>
    `field '${p.name}' cannot be kept in the page's address: an address holds text, numbers, ` +
    `yes/no, dates, enum values and ids, one of them or a list. ` +
    `Move the field to a \`state { … }\` without \`persist: url\`.`,
  "loom.state-url-init-not-constant": (p: { name: unknown; kind: unknown }) =>
    `field '${p.name}': its start value is not a constant (a \`${p.kind}\` expression). ` +
    `The address leaves a start value out, so a shared link would show someone else another page. ` +
    `Start the field at a constant, or make it optional.`,
  "loom.state-url-name-taken": (p: { name: unknown; by: unknown }) =>
    `field '${p.name}' cannot be kept in the page's address: '?${p.name}=' already stands for ` +
    `${p.by}. Rename the field.`,
  "loom.state-url-password": (p: { name: unknown }) =>
    `field '${p.name}' holds what a \`PasswordField\` takes, and an address is kept in the ` +
    `browser's history and in logs. Move it to a \`state { … }\` without \`persist: url\`.`,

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
