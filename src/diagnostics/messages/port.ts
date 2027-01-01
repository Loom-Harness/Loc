// The `port` family of the diagnostic-message catalog: `port` declarations,
// the calls on them and the adapters that bind them, and where a call that waits
// for an answer may stand.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["port", "adapter", "waiting"] as const;

export const messages = {
  "loom.adapter-port-not-hosted": (p: { deployable: unknown; adapter: unknown; port: unknown }) =>
    `deployable '${p.deployable}' binds adapter '${p.adapter}', but it does not host the context of its port '${p.port}'. Drop it from \`adapters:\`, or host that context.`,
  "loom.adapter-setting-type": (p: { adapter: unknown; setting: unknown }) =>
    `adapter '${p.adapter}': setting '${p.setting}' is read from an environment variable, so it is a \`string\`, \`int\` or \`bool\` (optional with \`?\`).`,
  "loom.adapter-use-not-rest": (p: { adapter: unknown; storage: unknown; type: unknown }) =>
    `adapter '${p.adapter}' uses storage '${p.storage}' (type ${p.type}), but an adapter receives a storage's base URL, so \`use:\` names a \`restApi\` storage.`,
  "loom.port-ambiguous": (p: { deployable: unknown; port: unknown; adapters: unknown }) =>
    `deployable '${p.deployable}' binds ${p.adapters} to port '${p.port}'; a deployable binds one adapter per port.`,
  "loom.port-call-placement": (p: { call: unknown; location: unknown }) =>
    `'${p.call}' is called in ${p.location}, but a port is called only as a statement or a \`let\` of a commandHandler, a queryHandler or a workflow block, where its adapter is in scope. Bind its result with \`let\` there and use the binding.`,
  "loom.port-op-kind": (p: { kind: unknown; op: unknown }) =>
    `port operation '${p.op}' is marked '${p.kind}', but a port operation is either \`read\` (it causes no outside effect) or \`effect\`: write \`read ${p.op}(…)\` or \`effect ${p.op}(…)\`.`,
  "loom.port-type-not-allowed": (p: { port: unknown; op: unknown; where: unknown; row: unknown }) =>
    `port '${p.port}' operation '${p.op}': its ${p.where} carries aggregate '${p.row}', but an aggregate does not cross a port. Pass a record, an id or the fields the adapter needs.`,
  "loom.port-unbound": (p: { deployable: unknown; port: unknown }) =>
    `deployable '${p.deployable}' hosts port '${p.port}' but binds no adapter to it. List one in the deployable's \`adapters:\`.`,
  "loom.waiting-call-in-lambda": (p: {
    place: string;
    call: string;
    via: "resource" | "api" | "port" | "service" | "repository";
    /** Unset for the copy of a computed value, `f(…) with { … }`. */
    param: string | undefined;
    /** The element of a list the call is given something of. */
    element: { name: string; row: boolean } | undefined;
  }) =>
    `'${p.place}' calls '${p.call}' in ${p.param ? `the lambda \`${p.param} => …\`` : "the copy `… with { … }` of a computed value"}, ` +
    `but the call waits for an answer and a value computed there does not wait. ` +
    (p.element === undefined
      ? "Bind the call with a `let` ahead of it, and use the binding there."
      : p.via === "repository"
        ? "Read the rows for the whole list once, with a `let` ahead of it, and pick from them."
        : p.via === "service"
          ? "Give the service an operation that takes the whole list, and bind its answer with a `let` ahead of it."
          : p.element.row
            ? `Call it for one row at a time in a loop over a read (\`for ${p.element.name} in … { … }\`)` +
              (p.via === "port"
                ? ", or give the port an operation that takes the whole list and bind its answer with a `let`."
                : ".")
            : p.via === "port"
              ? "Give the port an operation that takes the whole list, and bind its answer with a `let` ahead of it."
              : "A handler repeats a call only over the rows of a read: take one value instead of the list, and bind the call with a `let`."),
} satisfies Record<string, MessageEntry>;
