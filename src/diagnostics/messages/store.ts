// The `store` family of the diagnostic-message catalog: `store` declarations, their lifetime, state and actions.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["store"] as const;

export const messages = {
  "loom.store-lifetime-invalid": (p: {
    name: unknown;
    lifetime: unknown;
    storeLifetimes: unknown;
  }) =>
    `store '${p.name}': unknown lifetime '${p.lifetime}' — ` +
    `\`persist:\` accepts ${p.storeLifetimes}.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/store-checks.ts
  // ----------------------------------------------------------------------
  "loom.store-current-user-unbound": (p: { where: unknown; name: unknown }) =>
    `${p.where} action '${p.name}' reads \`currentUser\`, but a store holds no session, so the ` +
    `generated store module would name an undeclared \`currentUser\`.  Read it in the page and ` +
    `pass the value in: \`action ${p.name}(value: string) { … }\`, called as ` +
    `\`<Store>.${p.name}(currentUser.<claim>)\`.`,
  "loom.store-url-field-invalid": (p: { where: unknown; name: unknown; k: unknown }) =>
    `field '${p.name}' (${p.k}) cannot be URL-synced — ` +
    `\`persist: url\` fields must be scalar (string/number/bool/enum/id). ` +
    `Use \`persist: local\` for structural state.`,
  "loom.store-init-not-constant": (p: { name: unknown; kind: unknown }) =>
    `field '${p.name}': its initializer is not a constant (a \`${p.kind}\` expression).  ` +
    `A store field is initialised once, when the store is created, so its default ` +
    `may use only literals, lists, operators, \`? :\`, enum values, \`string(…)\` and value objects of those — ` +
    `set anything else from a store action instead.`,
  "loom.store-action-view-effect": (p: { where: unknown; name: unknown; sName: unknown }) =>
    `action '${p.name}': \`${p.sName}(…)\` is a view-scoped effect — ` +
    `a store has no router/socket to ${p.sName} on.  Move it to the calling page's ` +
    `action (the page owns navigation; the store action only mutates state).`,
  "loom.store-action-cycle": (p: { node: unknown; path: unknown }) =>
    `store action '${p.node}' is part of a call cycle (${p.path}) — ` +
    `store actions must compose acyclically so each store's update reduction terminates.`,
  "loom.store-state-inline-write": (p: {
    surfaceWhere: unknown;
    name: unknown;
    storeSeg: unknown;
    fieldSeg: unknown;
  }) =>
    `${p.surfaceWhere} action '${p.name}': cannot write store state inline ` +
    `(\`${p.storeSeg}.${p.fieldSeg} := …\`).  Store state changes only inside a store ` +
    `action — add an \`action\` to \`store ${p.storeSeg}\` and call it (\`${p.storeSeg}.<action>()\`).`,
  "loom.store-lifetime-liveview-invalid": (p: { where: unknown; lifetime: unknown }) =>
    `\`persist: ${p.lifetime}\` is not supported on the ` +
    `phoenixLiveView frontend — a LiveView store is a server-side per-process struct ` +
    `with no browser storage, and URL state is owned by the page's \`handle_params\`. ` +
    `Use \`persist: memory\` here; the persistence tiers ship on the SPA frontends.`,
  // `loom.store-lifetime-target-unsupported` is about one FIELD: on feliz and
  // flutter a stored value crosses an untyped boundary per field, so a type with
  // no total conversion there would be dropped from the stored state.
  "loom.store-lifetime-target-unsupported#field": (p: {
    where: unknown;
    name: unknown;
    lifetime: unknown;
  }) =>
    `field '${p.name}' cannot be persisted on the feliz frontend — ` +
    `\`persist: ${p.lifetime}\` crosses the JS boundary per field, and the F# codec covers ` +
    `string / id / enum / int / long / bool / decimal / money / datetime / guid fields, ` +
    `arrays of those, and an OPTIONAL of any of them (at every tier, \`persist: url\` ` +
    `included).  A File, entity or value-object field would need a RECORD codec the store ` +
    `path does not emit, and would be silently dropped from the stored blob.  Give the ` +
    `field one of the covered types, or use \`persist: memory\` for this store.`,
  "loom.store-lifetime-target-unsupported#flutter-field": (p: {
    where: unknown;
    name: unknown;
    lifetime: unknown;
  }) =>
    `field '${p.name}' cannot be persisted on the flutter frontend — ` +
    `\`persist: ${p.lifetime}\` crosses an untyped boundary per field, and the Dart codec ` +
    `covers string / guid / id / enum / int / long / decimal / money / bool / datetime ` +
    `fields, arrays of those, a \`json\` cell, and an OPTIONAL of any scalar (except under ` +
    `\`persist: url\`, where a null cell cannot be restored: the back/forward re-seed goes ` +
    `through \`copyWith\`, whose \`x ?? this.x\` cannot set a cell to null, so an absent ` +
    `param would silently KEEP the old value).  A File, entity or value-object field has no ` +
    `total Dart conversion at all (\`fromJson\` throws on junk) and would be silently ` +
    `dropped from the stored state.  Give the field one of the covered types, or use ` +
    `\`persist: memory\` for this store.`,
  "loom.store-cross-store-on-liveview-invalid": (p: {
    where: unknown;
    store: unknown;
    name: unknown;
    storeName: unknown;
    actionName: unknown;
  }) =>
    `calls \`${p.store}.${p.name}(…)\`, a DIFFERENT store's action, ` +
    `on the phoenixLiveView frontend.  A LiveView store action is a pure struct ` +
    `transform over its OWN store's per-page assign and can't reach store ` +
    `'${p.store}'.  Move the cross-store coordination to the calling page's action ` +
    `(call \`${p.storeName}.${p.actionName}()\` then \`${p.store}.${p.name}()\` from the page).`,
} satisfies Record<string, MessageEntry>;
