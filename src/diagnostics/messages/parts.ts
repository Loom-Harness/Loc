// The `parts` family of the diagnostic-message catalog: entity parts, containment, and writes
// to and loops over what an aggregate holds.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { type Branched, type MessageEntry, misfitBranch } from "./_shared.js";

type Unset = { owner: unknown; name: unknown; part: unknown };

/** The code first-segments this family owns. */
export const segments = ["entity", "containment", "part", "assign", "for"] as const;

/** A part type `part` that `sites`, two or more clauses of `owner`, contain. */
export interface Repeated {
  readonly owner: unknown;
  readonly part: unknown;
  readonly sites: unknown;
}

/** A write into the value object or part `holder`; `whole` is the assignment that replaces it. */
export interface Into {
  readonly path: unknown;
  readonly holder: unknown;
  readonly type: unknown;
  readonly whole: unknown;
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

  // src/language/validators/value-sites.ts — `lines.get(id)`.
  "loom.part-get-placement#body": (p: { list: unknown }) =>
    `\`${p.list}.get(…)\` answers a part to change, so it stands in an aggregate's operation, 'create' or 'apply'. ` +
    `To read one, write \`${p.list}.where(x => x.id == …).first\`.`,
  "loom.part-get-placement#receiver": (p: { list: unknown }) =>
    `\`${p.list}\` is a list made from the aggregate's parts, and \`get\` reads a containment itself: write \`<containment>.get(id)\`.`,

  // src/language/validators/part-operations.ts
  "loom.part-operation-call#outside": (p: Record<"name" | "part" | "agg", unknown>) =>
    `'${p.name}' is an operation of the part '${p.part}', and only an operation or a 'create' of '${p.agg}' calls it. ` +
    `Declare an operation on '${p.agg}' that does, and call that.`,
  "loom.part-operation-call#receiver": (p: Record<"name" | "part" | "agg", unknown>) =>
    `'${p.name}' changes the '${p.part}' it is called on, and this is a value read out of the aggregate. ` +
    `Call it on the part's path from '${p.agg}' (\`bill.${p.name}(…)\`), or, in a list, ` +
    `on a reference bound first (\`let l = lines.get(id)  l.${p.name}(…)\`) or on each in turn (\`for l in lines { l.${p.name}(…) }\`).`,
  "loom.part-operation-call#own-members": (p: Record<"name" | "owner" | "part" | "agg", unknown>) =>
    `'${p.name}' belongs to '${p.owner}', and an operation of the part '${p.part}' sees its own members only. ` +
    `Call both from the operation of '${p.agg}'.`,
  "loom.part-operation-emit": (p: Record<"name" | "agg", unknown>) =>
    `A part operation raises no event. Emit it in the operation of '${p.agg}' that calls '${p.name}', where 'id' names the ${p.agg}.`,
  "loom.part-operation-event-sourced": (p: { agg: unknown }) =>
    `'${p.agg}' is event-sourced: its parts change in 'apply'. Move the write there.`,
  "loom.part-write-lost": (p: { name: unknown; member: unknown }) =>
    `The write to '${p.member}' through '${p.name}' would be stored nowhere: the body took that part out of the aggregate before. ` +
    `Write to it first, or leave the write out. A part put back is a new one: write what it should hold when you build it.`,
  "loom.part-write-lost#call": (p: { name: unknown; member: unknown }) =>
    `What '${p.name}.${p.member}(…)' changes would be stored nowhere: the body took that part out of the aggregate before. ` +
    `Call it first, or leave the call out.`,
  "loom.assign-to-derived": (p: { path: unknown }) =>
    `Cannot assign to derived property '${p.path}'.`,
  "loom.assign-to-immutable": (p: { path: unknown; field: unknown }) =>
    `Cannot assign '${p.path}': '${p.field}' is 'immutable', so it is set at creation and never changes. ` +
    `If it should change, remove 'immutable'. When 'has crud' would then let any caller of 'update' set it, ` +
    `the aggregate has a lifecycle: write its 'create' and operations yourself instead of 'has crud'.`,
  "loom.assign-to-immutable#stamp": (p: { agg: unknown; field: unknown; capability: unknown }) =>
    `${p.capability ? `The stamp of the capability '${p.capability}'` : "A stamp"} cannot write '${p.agg}.${p.field}' on update: the field is 'immutable', so it is set at creation and never changes. ` +
    `Stamp it 'onCreate' only, or declare it 'managed'.`,
  "loom.assign-to-id": (p: { path: unknown }) =>
    `Cannot assign '${p.path}': an id is given once, when the aggregate or the part is made, and never changes.`,
  "loom.assign-to-local": (p: { name: unknown; what: unknown }) =>
    `Cannot assign to '${p.name}': it is a ${p.what}, not a member. An assignment writes a ` +
    "stored member of `this`, and a local is immutable — assign to a field, or bind the new " +
    "value with another `let` name.",
  "loom.assign-through-local": (p: {
    path: unknown;
    name: unknown;
    what: unknown;
    type: unknown;
  }) =>
    `Cannot assign '${p.path}': '${p.name}' is a ${p.what} holding a '${p.type}', not a reference to a part. ` +
    "A body changes a part through its path from the aggregate (`bill.city := t`), or, in a list, " +
    "by its id (`let l = lines.get(id)  l.qty := q`) or each in turn (`for l in lines { l.qty := q }`).",
  "loom.assign-through-local#hides-member": (p: { path: unknown; name: unknown }) =>
    `Cannot tell which part '${p.path}' changes: '${p.name}' is a local that refers to a part and also a member of the aggregate. ` +
    `Give the local another name, or write 'this.${p.path}' for the member.`,
  "loom.assign-into-value-object": (p: Into) =>
    `Cannot assign '${p.path}': '${p.holder}' is a value object ('${p.type}'), which never changes. ` +
    `Replace it, and its invariants run on the new value: \`${p.whole}\`.`,
  "loom.assign-type-mismatch": (p: Record<"actual" | "expected", unknown> & Branched) =>
    `Cannot assign '${p.actual}' to '${p.expected}'.${misfitBranch(p.branch)}`,
  "loom.for-placement": (p: { owner: unknown }) =>
    `A 'for' stands in an aggregate's operation or 'apply', where it walks a list the body holds ('for l in lines { … }'), and in a workflow ('create' / 'on') or a top-level 'commandHandler' / 'queryHandler', where it walks the rows of a read ('for o in <Aggregate>.all(<Criterion>(…))'). This one is in ${p.owner}. Move the loop to one of those; a check over a list is one expression ('lines.all(l => l.qty > 0)').`,
  "loom.for-not-list": (p: { list: unknown; type: unknown }) =>
    `A 'for' walks a list, and '${p.list}' is '${p.type}'.`,
  "loom.for-changes-list": (p: { loop: unknown; list: unknown; how: unknown }) =>
    `The loop over '${p.loop}' walks '${p.list}' and changes it on the way: its body ${p.how}. ` +
    `Change the list after the loop ('${p.list} := ${p.list}.where(x => …)'), or walk a list made from it ('for ${p.loop} in ${p.list}.where(x => …)').`,
} satisfies Record<string, MessageEntry>;
