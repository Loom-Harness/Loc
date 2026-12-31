// The `stamp` diagnostic family: `stamp` rules and the `stamped` fields they set.
// `../messages.ts` merges it into `DIAGNOSTIC_MESSAGES`.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["stamp", "stamped", "protected"] as const;

export const messages = {
  "loom.stamp-target-not-stamped": (p: {
    agg: unknown;
    field: unknown;
    access: unknown;
    capability: unknown;
  }) =>
    `${p.capability ? `The stamp of the capability '${p.capability}'` : "A stamp"} sets '${p.agg}.${p.field}', which is ${p.access ? `'${p.access}'` : "a field any client may send"}. ` +
    `A stamp sets a 'stamped' field, which clients read and never send, or an 'internal' one, which they do not see: ${p.access === "secret" ? `replace 'secret' with 'internal'` : p.access ? `replace '${p.access}' with 'stamped'` : `write 'stamped ${p.field}: …'`}.`,
  "loom.stamped-without-stamp": (p: { agg: unknown; field: unknown }) =>
    `Nothing sets '${p.agg}.${p.field}': it is 'stamped', and no 'stamp' rule names it. ` +
    `Add one ('stamp onCreate { ${p.field} := … }'), or declare it 'protected' if operations change it.`,
  "loom.stamped-without-stamp#on-create": (p: { agg: unknown; field: unknown }) =>
    `'${p.agg}.${p.field}' has no value when '${p.agg}' is created: it is stamped 'onUpdate' only. ` +
    `Stamp it 'onCreate' too, or make it optional.`,
  "loom.stamped-without-stamp#reads-itself": (p: { agg: unknown; field: unknown }) =>
    `The first value of '${p.agg}.${p.field}' is computed from '${p.field}', which has none yet. ` +
    `Give 'stamp onCreate' a value of its own ('${p.field} := 0'), and count on in 'stamp onUpdate'.`,
  "loom.stamp-reads-stamped": (p: { agg: unknown; field: unknown; other: unknown }) =>
    `The stamp of '${p.agg}.${p.field}' reads '${p.other}', which a stamp of the same save sets. All stamps of a save are computed from the row before any of them is written, so it would read the old '${p.other}'. ` +
    `Write the computation of '${p.other}' out here, or declare '${p.field}' as a 'derived' value.`,
  "loom.stamp-compound-assign": (p: { field: unknown; op: unknown; value: unknown }) =>
    `A stamp sets a value and takes no '${p.op}'. Write '${p.field} := ${p.field} ${String(p.op).charAt(0)} ${p.value}'.`,
  "loom.protected-field-place": (p: { field: unknown; owner: unknown }) =>
    `'${p.field}' cannot be 'protected' here: an operation changes fields of an aggregate or its parts only, and '${p.owner}' is built whole, also by a client. ` +
    `Remove 'protected', and mark the field of the aggregate that holds the value.`,
  "loom.stamped-field-default": (p: { field: unknown }) =>
    `'${p.field}' takes no default: a 'stamped' field gets its value from its 'stamp' rule. ` +
    `Move the value there ('stamp onCreate { ${p.field} := … }').`,
  "loom.stamped-field-place": (p: { field: unknown; owner: unknown }) =>
    `'${p.field}' cannot be 'stamped' here: a 'stamp' rule sets fields of an aggregate only. ` +
    `Remove 'stamped' and assign the field where '${p.owner}' is built.`,
  "loom.stamped-field-place#folded": (p: { field: unknown; owner: unknown }) =>
    `'${p.field}' cannot be 'stamped': '${p.owner}' is event-sourced, so its fields change in 'apply' only. ` +
    `Carry the value on the event and assign it there.`,
  "loom.stamp-read-before-flush#aggregate-create-reads": (p: {
    name: unknown;
    cName: unknown;
    createStampFields: unknown;
  }) =>
    `aggregate '${p.name}' create '${p.cName}' reads an audit stamp field ` +
    `(${p.createStampFields}) that 'is timestamped' / 'is attributed' only populates at persist time. ` +
    `The value is unset while the create body runs (it lands when the unit of work flushes). ` +
    `Remove the in-body read, or compute the value explicitly instead of relying on the audit stamp.`,
  "loom.stamp-read-before-flush#aggregate-operation-reads": (p: {
    name: unknown;
    opName: unknown;
    updateStampFields: unknown;
  }) =>
    `aggregate '${p.name}' operation '${p.opName}' reads an audit stamp field ` +
    `(${p.updateStampFields}) that 'is timestamped' / 'is attributed' updates only at persist time. ` +
    `The new value is not applied until this operation's unit of work flushes, so the body would ` +
    `observe the prior value. Remove the in-body read, or compute the value explicitly.`,
  "loom.stamp-field-missing": (p: {
    ctx: unknown;
    events: unknown;
    field: unknown;
    agg: unknown;
  }) =>
    `context '${p.ctx}': \`stamp ${p.events}\` writes '${p.field}' on every aggregate of the context, and '${p.agg}' declares no such field. ` +
    `Declare '${p.field}' on '${p.agg}', or move the field and the stamp into a \`capability\` and apply it with \`is <Capability>\` where it belongs.`,
  "loom.stamp-field-missing#own": (p: { events: unknown; field: unknown; agg: unknown }) =>
    `\`stamp ${p.events}\` writes '${p.field}', and '${p.agg}' stores no such field. ` +
    `Declare it ('stamped ${p.field}: …'), or correct the name. A 'derived' value and a list of parts take no stamp.`,
  "loom.stamp-principal-without-auth": (p: {
    dep: unknown;
    family: unknown;
    ctxName: unknown;
    name: unknown;
    principalNoun: unknown;
  }) =>
    `Deployable '${p.dep}' (platform ${p.family}) hosts aggregate '${p.ctxName}.${p.name}' ` +
    `with a lifecycle stamp that references currentUser (e.g. \`createdBy := currentUser\` ` +
    `from \`is attributed\`), but the deployable has no auth — there is no request-scoped ` +
    `${p.principalNoun} to stamp from. Add 'auth: required' (and a system 'user {}' block), or use ` +
    `non-principal stamps (e.g. \`stamp onCreate { createdAt := now() }\`).`,
  "loom.stamp-on-event-sourced-invalid": (p: {
    dep: unknown;
    family: unknown;
    ctxName: unknown;
    name: unknown;
  }) =>
    `Deployable '${p.dep}' (platform ${p.family}) hosts event-sourced aggregate ` +
    `'${p.ctxName}.${p.name}' with a lifecycle stamp (a \`stamp onCreate\` / \`onUpdate\` ` +
    `assignment such as \`createdAt := now()\`) — stamps mutate state fields, but an ` +
    `event-sourced aggregate's state is folded from its event stream. ` +
    `Record the value in an event instead, or drop 'persistedAs: eventLog' and the 'apply' blocks with it.`,
  "loom.stamp-reads-aggregate-unsupported": (p: {
    dep: unknown;
    family: unknown;
    ctxName: unknown;
    name: unknown;
    field: unknown;
  }) =>
    `Deployable '${p.dep}' (platform ${p.family}) hosts document-shaped aggregate '${p.ctxName}.${p.name}' whose lifecycle stamp of '${p.field}' reads the aggregate itself (a field, derived value or function of '${p.name}'). This backend merges a document aggregate's stamps into the request attributes before any record exists, so there is nothing to evaluate the value against. Compute the value in an operation body instead, keep the stamp to values that do not read the aggregate (now(), currentUser, literals), or store the aggregate relationally.`,
} satisfies Record<string, MessageEntry>;
