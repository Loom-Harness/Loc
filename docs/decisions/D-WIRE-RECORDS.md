# D-WIRE-RECORDS — the declared contract records are the only wire source

**Reference:** [ch 09 § The read record](../language-reference/09-payloads-and-unions.md#the-read-record)

**Status:** PINNED. Supersedes D-WIRESHAPE-KEEP.

**Rule.** What crosses the wire is what the context's contract records
declare:

- **Reads.** An aggregate's or entity part's read wire is its declared
  `response <X>Response` record. `responseWireFor`
  (`src/ir/util/response-wire.ts`) turns a record into the ordered rows every
  backend's DTO, serializer, OpenAPI schema and api-client renders, and every
  frontend's response schema reads (`id`, then the record's fields; a
  `provenanced` field in its `Provenanced<T>` carrier). The aggregate's masks
  ride on the record through `declaredResponseFor`
  (`src/ir/util/declared-response.ts`), so a record never drops a redaction
  the serializer applies.
- **Value objects.** A value object has no record of its own; its declaration
  is its wire (`valueObjectWire`).
- **Requests.** A create, operation, destroy or get-by-id request is its
  declared `command` / `query` record. `has handlers` writes one for every
  concrete aggregate of its context (`requestTargets`,
  `src/macros/stdlib/scaffold/_handlers-shared.ts`).
- **The artefact.** The reference OpenAPI document
  (`contracts/<deployable>.openapi.json`, `src/system/openapi.ts`) renders the
  same records and is what `ddd diff` compares.

The records are source: `has handlers` on the context writes them, or the author
does. Nothing adds them to a context for being hosted. A context a deployable
hosts that lacks a response record is refused
(`loom.hosted-context-without-records`), and the quick fix adds `has handlers`.

There is no second, derived wire shape: no helper computes an entity's wire
from its members. `src/ir/enrich/wire-projection.ts` keeps the access
filters (`forApiRead`, `forCreateInput`, …) and the create / update input
derivations the backends' request handling reads.

**Why.** Two sources for one wire disagreed in practice: a serializer reading
the derived shape served fields its own OpenAPI schema (read from the record)
did not declare, and a spec built from the derived shape published `internal`
fields no serializer sent. With one source, a backend, a frontend and the
diffed artefact cannot describe different JSON.

**Held by.** `test/system/create-request-census.test.ts` (every served creatable
aggregate has a declared create record), at zero;
`test/ir/contract/frontend-contract-census.test.ts` (the Frontend Contract
names no derived-wire helper).

**Enforced by:** `test/system/named-expansion-census.test.ts`, `test/language/validation/hosted-records.test.ts`, `test/ir/contract/frontend-contract-census.test.ts`, `test/system/create-request-census.test.ts`
