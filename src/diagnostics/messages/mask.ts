// Diagnostic wording: the `mask unless` and `secret` label flow (docs/auth.md, "Where a
// masked value flows"), and the read access a value object field cannot have.
//
// Every `loom.mask-…` code lives here; `../messages.ts` merges the families
// into `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts`
// fails on a key filed under the wrong family.

import { type MessageEntry, maskNamesSystem, misfitBranch, unaskedOf } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["mask"] as const;

export const messages = {
  "loom.mask-unless-not-bool": (p: { branch?: unknown; name: unknown; actual: unknown }) =>
    `'mask unless' on '${p.name}' must be of type 'bool', got '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.mask-flow#result": (p: { unit: unknown; via: unknown; unasked?: readonly string[] }) =>
    `'${p.unit}' answers a value computed from the \`mask unless\` field '${p.via}', which no ` +
    `serializer redacts once it is copied out. Return the aggregate's response, hold the caller to ` +
    `the mask with \`requires\` or a branch on it, or accept this one answer with \`exposed(…)\`.${unaskedOf(p.unasked)}`,
  "loom.mask-flow#echoed": (p: { unit: unknown; via: unknown; unasked?: readonly string[] }) =>
    `'${p.unit}' passes a value computed from the \`mask unless\` field '${p.via}' to an operation ` +
    `or a value object whose rule names it in the \`params\` of its refusal, so a refused call answers it. Hold the ` +
    `caller to the mask with \`requires\`, or check the value before the call.${unaskedOf(p.unasked)}`,
  "loom.mask-flow#refused": (p: {
    unit: unknown;
    via: unknown;
    system?: boolean;
    unasked?: readonly string[];
  }) =>
    `Whether '${p.unit}' is refused depends on the \`mask unless\` field '${p.via}', so a caller who may ` +
    `not read it finds out about its value by trying. Hold the caller to the mask with \`requires\`, ` +
    `or accept it with \`exposed(…)\` around the field.${maskNamesSystem(p.system)}${unaskedOf(p.unasked)}`,
  "loom.mask-flow#rule-refuses": (p: {
    unit: unknown;
    via: unknown;
    rule: unknown;
    system?: boolean;
    unasked?: readonly string[];
  }) =>
    `'${p.unit}' can break the rule \`${p.rule}\`, which compares the \`mask unless\` field '${p.via}', so a ` +
    `caller who may not read it finds out about its value by trying. Hold the caller of '${p.unit}' to ` +
    `the mask with \`requires\`, or accept it with \`exposed(…)\` around the field in the rule.${maskNamesSystem(p.system)}${unaskedOf(p.unasked)}`,
  "loom.mask-flow#row-rule": (p: { rule: unknown; aggregate: unknown; vias: unknown }) =>
    `\`${p.rule}\` picks the rows of '${p.aggregate}' by the \`mask unless\` field '${p.vias}', so the ` +
    `rows a caller gets tell its value to one who may not read it. Accept that with \`exposed(…)\` ` +
    `around the field, or compare one that has no mask.`,
  "loom.mask-flow#row-rule-generated": (p: { rule: unknown; aggregate: unknown; vias: unknown }) =>
    `'${p.vias}' cannot be \`mask unless\`: \`${p.rule}\` picks the rows of '${p.aggregate}' by it, so the ` +
    `rows a caller gets tell its value. Remove the mask, or the rule.`,
  "loom.mask-flow#projected": (p: { name: unknown; src: unknown; vias: unknown }) =>
    `projection '${p.name}' answers whole rows of its source '${p.src}', and a \`mask unless\` ` +
    `hides '${p.vias}' of them. ` +
    `Write a \`select\`, whose masked values are null to a caller the mask refuses, or read ` +
    `'${p.src}' through its own routes.`,
  "loom.mask-flow#stored": (p: { unit: unknown; via: unknown; target: unknown }) =>
    `'${p.unit}' writes a value computed from the \`mask unless\` field '${p.via}' into '${p.target}', ` +
    `which does not carry that mask, so whoever reads '${p.target}' reads it in clear. A \`requires\` ` +
    `does not help: it judges this caller, not the next reader. Put the same \`mask unless\` on ` +
    `'${p.target}' (workflow state cannot carry one), or accept this one write with \`exposed(…)\`.`,
  "loom.mask-flow#lineage": (p: { unit: unknown; via: unknown; target: unknown }) =>
    `'${p.unit}' writes the provenanced field '${p.target}' from '${p.via}', which is \`internal\` or \`secret\`. ` +
    `A read serves '${p.target}' with its lineage, which lists every value it was computed from, the fields a called function reads among them, so each caller would read '${p.via}' there. ` +
    `Mark '${p.target}' \`internal\` or \`secret\` too, or compute it from served values.`,
  "loom.mask-flow#lineage-masked": (p: { unit: unknown; via: unknown; target: unknown }) =>
    `'${p.unit}' writes the provenanced field '${p.target}', and a read serves that field with its lineage, which lists ` +
    `each value the assigned expression names and each field a function it calls reads. Among them is the \`mask unless\` field '${p.via}', so every caller would ` +
    `read it there. \`exposed(…)\` accepts only the computed value. Compute the value into a \`let\` first and assign ` +
    `that, use a field that is not \`provenanced\`, or mark '${p.target}' \`internal\` or \`secret\`.`,
  "loom.mask-flow#sent": (p: { unit: unknown; via: unknown; target: unknown }) =>
    `'${p.unit}' passes a value computed from the \`mask unless\` field '${p.via}' to '${p.target}', ` +
    `where no mask follows it. Leave it out, or accept this one exit with \`exposed(…)\`.`,
  "loom.mask-flow#logged": (p: {
    aggregate: unknown;
    field: unknown;
    event: unknown;
    eventField: unknown;
  }) =>
    `'${p.aggregate}.${p.field}' is \`mask unless\`, but it is filled from '${p.event}.${p.eventField}', ` +
    `which does not carry that mask: the event stream of '${p.aggregate}' answers the value to readers ` +
    `the field hides it from. Put the same \`mask unless\` on the event field, or accept it with ` +
    `\`${p.field} := exposed(…)\` in the applier.`,
  "loom.mask-flow#logged-projection": (p: {
    projection: unknown;
    field: unknown;
    event: unknown;
    eventField: unknown;
    hidden: unknown;
  }) =>
    `'${p.projection}.${p.field}' is \`${p.hidden}\`, but it is filled from '${p.event}.${p.eventField}', ` +
    `and a route answers the fields of '${p.event}' (an event stream, the browser stream or the dead ` +
    `letters) to readers the column hides the value from. Put the same mask on the event field, or ` +
    `accept it with \`${p.field} := exposed(…)\` in the fold.`,
  "loom.mask-flow#secret-result": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' answers a value computed from the \`secret\` field '${p.via}', which is never ` +
    `disclosed; no \`requires\` changes that. A comparison counts: it tells a caller whether a guess ` +
    `is right. Refuse the call with a \`precondition\` or a declared error instead, or accept this ` +
    `one answer with \`exposed(…)\`.`,
  "loom.mask-flow#secret-echoed": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' passes a value computed from the \`secret\` field '${p.via}' to an operation or a ` +
    `value object whose rule names it in the \`params\` of its refusal, so a refused call answers it. ` +
    `Check the value before the call.`,
  "loom.mask-flow#secret-derived": (p: { owner: unknown; derived: unknown; via: unknown }) =>
    `\`derived\` '${p.owner}.${p.derived}' is served, and it is computed from the \`secret\` field ` +
    `'${p.via}', which is never disclosed. Make it a \`function\`, which no read serves, or accept ` +
    `it with \`exposed(…)\`.`,
  "loom.mask-flow#secret-projected": (p: { name: unknown; src: unknown; vias: unknown }) =>
    `projection '${p.name}' reads the \`secret\` '${p.vias}' of '${p.src}', which is never disclosed: ` +
    `a selected value is served, and a filter or a group tells what it compared. Leave it out, or ` +
    `accept it with \`exposed(…)\`.`,
  "loom.mask-flow#secret-written": (p: { unit: unknown; via: unknown; target: unknown }) =>
    `'${p.unit}' passes a value computed from the \`secret\` field '${p.via}' to '${p.target}', which ` +
    `does not keep it. Only another \`secret\` field does. Mark the target \`secret\`, leave the ` +
    `value out, or accept this one exit with \`exposed(…)\`.`,
  "loom.mask-flow#secret-logged": (p: {
    aggregate: unknown;
    field: unknown;
    event: unknown;
    eventField: unknown;
  }) =>
    `'${p.aggregate}.${p.field}' is \`secret\`, but it is filled from '${p.event}.${p.eventField}', and ` +
    `the event stream of '${p.aggregate}' answers that in clear. Mark the event field \`secret\` too, or ` +
    `accept it with \`${p.field} := exposed(…)\` in the applier.`,
  "loom.mask-flow#secret-filter": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' filters rows by the \`secret\` field '${p.via}', so its answer tells a caller whether ` +
    `a guess is right. That is harmless for the hash of a long random token, and gives away a short ` +
    `code. Where it is harmless, accept it with \`exposed(…)\` around the predicate.`,
  "loom.mask-flow#stored-event": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' filters or sorts dead letters by their \`payload\`. The database compares the event as ` +
    `stored, with '${p.via}', which not everyone who may list dead letters may read, so the answer ` +
    `tells its value. Use another field, such as \`type\` or \`deadAt\`.`,
  "loom.mask-flow#secret-key": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' looks a row up by the \`secret\` field '${p.via}', so its answer tells a caller ` +
    `whether a guess is right. That is harmless for the hash of a long random token, and gives away ` +
    `a short code. Where it is harmless, accept it with \`exposed(…)\` around the key's value.`,
  "loom.mask-flow#secret-get": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' finds a row or a part by the \`secret\` field '${p.via}', and is refused where there is ` +
    `none, so its answer depends on a value nobody may read. Find it by a field that is not \`secret\`, or ` +
    `accept it with \`exposed(…)\` around the key.`,
  "loom.mask-flow#secret-order": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' sorts rows by the \`secret\` field '${p.via}', and the order tells its values. Sort by ` +
    `another field.`,
  "loom.mask-row-field#key": (p: { row: unknown; field: unknown }) =>
    `'${p.row}.${p.field}' is the key its rows are read by, so every read answers it. It cannot be ` +
    `\`internal\` or \`secret\`.`,
  "loom.mask-row-field#query": (p: { row: unknown; field: unknown }) =>
    `projection '${p.row}' computes '${p.field}' only to answer it, so \`internal\` or \`secret\` would ` +
    `leave a column nobody reads. Remove the column, or the modifier.`,
  "loom.mask-row-field#record": (p: {
    kind: unknown;
    record: unknown;
    field: unknown;
    access: unknown;
  }) =>
    `${p.kind} '${p.record}' field '${p.field}' is \`${p.access}\`, but a record is sent as declared. ` +
    `Leave the field out of the record.`,
  "loom.mask-row-field#instance": (p: { record: unknown; row: unknown; field: unknown }) =>
    `'${p.record}' is the record an instance of workflow '${p.row}' is answered as, and '${p.field}' is ` +
    `\`internal\` or \`secret\` there. Leave the field out of the record.`,
  "loom.mask-exposed#masked": (p: { vias: unknown }) =>
    `\`exposed(…)\` lets a value computed from '${p.vias}' leave here for readers who may not read that.`,
  "loom.mask-exposed#rows": (p: { rows: unknown }) =>
    `\`exposed(…)\` lets this read tell whether a row of '${p.rows}' exists to callers its read gate refuses.`,
  "loom.mask-exposed#asked":
    "`exposed(…)` accepts that this value is readable in clear in the event stream or on the broker.",
  "loom.mask-exposed#chosen": (p: { fields: unknown }) =>
    `\`exposed(…)\` lets a caller who may not read '${p.fields}' choose, by what they send, which call writes it.`,
  "loom.mask-exposed-nothing":
    "`exposed(…)` accepts nothing here: the value inside is not computed from a `mask unless` or `secret` field, " +
    "asks for no row of an aggregate with a `policy { read … }` gate, " +
    "and is no `if` condition made only of what the caller sent that chooses between calls writing one, " +
    "or this position answers nobody or is redacted already. Remove `exposed`.",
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
