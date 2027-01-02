// The `scaffold` family of the diagnostic-message catalog: what the macros that write
// handlers, records and lists refuse (`src/macros/stdlib/scaffold/`).
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["scaffold"] as const;

export const messages = {
  "loom.scaffold-unexpanded": (p: { name: unknown }) =>
    `un-expanded scaffold primitive '${p.name}' — the scaffold macro could not resolve its ` +
    `target aggregate or workflow; check that the referenced symbol exists in the ` +
    `surrounding context.`,
  "loom.scaffold-name-taken": (p: {
    context: unknown;
    name: unknown;
    kind: unknown;
    target: unknown;
  }) =>
    `handlers cannot emit ${p.target} in context '${p.context}': the name '${p.name}' is already declared there (${p.kind} '${p.name}'). ` +
    `A scaffold never takes over an authored name, and never skips one silently. Rename the ${p.kind}, or drop handlers.`,
  "loom.scaffold-list-of": (p: { arg: unknown; macro: unknown; context: unknown }) =>
    `\`${p.arg}: […]\` names fields of one aggregate, and \`has handlers\` on '${p.context}' is for all of them. Write \`handlers(of: <Aggregate>, ${p.arg}: […])\`, or \`${p.arg}: ${p.macro}()\` for the fields of each.`,
  "loom.scaffold-list-of#names-one": (p: { macro: unknown; given: unknown }) =>
    `\`${p.macro}(of: ${p.given})\` stands in a \`handlers\` for every aggregate of the context. Leave \`of:\` out, or write \`handlers(of: ${p.given}, …)\`.`,
  "loom.scaffold-list-of#names-none": (p: { macro: unknown; name: unknown; given?: unknown }) =>
    `In \`handlers(of: ${p.name}, …)\` the list is of '${p.name}'${p.given ? `, not of '${p.given}'` : ""}: write \`${p.macro}(of: ${p.name})\`.`,
  "loom.scaffold-list-of#not-aggregate": (p: { arg: unknown; name: unknown }) =>
    `\`${p.arg}:\` is for the list of an aggregate the context declares, and '${p.name}' is none. Leave it out.`,
  "loom.scaffold-list-of#abstract": (p: { arg: unknown; name: unknown }) =>
    `'${p.name}' is abstract, and the list of an abstract base answers every row. Leave \`${p.arg}:\` out, and put it on the lists of its subtypes.`,
  "loom.scaffold-list-field#unknown": (p: { aggregate: unknown; name: unknown; arg: unknown }) =>
    `'${p.name}' in \`${p.arg}:\` is not a field of '${p.aggregate}'.`,
  "loom.scaffold-list-field#except": (p: { aggregate: unknown; name: unknown; arg: unknown }) =>
    `\`except:\` leaves out '${p.name}', which \`${p.arg}:\` ${p.aggregate ? `of '${p.aggregate}' ` : ""}would not have. Delete it.`,
  "loom.scaffold-list-field#twice": (p: { name: unknown; arg: unknown }) =>
    `\`${p.arg}:\` names '${p.name}' twice. Keep one.`,
  "loom.scaffold-list-field#hidden": (p: { aggregate: unknown; name: unknown; arg: unknown }) =>
    `'${p.aggregate}.${p.name}' has a \`mask unless\`, so it cannot stand in \`${p.arg}:\`: the rows a list answers, and their number, would tell a caller who may not read the value what it is.`,
  "loom.scaffold-list-field#classified": (p: { aggregate: unknown; name: unknown; arg: unknown }) =>
    `'${p.aggregate}.${p.name}' is \`sensitive\`, so it cannot stand in \`${p.arg}:\`: what a caller looks for is kept in addresses and logs, and the rows a list answers tell the value.`,
  "loom.scaffold-list-field#unserved": (p: { aggregate: unknown; name: unknown; arg: unknown }) =>
    `'${p.aggregate}.${p.name}' is not served, so it cannot stand in \`${p.arg}:\`: the rows a list answers would tell its value.`,
  "loom.scaffold-list-field#token": (p: { aggregate: unknown; name: unknown }) =>
    `'${p.aggregate}.${p.name}' is a \`token\`, which no list is filtered by.`,
  "loom.scaffold-list-field#text": (p: { aggregate: unknown; name: unknown }) =>
    `\`search:\` takes string fields, and '${p.aggregate}.${p.name}' is none.`,
  "loom.scaffold-list-field#kind": (p: { aggregate: unknown; name: unknown }) =>
    `\`filters:\` takes enum, bool, date, datetime, number, money and reference fields, and '${p.aggregate}.${p.name}' is none. A string field goes in \`search:\`.`,
  "loom.scaffold-list-field#untold": (p: { aggregate: unknown; name: unknown; arg: unknown }) =>
    `The type of '${p.aggregate}.${p.name}' cannot be told: the project declares no type of that name, or an enum and another type that it could mean. So \`${p.arg}:\` cannot say how to filter by it. Declare the type, write it with its context (\`Sales.Priority\`), or leave the field out with \`except: [${p.name}]\`.`,
  "loom.scaffold-list-field#name": (p: { aggregate: unknown; name: unknown; given: unknown }) =>
    `The filter on '${p.aggregate}.${p.name}' would take the request parameter '${p.given}', which the list has already. Write the query handler out, with a name of your own.`,
  "loom.scaffold-handlers-of": (p: { name: string; context: string }) =>
    `'${p.name}' is not declared in context '${p.context}', and \`handlers\` writes only for its own context. Write \`has handlers(of: ${p.name})\` on the context that declares it.`,
  "loom.scaffold-handlers-of#beside-all": (p: { name: string; context: string }) =>
    `\`has handlers\` on '${p.context}' writes the handlers of '${p.name}' already. Delete \`handlers(of: ${p.name})\`, or name each declaration in place of \`handlers\`.`,
  "loom.scaffold-handlers-of#twice": (p: { name: string; context: string }) =>
    `'${p.context}' says \`handlers(of: ${p.name})\` more than once. Keep one.`,
  "loom.scaffold-handlers-of#nothing": (p: { name: string; context: string }) =>
    `\`handlers(of: ${p.name})\` writes nothing: '${p.name}' of '${p.context}' is a workflow without instances to read, or a projection no handler can read. Delete it.`,
} satisfies Record<string, MessageEntry>;
