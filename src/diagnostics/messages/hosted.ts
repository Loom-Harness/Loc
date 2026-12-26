// The `hosted` family of the diagnostic-message catalog: the `loom.hosted-…`
// codes, about what the contexts one deployable hosts may declare together.
// `../messages.ts` merges every family into `DIAGNOSTIC_MESSAGES`, and
// `test/system/diagnostic-catalog.test.ts` fails on a key filed under the wrong
// family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["hosted"] as const;

export const messages = {
  // src/language/validators/hosted-records.ts
  "loom.hosted-context-without-records": (p: {
    deployable: unknown;
    context: unknown;
    records: unknown;
  }) =>
    `deployable '${p.deployable}' hosts context '${p.context}', which declares no response record ${p.records}. ` +
    `Write \`context ${p.context} has handlers\`, which writes the request and response records and the handlers that take them, or declare the records by hand.`,
  "loom.hosted-type-name-collision": (p: {
    kind: unknown;
    name: unknown;
    ctxName: unknown;
    first: unknown;
    deployable: unknown;
  }) =>
    `${p.kind} '${p.name}' in context '${p.ctxName}' has the same name as the ${p.kind} of that name in context ` +
    `'${p.first}', and both contexts are hosted by deployable '${p.deployable}'. A deployable generates one project ` +
    `with a single domain namespace per kind, so the two would write the same file or symbol (one is dropped, or ` +
    `generation crashes). Rename one, or host the contexts on separate deployables.`,
  "loom.hosted-type-name-collision#built-in-dead-letters": (p: {
    name: unknown;
    first: unknown;
    firstChannels: unknown;
    ctxName: unknown;
    channels: unknown;
    deployable: unknown;
  }) =>
    `contexts '${p.first}' (durable channel ${p.firstChannels}) and '${p.ctxName}' (durable channel ${p.channels}) ` +
    `each get the built-in '${p.name}' aggregate, the events their channels could not deliver, and deployable ` +
    `'${p.deployable}' hosts both: its generated project cannot hold two. Keep a durable channel (\`retention: log\` ` +
    `or \`work\`) in only one of them (\`retention: ephemeral\` in the other, which gives up redelivery), or host ` +
    `the contexts on separate deployables.`,
  "loom.hosted-type-name-collision#built-in-aggregate": (p: {
    name: unknown;
    first: unknown;
    ctxName: unknown;
    seenBy: unknown;
    deployable: unknown;
  }) =>
    `contexts '${p.first}' and '${p.ctxName}' each get the built-in '${p.name}' aggregate (given to ${p.seenBy}), and deployable '${p.deployable}' hosts both: its generated project cannot hold two. Host the contexts on separate deployables, or keep in only one of them what brings it in.`,
  "loom.hosted-type-name-collision#parse-library": (p: {
    ctxName: unknown;
    first: unknown;
    deployable: unknown;
  }) =>
    `contexts '${p.first}' and '${p.ctxName}' both parse text (\`toInt()\`, \`toLong()\`, \`toDecimal()\`, ` +
    `\`toDate()\`), and both are hosted by deployable '${p.deployable}'. Each brings its own copy of the built-in ` +
    `parse service, and a deployable's generated project cannot hold two. Parse in only one of them, or host the ` +
    `contexts on separate deployables.`,
  "loom.hosted-type-name-collision#permission-query": (p: {
    ctxName: unknown;
    first: unknown;
    deployable: unknown;
    platform: unknown;
    name: unknown;
  }) =>
    `contexts '${p.first}' and '${p.ctxName}' both answer permission queries (an operation with a \`when\` gate ` +
    `under \`has handlers\`), and deployable '${p.deployable}' (frozen platform '${p.platform}') hosts both: its ` +
    `generated project would declare the built-in record '${p.name}' once per context. Host the contexts on ` +
    `separate deployables.`,
  "loom.hosted-type-name-collision#workflow-param-record": (p: {
    kind: unknown;
    name: unknown;
    workflow: unknown;
    ctxName: unknown;
    deployable: unknown;
  }) =>
    `root-level ${p.kind} '${p.name}' is the \`create\` parameter of workflow '${p.workflow}' in context ` +
    `'${p.ctxName}', and deployable '${p.deployable}' hosts more than one context: the generated workflows file ` +
    `would declare the record's request schema once per context. Declare the record inside '${p.ctxName}' (under ` +
    `its own name in each context that needs one), take its fields as separate \`create\` parameters, or host the ` +
    `contexts on separate deployables.`,
  "loom.hosted-type-name-collision#shared-result": (p: {
    entry: unknown;
    ctxName: unknown;
    firstEntry: unknown;
    first: unknown;
    deployable: unknown;
    platform: unknown;
  }) =>
    `'${p.entry}' in context '${p.ctxName}' answers the same \`T or E\` result as '${p.firstEntry}' in context ` +
    `'${p.first}', and deployable '${p.deployable}' (frozen platform '${p.platform}') hosts both: the generated ` +
    `project would hold one result type that only one of the two contexts can reference. Answer a different ` +
    `\`error\` record in one of them (one declared inside that context), or host the contexts on separate ` +
    `deployables.`,
} satisfies Record<string, MessageEntry>;
