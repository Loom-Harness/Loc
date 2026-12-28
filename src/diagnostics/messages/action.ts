// The `action` family of the diagnostic-message catalog: the named `action`
// handlers of a page or component, and the effects only they may carry.
// `../messages.ts` merges every family into `DIAGNOSTIC_MESSAGES`, and
// `test/system/diagnostic-catalog.test.ts` fails on a key filed under the wrong
// family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["action"] as const;

export const messages = {
  "loom.action-out-of-position": (p: { where: unknown }) =>
    `'action' is only valid on a component's parameter list; found on ${p.where}.`,
  "loom.action-absent-state-write#initial": (p: { path: unknown; state: unknown }) =>
    `'${p.path}' is written, but state '${p.state}' has no initial value, so the other fields ` +
    `may not exist yet. Give '${p.state}' an initial value, or assign the whole value.`,
  "loom.action-absent-state-write#optional": (p: { path: unknown; state: unknown }) =>
    `'${p.path}' is written, but state '${p.state}' is optional, so the other fields may not ` +
    `exist. Assign the whole value, or make '${p.state}' required and give it an initial value.`,
  "loom.action-nested-marker": (p: { argBase: unknown }) =>
    `'action(${p.argBase})' is not allowed — the callback argument must be a data type (primitive, aggregate, value object, …), not another UI marker.`,
  "loom.action-sign-out#args": (p: { where: unknown; count: unknown }) =>
    `\`signOut()\` in ${p.where} takes no arguments (found ${p.count}) — it ends the signed-in session of the ui.`,
  "loom.action-sign-out#position": (p: { where: unknown }) =>
    `\`signOut()\` in ${p.where} is a view effect that only an \`action\` body can carry — ` +
    `declare \`action leave() { signOut() }\` and wire it by name (\`onClick: leave\`).`,
  "loom.action-sign-out#no-auth": (p: { where: unknown; uiName: unknown; dName: unknown }) =>
    `\`signOut()\` in ${p.where} ends a session, but deployable '${p.dName}' mounting ui '${p.uiName}' ` +
    `does not declare \`auth: ui\`, so there is no session to end — add \`auth: ui\` to the deployable or drop the call.`,
  "loom.action-sign-in#args": (p: { where: unknown; count: unknown }) =>
    `\`signIn()\` in ${p.where} takes no arguments (found ${p.count}) — it starts the sign-in and returns to the page it was called on.`,
  "loom.action-sign-in#position": (p: { where: unknown }) =>
    `\`signIn()\` in ${p.where} is a view effect that only an \`action\` body can carry — ` +
    `declare \`action enter() { signIn() }\` and wire it by name (\`onClick: enter\`).`,
  "loom.action-sign-in#no-auth": (p: { where: unknown; uiName: unknown; dName: unknown }) =>
    `\`signIn()\` in ${p.where} starts a sign-in, but deployable '${p.dName}' mounting ui '${p.uiName}' ` +
    `does not declare \`auth: ui\`, so it has none — add \`auth: ui\` to the deployable or drop the call.`,
  "loom.action-op-has-params": (p: {
    where: unknown;
    name: unknown;
    opName: unknown;
    aggName: unknown;
    length: unknown;
    params: unknown;
  }) =>
    `\`Action(${p.name}.${p.opName})\` targets operation '${p.aggName}.${p.opName}', ` +
    `which takes ${p.length} parameter(s) (${p.params}). ` +
    `\`Action\` renders a one-shot button that submits no parameters, so they would be silently dropped. ` +
    `Use \`OperationForm { of: ${p.aggName}, op: ${p.opName} }\` — it renders the parameter inputs.`,
  "loom.action-payload-mismatch#call-arguments": (p: { reason: unknown }) => `${p.reason}.`,
  "loom.action-payload-mismatch#supplies-a-payload-value": (p: {
    where: unknown;
    name: unknown;
    handlerSlot: unknown;
    actionName: unknown;
  }) =>
    `\`${p.name} { ${p.handlerSlot}: ${p.actionName} }\` supplies a payload value, ` +
    `but action '${p.actionName}' is nullary — declare a single payload parameter to receive it.`,
  "loom.action-payload-mismatch#into-binding-arity": (p: {
    where: unknown;
    name: unknown;
    handlerSlot: unknown;
    actionName: unknown;
    arity: unknown;
    params: unknown;
  }) =>
    `\`${p.name} { ${p.handlerSlot}: ${p.actionName} }\` supplies no payload ` +
    `(two-way \`into:\` binding), but action '${p.actionName}' declares ${p.arity} parameter(s) ` +
    `(${p.params}) — remove \`into:\`, which no form takes; the action then receives the form's payload as its one parameter.`,
  "loom.action-payload-mismatch#action-referenced-by-declares": (p: {
    where: unknown;
    name: unknown;
    callName: unknown;
    handlerSlot: unknown;
    arity: unknown;
  }) =>
    `action '${p.name}' referenced by \`${p.callName} { ${p.handlerSlot}: … }\` ` +
    `declares ${p.arity} parameters; a handler action takes at most one payload parameter.`,
} satisfies Record<string, MessageEntry>;
