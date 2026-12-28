// The `names` family of the diagnostic-message catalog: the `loom.reserved-*`
// codes — a name a declaration may not take, or a clause no backend emits —
// and the `loom.builtin-*` codes, what Loom code may not do with a built-in, and the
// `loom.foreign-*` codes, a name of another context.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { didYouMean, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["reserved", "builtin", "unchecked", "value", "foreign"] as const;

export const messages = {
  // src/language/validators/foreign-names.ts: inside a context, a
  // declaration of another context is named with its context.
  "loom.foreign-name-unqualified": (p: { name: unknown; context: unknown; here: unknown }) =>
    `'${p.name}' is declared in context '${p.context}', not in '${p.here}'. Name it '${p.context}.${p.name}'.`,
  // A foreign type keeps its bare name in what the context generates.
  "loom.foreign-name-clash": (p: { name: unknown; here: unknown; context: unknown }) =>
    `Context '${p.here}' declares its own '${p.name}' and also uses the type '${p.context}.${p.name}'. ` +
    `Both would be generated as '${p.name}' in '${p.here}'. Rename one of them.`,
  "loom.foreign-name-clash#id": (p: { name: unknown; here: unknown; context: unknown }) =>
    `Context '${p.here}' declares its own '${p.name}' and also refers to '${p.context}.${p.name} id'. ` +
    `Its foreign key would reference the '${p.name}' of '${p.here}'. Rename one of them.`,
  "loom.foreign-name-clash#two-foreign": (p: {
    name: unknown;
    here: unknown;
    first: unknown;
    context: unknown;
  }) =>
    `Context '${p.here}' uses both the type '${p.first}.${p.name}' and the type '${p.context}.${p.name}'. ` +
    `Both would be generated as '${p.name}' in '${p.here}'. Rename one of them.`,
  // The code of a context, and of a deployable, holds one event of a name.
  "loom.foreign-name-clash#local-event": (p: { name: unknown; here: unknown; context: unknown }) =>
    `Context '${p.here}' declares its own event '${p.name}' and also subscribes to '${p.context}.${p.name}'. ` +
    `The code of a context holds one event '${p.name}', so a handler for one would run for the other. ` +
    `Rename one of the two events.`,
  "loom.foreign-name-clash#two-events": (p: {
    name: unknown;
    here: unknown;
    first: unknown;
    context: unknown;
  }) =>
    `Context '${p.here}' subscribes to both '${p.first}.${p.name}' and '${p.context}.${p.name}'. ` +
    `The code of a context holds one event '${p.name}', so a handler for one would run for the other. ` +
    `Rename one of the two events.`,
  "loom.foreign-name-clash#hosted-events": (
    p: Record<"name" | "deployable" | "listener" | "context" | "other", unknown>,
  ) =>
    `Deployable '${p.deployable}' hosts '${p.listener}', which listens to '${p.context}.${p.name}', ` +
    `and also handles '${p.other}.${p.name}'. The code there holds one event '${p.name}', ` +
    `so '${p.listener}'s listener would run for both. Rename one of the two events.`,
  "loom.foreign-name-clash#link-event": (
    p: Record<"name" | "here" | "context" | "aggregate", unknown>,
  ) =>
    `Context '${p.here}' declares its own event '${p.name}', the name of an event the partnership ` +
    `'${p.context}.${p.aggregate}' raises. Rename the event of '${p.here}'.`,
  "loom.foreign-name-clash#relayed-events": (
    p: Record<"name" | "ui" | "context" | "relay" | "other", unknown>,
  ) =>
    `ui '${p.ui}' listens to '${p.context}.${p.name}' through '${p.relay}', where '${p.name}' is ` +
    `'${p.other}.${p.name}'. A live event arrives under the bare name '${p.name}', so the handler ` +
    `would run for the other event. Rename one of the two events.`,
  "loom.foreign-name-clash#ui-events": (p: {
    name: unknown;
    ui: unknown;
    first: unknown;
    context: unknown;
  }) =>
    `ui '${p.ui}' listens to both '${p.first}.${p.name}' and '${p.context}.${p.name}'. ` +
    `A live event arrives under the bare name '${p.name}', so each handler would run for both. ` +
    `Rename one of the two events.`,
  "loom.foreign-name-clash#ui-types": (p: Record<"name" | "ui" | "first" | "context", unknown>) =>
    `ui '${p.ui}' uses both '${p.first}.${p.name}' and '${p.context}.${p.name}'. ` +
    `Both would be generated as '${p.name}' in the frontend. Rename one of them.`,
  "loom.foreign-service-call": (p: { name: unknown; home: unknown; here: unknown }) =>
    `'${p.name}' is a domain service of context '${p.home}', and a service is called in its own context only. Declare the calculation in '${p.here}', or as a \`function\` at the root of the file, which every context calls.`,
  "loom.foreign-internal-declaration": (p: {
    here: unknown;
    name: unknown;
    context: unknown;
    keyword: unknown;
    bare: unknown;
  }) =>
    `${p.here} uses '${p.name}', which is internal to ${p.context}. Another context may use only ` +
    `${p.context}'s aggregate ids and its published declarations: mark it \`published ${p.keyword} ${p.bare}\`` +
    (p.keyword === "event" ? "." : ", or move it to root level."),
  "loom.value-unknown": (p: {
    value: unknown;
    label: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `'${p.value}' is not a known \`${p.label}\` value.` +
    didYouMean(p.suggestion) +
    ` Known values: ${p.known}.`,
  "loom.unchecked-position": (p: { name: unknown; why: unknown }) =>
    `'unchecked' on '${p.name}' ${p.why}.  \`unchecked\` opts an \`X id\`, \`X id?\` or \`X id[]\` field of an ` +
    `aggregate or an entity part out of the existence check and the foreign key; remove it.`,
  "loom.unchecked-same-context": (p: { owner: unknown; field: unknown; target: unknown }) =>
    `'${p.owner}.${p.field}' is \`unchecked\` but '${p.target}' is in the same context: a reference inside one ` +
    `context is always checkable, and \`unchecked\` makes it dangle on delete.  Drop \`unchecked\` ` +
    `unless the id is meant to outlive its row.`,
  // ----------------------------------------------------------------------
  // src/language/validators/builtin-aggregates.ts
  // ----------------------------------------------------------------------
  "loom.builtin-readonly": (p: { name: unknown; call: unknown }) =>
    `'${p.call}' writes '${p.name}', a built-in aggregate: its rows are written by the ` +
    `runtime, never by Loom code.  Call one of its operations instead (see the stdlib ` +
    `reference, "Built-in aggregates").`,
  "loom.builtin-position": (p: { name: unknown; position: unknown }) =>
    `'${p.name} id' cannot stand in ${p.position}: '${p.name}' is a built-in aggregate, the runtime's own rows, and a domain row, event, value object or domain signature never points at one.  Name it in a command, query or response record, or a handler or workflow-create parameter.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // Reserved derived names are aggregate-only — a value object participates in
  // neither `string(x)` lowering nor host-language `ToString()`/`Inspect`
  // emission, so `derived display` on one has nowhere to go.
  "loom.reserved-context-name": (p: { name: unknown; unit: unknown }) =>
    `context '${p.name}' takes the name of the generated project's own \`${p.unit}/\` folder.  ` +
    `Each context is one folder beside it: give the context another name.`,
  "loom.reserved-derived-on-vo": (p: { name: unknown }) =>
    `Reserved 'derived ${p.name}' is only allowed on aggregates, not value objects.`,

  // ----------------------------------------------------------------------
  // src/language/validators/reserved-names.ts
  // ----------------------------------------------------------------------
  // The repository contract verbs are the aggregate's static read surface, so a
  // `create` of the same name would shadow `Order.get(id)`.
  "loom.reserved-aggregate-verb": (p: { name: unknown; aggregate: unknown }) =>
    `'${p.name}' is a read on the aggregate itself (\`${p.aggregate}.${p.name}(…)\`), so a \`create\` cannot take it. Drop its name (\`create(…)\`).`,

  // ----------------------------------------------------------------------
  // src/language/validators/reserved-member-names.ts
  // ----------------------------------------------------------------------
  "loom.reserved-member-name": (p: { kind: unknown; name: unknown }) =>
    `${p.kind} '${p.name}' takes the name of a member every JavaScript object already has, so ` +
    `the generated node code would read that member where the model's value is absent.  The name ` +
    `is refused on every target so the model stays portable; rename it.`,

  // ----------------------------------------------------------------------
  // src/language/validators/reserved-type-names.ts
  // ----------------------------------------------------------------------
  "loom.reserved-type-name": (p: { keyword: unknown; name: unknown; binders: unknown }) =>
    `${p.keyword} '${p.name}' is named like a type the generated code binds — ${p.binders} — ` +
    `so the generated project would bind two types to one name and not build. The name is ` +
    `refused on every target so the model stays portable; rename the declaration.`,
  "loom.reserved-event-field": (p: { event: unknown }) =>
    `event '${p.event}' declares a field named 'type', which every emitted event already ` +
    `carries: it holds the event's name and tells events apart on the wire.  Rename the field ` +
    `(\`kind\`, \`${String(p.event).replace(/^[A-Z]/, (c) => c.toLowerCase())}Type\`).`,
  "loom.reserved-union-field": (p: { name: unknown }) =>
    `'${p.name}' is a variant of a union and has a field named 'type', which a union value already ` +
    `carries: it holds the variant's name.  Rename the field (\`kind\`), or make the variant a ` +
    `record that leaves it out.`,
  "loom.reserved-union-field#error": (p: { name: unknown }) =>
    `error '${p.name}' declares a field named 'type', which its answer already carries: it holds ` +
    `the variant's name in a result, and the problem's URI on the wire.  Rename the field (\`kind\`).`,
  "loom.reserved-type-name#planned": (p: { name: unknown }) =>
    `'${p.name}' is the name of a built-in planned after version 1, so the name would read two ` +
    `ways once it ships. Rename the declaration, for example to '${p.name}Entry'.`,
  "loom.reserved-type-name#retired": (p: { name: unknown; replacement: unknown }) =>
    `'${p.name}' is a retired word of the language (now ${p.replacement}), so no declaration may ` +
    `take it. Rename the declaration.`,
  "loom.reserved-type-name#context": (p: { name: unknown; reason: unknown }) =>
    `context '${p.name}' takes a reserved name: ${p.reason}. Rename the context.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/structural-checks.ts
  // ----------------------------------------------------------------------
  "loom.reserved-structural-error-name": (p: { name: unknown }) =>
    `error '${p.name}' collides with a built-in structural-conflict name. ` +
    `That name is reserved: its HTTP status defaults to 409 and a ` +
    `\`httpStatus ${p.name} -> <code>\` line retargets the framework conflict, not ` +
    `just this payload. Rename the error to avoid the shadow.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/reserved-surfaces.ts
  // ----------------------------------------------------------------------
  "loom.reserved-not-emitted": (p: { spelling: unknown; consequence: unknown }) =>
    `\`${p.spelling}\` is not supported: no backend emits it, so the generated output would ` +
    `ignore it and at runtime ${p.consequence}.  Remove the clause.`,
} satisfies Record<string, MessageEntry>;
