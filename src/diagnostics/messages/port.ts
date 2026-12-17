// The `port` family of the diagnostic-message catalog: `port` declarations,
// the calls on them and the adapters that bind them.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["port"] as const;

export const messages = {
  "loom.port-call-placement": (p: { call: unknown; location: unknown }) =>
    `'${p.call}' is called in ${p.location}, but a port is called only from a commandHandler, a queryHandler or a workflow block, where its adapter is in scope. Move the call there and pass its result in.`,
  "loom.port-op-kind": (p: { kind: unknown; op: unknown }) =>
    `port operation '${p.op}' is marked '${p.kind}', but a port operation is either \`read\` (it causes no outside effect) or \`effect\`: write \`read ${p.op}(…)\` or \`effect ${p.op}(…)\`.`,
  "loom.port-type-not-allowed": (p: { port: unknown; op: unknown; where: unknown; row: unknown }) =>
    `port '${p.port}' operation '${p.op}': its ${p.where} carries aggregate '${p.row}', but an aggregate does not cross a port. Pass a record, an id or the fields the adapter needs.`,
  "loom.port-unbound": (p: { deployable: unknown; port: unknown }) =>
    `deployable '${p.deployable}' hosts port '${p.port}' but binds no adapter to it. List one in the deployable's \`adapters:\`.`,
} satisfies Record<string, MessageEntry>;
