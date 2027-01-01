# Loom — Cross-Generator Conformance

The conformance harness is the cross-backend gate that catches generator
drift across backends. Five backends boot (Hono / .NET / Phoenix /
Python / Java) and **all five are diffed** — the parity check compares
each backend's served document against the reference contract: the
OpenAPI document the compiler renders from the model's plan facts
(`contracts/<deployable>.openapi.json`). One DSL source describes one contract; the backends emit
OpenAPI specs whose **wire surface is structurally identical** — same
operations, operationIds, component
schema names, field names, required sets, enum value-sets, response
cardinality, and path-param types.

The guarantee is **drop-in replacement**: a client generated from one
backend's spec (NSwag, openapi-generator, Heyapi, …) must bind unmodified
against any other backend. That makes the published contract a
*structural* equality, not a looser behavioral equivalence — an
operationId casing difference or a renamed list-response schema is a real
break, even if the two specs "describe the same behavior."

What stays idiomatic per backend is the **internal generated code**, never
the spec a client consumes: Swashbuckle vs `@hono/zod-openapi` vs
OpenApiSpex as the emitter, C# PascalCase controller-method names, the
framework plumbing. Error bodies follow API best practice — RFC 7807
`application/problem+json` — produced through each backend's idiomatic
mechanism (.NET `AddProblemDetails`, a Hono problem responder, Phoenix's
equivalent) but converging on the same 7807 wire shape.

This doc describes the dimensions the harness diffs, how to read a
divergence report, and how to extend it.

