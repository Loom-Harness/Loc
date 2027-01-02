# Modifier propagation

> Convention spec. Every modifier that crosses layers answers the questions
> below, and a new one adds a row to the matrix.

## The question every modifier must answer

A modifier written on an aggregate, a field or a binding has to say **how far it
reaches**: into the containment that embeds the field, onto the wire, into a
value computed from it, into a log line. Four axes:

1. **Containment**: does it flow from a part or value object to its container,
   or from the root to its parts?
2. **Wire**: what does an answer carry?
3. **Derivation**: does a `derived` value take it from its inputs?
4. **Sink**: does it constrain where the value may go (a log, a record, another
   system)?

## The matrix

| Modifier | Containment | Wire | Derivation | Sink |
|---|---|---|---|---|
| `sensitive(<tag>)` | stays on the field that declares it. Its rules hold at every depth: a field inside a part or a value object is found there | the tag is not on the wire. A served field that is tagged also declares `mask unless`, `internal` or `secret`, itself or on a field that holds it (`loom.sensitive-served-unmasked`) | the tag is a fact of the field and does not travel; a `derived` takes the `mask unless` of the fields it reads | the synthesized `inspect` prints `<redacted>`, and a workflow is not routed by a tagged value, since the key is logged (`loom.sensitive-flow`). An answer that shows the value fires `observe onDisclose` |
| `mask unless <pred>` | on the field that holds a value object, never inside it (`loom.field-mask-on-value-object`) | the field is `null` for a caller the predicate does not admit, and for no caller | inherited: a `derived` is masked by every mask it reads | a value that leaves without its mask is refused (`loom.mask-flow`), and `exposed(…)` accepts it. `inspect` prints `<redacted>` |
| `provenanced` | per field | the field is served as `{ value, lineage }` | refused on a `derived`, whose value is computed and never assigned | every write appends to `provenance_records` in the write's transaction. The lineage lists the inputs, so an input the field's readers may not see is refused (`loom.mask-flow`) |
| `is changeAudited` | a capability of the aggregate, or of every aggregate of a context. An entry holds the whole row, its parts included | no wire field: `GET /<agg>/{id}/history` and `AuditEntry` answer the trail, behind `policy { read AuditEntry requires … }` | none | `observe onCreate`, `onUpdate` and `onDelete` each append an `AuditEntry` (kind `change`) in the write's transaction. A tagged or masked value enters it in clear; an `internal` or `secret` field never does |
| `is readAudited`, `is disclosureAudited` | as `changeAudited` | no wire field | none | `observe onRead` and `onDisclose` append an `AuditEntry` (kind `read`, `disclosure`) per row an answer serves, before the answer is sent |
| `is tenantOwned` | the root carries it; a part belongs to the root's tenant | the `tenant` field is `internal`: no request sends it and no answer shows it | none | every read is filtered by the operating tenant and every create stamps it |
| `persistedAs: eventLog` | aggregate header; parts are folded with the root | none | none | the events are stored and the state is folded from them (`apply`) |
| `shape: { Agg: relational \| embedded \| document }` | per aggregate, on the context's `kind: state` resource; parts follow the root | none: every list answers the `paged` envelope. Where a frozen backend hosts the context, a list of an `embedded` or `document` aggregate is a bare array | none | the table layout |

## Binding rules

- **A protection travels toward the reader, never sideways.** A mask reaches
  everything computed from the field and no unrelated sibling. The mask flow
  (`src/ir/enrich/mask-flow.ts`) is one pass over the model; each sink either
  inherits the mask or is refused.
- **Wire decisions are made once.** `responseWireFor`
  (`src/ir/util/response-wire.ts`) turns the declared response record into the
  rows every backend serves, with the masks and the provenance carrier on them.
  No backend decides again.
- **Parts follow the root's storage facts.** A part shares the root's tenant and
  its saving shape.
- **`RequestContext` says who is asking.** A decision that needs the caller or
  the tenant reads it from there ([`request-context.md`](./request-context.md)).

## Reference

[`sensitive(...)`](../language-reference/17-auth.md#sensitive--field-tagging),
[masks and where a masked value flows](../auth.md#where-a-masked-value-flows--the-visibility-taint),
[provenance](../provenance.md), [the audit trail](../audit.md),
[tenancy](../tenancy.md),
[saving shapes](../language-reference/14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing).
