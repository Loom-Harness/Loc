// The `model` family of the diagnostic-message catalog: domain modeling: aggregates, construction, collections, value objects, inheritance and server-stamped fields.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "create",
  "aggregate",
  "abstract",
  "polymorphic",
  "tph",
  "extends",
  "inheritance",
  "valueobject",
  "unconstructible",
  "construction",
  "provenanced",
  "stamp",
  "softdelete",
  "crud",
  "update",
  "dunder",
  "enum",
  "id",
  "this",
  "self",
  "member",
  "property",
  "derived",
  "es",
] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/builder-call.ts
  // ----------------------------------------------------------------------
  "loom.construction-missing-field": (p: { type: unknown; length: unknown; missing: unknown }) =>
    `'${p.type}' construction is missing required field${p.length}: ${p.missing}.`,
  "loom.create-form-no-create": (p: { name: unknown }) =>
    `\`CreateForm { of: ${p.name} }\` submits a create, and \`${p.name}\` serves none — give it ` +
    `one: \`aggregate ${p.name} has crud { … }\`, or a \`create(…) { … }\` member.`,
  "loom.create-form-no-create#internal": (p: { name: unknown; internal: unknown }) =>
    `\`CreateForm { of: ${p.name} }\` submits a create, but '${p.internal}' is an internal operation: ` +
    `workflows, listeners and handlers call it, and no api serves it. Drop the form, or drop \`internal\`.`,
  "loom.create-form-no-create#record": (p: { name: unknown }) =>
    `\`CreateForm { of: ${p.name} }\` shows the fields of the request that creates a \`${p.name}\`, and its context declares no \`command Create${p.name}\`. ` +
    `Declare the record, or write \`has handlers\` on the context.`,
  "loom.create-server-field": (p: { name: unknown; name2: unknown; serverOwned: unknown }) =>
    `'${p.name}.create' can't set '${p.name2}' — it's a server-owned (${p.serverOwned}) field, ` +
    `populated automatically and absent from the factory input. Remove it.`,
  "loom.create-unknown-field": (p: {
    name: unknown;
    name2: unknown;
    size: unknown;
    createInput: unknown;
    suggestion?: unknown;
  }) =>
    `'${p.name}' has no create-input field '${p.name2}'.` +
    didYouMean(p.suggestion) +
    (p.size ? ` Create inputs: ${p.createInput}.` : ""),
  "loom.create-field-type#type": (p: {
    name: unknown;
    name2: unknown;
    expected: unknown;
    actual: unknown;
    branch?: unknown;
  }) =>
    `'${p.name}.create' field '${p.name2}' expects '${p.expected}' but got '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.create-field-type": (p: {
    name: unknown;
    name2: unknown;
    expFam: unknown;
    expected: unknown;
    actual: unknown;
  }) =>
    `'${p.name}.create' field '${p.name2}' expects a ${p.expFam} value ('${p.expected}') but got '${p.actual}'.`,
  "loom.create-field-type#nullable": (p: {
    name: unknown;
    name2: unknown;
    expected: unknown;
    actual: unknown;
    src: unknown;
  }) =>
    `'${p.name}.create' field '${p.name2}' expects '${p.expected}' but got '${p.actual}' — a ` +
    `nullable value is not usable where a non-null one is required, and a \`requires\` / ` +
    `\`precondition\` null test does not narrow it. Narrow it at the use with a ternary on ` +
    `the same path (\`${p.src} != null ? ${p.src} : <fallback>\`) or \`${p.src} ?? <fallback>\`, ` +
    `take the value as a non-optional parameter, or declare '${p.name2}' optional.`,
  "loom.create-field-type#null": (p: { name: unknown; name2: unknown; expected: unknown }) =>
    `'${p.name}.create' field '${p.name2}' expects '${p.expected}' but got 'null' — the field ` +
    `is not optional. Pass a value, or declare '${p.name2}' optional.`,
  "loom.create-field-id-target": (p: {
    name: unknown;
    name2: unknown;
    expected: unknown;
    actual: unknown;
  }) =>
    `'${p.name}.create' field '${p.name2}' expects '${p.expected}' but got '${p.actual}' — a ` +
    `reference to a different aggregate. A create call is the wire boundary, so a plain string ` +
    `is accepted where an id is expected (that is how an id arrives as JSON), but two ids of ` +
    `different aggregates are not interchangeable: this would persist a row pointing at the ` +
    `wrong table. Pass the '${p.expected}' — the id of the aggregate the field references.`,
  "loom.create-field-id-target#guid": (p: {
    name: unknown;
    name2: unknown;
    expected: unknown;
    actual: unknown;
  }) =>
    `'${p.name}.create' field '${p.name2}' expects '${p.expected}' but got '${p.actual}' — a ` +
    `typed reference is not a bare guid on the backends that name it (.NET and java give ` +
    `every aggregate its own id type), so the call would not compile. Declare the field ` +
    `'${p.actual}' if it references that aggregate.`,
  "loom.aggregate-not-constructible": (p: { name: unknown }) =>
    `No code path can create a '${p.name}': it declares no 'create' (and no 'has crud'), no workflow or commandHandler builds one, and it is not seeded or event-sourced. Its table can only ever be empty, so 'POST' is 405 and every read over it returns nothing. Add a 'create' or give it 'has crud'; if its rows are written from outside the app, this warning can stay.`,
  "loom.aggregate-not-a-builder": (p: { name: unknown }) =>
    `'${p.name}' is an aggregate — construct it with '${p.name}.create(…)', not '${p.name} { … }'. ` +
    `The '{ }' builder literal is for value objects and entity parts.`,
  // ----------------------------------------------------------------------
  // src/language/validators/duplicates.ts
  // ----------------------------------------------------------------------
  "loom.member-name-collision": (p: {
    what: unknown;
    name: unknown;
    owner: unknown;
    first: unknown;
  }) =>
    `${p.what} '${p.name}' in ${p.owner} reuses the name of the ${p.first} declared before it. An aggregate or ` +
    `entity part has ONE member namespace — fields, derived fields, containments, functions and operations share it — ` +
    `and the node, python and .NET classes put them all in one class body, where the second declaration ` +
    `hides or duplicates the first (TS2300 / CS0102). Rename one of them.`,
  "loom.member-name-collision#part-parent": (p: { part: unknown }) =>
    `entity part '${p.part}' already has a 'parentId' (the reference to its owner, over '<parent>_id'). Rename it.`,
  // ----------------------------------------------------------------------
  // src/language/validators/generics.ts
  // ----------------------------------------------------------------------
  "loom.self-outside-capability":
    "`Self id` is only valid inside a `capability` body (it resolves to the " +
    "implementing aggregate's type). Use a concrete `<Aggregate> id` here.",

  // ----------------------------------------------------------------------
  // src/language/validators/inheritance.ts
  // ----------------------------------------------------------------------
  "loom.extends-self": (p: { name: unknown }) => `Aggregate '${p.name}' cannot extend itself.`,
  "loom.extends-cross-context": (p: { name: unknown; base: unknown }) =>
    `aggregate '${p.name}' extends '${p.base}' of another context. A base and its subtypes live in one context: move one of them.`,
  "loom.extends-non-abstract": (p: { name: unknown; baseName: unknown }) =>
    `Aggregate '${p.name}' extends '${p.baseName}', which is not abstract. ` +
    `Only an 'abstract aggregate' may be extended.`,
  "loom.inheritance-modifier-misplaced": (p: { inheritanceUsing: unknown; name: unknown }) =>
    `\`inheritanceUsing: { ${p.name}: ${p.inheritanceUsing} }\` is only valid for an 'abstract' base ` +
    `or an 'extends' subtype; '${p.name}' is neither.`,
  "loom.abstract-aggregate-behavior": (p: { name: unknown; kw: unknown }) =>
    `Abstract aggregate '${p.name}' cannot declare a '${p.kw}' action — abstract ` +
    `bases are never instantiated and have no polymorphic dispatch in v1. ` +
    `Declare it on each concrete subtype.`,
  // A containment graph must be a tree: an aggregate is loaded whole, so a part
  // that contains itself names a value with no finite serialisation.  The
  // message carries the CHAIN because a three-part cycle is not obvious, and it
  // names the shape that works: these domains (sub-task tree, bill of materials,
  // threaded comment) can all be modelled another way.
  "loom.abstract-aggregate-contains": (p: { name: unknown; member: unknown }) =>
    `Abstract aggregate '${p.name}' cannot hold the part field '${p.member}' — an abstract ` +
    `base owns no repository and its concretes do not inherit its parts, so the part's ` +
    `table would have no reader and no writer. Declare the containment on each concrete ` +
    `subtype instead.`,
  "loom.es-tph-forced-own-table": (p: { name: unknown; why: unknown; baseName: unknown }) =>
    `'${p.name}' is ${p.why} but extends the sharedTable (TPH) base '${p.baseName}'. ` +
    `A document / embedded concrete cannot share the base table — add ` +
    `\`${p.name}: ownTable\` to the \`inheritanceUsing: { … }\` map of the binding.`,
  "loom.tph-own-override-unsupported": (p: { name: unknown; baseName: unknown }) =>
    `The binding's \`inheritanceUsing: { ${p.name}: ownTable }\` sits under the sharedTable (TPH) base ` +
    `'${p.baseName}' — a per-concrete storage override (mixed strategy) is not supported ` +
    `yet. The override concrete would live in its own table, outside the shared one, so ` +
    `'find all ${p.baseName}' and polymorphic '${p.baseName} id' references can't see it. ` +
    `Make '${p.name}' sharedTable to keep the whole hierarchy in one table, or make ` +
    `the entire hierarchy ownTable (TPC).`,
  "loom.extends-cycle": (p: { names: unknown; names2: unknown }) =>
    `Aggregate '${p.names}' is part of an 'extends' cycle: ` +
    `${p.names2}. Inheritance must form a chain, not a loop — ` +
    `break the cycle so one abstract base sits at the top.`,
  "loom.polymorphic-id-ref-unsupported": (p: { name: unknown }) =>
    `'${p.name} id' references the abstract base '${p.name}', which uses ` +
    `\`inheritanceUsing: { ${p.name}: ownTable }\` (TPC) — there is no single table to key against, so the ` +
    `foreign-key target is ambiguous across the per-concrete tables. Reference a concrete ` +
    `subtype's id (e.g. 'Customer id'), or change '${p.name}' to ` +
    `sharedTable (TPH) in the binding's \`inheritanceUsing:\` map to allow polymorphic references.`,
  "loom.polymorphic-id-ref-no-subtype": (p: { name: unknown }) =>
    `'${p.name} id' references the abstract base '${p.name}', which no concrete aggregate extends, so ` +
    `no row can be referenced. Declare a concrete subtype of '${p.name}', or remove the reference.`,
  "loom.polymorphic-id-ref-mixed-strategy": (p: { name: unknown; names: unknown }) =>
    `'${p.name} id' references the abstract base '${p.name}', but its hierarchy mixes ` +
    `storage strategies: ${p.names} override(s) to \`ownTable\` in the binding's \`inheritanceUsing:\` map and live in a ` +
    `separate table, so a polymorphic '${p.name} id' would silently miss them. Reference ` +
    `a concrete subtype's id instead, or make every concrete sharedTable (TPH) so the ` +
    `whole hierarchy shares one table.`,

  // ----------------------------------------------------------------------
  // src/language/validators/statements.ts
  // ----------------------------------------------------------------------
  "loom.this-id-in-create": (p: { name: unknown }) =>
    `Cannot read 'this.id' inside the create action on aggregate '${p.name}' — the id is not assigned until persistence, after the body runs.`,
  "loom.construction-field-type": (p: {
    branch?: unknown;
    name: unknown;
    type: unknown;
    expected: unknown;
    actual: unknown;
  }) =>
    `Field '${p.name}' of '${p.type}' expects '${p.expected}' but got '${p.actual}'.${misfitBranch(p.branch)}`,

  "loom.member-not-callable": (p: { member: unknown }) =>
    `Member '${p.member}' is not callable — only operations and functions can be called.`,
  "loom.member-not-callable#name": (p: { name: unknown }) =>
    `'${p.name}' is not callable — only operations and functions can be called.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  "loom.valueobject-recursive": (p: { path: unknown }) =>
    `A value object is stored in the columns of its owner, and this one holds itself: ${p.path}. Keep the inner one on an entity part, or refer to it by an 'X id'.`,
  "loom.valueobject-contains-entity": "Value objects cannot contain entities.",
  "loom.id-target-not-identity": (p: { name: unknown; kind: unknown; hint: unknown }) =>
    `'${p.name} id' names ${p.kind} '${p.name}', which has no identity — only aggregates and entity parts carry an id. ` +
    `Reference an aggregate or an entity part instead${p.hint}.`,
  "loom.provenanced-never-written": (p: { name: unknown; aggName: unknown }) =>
    `Provenanced field '${p.name}' on aggregate '${p.aggName}' is never written; no trace records will be produced.`,
  "loom.provenanced-part-field": (p: { name: unknown; partName: unknown; aggName: unknown }) =>
    `Field '${p.name}' of entity '${p.partName}' cannot be provenanced: lineage is recorded only for fields of the aggregate root '${p.aggName}'. Move the field onto '${p.aggName}', or drop 'provenanced'.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/member-resolution-checks.ts
  // ----------------------------------------------------------------------
  "loom.member-unresolved#api-create-answer": (p: { member: unknown; aggregate: unknown }) =>
    `'.${p.member}' is read off what a \`create\` call over an api answers, which is only the \`{ id }\` of the new ${p.aggregate}. Read the record with \`getById\` first.`,
  "loom.member-unresolved": (p: { member: unknown; shape: unknown; known: unknown }) =>
    `'${p.member}' is not a member of '${p.shape}' (it has: ${p.known}). ` +
    `The type checker could not see the receiver's type here, so this was not caught earlier. ` +
    `Name a declared member, or bind the receiver with an explicit type.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/id-member-checks.ts
  // ----------------------------------------------------------------------
  "loom.member-through-id": (p: {
    kind: unknown;
    name: unknown;
    read: unknown;
    target: unknown;
    sees: "own row" | "repositories" | "event" | "query";
  }) =>
    `${p.kind} '${p.name}' reads \`${p.read}\`, but an id of \`${p.target}\` names the row and does not load it. ${
      p.sees === "repositories"
        ? `Load the row first: \`let row = ${p.target}.get(…)\`, then read it from \`row\`.`
        : p.sees === "event"
          ? "A fold reads its event only: give the event a field with the value."
          : p.sees === "query"
            ? `Join the row: \`join ${p.target} as row on …\`, then read it from \`row\`.`
            : `This body sees its own row only: pass the value in as a parameter from the handler that loads the row (\`let row = ${p.target}.get(…)\`), or show it through a projection that joins \`${p.target}\`.`
    }`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/structural-checks.ts
  // ----------------------------------------------------------------------
  "loom.valueobject-shadows-root": (p: { name: unknown; voName: unknown }) =>
    `context '${p.name}' declares value object '${p.voName}' that shadows the root-level declaration; rename one of them.`,
  "loom.enum-value-never-set": (p: { field: unknown; values: unknown; noun: unknown }) =>
    `No operation sets '${p.field}' to ${p.values}, and callers cannot write the field. Add the operation, or remove the ${p.noun}.`,
  "loom.enum-shadows-root": (p: { name: unknown; eName: unknown }) =>
    `context '${p.name}' declares enum '${p.eName}' that shadows the root-level declaration; rename one of them.`,

  // --- M-T5.34 / #2864 D6, decision D-2 -----------------------------------
  // An entity-PART-typed parameter on a public action.  The materialization
  // step has a value-object arm (`new LineVO(e.sku, e.qty)`) and no entity arm,
  // so node emits `z.array(z.unknown())` + an identity map (no wire contract at
  // all; `save()` then reads `child.id` / `child.parentId` as `undefined`) and
  // dotnet / java / python do not compile (`List<LineResponse>` -> `List<Line>`).
  //
  // REJECTED rather than materialized, because materializing it means answering
  // a question the DSL has never answered: does a client-supplied part REPLACE
  // the collection (new ids, orphaning history) or MERGE by id?  That is a
  // language decision for a proposal, not a guess inside an emitter.  The value
  // object is the right advice anyway — a part the client hands you whole has no
  // identity of its own, which is the definition of a value object (a `Leg` in
  // an itinerary is a value object in Evans' own model).
  //
  // Scope, each boundary verified rather than assumed: PUBLIC actions only (a
  // `private` operation never crosses the wire, so it emits no contract and has
  // no defect), and NOT the `create` position (a declared create's parameter
  // list is not the request contract — the create input is derived from the
  // aggregate's fields, where a containment already emits `<Part>Response`
  // correctly).

  // ----------------------------------------------------------------------
  // src/language/validators/types.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `types.ts` ------------------------------------
  "loom.property-check-not-bool": (p: { branch?: unknown; name: unknown; actual: unknown }) =>
    `Property check on '${p.name}' must be of type 'bool', got '${p.actual}'.${misfitBranch(p.branch)}`,
  // The field and the parameter default stay TWO codes: the wording names the
  // declaration kind, and a fix-hint for one ("move it into `create`") makes no
  // sense for the other.
  "loom.property-default-type-mismatch": (p: {
    branch?: unknown;
    name: unknown;
    actual: unknown;
    declared: unknown;
  }) =>
    `Default for '${p.name}' has type '${p.actual}' but the field is declared '${p.declared}'.${misfitBranch(p.branch)}`,
  "loom.derived-type-mismatch": (p: {
    branch?: unknown;
    name: unknown;
    actual: unknown;
    declared: unknown;
  }) =>
    `Derived '${p.name}' has expression of type '${p.actual}' but declared type is '${p.declared}'.${misfitBranch(p.branch)}`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/capability-checks.ts
  // ----------------------------------------------------------------------
  // F-017 — a server-owned field that nothing ever writes.  Named for the
  // MODEL property (the aggregate cannot be constructed), not for the
  // per-backend symptom, which differs on all five.
  "loom.unconstructible-server-field": (p: { agg: unknown; field: unknown; access: unknown }) =>
    `aggregate '${p.agg}' cannot be created: field '${p.field}' is '${p.access}', so it is not on ` +
    `the create input, but nothing writes it — it has no '= <default>' and no lifecycle stamp. ` +
    `Every create would leave it unset (a null into a NOT NULL column). ` +
    `Give it a default ('${p.field}: … = <expr>'), stamp it ('stamp onCreate { ${p.field} := … }'), ` +
    `or make it optional ('${p.field}: …?').`,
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

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/update-gate-suggestion-checks.ts
  // ----------------------------------------------------------------------
  "loom.update-gate-suggestion": (p: {
    name: unknown;
    fName: unknown;
    opName: unknown;
    gate: unknown;
    onCreate: boolean;
    hasDefault: boolean;
  }) =>
    `'${p.name}.${p.fName}' is assigned by '${p.opName}', which is gated by ${p.gate === "when" ? `its 'when' state gate` : p.gate === "precondition" ? `a 'precondition' on '${p.fName}'` : `'requires'`}, but 'crud' also takes the field on its generic ${p.onCreate ? "'update' and 'create'" : "'update'"}, so a caller can set it there and skip that gate. ` +
    `'has crud' is for a record without a lifecycle. Remove it and write the 'create', 'update' and 'destroy' that '${p.name}' needs, without a parameter for '${p.fName}'` +
    (p.hasDefault ? "" : `; give '${p.fName}' a default, or set it in the body of the 'create'`) +
    `. The editor's "Unfold" action writes the starting text.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/crud-hard-delete-checks.ts
  // ----------------------------------------------------------------------
  "loom.crud-hard-delete": (p: { name: unknown }) =>
    `'${p.name}' is 'softDeletable', but the 'destroy' that 'crud' emits is a HARD delete: 'DELETE /{id}' removes the row, it does not set 'isDeleted'. To make soft delete the only way out, write 'is softDeletable has crud(updateOnly: true), softDelete' (and declare the 'create' you still want) — the soft delete is then 'POST /{id}/soft_delete'. Keep 'crud' as it is if a physical delete (an admin purge, an erasure request) is what you mean.`,
  "loom.valueobject-no-required-field": (p: { field: unknown; vo: unknown }) =>
    `'${p.field}' is an optional '${p.vo}', and '${p.vo}' has no required field: stored as columns, an absent '${p.vo}' and one with every field unset are the same row, which reads back as absent. Make one of its fields required if the two must be told apart.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.create-call-not-constructible": (p: { agg: unknown; blocking: unknown }) =>
    `\`${p.agg}.create(…)\` calls a factory that does not exist: '${p.agg}' is NOT CONSTRUCTIBLE, ` +
    `so every backend deliberately emits no \`create\`.${p.blocking}  ` +
    `An aggregate is constructible only when every invariant can be satisfied from the create input alone; ` +
    `one that reads containments, managed fields or post-create state cannot be built by a plain create. ` +
    `Build it through an explicit \`create(...)\` action (or \`has crud\`), or relax the invariant to the create payload. ` +
    `Left alone this emits \`${p.agg}.create(...)\` against a class that has none — the generated project fails its own compiler.`,
  "loom.create-call-missing-field": (p: {
    agg: unknown;
    missing: unknown;
    plural: unknown;
    input: unknown;
  }) =>
    `\`${p.agg}.create(…)\` omits ${p.missing}, which ${p.plural} REQUIRED create input. ` +
    `The factory input is the field-derived create-input contract, not the arguments the call happens to pass: ` +
    `${p.input}.  A field is omittable only when it is optional, carries an \`= default\`, or has a ` +
    `language-defined implicit default (a bare \`bool\`). Supply it, give it a default, or make it optional.`,
  // A declared `create(…)`'s parameters: each sets a field or is read.
  "loom.create-param-not-a-field": (p: { agg: unknown; param: unknown; fields: unknown }) =>
    `Aggregate '${p.agg}': \`create\` parameter '${p.param}' names no field, and neither the ` +
    `body nor the \`requires\` uses it.  A parameter with a field's name sets that field; any ` +
    `other is there to be read.  Use '${p.param}' in the body, rename it to one of ${p.fields}, or drop it.`,
  "loom.create-param-not-a-field#server-owned": (p: {
    agg: unknown;
    param: unknown;
    access: unknown;
  }) =>
    `Aggregate '${p.agg}': \`create\` parameter '${p.param}' names a \`${p.access}\` field, ` +
    `which the server owns — a client cannot supply it at creation.  Drop it from the ` +
    `parameter list (its declared default initialises it), or remove the \`${p.access}\` modifier.`,
  "loom.create-param-not-a-field#containment": (p: { agg: unknown; param: unknown }) =>
    `Aggregate '${p.agg}': \`create\` parameter '${p.param}' names a containment, which a ` +
    `parameter does not fill by itself.  Build the parts in the body from what the parameter ` +
    `carries (\`${p.param} += …\`), or drop it.`,
  "loom.create-param-not-a-field#type": (p: { agg: unknown; param: unknown }) =>
    `Aggregate '${p.agg}': \`create\` parameter '${p.param}' does not have the type of the ` +
    `field '${p.param}' (including its \`?\`).  The parameter is that field's wire slot, so ` +
    `declare it with the field's exact type.`,
  "loom.create-param-overwritten": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the \`create\` body assigns '${p.field}' on every path without ` +
    `reading the parameter, so what the caller sends is lost.  Remove the parameter, or use it.`,
  "loom.create-param-overwritten#unlisted": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the \`create\` body assigns '${p.field}' on every path, but a ` +
    `\`create()\` with no parameters takes every field a client may write, so what the caller ` +
    `sends for it is lost.  List the fields the caller sends as parameters, without '${p.field}'.`,
  "loom.create-param-overwritten#stamped": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the \`create\` body assigns '${p.field}', which a \`stamp onCreate\` ` +
    `writes when the row is saved, so the body's value is lost.  Remove the assignment, or the stamp.`,
  "loom.create-param-overwritten#version": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the \`create\` body assigns '${p.field}', the row's version, which ` +
    `the save sets, so the body's value is lost.  Remove the assignment.`,
  // A field a narrowed `create(…)` leaves out must get its value elsewhere.
  "loom.create-param-required-omitted": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the declared \`create(…)\` leaves out '${p.field}', which is ` +
    `required (non-nullable, with no default), and its body does not assign it on every path.  ` +
    `Add '${p.field}' to the parameters, assign it in the body (\`${p.field} := …\`), give the ` +
    `field an \`= <default>\`, or make it optional (\`${p.field}: T?\`).`,
  "loom.create-param-required-omitted#read-early": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the \`create\` body reads '${p.field}' before it assigns it, itself or ` +
    `through what it calls.  The caller does not send it, so it has no value yet.  Assign it first.`,
  "loom.create-param-required-omitted#default": (p: { agg: unknown; field: unknown }) =>
    `Aggregate '${p.agg}': the declared \`create(…)\` leaves out '${p.field}', whose default ` +
    `is not a compile-time constant (a literal or an enum member).  A field outside the ` +
    `parameter list is initialised by the domain factory, which has no clock, principal or ` +
    `constructor context to evaluate that default in.  Add '${p.field}' to the parameters, ` +
    `assign it in the body (\`${p.field} := …\`), or give it a constant default.`,
  "loom.dunder-field-name": (p: {
    what: unknown;
    owner: unknown;
    name: unknown;
    ctxName: unknown;
  }) =>
    `'${p.ctxName}.${p.owner}' declares the field '${p.name}', a '__name__'-shaped identifier ` +
    `the generated runtimes reserve: Elixir refuses '__struct__' in a struct definition and ` +
    `Ecto already defines '__meta__' on every schema (the Phoenix project fails to compile), ` +
    `and Python's pydantic does not treat a dunder annotation as a field at all (the FastAPI ` +
    `project drops it from every request). Rename the ${p.what} field — e.g. ` +
    `'${String(p.name).replace(/^_+|_+$/g, "")}Info'.`,
  "loom.stamp-field-missing": (p: {
    ctx: unknown;
    events: unknown;
    field: unknown;
    agg: unknown;
  }) =>
    `context '${p.ctx}': \`stamp ${p.events}\` writes '${p.field}' on every aggregate of the context, and '${p.agg}' declares no such field. ` +
    `Declare '${p.field}' on '${p.agg}', or move the field and the stamp into a \`capability\` and apply it with \`is <Capability>\` where it belongs.`,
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
  "loom.tph-backend-unsupported": (p: { name: unknown; role: unknown; how: unknown }) =>
    `aggregate '${p.name}' (${p.role}) resolves to sharedTable (TPH) inheritance via ` +
    `${p.how}, but no backend deployable hosts this context, so there is no TPH storage ` +
    `emission target. Host the context on a backend deployable, or write ` +
    `\`inheritanceUsing: { ${p.name}: ownTable }\` on the context's \`kind: state\` binding to use the per-concrete (TPC) layout. ` +
    `Tracked in aggregate-inheritance.md I2/I3.`,
  "loom.provenanced-backend-unsupported": (p: { name: unknown; names: unknown }) =>
    `aggregate '${p.name}' has provenanced field(s) ${p.names}, but no backend deployable ` +
    `hosts this context, so the provenance runtime (trace capture + history) is not emitted. ` +
    `Host the context on a backend deployable, or drop the 'provenanced' modifier to use a ` +
    `plain field. Tracked in provenance.md / type-system-feature-migration.md (DBT-1).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-render-slot-checks.ts
  // ----------------------------------------------------------------------
  // The value-object sibling of `loom.money-in-text-slot` (M-T5.42, V7).
  "loom.valueobject-in-text-slot": (p: {
    primitive: unknown;
    path: unknown;
    aggregate: unknown;
    valueObject: unknown;
  }) =>
    `\`${p.primitive}\` renders \`${p.path}\` — a \`${p.valueObject}\` value object ` +
    `(\`${p.aggregate}.${String(p.path).split(".").pop()}\`) — as TEXT.  A value object crosses ` +
    `the wire as a JSON OBJECT, which is not a renderable node: the generated frontend fails to ` +
    `TYPECHECK (\`TS2322: Type '${p.valueObject}' is not assignable to type 'ReactNode'\`), and ` +
    `the other frontends have the same hole in their own wording.  Render one of its fields ` +
    `(\`${p.path}.<field>\`), or add a \`derived\` string member that formats it.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/test-checks.ts
  // ----------------------------------------------------------------------
  "loom.aggregate-test-context": (p: { name: unknown; testName: unknown; reason: unknown }) =>
    `aggregate '${p.name}' test '${p.testName}': ${p.reason} ` +
    `Aggregate-level tests are bound to a value-object / pure-function context — they don't have a 'this' aggregate to mutate.  ` +
    `Move the operation invocation inside an aggregate operation or rewrite the test to assert via 'expect(…).toBe(…)' / 'expect(…).toThrow()'.`,
  "loom.aggregate-test-context#repository": (p: Record<"name" | "testName" | "call", unknown>) =>
    `'${p.name}' test '${p.testName}': '${p.call}' reads a repository, and a unit test has none. ` +
    `Build the value the test needs ('<Aggregate>.create(…)'), or move the read into a context 'test' ` +
    `(run against a store) or a 'test e2e' block.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.create-name-conflict-workflow": (p: { name: unknown; count: unknown; name2: unknown }) =>
    `workflow '${p.name}' declares ${p.count} 'create' starters named '${p.name2}'; ` +
    `create names must be unique within a workflow.`,
  // An aggregate factory call in its retired record form (D-CREATE-CALL-STYLE).
  "loom.create-record-form": (p: { agg: unknown; owner: unknown }) =>
    `'${p.agg}.create({ … })' in ${p.owner} passes the create input as one record. An ` +
    `aggregate's 'create' is called like any other method: by name, '${p.agg}.create(x: a, ` +
    `y: b)', or by position against a declared 'create(x, y)' signature, ` +
    `'${p.agg}.create(a, b)'.`,
  // A factory call whose arguments map onto no create-input record
  // (`language/factory-call.ts`).
  "loom.create-args": (p: {
    agg: unknown;
    owner: unknown;
    given: unknown;
    count: unknown;
    inputs: unknown;
  }) =>
    `'${p.agg}.create(…)' in ${p.owner} passes ${p.given} positional argument(s), but ` +
    `the declared '${p.agg}.create(…)' takes ${p.count} parameter(s), in order: ${p.inputs}. ` +
    `Positions bind to those parameters in order; drop the extra arguments, or name each one.`,
  "loom.create-args#mixed": (p: { agg: unknown; owner: unknown }) =>
    `'${p.agg}.create(…)' in ${p.owner} mixes positional and named arguments. Pass every ` +
    `argument by name, or every one by position against a declared 'create(…)' signature.`,
  "loom.create-args#positional-without-create": (p: {
    agg: unknown;
    owner: unknown;
    example: unknown;
    inputs: unknown;
  }) =>
    `'${p.agg}.create(…)' in ${p.owner} passes positional arguments, but '${p.agg}' declares ` +
    `no 'create(…)' signature for positions to bind to. Name each argument, ` +
    `'${p.agg}.create(${p.example})'; its create inputs are ${p.inputs}. Or declare ` +
    `'create(…)' with parameters to call it by position.`,
  "loom.create-args#not-in-create": (p: {
    agg: unknown;
    owner: unknown;
    name: unknown;
    inputs: unknown;
  }) =>
    `'${p.agg}.create(…)' in ${p.owner} passes '${p.name}', which the declared 'create(…)' ` +
    `does not list. Its parameters (${p.inputs}) are the factory input; every other field ` +
    `takes its declared default. Drop the argument, or add the field to the 'create' parameters.`,
  "loom.create-args#duplicate": (p: { agg: unknown; owner: unknown; name: unknown }) =>
    `'${p.agg}.create(…)' in ${p.owner} passes '${p.name}' twice. Pass each input once.`,

  // ----------------------------------------------------------------------
  // src/macros/expander.ts
  // ----------------------------------------------------------------------
  "loom.softdelete-field-collision": (p: { name: unknown; name2: unknown }) =>
    `field 'isDeleted' on aggregate '${p.name}' collides with the 'softDeletable' capability's flag, which is a 'bool' ` +
    `(the spliced 'filter not this.isDeleted' reads it). Rename this field (e.g. '${p.name2}Deleted'), or declare it ` +
    `'isDeleted: bool' if you meant the soft-delete flag.`,
  "loom.softdelete-field-collision#timestamp": (p: { name: unknown; name2: unknown }) =>
    `field 'deletedAt' on aggregate '${p.name}' collides with the 'softDeletable' capability's timestamp, which is a ` +
    `'datetime?' (the 'softDelete' macro's operation assigns it). Rename this field (e.g. '${p.name2}DeletedAt'), or ` +
    `declare it 'deletedAt: datetime?' if you meant the soft-delete timestamp.`,
} satisfies Record<string, MessageEntry>;
