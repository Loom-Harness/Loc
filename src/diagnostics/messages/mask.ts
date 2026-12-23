// Diagnostic wording: the `mask unless` label flow (docs/auth.md, "Where a
// masked value flows"), and the read access a value object field cannot have.
//
// Every `loom.mask-…` code lives here; `../messages.ts` merges the families
// into `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts`
// fails on a key filed under the wrong family.

import { type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["mask"] as const;

export const messages = {
  "loom.mask-unless-not-bool": (p: { branch?: unknown; name: unknown; actual: unknown }) =>
    `'mask unless' on '${p.name}' must be of type 'bool', got '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.mask-flow#result": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' answers a value computed from the \`mask unless\` field '${p.via}', which no ` +
    `serializer redacts once it is copied out. Return the aggregate's response, hold the caller to ` +
    `the mask with \`requires\` or a branch on it, or write \`exposed\` on the field to accept it.`,
  "loom.mask-flow#echoed": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' passes a value computed from the \`mask unless\` field '${p.via}' to an operation ` +
    `whose rule names it in the \`params\` of its refusal, so a refused call answers it. Hold the ` +
    `caller to the mask with \`requires\`, or check the value before the call.`,
  "loom.mask-value-object-field#frozen": (p: { vo: unknown; deployable: unknown }) =>
    `value object '${p.vo}' carries an \`internal\` or \`secret\` field, and deployable ` +
    `'${p.deployable}' is a frozen target that serves every field of a value object. Host the ` +
    `context on \`platform: node\` with a React ui, or move the field to an aggregate or ` +
    `entity, whose modifiers every target honours.`,
  "loom.mask-value-object-field#event": (p: { event: unknown; field: unknown }) =>
    `event '${p.event}' field '${p.field}' carries a value object with an \`internal\` or ` +
    `\`secret\` field. An event takes the whole value to its consumers and its stream, so ` +
    `the field would leave with it. Carry the readable members the consumer needs as event ` +
    `fields of their own, or the aggregate's id.`,
  "loom.mask-value-object-field#workflow-state": (p: { workflow: unknown; field: unknown }) =>
    `workflow '${p.workflow}' state field '${p.field}' holds a value object with an ` +
    `\`internal\` or \`secret\` field. An instance read serves the stored state row as it ` +
    `is, so the field would be served with it. Keep the owning aggregate's id in the state ` +
    `and read the value from the aggregate, or keep its readable members as state fields.`,
  "loom.mask-value-object-field#internal-input": (p: { at: unknown }) =>
    `'${p.at}' takes from a client a value object with an \`internal\` field. An ` +
    `\`internal\` field is no part of create or update input, and a value object is ` +
    `replaced whole, so the client could neither send the field nor keep it. Declare it ` +
    `\`secret\` (the client sends it, no read answers it), or move it to the aggregate.`,
  "loom.mask-value-object-field#api-call": (p: {
    at: unknown;
    deployable: unknown;
    resource: unknown;
  }) =>
    `deployable '${p.deployable}' calls another deployable through '${p.resource}', and ` +
    `'${p.at}' takes a value object with an \`internal\` or \`secret\` field: the request ` +
    `body would be the serialized value object, which leaves that field out. Pass the ` +
    `members as parameters of their own.`,
} satisfies Record<string, MessageEntry>;
