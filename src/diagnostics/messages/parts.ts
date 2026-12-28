// The `parts` family of the diagnostic-message catalog: entity parts and containment.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

type Unset = { owner: unknown; name: unknown; part: unknown };

/** The code first-segments this family owns. */
export const segments = ["entity", "containment"] as const;

/** A part type `part` that `sites`, two or more clauses of `owner`, contain. */
export interface Repeated {
  readonly owner: unknown;
  readonly part: unknown;
  readonly sites: unknown;
}

export const messages = {
  "loom.containment-order-lost": (p: { list: string }) =>
    `\`${p.list}\` is set to its parts in another order, and that order would be lost: a part list ` +
    `always reads in the order its parts were added.  Sort it where it is read ` +
    `(\`${p.list}.sortBy(…)\` in a \`derived\`, a query or a page), or, for an order the user picks, ` +
    `give the part a field such as \`rank\` and sort by that.`,
  "loom.containment-cycle": (p: { agg: unknown; chain: unknown; part: unknown }) =>
    `Aggregate '${p.agg}' has a containment cycle: ${p.chain}. An aggregate is loaded as a ` +
    `whole, so a part that contains itself (directly or through a chain) has no finite shape. ` +
    `Model the recursion as a separate aggregate with a self-reference instead — ` +
    `'aggregate ${p.part} { parentId: ${p.part} id? … }' is a foreign key to the same table and ` +
    `loads one level at a time.`,
  "loom.containment-required-unset": (p: Unset) =>
    `'${p.owner}.${p.name}' holds no part until something sets it, and a create of '${p.owner}' leaves it unset. Write \`contains ${p.name}: ${p.part}?\`, or, on an event-sourced aggregate, set \`${p.name}\` in every create.`,
  "loom.containment-required-unset#literal": (p: Unset) =>
    `This '${p.owner}' is built without '${p.name}'. Give it a '${p.name}', or write \`contains ${p.name}: ${p.part}?\` on '${p.owner}'.`,
  "loom.containment-part-repeated-unsupported": (p: Repeated) =>
    `Aggregate '${p.owner}' contains the part '${p.part}' more than once (${p.sites}), and its parts are stored in one table that does not tell them apart. ` +
    `Give each its own part type (\`entity Spare${p.part} { … }\`), or contain one list and add a field that says which is which.`,
  "loom.containment-part-repeated-unsupported#mixed": (p: Repeated) =>
    `Aggregate '${p.owner}' contains the part '${p.part}' both itself and inside another part (${p.sites}). ` +
    `Give the inner one its own part type (\`entity Inner${p.part} { … }\`).`,
  "loom.containment-optional-collection": (p: { name: unknown }) =>
    `Containment '${p.name}' is both a collection and optional — an empty collection already encodes absence; drop the '?'.`,
  "loom.containment-foreign-part": (p: { name: unknown; owner: unknown }) =>
    `Cannot 'contain' part '${p.name}' — it belongs to aggregate '${p.owner}'. Use '${p.owner} id' for a cross-aggregate link.`,
  "loom.containment-cycle#ast": (p: { cycle: unknown; name: unknown; target: unknown }) =>
    `Cyclic containment in aggregate '${p.name}': ${p.cycle}. ` +
    `'contains' is ownership, so an aggregate's parts must form a tree — a cycle can be neither loaded nor persisted ` +
    `(every backend's eager-load walks 'contains' recursively). ` +
    `Break the loop: drop this containment, or reference the other aggregate's root with '<Aggregate> id' instead of containing '${p.target}'.`,
  "loom.entity-field-modifier": (p: {
    name: unknown;
    label: unknown;
    modifier: unknown;
    array: unknown;
  }) =>
    `Field '${p.name}' contains entity '${p.label}', so '${p.modifier}' does not apply — ` +
    `it is only valid on value properties. Drop it (write 'contains ${p.name}: ${p.label}${
      p.array
    }' if you want the keyword explicit).`,
  "loom.entity-field-optional-collection": (p: { name: unknown; label: unknown }) =>
    `Field '${p.name}' contains entity '${p.label}' as both a collection and optional — ` +
    `an empty collection already encodes absence; drop the '?'.`,
  "loom.entity-part-param-unsupported": (p: {
    name: unknown;
    opName: unknown;
    param: unknown;
    part: unknown;
    collection: unknown;
  }) =>
    `'${p.name}.${p.opName}' takes '${p.param}', typed on the entity part '${p.part}'. ` +
    `A client-supplied entity part has no wire materialization on any backend: node emits an ` +
    `uncontracted 'z.unknown()' and dotnet/java/python don't compile. Declare '${p.part}' as a ` +
    `'valueObject' instead of an 'entity' — the value-object form IS emitted correctly` +
    `${p.collection ? ", and a replace-the-whole-collection write is exactly value-object semantics" : ""}. ` +
    `An entity part is identity-bearing, so passing one in raises a question the language has ` +
    `not settled — whether the supplied parts REPLACE the collection (new ids, history ` +
    `orphaned) or MERGE by id — which is why this is refused rather than guessed at.`,
  "loom.entity-part-param-unsupported#macro": (p: {
    name: unknown;
    opName: unknown;
    param: unknown;
    part: unknown;
    macro: unknown;
    others: unknown;
  }) =>
    `'has ${p.macro}' on '${p.name}' writes '${p.name}.${p.opName}' over every writable field, so it ` +
    `takes '${p.param}', typed on the entity part '${p.part}', and no backend can accept a ` +
    `client-supplied entity part. Keep 'has ${p.macro}' and declare 'operation ${p.opName}(…)' on ` +
    `'${p.name}' yourself: yours replaces the macro's. Give it only the fields it may change ` +
    `(${p.others}), not the part, and change '${p.part}' rows through operations of their own that ` +
    `take the part's values as parameters.`,
} satisfies Record<string, MessageEntry>;