This harness owns the **structural** contract (the spec a client binds
against) and is deliberately casing-tolerant. The **runtime-value**
contract — the JSON a booted backend actually sends/accepts (camelCase
keys, enum casing, no leaked timestamps, absence-match, association
round-trip) — is its companion: [`conformance-semantics.md`](conformance-semantics.md).
A spec-diff is blind to those (see #1620), so they live as named RS-rules.

For the runner workflow (CLI, docker, env vars) see
[`tools.md`](tools.md#cross-platform-openapi-parity-check). For the
list of architectural decisions that led to the current design see the
"Cross-generator conformance harness (parity follow-ups)" section in
[`../experience_gathered.md`](../experience_gathered.md).

---

## The conformance gate

The parity harness below compares the servers Loom generates with one another. The **conformance gate** judges a server Loom did not generate — written by hand or by an agent, in any stack — against the model itself. It needs the model, the server's base URL and a harness config; what it needs from the server beyond HTTP is the [harness contract](harness-contract.md). Callers are presented as signed tokens from the gate's own mock OIDC issuer, which the server trusts through its issuer setting; there is no bypass header.

```bash
ddd conform model.ddd --config harness.json --json conformance.json
```

```json
{
  "harnessContract": 6,
  "baseUrl": "http://127.0.0.1:4000",
  "server": {
    "command": "./bin/server",
    "env": { "PORT": "4000", "OIDC_ISSUER": "{issuer}", "OIDC_CLIENT_ID": "{clientId}", "OIDC_AUDIENCE": "{audience}" }
  }
}
```

#### Against a generated stack

The gate also judges the node stack Loom generated. The API has to trust the
gate's issuer instead of the development Keycloak, and has to reach it, so add a
compose override beside `docker-compose.yml` (`network_mode: host` needs Linux):

```yaml
# conform.compose.yml
services:
  db:
    ports: ["5432:5432"]
  api:
    network_mode: host
    ports: !reset []
    environment:
      DATABASE_URL: "postgres://api_runtime:api_runtime@127.0.0.1:5432/api"
      MIGRATOR_DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/api"
      OIDC_ISSUER: "${OIDC_ISSUER}"
```

```json
{
  "harnessContract": 1,
  "baseUrl": "http://127.0.0.1:3000",
  "issuer": { "port": 9400, "audience": "<OIDC_AUDIENCE in docker-compose.yml>" },
  "server": {
    "command": "docker compose -f docker-compose.yml -f conform.compose.yml up api",
    "env": { "OIDC_ISSUER": "{issuer}" },
    "readyPath": "/ready"
  }
}
```

Build the images first (`docker compose build`), and run
`docker compose down -v` afterwards.

The gate starts its issuer, starts the server when the config names `server.command` (with the issuer's URL in the variables the config names), runs every probe, and stops both. Exit 0 when every binding tier passes, 1 on a binding failure, 2 when it cannot run.

### The model's own tests

```bash
ddd conform model.ddd --config harness.json --suite skeleton/tests/e2e
```

`--suite <dir>` runs the model's backend `test e2e` blocks (a [skeleton](skeleton.md) bundle's `tests/e2e`, or the `e2e/` project of a generated tree) against the same server, after the probes. Every distinct `as { … }` principal the blocks declare gets one token from the gate's issuer, passed to the suite as `E2E_PRINCIPAL_TOKENS`; a block with no clause runs as `E2E_BEARER_TOKEN`. The report prints each minted principal with the claims its token carries, then the suite's failures; a failed test or a suite that produces no results fails the gate (exit 1). A call to a route that answers a redirect checks its `Location` on the way: a target that is not a same-origin path, the server's own origin or one of the deployable's `origins:` fails the test as an open redirect, whatever the stack. The suite needs `npm install` in `<dir>` first. [Harness contract → tokens for the model's own tests](harness-contract.md#tokens-for-the-models-own-tests).

### The probes

The probes are generated from the plan facts the compiler already keeps — `entrySurface` (every entry with its principal, tenancy stance, gate ladder and mask points), `entryRules` (gates with their source, invariants, references, merge-patch, the concurrency rung) — with request bodies from the reference OpenAPI document (`src/conformance/probes.ts`). Each probe proves one promise of the [register](promises.md), so a failure names the promise it breaks, then the probe as detail:

```text
FAIL P-2 Gates hold
     P028 [requires: Invoice.writeOff requires currentUser.role == agent] POST /api/invoices/{id}/write_off — …
     expected 403, got 204 — POST /api/invoices/0f3…/write_off as R answered 204
```

| Rule | What the probe does |
|---|---|
| `tenancy` | A row one tenant wrote is answered to another tenant (same role) like a missing row: 404 on every entry that loads it, absent from its lists (`total` 0), and unchanged afterwards; a foreign row and a missing row answer the same problem `code`; a create naming another tenant in its body is refused with 400 or 422, where the same create without the field is taken, or writes the caller's tenant; declared reads (handlers, projections) are scanned for the row's values. Shared rows (an aggregate without `tenantOwned`) are read across tenants as a control; a registry row is visible only to the tenant it is. |
| `reference` | A write naming another tenant's row in a `row-tenant` reference is refused with 422, on every write path that takes one (create, update, operation and workflow parameters). |
| `requires` | A caller the gate refuses gets 403 and changes nothing; one it grants passes; a gate that runs before the load refuses an absent id with 403, not 404 (gate order): the row's read gate on a write that addresses a row, which comes before the write gates, and a gate that reads no row on a read or on a write with no read gate. A write is refused by the read gate first, then its own gate. |
| `deny-by-default` | Under `enforcement: denyByDefault`, an ungated read refuses every caller with 403. |
| `invariant` | A create or a merge-patch update that breaks exactly one rule is refused with 422 and stores nothing. |
| `mask` | A caller the mask refuses never sees the value on the by-id read or the list; one it admits does. What a handler, an operation or a workflow answers is the attack sweep's. |
| `authn` | No token, a forged, an expired, a foreign-issuer and a malformed token are each refused with 401. |
| `concurrency`, `merge-patch` | The by-id read sends an `ETag`; a stale `If-Match` answers 409 and a malformed one 400; an update naming one field keeps the others. |

Every probe uses its own tenant claims and principal ids, so probes never see each other's rows and a run needs no reset. A rule the generator cannot turn into requests (a gate outside the predicates it evaluates, an aggregate no operation creates) is listed as **not probed** with the reason. A field a rule holds to a length or a pattern (`name.length > 0`, `email.matches("^[^@]+@[^@]+$")`) is sent a text of the run's own that keeps it. An aggregate that is left with no probe of its tenant isolation, or with none but the sign-in probe, is named on a `NOT CHECKED` line of its own and again on the verdict's line, with what else looked at it: a pass does not cover it. `test/conformance/probe-census.test.ts` keeps the decisions complete: each entry kind, gate rung, mask point and row-scope route has a probe decision, and every rung an entry kind promises is probed or waived with a reason.

### Tiers

| Tier | Binding | Judges |
|---|---|---|
| model | yes | the model's own rules: the probes above except the oracle ones |
| oracle | yes | behaviour beyond the model the owner made binding: optimistic concurrency and merge-patch updates |
| contract | yes | every answer the probes received against the reference OpenAPI document: a declared status, a body matching its schema (id formats, required fields), no `writeOnly` member (a value object's `secret` field) |
| convention | no, reported | Loom conventions a foreign server need not follow: the rule's key in a 422 body, `application/problem+json` on every refusal, an OpenAPI document of its own that describes every success answer as the reference does (a `served document:` note names each place it falls short) |

### Known failures

`--expect-fail <file>` takes a JSON list of `{ "rule": "<statement>", "entry": "<METHOD> <path>", "issue": "#N" }`. A probe that fails as listed is reported `XFAIL` with its issue; one that passes again is a **stale** expectation and fails the gate, so a fixed hole cannot stay excused.

### Proof

`test/conformance/exit-proof.test.ts` is M2's exit check: on the exit model (`tenancy-gated` plus the additions `test/conformance/exit-model.ts` lists), the gate passes the generated node backend and fails each planted leak in `test/conformance/planted-leaks.ts` — a dropped tenant filter, a create that takes the tenant from its body, a missing `requires`, a skipped invariant, a missing gate on delete, a dropped mask, a handler that answers the raw aggregate, a workflow that answers a masked field, an unverified token, a reference to another tenant's row, an ignored `If-Match`, a field lost in an update — naming the rule or the sweep finding each breaks. A second model (`test/conformance/member-model.ts`, a membership tenancy; its file is `test/conformance/exit-proof-member.test.ts`, run beside the first) does the same for gates that read the caller's membership row, which the gate reaches by founding each tenant and inviting its callers ([harness contract → Members of a tenant](harness-contract.md#members-of-a-tenant)).

```bash
LOOM_CONFORMANCE_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm run test:conformance-gate
```

### The gate over the corpus

A gate that fails a correct server is as useless to a team as one that passes a wrong one. `npm run test:conform-corpus` (`test/behavioral/run-conform.mjs`) generates the node backends of every corpus fixture and example, boots each on PGlite behind a port with its own token verifier, and judges it as a foreign server is judged. It needs no Postgres; the broker fixtures need docker.

```bash
npm run test:conform-corpus                              # every model
npm run test:conform-corpus -- field-mask path/to/model.ddd   # by name or file
LOOM_CONFORM_SHARD=1/4 npm run test:conform-corpus      # one of four parts, which together are every model
```

A generated server is taken to be correct, so each failure is a fault of the gate or a bug of the server. A `served document:` note counts as a failure here, because the document of a generated server is the compiler's. What is known to fail is in `test/behavioral/known-conform.json`: a server or contract bug with the issue that tracks it, or an opening the model declares with the reason. The list may only shrink: a failure outside it fails the run, and so does an entry that no longer fails. Findings the attack sweep already lists in `known-leaks.json` are not repeated there.

### The attack sweep

The probes above ask whether each rule the plan knows holds where the plan puts it. The **attack sweep** (`src/conformance/sweep.ts`) asks the opposite question: does anything the model protects get out, or get changed, through any route the app serves. It reads no plan fact, directly or through a helper. The routes come from the app's own served OpenAPI document, plus the route table the app mounts, so a route the document leaves out is attacked too. What must hold comes from the declarations alone (`src/conformance/sweep-facts.ts`): `mask unless`, `secret` and `internal` fields, `is tenantOwned`, `policy` gates, an operation's own `requires`, per field for a write: a changed field must have an operation that writes it and admits the caller.

1. **Seed.** Callers of two tenants, one per combination of the claim values the model's predicates mention, call every write route. Every distinctive value in the database is then a marker: a minted text or number, or a row id. A masked field that got none is given one.
2. **Read.** Every caller, and one with no credential, calls every `GET` with ids of both tenants, and once more naming the other tenant as his operating tenant. Where a header or the path names the tenant, his token's claim names the other one, so a read that asks the claim is caught. A marker he may not see must not appear in the headers or the body of any answer, a refusal's `params` and messages included, nor in an event stream he opened before the seeding.
3. **Ask.** For each `exists` a `criterion` or `retrieval` asks about a read-gated aggregate, one gated row is made to match a row the caller may see. Every `GET` is then called by the callers the gate refuses, with the gated rows there and with them gone. Where the predicate compares a value the caller sends, he sends the gated row's own. An answer that differs tells him of a row he may not read, though it holds no value of it. A finding reads `existence read Booking GET /api/taken`.
4. **Write.** Every caller calls every write route on the first tenant's rows. The whole database is compared before and after each call, whatever the answer was, and put back. Another tenant's row may not change, a stored reference may not name one, a field masked for the caller may not take a value he sent, and a row whose every declared way in refuses the caller may not be created, changed or deleted.
5. **Repeat.** On every write route, a caller of each tenant gets a request through with an `Idempotency-Key`. Every other caller then sends that key, with the same request and, from the other tenant, with one of his own. The app refuses a key it holds for somebody else, which would hide whatever else is stored under the key, so all of it is asked again with the key's row older than any app keeps it. Another caller's key may answer nothing about what was done under it.

Inside a tenant the sweep holds the `policy {}` rules that decide which rows a caller reaches: `allow [write] <level> on X` with its `when`, `own` and `where`, and `deny`. It puts each value a `where` mentions into a row of each tenant, so there is a row the rule closes, and adds a second person per role where a rule asks who created the row. A share (`allow [write] on X as x where exists …`) is evaluated over the share records themselves: the sweep shares one row with a caller, and for each flag the rule asks (`revoked`, `write`) another row but for that flag. Over HTTP a row does not say its tenant, so a share is not judged there, and is reported as not probed. A finding reads `row read Note GET /api/notes`.

The audit trail shows its values as recorded to whoever `policy { read AuditEntry requires … }` admits ([who may read the trail](audit.md#who-may-read-the-trail)). So a masked value is no finding for such a caller where an answer holds it only under an entry's `before` or `after`; the same value anywhere else in the answer, for a caller the line refuses, or from another tenant's row still is.

A marker is visible to a caller as soon as one row he may read carries it in a field he may read, or when he sent it himself. A masked value stays masked wherever a copy of it was stored.

```bash
cd test/behavioral && npm ci && node run-leaks.mjs            # every corpus fixture and example, on node
node run-leaks.mjs field-mask path/to/model.ddd               # by name or file, listing what was not reached
DATABASE_URL=postgres://… LOOM_SWEEP_PERSISTENCE=mikroorm node run-leaks.mjs   # the same apps on MikroORM
```

**With `rowSecurity: on`** ([tenancy.md](tenancy.md#row-level-security--rowsecurity-on)) the same runs prove the second layer; the `row-security` job of `conformance-attack-nightly.yml` runs all but `test:conform-corpus` every night, the sweep on Drizzle alone. Each puts the switch on every context with a tenant's rows, and the app signs in as a login that owns nothing:

```bash
export DATABASE_URL=postgres://…
LOOM_SWEEP_ROW_SECURITY=on npm run test:leaks            # also with LOOM_SWEEP_PERSISTENCE=mikroorm
LOOM_CONFORM_ROW_SECURITY=on npm run test:conform-corpus
LOOM_CONFORMANCE_ROW_SECURITY=on LOOM_CONFORMANCE_DATABASE_URL=$DATABASE_URL npm run test:conformance-gate
LOOM_BH_ROW_SECURITY=on node run-mikroorm.mjs            # in test/behavioral; LOOM_BH_PERSISTENCE=drizzle for the other adapter
```

A planted defect that drops a tenant filter (`stoppedByTheDatabase`) must then find nothing, and every other one must still be caught. One that drops it from deliveries of no tenant is still caught: the policies show such rows to every caller.

MikroORM's driver needs a real Postgres, so that run creates a database per app on the server `DATABASE_URL` names, whose user must be a superuser, and drops it afterwards. Its lists are its own, `known-leaks.mikroorm.json` and `not-reached.mikroorm/`, because the adapter refuses some models the default one renders. A refused model is counted as skipped, and only the default run covers it.

`ddd conform` runs the same sweep after its probes, against the server it judges, and a finding fails the gate:

```text
FAIL P-3 Masks hold
     sweep: mask read Note.secret GET /api/notes/titled/{t}
     A(role=sweep-nobody) read zq… (Note.secret), masked for him — GET /api/notes/titled/zq… answered 200
```

That server has no database the gate may touch, so the run differs from the one on generated apps:

- the routes are those of the reference document and of the server's own `/openapi.json` together. A route only one of them lists is attacked and named, without failing the gate by itself. The server's own is read without a credential, or with the `SCRAPE_TOKEN` the config gives a server the gate starts. A server that serves none is swept from the reference alone, and the report says which it was;
- the state is what the two tenants' own callers can list, with the values the sweep wrote when it created a row. A table no route lists is not watched, and is reported as not probed;
- nothing is put back after a write, so the callers who should be refused go first and the deletes last. Request keys two callers share are not tried, which the report lists as not probed;
- it is not run, and says why, where a claim alone does not admit a caller to a tenant: a membership aggregate, or a `tenant:` named by a header or the path. The last line of the report then reads `sweep: not run (<reason>)`, the JSON carries it as `sweep.run.skipped`, and `ddd verify` leaves the promises the sweep covers `UNTESTED`.

`--expect-fail` takes a finding as `{ "rule": "sweep: mask read Note.secret", "entry": "GET /api/notes/titled/{t}", "issue": "#N" }`.

`test/behavioral/known-leaks.json` lists what the sweep already finds: a leak with the issue that tracks it, or an opening the model declares with the reason. The list may only shrink. A finding outside it fails the run, and so does an entry that no longer shows. `test/behavioral/leaks/` holds one small model per leak shape.

A sweep that stops reaching the generated code finds nothing, which reads as a clean app. So a run over every model ends with the planted defects of `test/conformance/sweep-plants.ts`: one edit to a generated app per kind of finding (another tenant's row, a row no rule opens, a missing gate, a hidden field, an event that streams to every tenant, a request key that answers another caller, …), each of which the sweep must report. `node run-leaks.mjs --planted` runs them alone. `test/conformance/planted-leaks-apply.test.ts` checks in the fast suite that every edit still lands.

Each app reports three counts, and fails when the last two together exceed the first:

- **attacked**: routes some caller got a success from;
- **not reached**: routes that refused every caller, with the closest answer they gave (`refused`, `no row`, `wrong state`, `input`, `failed`). `test/behavioral/not-reached/` lists each by name, one file per model, and is exact: a route that joins or leaves fails the run until the file says so (`LOOM_NOT_REACHED_UPDATE=1` rewrites it). A `policy { deny … }` or a gate nobody passes lands here by design;
- **not probed**: declarations the sweep cannot judge, with the reason: a hidden field that carries no marker (a `bool`, an enum), a predicate outside the evaluator, tenancy on the parts of an aggregate a share opens, the write gates of an aggregate an event-driven body also writes.

Where a handler enters the tenant a field of its request names (`with currentTenant = cmd.org { … }`), the sweep names each of its two tenants there. What the block writes belongs to the tenant entered, and that tenant's rules are asked of the caller as he is there: the same claims, and no role where a membership gives it. What a successful answer shows of that tenant is the model's own disclosure; a refusal may show nothing of it.

A route the served document asks sign-in for never answers the anonymous caller, whatever the answer says. This holds a written path and a pattern it also fits (`/notices/private` beside an open `/notices/{id}`) each to its own rule (`test/behavioral/leaks/route-pairs.ddd`); where the open one is listed first it may be the one that answers.
<!-- gate: `test/conformance/sweep.test.ts` -->

A `File` field is attacked too. The sweep uploads a text file of its own for each such field and row, then asks for it as every caller: the text inside counts as a value of the field that names the file. It also has a caller who may not read a file (another tenant's, behind a read gate, on a row a rule closes to him, or masked for him) name it in a row of his own, which would open it to him wherever a download is scoped by the row. A file no row names belongs to nobody, and is not judged.

A route the app mounts and its document leaves out fails the run too, unless the list names it. A count that includes another tenant's rows, and a value computed from a masked one, carry no marker and are not seen; the list names these gaps, and every run prints them.

## Architecture

| Component | Path | Role |
|---|---|---|
| Pure diff helpers | `test/_helpers/openapi-normalize.ts` | `diffSpecs(ref, other) → ParityDiff` plus per-dimension extractors |
| Helper unit tests | `test/_helpers/openapi-normalize.test.ts` | One describe block per dimension; fast-suite covered |
| E2E runner | `test/e2e/e2e.test.ts` (parity test) | Generates the showcase once per backend, boots each as its own docker compose stack in turn, fetches its served `openapi.json`, calls `diffSpecs` against the reference and for each pair |
| CI workflow | `.github/workflows/conformance-parity.yml` | Per-PR job that runs the e2e parity check in **strict mode** (`LOOM_E2E_STRICT_PARITY=1`) |

The diff is one pure function plus a small e2e wrapper. Every dimension
has unit-test coverage in the fast suite; the e2e wrapper only owns
the docker-compose fetch.

### Reference diff

The harness compares each of the five served documents against its
deployable's **reference contract**, `contracts/<deployable>.openapi.json`,
which phase ⑨ renders from the same plan facts the backends render their
routes from (`src/system/openapi.ts`).  The reference is the same whichever
platform serves the api, so a backend that answers differently from it is
the one that drifted.  Two backends that both match the reference agree
with each other, so the five reference pairs are the whole check; a
contract change two backends ship in lockstep fails both pairs.  The
reference declares auth (a 401 on every protected operation, the
operating-scope 403), as node does; the other backends do not yet, and a
dated waiver (`test/_helpers/openapi-auth-waiver.ts`) covers exactly that
difference.

Java's spec is springdoc-inferred from source metadata
(`src/generator/java/emit/openapi-docs.ts`): `@ApiResponse` per method for
the success status and RFC 7807 error responses, `@Operation` for a workflow
start's operationId, `@RequestBody` naming a param-less command's
empty request, `@Schema(requiredProperties)` on records,
`@Schema(enumAsRef = true)` on enums, and schema-only types for the problem
body and an operation-return union's split. Each diff dimension is
strict-asserted for Java like every other backend.

---

## The dimensions

| Dimension | Helper | What it catches |
|---|---|---|
| Ops set | `collectOps(spec)` | Operations declared on one side but not the other (added / removed routes) |
| Response cardinality | `collectResponseShapes(spec)` | Per-op `array` vs `object` vs `nullable` drift on 2xx responses |
| Schemas set | `schemaNames(spec)` | Component schemas declared on one side but not the other (new / removed DTOs) |
| Per-schema fields | `fieldSet(spec, name)` | Property-name drift on a shared schema (e.g. `created_at` vs `createdAt`) |
| Per-schema required | `requiredSet(spec, name)` | A field flipping `required → optional` on one side |
| Per-property type | `propertyTypeDiffs` | Same-name field with a different JSON type on each side (e.g. `string` vs `integer`) |
| Per-property format | `propertyFormatDiffs` | Same field/type, different `format:` (e.g. `date-time` vs none) |
| Path-param types | `pathParamSignatures(spec)` | Same URL shape, different `{id}` schema (e.g. `string` vs `string:uuid`) |
| Query params | `queryParamDiffs` | Query-parameter set / type drift on a shared op |
| Request-body refs | `requestBodySchemas(spec)` | An op pointing its body at a different component schema (e.g. `CreateProductRequest` vs `UpdateProductRequest`) |
| Response-body refs | `responseBodySchemas(spec)` | Same cardinality, different element schema (e.g. `array<ProjectResponse>` vs `array<ProjectListItem>`) |
| OperationIds | `operationIds(spec)` | Same op declares a different `operationId` per backend — breaks codegen consumers (NSwag, openapi-generator) |
| Enum value-sets | `enumValueDiffs` | A shared enum schema with a different value-set per backend |
| Error responses | `errorResponseDiffs` | Per-op 4xx/5xx error-response drift |

Each dimension follows the same shape in `ParityDiff`:

- Set-style dimensions return `onlyRef` / `onlyOther` arrays
  (`onlySchemasRef` / `onlySchemasOther`, `onlyRef` / `onlyOther` for ops).
- Per-op / per-schema dimensions return a single
  `<dim>Diffs: string[]` of human-readable lines on the intersection
  (`fieldDiffs`, `requiredDiffs`, `cardMismatches`, `paramTypeDiffs`,
  `requestBodyDiffs`, `responseBodyDiffs`, `operationIdDiffs`).

`isCleanDiff(diff): boolean` returns true iff every dimension is empty.

---

## Filtering

### Infrastructure paths

`isInfraPath(p)` in `openapi-normalize.ts` excludes endpoints from the
diff that aren't part of the public contract:

```ts
return p === "/health" || p === "/ready" || p === "/openapi.json" || p.startsWith("/swagger");
```

Why each is excluded:

- **`/health` + `/ready`**: k8s probes. .NET's `app.MapGet` auto-registers
  them in the OpenAPI document; Hono uses raw `app.get(...)` and skips
  registration; Phoenix's OpenApiSpex emitter doesn't surface them.
  Same runtime behaviour, different doc surface — not a real divergence.
- **`/openapi.json`, `/swagger/*`**: spec-serving endpoints. Each backend
  exposes its spec at a different framework-canonical path; the harness
  fetches them by path anyway.

### Framework-noise schemas

`schemaNames(spec)` filters Swashbuckle's auto-emitted error envelopes
(`ProblemDetails`, `ValidationProblemDetails`,
`HttpValidationProblemDetails`) — these surface in the .NET spec even
when the application never references them. Filtering keeps the parity
diff focused on app-authored contracts.

### Provenance fields

`fieldSet(spec, schemaName)` filters keys ending in `_provenance` — the
lineage companion key a provenanced field carries beside its value.
Lineage is runtime data rather than part of the declared contract, so the
diff leaves it out and compares only the fields the model declares.

### Temporary drop-in tolerances (tracked)

Two relaxations in `schemaNames` / `schemaRefName` are **interim** — they
let the gate stay green while the generators are brought up to the full
drop-in surface. Each is annotated in `test/_helpers/openapi-normalize.ts`
with the tracking issue and removed once the generator work lands:

- **#705 — named list-response wrapper.** Hono/Phoenix emit a named
  `<Agg>ListResponse` component; .NET inlines `array<element>`. Until .NET
  emits the wrapper, `isListWrapperSchema` filters it from `schemaNames`
  and `schemaRefName` resolves the named wrapper down to `array<element>`.
- **#706 — shared RFC 7807 `ProblemDetails` error body.** .NET is 7807-
  native; Hono emits an `ErrorResponse` envelope and Phoenix emits no
  error body. Until both emit `ProblemDetails`, the error-body schema is
  filtered. (Note: the `.NET`-only `ValidationProblemDetails` /
  `HttpValidationProblemDetails` validation envelopes stay filtered even
  after #706 — they have no cross-backend counterpart.)

### Strict gating

Every reference pair (`reference↔hono`, `reference↔dotnet`, `reference↔phoenix`,
`reference↔python`, `reference↔java`) hard-fails
under `LOOM_E2E_STRICT_PARITY=1` (the `conformance-parity.yml` job). #707
brought .NET byte-identical with Hono; #716 brought Phoenix in line (named
enum schemas, `{id}` create response, bare-array views, request-bool
optionality); Java's spec gaps (response cardinality, RFC 7807 errors, enum
components, required sets, operationId suffixes) are closed by springdoc
source metadata, so the gate is strict for every pair.

---

## Report-only vs strict mode

```bash
# Default (local): diffs log as console.warn, test passes either way
LOOM_E2E=1 npm run test:e2e

# CI default (`conformance-parity.yml`): each diff is a hard assertion
LOOM_E2E=1 LOOM_E2E_STRICT_PARITY=1 npm run test:e2e
```

The flag's role in `e2e.test.ts`:

```ts
if (STRICT_PARITY) {
  expect(diff.onlyRef,        `ops only on ${refName}`).toEqual([]);
  expect(diff.onlyOther,      `ops only on ${otherName}`).toEqual([]);
  expect(diff.cardMismatches, `cardinality drift`).toEqual([]);
  // ... one assertion per dimension
}
```

Local devs running `npm run test:e2e` see the divergence list as warnings;
CI fails the PR. This split is intentional — gradual rollout of a new
dimension can ship in REPORT mode first (no PRs blocked) and flip to
strict once the showcase divergences are closed.

---

## Reading a divergence report

A typical report-mode failure (or strict-mode test message) looks like:

```
[parity] hono ↔ phoenix divergence (finding):
  ops only on phoenix: [ 'GET /builds/:id', 'GET /projects/:id' ]
  ops missing on phoenix: [ 'GET /builds/{id}', 'GET /projects/{id}' ]
  fields: [
    'ProjectResponse: only-hono=[createdAt,externalId] only-phoenix=[created_at,external_id]'
  ]
  path-param types: [
    'GET /builds/{id}: hono=[string:uuid], phoenix=[string]'
  ]
```

How to triage:

1. **Read the pair header.** `hono ↔ phoenix` means Phoenix differs from
   Hono. Each pair runs independently — a clean `hono ↔ dotnet` plus a
   dirty `hono ↔ phoenix` localises the bug to Phoenix.
2. **Look at the dimension.** Each label corresponds to one
   `ParityDiff` field. Mismatched paths (`:id` vs `{id}`) are usually
   spec-syntax bugs in the emitter. `fields:` drift is usually a casing
   issue. `path-param types:` is a missing `format:` on the schema.
3. **Check the experience log.** `experience_gathered.md` documents the
   common categories from past divergences (snake_case vs camelCase
   wire keys, `:id` vs `{id}` path-template syntax, protocol-collision
   class).

The harness gives you the divergence shape; the emitter (the relevant
`src/generator/<platform>/*` file) is where the fix lives.

---

## Adding a new dimension

Checklist:

1. **Helper.** Add an extractor in `openapi-normalize.ts`. Pure
   function, `Map<key, value>` shape, takes an `OpenApiSpec` and
   returns the per-op or per-schema slice you want to diff. Filter
   infra paths via the existing `isInfraPath` guard.

2. **`ParityDiff` field.** Add the diff slot to the interface. Use a
   string-array carrying human-readable lines (`"<key>:
   <ref>=<refValue>, <other>=<otherValue>"`), consistent with the
   other dimensions.

3. **`diffSpecs` body.** Compute the new dimension on the
   **intersection** of keys present on both sides. Don't double-count
   — if a key is missing on one side, it belongs in
   `onlyRef`/`onlyOther`/`onlySchemas*`, not in your new diff.

4. **`isCleanDiff` conjunction.** Add `&& diff.<newDim>.length === 0`.

5. **`e2e.test.ts` logging + strict assertion.** Inside the pair loop:

   ```ts
   if (diff.<newDim>.length) console.warn("  <label>:", diff.<newDim>);
   // and
   if (STRICT_PARITY) {
     expect(diff.<newDim>, `<dim> drift (${pair})`).toEqual([]);
   }
   ```

6. **Unit tests.** Add a describe block in
   `test/_helpers/openapi-normalize.test.ts` covering:
   - Extraction on the happy path
   - Extraction on the empty / missing-clause path
   - `diffSpecs` flags drift between two synthetic specs
   - `diffSpecs` stays clean when the dimension agrees

7. **Update the all-clean `diffSpecs` test** to assert the new field
   is `[]` when specs agree.

8. **Update this doc's dimensions table** with the new entry.

Run `npx vitest run test/_helpers/openapi-normalize.test.ts` to verify
the unit tests pass before opening a PR; the e2e job will exercise the
new dimension on real specs once docker-compose boots.

---

## What the harness can't catch

The diff operates on the **emitted OpenAPI documents**, not on the
actual runtime behaviour. Things that slip through:

- **Wire-shape vs spec mismatch within one backend.** If Phoenix's
  `defimpl Jason.Encoder` outputs `createdAt` but its OpenApiSpex spec
  declares `created_at`, the harness sees no divergence (it only
  compares spec to spec). Caught instead by the per-backend wire
  contract: `<outdir>/contracts/<deployable>.openapi.json` from
  `src/system/openapi.ts`, diffed by `ddd diff` (`src/system/openapi-diff.ts`).

- **A backend that does not implement its own published spec.** The
  same blind spot, one level up: if every backend's spec agrees, the
  diff is clean *even when a router serves something else entirely*.
  This is not hypothetical — vanilla Phoenix advertised
  `POST /orders/{id}/update` while its router served
  `PATCH /orders/:id`, and answered that route with `200` + the
  serialized aggregate where its own spec (and the other four backends)
  said `204 No Content`. Both were invisible here, and to every
  spec-derived client.

  Caught instead by **`test/generator/<backend>/api-surface-render.test.ts`**, which
  compares `deriveContextOperations` against what each backend's
  **router / controller source actually declares** — the bytes a
  request is matched against, plus the success body resolved
  structurally from the emitted DTO — for Python, Java, .NET and
  Elixir. (Hono is pinned the same way by `api-surface.test.ts`.) It is
  a per-PR vitest gate, so it costs no boot. Anything that needs a real
  request/response pair still belongs to the behavioral wire-golden
  differential.

- **A dimension whose feature no fixture exercises.** The harness boots ONE
  system (`examples/showcase.ddd`), so a dimension can be present, correct,
  and permanently silent. The `errorResponses` dimension compares per-op
  4xx sets and still missed python + java omitting the `when`-gate
  `Disallowed` 409 from their published contracts — because showcase has no
  `when`-gated operation anywhere (every op there uses `requires` +
  `precondition`). Adding a dimension is only half the work; something has
  to exercise the feature it compares. The per-PR
  `test/generator/<backend>/api-surface-render.test.ts` now covers the aggregate route
  surface (paths, success-body shapes, error statuses) on a fixture built to
  carry the gaps — `when` gate included.

- **Header / query parameter drift.** The current `pathParamSignatures`
  helper filters to `in: "path"` parameters. Query / header parameters
  ARE part of the contract but currently invisible. A future dimension
  could add them.

- **Error response shapes (4xx / 5xx).** `collectResponseShapes` /
  `responseBodySchemas` only consider 2xx. Error-envelope drift is a
  real contract divergence; not yet covered.

- **Auth / security scheme declarations.** `components.securitySchemes`
  is ignored.

- **OpenAPI `tags`.** Not currently compared.

If you spot a real backend drift the harness misses, the fix is
usually: add a dimension (per the checklist above), let it land in
REPORT mode, fix any divergences it surfaces, then flip strict.

---

## Related docs

- [`tools.md#cross-platform-openapi-parity-check`](tools.md#cross-platform-openapi-parity-check)
  — runner workflow, docker-compose orchestration, env vars
- [`generators.md`](generators.md) — per-platform feature reference
  (what each backend actually emits)
- [`../experience_gathered.md`](../experience_gathered.md) — the
  "Cross-generator conformance harness (parity follow-ups)" section
  documents the layered failures the harness surfaced and why each
  dimension exists
