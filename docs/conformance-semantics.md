# Loom — Runtime-Semantics Conformance

> **Status:** v1 (2026-07-04). Seeded from the #1620–#1660 wire-parity sweep.
> The rule registry is machine-readable at
> [`test/conformance/semantics-rules.ts`](../test/conformance/semantics-rules.ts)
> and pinned by `test/conformance/semantics-rules.test.ts`. This doc is the
> human-readable companion — when the two disagree, the registry (and the code
> it points at) wins.

## Why this exists — the gap the structural gate can't see

Loom already has a **structural** cross-backend contract:
[`docs/conformance.md`](conformance.md) diffs every backend's emitted **OpenAPI
spec** (operations, operationIds, schema names, field names, required sets,
enum value-sets, path-param types, RFC 7807 error *shape*) and asserts
drop-in-client equality.
The reference OpenAPI document (`src/system/openapi.ts`) is what each
backend's served spec is compared against.

That contract is **structural, and deliberately casing-tolerant** — it compares
the *shape* of the spec, not the *values a running backend actually returns*.
So an entire class of drift sails straight through it:

> #1620, in the fixer's own words: *"Two runtime bugs the showcase 5-backend
> behavioral run surfaced on the vanilla Phoenix backend — **the OpenAPI
> spec-diff was blind to both.**"*

The evidence that this is the repo's dominant live bug-source: **~40% of the
last 50 commits are `fix:`, and the majority are Elixir wire-parity chases**
(#1620, #1622, #1626, #1628, #1632, #1633, #1636, #1639, #1660 …) — code that
compiled green, passed the structural parity gate, and **failed on a runtime
round-trip**. Each was found late (nightly docker `conformance-full`, or by
hand), not per-PR, because the only per-PR behavioral round-trip runs for
**Hono/node** (`test/behavioral/`, single-backend by construction).

This document names those runtime guarantees as **RS-rules** so that:

1. Each past fix becomes a *named, provenance-linked* contract clause, not
   tribal knowledge buried in a commit.
2. The next regression is **"RS-N violated,"** reviewable against a spec,
   instead of a fresh archaeology dig.
3. There is a single target for the enforcement work (the per-PR behavioral
   tier), so the rules move from *documented* to *gated*.

**Scope boundary.** `conformance.md` owns the **spec** (what a client binds
against). This doc owns the **runtime values** (what a booted backend actually
sends and accepts over that spec). A rule belongs here only if a structural
spec-diff cannot catch its violation.

## How a rule is enforced (the tiers)

| Tier | Mechanism | Runs | Catches |
|---|---|---|---|
| **T0 static** | assert a property of *emitted source* across all 5 backends (`test/conformance/*`) | per-PR, no docker | rules whose violation is visible in generated code |
| **T1 behavioral (node)** | boot the Hono deployable on PGlite, round-trip (`test/behavioral/`) | per-PR, no docker | any runtime rule — but only proves **node** |
| **T2 behavioral (per backend)** | one `behavioral-e2e-<backend>.yml` leg per backend (python, dotnet, java, elixir) plus the dapper and mikroorm persistence adapters (`test/behavioral/run-<backend>.mjs`): boots the generated backend on a `services: postgres` sidecar and HTTP-dispatches the same emitted api e2e | per-PR (path-filtered) | the actual cross-backend drift the RS-rules describe |
| **T3 full** | 5-backend docker round-trip (`conformance-full.yml`) | nightly / label | everything — but too slow to be the per-PR net |

The RS-rules below tag each with the **lowest tier that can gate it today**.
The T2 column runs per-PR, so casing/casting/association rules are caught
before they land on `main`.

---

## The rules (v1)

Each rule: the guarantee, the `.ddd` trigger, the observable wire behavior,
the conforming backends, and the fix that established it.

### RS-1 · Wire keys are camelCase, both directions
- **Guarantee.** Response bodies serialize field keys in **camelCase**
  (`commitSha`, `startedAt`, `externalId`). Inbound request bodies are
  **accepted in camelCase** and normalized to the backend's storage casing
  *before* persistence — a multi-word field must never be silently dropped.
- **Trigger.** Any aggregate with a multi-word field (`commitSha: string`) on
  create/update.
- **Observable.** `POST {"commitSha":"…"}` persists `commit_sha` and reads back
  `{"commitSha":"…"}`. A backend that casts snake atoms against verbatim
  camelCase keys drops the field → spurious `422 validate_required`.
- **Conforms.** node, dotnet, java, elixir. **Targets:** python: an explicit-route body model declares `customer_id`,
  so the camelCase key is refused (#4211).
- **Provenance.** #1620 (elixir `normalize_keys/1` in `base_changeset`),
  #1632 (nested relational changesets), #1636 (document schemaless changeset).
  Elixir was the last to conform; the JS/EF/JPA/Pydantic layers were camelCase
  natively. Tier: **T1** (single-word fields hid this on node — needs a
  multi-word round-trip).

### RS-2 · Enum values use declared casing on the wire
- **Guarantee.** An enum value declared `Passed` serializes and casts as
  `"Passed"` — never a backend-idiomatic re-casing (`passed`, `PASSED`).
- **Trigger.** `enum BuildState { Passed, Failed }`; a field of that type on a
  create body.
- **Observable.** `POST {"buildState":"Passed"}` → `201`, reads back
  `"Passed"`. A backend that snake-cases enum storage values returns
  `422 "is invalid"`.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** #1622 (Ecto.Enum was snake-casing `:passed` vs the declared
  `"Passed"`). Tier: **T0** — gated per-PR by
  [`test/conformance/enum-casing-parity.test.ts`](../test/conformance/enum-casing-parity.test.ts)
  (the emitted enum definition fixes the wire value, so no boot is needed).

### RS-3 · No persistence-internal columns leak to the wire
- **Guarantee.** Framework/storage bookkeeping — `inserted_at`/`updated_at`,
  soft-delete flags, internal jsonb envelopes — never appears in a response
  unless it is a **declared** field. The response key-set equals `wireShape`.
- **Trigger.** Any read of a `softDeletable`/`timestamped` aggregate, or any
  backend whose ORM auto-stamps timestamps.
- **Observable.** `GET` returns exactly the `wireShape` keys — no
  `inserted_at`, no `updated_at`.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** §14 sweep, #1628 (`wireShape`-driven serializer replacing a
  `Map.from_struct` leak). Tier: **T0** — gated per-PR by
  [`test/conformance/wire-no-leak-parity.test.ts`](../test/conformance/wire-no-leak-parity.test.ts)
  (asserts the framework-timestamp leak signature is absent at each backend's
  wire-serialization site).

### RS-4 · Declared temporal fields round-trip
- **Guarantee.** A declared `createdAt`/temporal field submitted on create is
  **cast and persisted**, not dropped or clobbered by an ORM auto-value, and
  reads back equal.
- **Trigger.** An aggregate declaring `createdAt: instant` with an explicit
  create.
- **Observable.** `POST {"createdAt":"2026-01-01T00:00:00Z"}` reads back the
  same instant, in the canonical `…00Z` wire form (trailing zero fractional
  seconds trimmed) across every backend.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** #1626 (cast declared `createdAt` + preload insert
  associations); RST-9 (canonicalize the .NET instant wire form — trailing zero
  fractional seconds trimmed to `…00Z`, matching node/python/java). Tier: **T1**.

### RS-5 · Union-variant absence match is a presence check everywhere
- **Guarantee.** A union-find variant `match` against an absent/nullable
  subject lowers to a **nullable-subject presence ternary**
  (`subjectShape:"absence"`) on all five backends — not a type-tag comparison
  that only one backend's representation supports.
- **Trigger.** `find one X or absent` feeding a `match { X => … | absent => … }`.
- **Observable.** The absent arm is taken when the row is missing, identically
  across backends.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** #1631 (S2: absence match → nullable-subject ternary +
  per-backend `absenceCheck` leaf). Tier: **T0** — gated per-PR by the absence-shape
  describe in `test/generator/variant-match-render.test.ts`, which pins each
  backend's presence-check rendering (`result == null`, `is None`, …) and
  forbids a discriminator probe or native type switch; the
  `union-find-absence` corpus fixture exercises it behaviorally.

### RS-6 · Boolean create defaults materialize at the wire boundary
- **Guarantee.** A field declared `active: bool = true`, **omitted** on create,
  arrives `true` — the default is applied at the wire projection, not left to a
  zero-value `false`/`null`.
- **Trigger.** `active: bool = true`; a create body omitting `active`.
- **Observable.** `POST {}` (no `active`) reads back `{"active":true}`.
- **Conforms.** node, dotnet, java, python, elixir. .NET binds the declared
  value as a create-record positional default (`bool Active = true`), Phoenix
  as an Ecto schema default plus a changeset `put_default(:active, true)`; both
  are pinned statically by `test/conformance/create-input-default-parity.test.ts`
  and behaviourally by the `field-defaults` corpus case, whose e2e asserts
  `read.active` is `true` after a create that omits it and whose wire golden
  (`test/behavioral/wire-golden/field-defaults.json`) is recorded on all seven
  wire-gated legs with no skip or waiver.
- **Provenance.** July full-code-review finding B14; Java closed by RST-10. Tier:
  **T1** — gated per-PR on every backend's behavioral leg. The python behavioral gate **found and closed** a real parity bug here:
  the FastAPI create model hardcoded `active: bool = False` (the zero value)
  instead of the declared default; fixed by rendering the field's lowered
  `default` expr in the create request field (`routes-builder.ts`). Java (RST-10)
  hit the same class — the Spring create record made the defaulted field a
  required primitive and 400ed on an omitted key; fixed by boxing the create-DTO
  component and materializing the declared default in the request→domain mapping
  (`emit/dto.ts` + `emit/service.ts`).

### RS-7 · Value-object subfields survive a storage round-trip
- **Guarantee.** A value object rehydrates from storage — whatever its column
  layout — so that subfield reads and wire serialization neither crash nor drop:
  the VO reads back with all subfields.
- **Trigger.** `valueObject Cost { amount: decimal, currency: string }` as an
  aggregate field.
- **Observable.** `GET` returns the nested `{"amount":…,"currency":…}`; a
  subsequent op reading `self.price.amount` does not raise.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** #1660 (VO subfield reads + wire serialization crash on
  jsonb-loaded VOs). Tier: **T1**.

### RS-8 · Associations persist and preload on round-trip
- **Guarantee.** Nested relational parts and `X id[]` ref-collections mutated
  via an op (`lines += …`, `members += t`) **persist through the association**
  (preload / `put_assoc` / cascade), and read back — no in-memory projection
  that silently omits the join write.
- **Trigger.** An op mutating a containment or ref-collection.
- **Observable.** After the op, `GET` nests the added child / lists the added id.
- **Conforms.** node, java, python, elixir. **Targets:** dotnet: an EF owned entity cannot move between owners, so
  rebuilding a contained part deletes the notes it holds (#4136).
- **Provenance.** §11c, #1626 (preload insert associations), DEBT-03 tail
  (vanilla returning-op `put_assoc`). Tier: **T1**.

### RS-9 · Error bodies converge on RFC 7807 with the 400/422 split
- **Guarantee.** Validation failures return `application/problem+json` (RFC
  7807); a malformed/unparseable body is `400`, a well-formed body the
  model's rules refuse is `422`. An aggregate `invariant` an operation body
  breaks is not the request's fault: see RS-15. The *wire shape* of the problem body is identical
  across backends (per-field errors in the same envelope).
  The guarantee covers the faults the **framework** raises too — an unknown
  path, a verb a path does not serve, an unreadable body. Those never reach an
  emitted arm, which is exactly why they drifted: measured on booted backends,
  `PUT` against a POST-only route answered `404 text/plain` (node), `405
  application/json` (python), `405` with *no body* (dotnet), `500
  problem+json` (java) and `404 application/json` (elixir) — five shapes,
  three statuses, and one backend calling a client's typo a server fault.
  Each backend now routes framework faults through the same responder its
  domain arms use.
- **Trigger.** A create violating an invariant, a create with a malformed body,
  and a request the framework refuses before any handler runs.
- **Observable.** Same status + same problem-body shape (`type: about:blank`,
  `application/problem+json`) on every backend, whichever layer refused.
- **Conforms.** node, dotnet, java, python, elixir.
- **A value object refused INSIDE a body is the domain floor, with one
  `errors[]` entry (M-T5.1).** A value object a body builds (`qty := Qty { value:
  n }` in an operation or a workflow block) refuses at its constructor rather
  than at the request schema, so there is no request member to point at.  It
  answers the domain-floor status and title, the rule's message as `detail`,
  and ONE `errors[]` entry `{pointer: "", message, code?}` — `code` only for a
  named rule.  Before this node/.NET/java/python answered the bare domain
  floor (no `errors[]`, no `code`) and elixir did not check the value at all
  (the op persists through `force_change`, which runs no validator — `resize(0)`
  answered 204 and stored `{"value": 0}`).  Pinned by the `vo-invariant-in-body`
  wire golden; runtime-proven on node and python (booted, golden-matched; each
  mutation-proved by disabling that backend's answer, which the golden then
  reports as `$.errors` absent), compile-checked on .NET / java / elixir.  A
  UNNAMED rule is compiled but not in the golden: its text is each
  backend's derived default, and elixir's value-object carrier is Ecto's native
  chain — the same split the wire layer has for an unnamed rule.
- **A wrong verb is `405` everywhere, with `Allow`.** This was briefly recorded
  here as a known divergence — node and elixir answering `404` because "hono and
  phoenix route on (method, path) as one key, with no method-not-allowed concept
  to hook". That premise was wrong. Both routers expose the lookup:
  `app.router.match(method, path)` on hono, `Phoenix.Router.route_info/4` on
  phoenix. Neither was unable to tell a method mismatch from a missing path;
  neither was asked. Both now probe the other verbs on a miss and answer `405`
  with an `Allow` header, which is the machine-readable half of RFC 9110
  §15.5.6 — a caller learns to fix the verb rather than the URL.
- **Provenance.** #1620 (hardened changeset-error renderer), the two-tier
  400/422 model dispositioned in `generated-code-review-2026-06-30.md`. Tier:
  **T1** (structural envelope is T0 via the spec; the 400-vs-422 *routing* is
  runtime). The framework half is gated per-PR twice over:
  `test/conformance/framework-error-contract-parity.test.ts` pins the SEAM each
  backend installs, and the M-T9.11 wire golden now carries three
  **framework-fault probes** per case — a wrong verb, an unknown path, an
  unreadable body — issued through each runner's dispatch chokepoint, so the
  RESPONSE is compared byte-for-byte on five booted backends. The static gate
  existed because the emitted suites only request what the API serves; the
  probes remove that limitation rather than work around it.

### RS-10 · Rehydration trusts the store — invariants guard transitions only
- **Guarantee.** Reading a persisted row never re-runs the aggregate's
  invariants: reconstituted state was valid when stored, and invariants gate
  *transitions* (`create` + every mutating operation), not loads. Tightening
  an invariant must not make pre-existing rows unreadable — the fix-it path
  (load → repair via an operation) stays open.
- **Trigger.** An aggregate with an invariant; a stored row that predates a
  tightened invariant is read back (`GET`/`findAll`), then repaired.
- **Observable.** The read returns the row (no 500); `create` with the same
  state and a mutator leaving the invariant violated both still fail.
- **Conforms.** node, dotnet, java, python, elixir. node and python construct
  domain objects on load, so their repositories hydrate through the
  non-asserting `_rehydrate` (the asserting `_create` stays the domain-side
  construction path — in-op part builds use it); .NET/Java materialize via
  EF/JPA and elixir loads Ecto structs, which never ran invariants on load.
- **Provenance.** `generated-code-ddd-review-2026-07.md` §S6. Tier: **T0** —
  gated statically per-PR by
  `test/conformance/rehydration-trust-parity.test.ts`.

### RS-11 · A created `optimisticallyConcurrent` aggregate reads back at version 1
- **Guarantee.** A freshly-created `optimisticallyConcurrent` aggregate reads back with
  `rowVersion` = **1** — the canonical value, fixed by the capability declaration
  `token rowVersion: int = 1` (`src/macros/prelude.ts`), mirrored to
  `row_version INTEGER NOT NULL DEFAULT 1`.
- **Trigger.** An `optimisticallyConcurrent` aggregate created via `POST`, then read.
- **Observable.** Every backend now reads back `1`. node stamps `version = 1`
  in its versioned save *and* (since M-T6.63) seeds it in the factory too, so the
  in-memory aggregate no longer reports `0` while the row it wrote says `1`;
  elixir carries the Ecto `field :version, :integer,
  default: 1`; dotnet/java/python originally seeded `0` — a `token` field is
  dropped from the create body, so the ORM inserted the persistence-layer zero
  and the DB `DEFAULT 1` never fired. The fix seeds the field's `= 1` IR default
  in each domain `create` factory (`constructionSeededFields`,
  `src/generator/construction-default.ts`), which is persistence-agnostic —
  every create path flows through the factory (EF/Dapper/document, JPA, SQLAlchemy
  `aggregate.version`). Java's `version` was mapped `@Version` at the time, which
  keeps the factory's non-unsaved value; RS-20 later made it a plain column driven
  by an explicit guarded bump, and a create — matching no row — still carries the
  factory's `1`.
  (A cautionary case: the differential found the *divergence*, but the oracle
  came from the spec — the `= 1` declaration — not the three-backend majority.)
- **Conforms.** node, dotnet, java, python, elixir. (dotnet/java/python fixed +
  runtime round-trip verified — created `optimisticallyConcurrent` aggregate reads back
  `version: 1` on a real postgres boot.)
- **Provenance.** M-T9.11 differential (run 30277275068, PR #2220);
  `src/macros/prelude.ts` `versioned = 1`. Fixed by M-T6.11. Tier:
  **behavioral**.

### RS-12 · Money wire scale is consistent across backends
- **Guarantee.** A money-typed field serializes at a FIXED scale of **4**
  decimal places on every backend's wire — the canonical `NUMERIC(19,4)` money
  storage scale (`MONEY_WIRE_SCALE`, `src/generator/money-scale.ts`). `12.5`,
  `12.50`, and `12` all read back as `"12.5000"`, `"12.5000"`, `"12.0000"`.
- **Trigger.** A money field on the wire — stored (`subtotal`), derived
  (`derived floor: money = money("0.00")` → `"0.0000"`), OR **aggregated**
  (a query-time projection's `sum`/`max`/`min` over a money column, and the
  zero it reads over an empty table → `"0.0000"`, not `"0"`).
- **Observable / decision.** Owner decision (2026-07-27, refined 2026-07-28
  from a live 5-backend probe): **fixed scale 4**, not "preserve the submitted
  scale." The backends could not agree on a value scale — node's decimal.js
  `.toString()` normalizes trailing zeros (`"12.5"`), dotnet/java echoed the
  as-parsed scale (`"12.50"`), python's `NUMERIC(19,4)` quantized stored money
  to `"12.5000"` but a DERIVED money still stringified at its literal scale
  (`"0.00"`) — and node *cannot* echo a submitted scale at all (decimal.js
  normalizes at parse time). A fixed scale is the only representable consistent
  choice, and 4 (the storage scale) is the lossless one. Each backend now
  quantizes money half-even (banker's rounding) to 4 dp at the wire boundary
  (`0.12345` → `"0.1234"`, `0.12355` → `"0.1236"`): node
  `.toFixed(4, Decimal.ROUND_HALF_EVEN)`, .NET
  `Math.Round(x, 4, MidpointRounding.ToEven).ToString("F4")`, Java
  `setScale(4, RoundingMode.HALF_EVEN).toPlainString()`, Python
  `quantize(Decimal("1e-4"), ROUND_HALF_EVEN)`, Elixir
  `Decimal.round(d, 4, :half_even)` (the `round_money/1` wire helper). That is a
  computed value: node refuses a request value with more than four decimals with a
  422 at its field (`field.decimal-scale`), as for every `decimal(p, s)`
  ([D-DECIMAL-SIZE](decisions/D-DECIMAL-SIZE.md)); the frozen backends round it. This subsumes the `seqTag` derived-money
  candidate: a money value carries scale 4 in every wire context.
- **Conforms.** node, dotnet, java, python, elixir. (node/python/java/dotnet
  runtime round-trip verified byte-identical on a real postgres boot — stored
  and derived money both read back at 4 dp; elixir verified by emission.)
- **Provenance.** M-T9.11 differential (run 30277275068, PR #2220); owner
  decision. Fixed by M-T6.11. Tier: **behavioral**.
- **Later gap (#2549).** "Every wire context" did not hold on the PROJECTION
  path: a projection's SQL aggregate was serialized as it came back, so money
  echoed the scale its rows were STORED at (`"40.00"`) — while the same
  declared field read through its aggregate's own route sent `"40.0000"`. It
  reached elixir, java AND .NET; node and python passed only incidentally,
  because each writes money at 4dp and so read its own scale back. The
  empty-table zero was a bare `"0"` on all five, oracle included. Each backend
  now formats a money aggregate through the same renderer listed above; pinned
  at runtime by the `projection-aggregation` / `projection-groupby` wire
  goldens and structurally by
  `test/generator/projection-aggregate-money-scale.test.ts`.
- **Lineage gap (#3527).** A provenanced `money` field's lineage
  (`inputs[].value`, `computedValue`) is a wire context too: the owner ruled
  (2026-10-21) that it carries the same fixed-scale string. The `Codec` fact
  (`src/ir/enrich/codec.ts`, D-CODEC) records this as `lineage: "wire"`. node,
  python, .NET and java conform. elixir sends an unscaled Decimal string and
  boots `corpus/provenance-money` as a tracked expected failure until it is
  moved onto the fact. Pinned by the `provenance-money` wire golden.

### RS-13 · A create `POST` returns the id envelope, not the whole aggregate
- **Guarantee.** A create `POST /api/<plural>` answers `201` with the id
  envelope `{"id": …}` — nothing else. That envelope is what every backend's
  emitted OpenAPI declares for the create response.
- **Trigger.** Any aggregate created via `POST /api/<plural>`.
- **Observable.** Every backend returns `{"id":…}`. **Elixir used to return the
  FULL aggregate** (`{"id":…,"owner":"alice","balance":0}`), on every create, in
  every shared system — so a client written against the declared create response
  could read fields on Elixir it cannot read on the other four. The OpenAPI
  spec-diff was blind to it by construction: the *specs* agreed — only the bytes
  differed. The majority and the oracle happened to coincide, but the oracle was
  not the vote: Elixir over-returned against **its own published contract**, so
  the emitted spec settled it without appeal to the other four. Confirmed at the
  source — the emitted `Create<Agg>Response` schema declares
  `properties: %{ id: … }` (`openapi-emit.ts`) while the controller's
  `create_result/2` answered `201` with `json(serialize(record))`.
- **Fix.** The three Elixir create actions (`api-emit.ts` ×2 — audited and plain
  — plus `eventsourced-emit.ts`) now answer `%{"id" => record.id}`. The
  string-keyed map matches the serializer's own `"id" => …` entry, so the id's
  wire form is identical on the create and read paths.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found by the M-T9.11 slice-(c) per-PR wire-golden gate on its
  first five-backend run (`test/behavioral/wire-golden/{ledger,payments,sales,
  shapes}.json`); fixed in the same PR, so the waiver is gone and the gate
  enforces the envelope unconditionally. Tier: **behavioral**.

### RS-14 · `rowVersion` increments on every persisted mutation, document shapes included
- **Guarantee.** An `optimisticallyConcurrent` aggregate reads back `rowVersion: 2` after one
  post-create mutation — `1` at create (RS-11), `+1` per persisted mutation —
  **regardless of `shape:`**.
- **Trigger.** An `optimisticallyConcurrent` aggregate with `shape: document` (jsonb-stored):
  create, invoke an operation, read back.
- **Observable.** Every backend now reads back `2`. Historically each of three
  dropped the bump on a **different** shape — document `Cart` / embedded
  `Wishlist` / plain `Order` (canonically 2 / 2 / 3) read back **1 / 2 / 3** on
  dotnet+java and **2 / 1 / 1** on elixir — which is exactly why this survived
  every existing gate: the behavioral tiers assert *locally* (each backend
  passes its own emitted asserts), and no test author thought to assert
  `version` after an operation. The **`dapper` adapter incremented correctly**
  throughout — same .NET emitters, raw Npgsql with hand-rolled document SQL —
  which localized the dotnet/java half to the EF/JPA mapping rather than the
  wire emitters.
- **Fix.** *dotnet* — the document `SaveAsync` resolves the next version FIRST
  and stamps it into the serialized snapshot (`ToSnapshot() with { Version = … }`),
  so `data.version` and the row column can no longer disagree. *java* — the
  document upsert writes the incremented counter back into the blob:
  `jsonb_set(excluded.data, '{version}', to_jsonb(<t>.version + 1))`. *elixir* —
  the relational/embedded operation persist path bumps `version` the way the
  document path already did. (Each is guarded on the `optimisticallyConcurrent` capability; the
  relational .NET/Java paths needed nothing, since there the bumped column IS
  the wire value.)
- **A fourth shape, found later: INHERITED aggregates on java.** The rule is
  also `inheritanceUsing:`-dependent, and java failed it for every subtype of an
  abstract aggregate — `version` froze at the create factory's `1` and never
  moved (`payments` credit card / bank account, `tph` car / truck: canonically
  `2`, java `1`). One cause, and it is not Hibernate semantics this time
  (unlike RS-20): the `version` token field is declared once, on the **base**,
  and the concrete-entity emitter skips inherited fields — so the counter's
  mapping had to be emitted by `renderAbstractBase`, which had no such arm. At
  the time that mapping was `@Version`; `renderEntity`'s arm even carried the
  comment *"a TPH/TPC base carries it once"*, an intent the base builder never
  implemented, so it was emitted **nowhere** and the column was a plain
  `@Column`. Beyond the wire value this left the whole hierarchy's
  optimistic-concurrency guard **inert** — no `WHERE version = ?` CAS, so a lost
  update between two writers was silent. **Fixed** (java `emit/entity.ts`);
  gated structurally for TPH *and* TPC, with the negative that the concrete must
  not redeclare it (`generator-java-concurrency-conflict.test.ts`), and
  re-verified by booting `payments` / `tph` / `inheritance` against Postgres in
  `gradle:9-jdk25`. (RS-20 later removed `@Version` from java altogether — the
  base now carries the plain column plus the `_applyVersion` mutator the
  repository's guarded bump writes through, and the same structural gate covers
  it.)
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found by the M-T9.11 slice-(c) per-PR wire-golden gate
  (`test/behavioral/wire-golden/shapes.json` seq #3, `GET /api/carts/{id}`);
  fixed in the same PR, so the waiver is gone and the gate enforces it
  unconditionally on all five backends. Note RS-11 covered version at **create**
  only — this is the **increment** path, and it is shape-dependent. The
  inherited-shape half above was found by the caller census's `update` drain
  (#2438) — the first callers ever put on `POST /api/<aggs>/{id}/update`, which
  is the only route that mutates a `crud` aggregate without a domain
  operation, and therefore the only one that reaches an inherited aggregate
  whose subtypes declare no operations at all. Tier: **behavioral**.

### RS-15 · A domain-floor rejection is **422**, not 400
- **Guarantee.** A request that parses and typechecks but is rejected by the
  domain — a false `precondition`, a create or an update whose own values break
  an aggregate's `invariant`, any `DomainError`-class throw the wire validator
  cannot express — answers
  **422 Unprocessable Entity** with an RFC 7807 body titled
  `"Unprocessable Entity"`, on every backend. **400 is reserved for genuinely
  malformed input** (an unparseable body, a missing multipart field).
- **An invariant an operation body breaks is a bug: 500.** The request was
  fine and the model's own code left the row in a state it forbids
  ([D-FAILURE-MODEL](decisions/D-FAILURE-MODEL.md)). The answer is the generic
  500 (`problem.internal`, detail `internal`, a request id): it names no rule
  and echoes no value, and the write is rolled back. The rule goes to the log.
  Which of the two applies is decided by the action, never by what the wire
  validator could check (`invariantBreakIsDefect`,
  `src/ir/plan/invariant-answer.ts`):

  | what stored the state | a broken aggregate `invariant` |
  | --- | --- |
  | a `create` | 422 |
  | an update that only stores its `patch(…)` members, or a handler's `row.patch(cmd)` | 422 |
  | any other operation, an `extern` one included | 500 |
  | a part a body builds (the part's own `invariant`) | 500 |

  A returned `error` variant discards what the body wrote, so no invariant is
  checked before it: the declared error is answered. A value object's rule is
  422 wherever it trips (RS-9).
- **Trigger.** An `operation` with a `precondition` invoked in a state that
  fails it; an `invariant` that no Zod/DataAnnotations/Pydantic refine can
  mirror, tripped by a create or an update; an `invariant` an operation body
  breaks (`test/fixtures/corpus/invariant-answer.ddd`).
- **Why 422 and not 400.** RFC 9110 §15.5.21 defines 422 as "the request was
  well-formed but was unable to be followed due to semantic errors" — which is
  exactly the domain floor. §15.5.1's 400 is "the server cannot or will not
  process the request due to something that is perceived to be a client error
  (e.g., malformed request syntax)". A precondition failure is not a syntax
  problem: the payload parsed, every field typechecked, and the server
  understood it completely. Elixir already answered 422 here via a coherent
  denial ladder (`when` → 409, `requires` → 403, `precondition` → 422), and
  that ladder — not the four-backend majority — turned out to be the right
  side. RS-11 is the standing reminder that a majority can be the wrong answer;
  this rule is the second time it paid off.
- **What this does NOT collapse.** 422 is now shared by the wire-validation
  tier and the domain floor, but the two stay distinguishable: a wire-tier
  rejection carries the §3.2 `errors[]` per-field extension, the domain floor
  does not. The status was never the discriminator; the extension is.
- **Known residual divergence — the `detail` wording.** node/dotnet/java/python
  send the rule's text (a named rule its own, an unnamed one the generic
  `"Invalid value"` / `"Business rule violated"` — never the predicate source); elixir's *typed-denial*
  path (`{:error, :precondition_failed}`) sends a generic
  `"A precondition failed"`, because the atom carries no message. (Elixir's
  raise/rescue path already forwards the specific message.) The status, title,
  `type` and `instance` agree on all five; only `detail` differs. Tracked
  separately — the fix threads the predicate source through the denial tuple.
  Until it lands, the golden's error-envelope coverage stays limited to the
  fields that do agree.
- **Conforms.** 422: node, dotnet, java, python, elixir. 500: node; a frozen
  backend answers the 422 there too.
- **Provenance.** Opened by the M-T9.11 wire-golden gate while extending its
  coverage (the four-vs-one status split), decided by the owner in favour of
  the RFC-idiomatic side, and closed in the same change that flipped the four
  runtime mappings + their OpenAPI declarations. Tier: **behavioral**.

### RS-16 · The RFC 7807 `type` member is always present
- **Guarantee.** Every error response carries all five RFC 7807 members —
  `type`, `title`, `status`, `detail`, `instance` — with `type` never omitted.
  Its **value** depends on the kind of error: a **framework** problem (the
  domain floor, wire validation, aggregate-not-found) carries `"about:blank"`;
  a **declared `error` payload** carries its derived `/errors/<kebab-name>` URI
  (`errorTypeUri` in `src/util/error-defaults.ts` — `NotFound` →
  `"/errors/not-found"`). Both forms must be present and identical on all five.
- **Trigger.** Any error response on any backend serving an api: a tripped
  `precondition`, a wire-validation failure, a framework 404, a declared
  `error` variant.
- **Why absence is still a divergence.** RFC 9457 §3.1 says a missing `type` is
  equivalent to `about:blank`, so omitting it is *legal*. It is still a wire
  break: a client reading `body.type` gets a string on four backends and
  `undefined` on the fifth, and any equality check across backends fails.
- **The framework trap.** Java was the outlier for a framework reason, not an
  emitter oversight. `ProblemDetail.forStatus(...)` *does* install
  `about:blank`, but Spring's `ProblemDetailJacksonMixin` annotates `getType()`
  `@JsonInclude(NON_DEFAULT)` — so the default value is dropped during
  serialization and never reaches the wire. No emitted-string assertion could
  have caught this: the generated Java looks correct, and only a booted
  response shows the missing key. The fix writes `type` through `setProperty`,
  which serializes via the mixin's `@JsonAnyGetter`; the still-suppressed
  `getType()` is exactly why that cannot produce a duplicate key.
- **`instance` needed no help.** Spring's message converter fills a null
  `instance` with the request URI on the way out, so it already matched.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found by the M-T9.11 wire-golden gate at
  `test/behavioral/wire-golden/wire-contract.json` seq #7, the first moment any
  golden contained an error body — which RS-15 had just made possible. A rule
  that existed for months and was invisible until the gate's coverage reached
  it. Verified on a real booted Spring app, not an emitted-string assertion.
  Tier: **behavioral**.

### RS-17 · A `when` state-gate rejection names the operation it refused
- **Guarantee.** An `operation … when <pred>` invoked in a state the predicate
  refuses answers **409** with title `"Disallowed"` and the occurrence-specific
  detail `operation '<op>' is not allowed in the current state of <Agg>.` on
  every backend, and the code `problem.state-gate`. The detail never names the
  predicate: its `.ddd` source is the model's internals, not a sentence a caller
  can act on. One function builds the sentence for all five
  (`disallowedDetail`, `src/ir/util/denial-detail.ts`).
- **Trigger.** The 409 rung of the denial ladder.
- **Why the title is the error NAME, not `"Conflict"`.** `errorTitle`
  (`src/util/error-defaults.ts`) derives a 7807 title by humanising the **error
  name**, falling back to the status reason phrase only when there is no named
  error — and `Disallowed` is a blessed stdlib name in `STDLIB_ERROR_STATUS`.
  The *sibling* 409 rungs, `UniquenessConflict` and `ConcurrencyConflict`, are
  the ones correctly titled `"Conflict"`; conflating them is exactly the mistake
  to avoid here (and the one an over-broad `not.toContain('409, "Conflict"')`
  assertion made on the first attempt — it failed four correct backends).
- **Two independent divergences, and the split was not the one first recorded.**
  - **`detail`** — elixir alone sent the fixed sentence
    `Operation not allowed in the current state`, because `:disallowed` was a
    bare atom carrying no message. Same shape and same fix as RS-15: the reason
    is now a `{:disallowed, msg}` tuple built at the **producer**. That is also
    why the event-sourced `command_error/2` clause being *shared* across an
    aggregate's commands never mattered — it only binds the detail. The first
    draft of this rule called that the hard part; it wasn't.
  - **`title`** — elixir **and python** sent `"Conflict"`. The first draft
    recorded a 4-vs-1 split with python on the conforming side; that was
    inferred from python's (correct) *detail* and never checked against its
    title. It is **3-vs-2**. Worth recording: on one small rule, the cheap
    inference was wrong twice.
- **Not fixed here.** Elixir hardcodes the `409` literal where the other four
  resolve it through `resolveErrorStatus("Disallowed", …)`, so an
  `httpStatus Disallowed -> N` override moves four backends and not the fifth.
  That is the ladder-routing gap — mission **M-T5.20**.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-07-30 while extending the M-T9.11 golden set to the
  corpus feature cases — by **reading a freshly-minted golden** (`state-gate`),
  before booting a second backend. No run would have failed: the gate's coverage
  had not reached this case. The finding came from treating a golden as an
  answer key to be reviewed rather than a file to be committed. Tier:
  **behavioral**.

### RS-18 · A provenanced field's lineage rides the wire as `<field>_provenance`
- **Guarantee.** A GET on an aggregate with a `provenanced` field carries the
  lineage under the co-located **snake_case** key `<field>_provenance` (e.g.
  `total_provenance`), never a camelCase `<field>Provenance`.
- **Trigger.** Any read of an aggregate declaring `provenanced` (see
  [`provenance.md`](provenance.md)).
- **The one deliberate non-camelCase key.** Every other wire key is camelCase
  (`unitPrice`, `amountDue`, `createdAt`). This one mirrors its backing jsonb
  column, is the key `provenance.md` documents, and — decisively — is what the
  **scaffolded frontend reads**: the generated React detail page emits
  `data.<field>_provenance` verbatim (`scaffold/_body-builders.ts`).
- **Why it mattered.** Java emitted `totalProvenance` — its DTO record
  component name went straight onto the wire. A 4-vs-1 split in which, unusually,
  the **majority was right**. And the consequence was not cosmetic: the camelCase
  key **silently blanked the provenance "?" disclosure** on every generated UI
  pointed at a Java backend. No error anywhere — the frontend simply reads a key
  the backend never sends. This is the failure mode the differential exists for:
  both halves compile, both look correct in isolation, and only comparing the
  actual bytes reveals it.
- **The fix.** `@JsonProperty("<field>_provenance")` on the record component, so
  Java keeps an idiomatic component name and the wire key matches. Verified on a
  **real booted Spring app**, not an emitted-string assertion — the entire
  failure mode is a name that *looks* right in the source.
- **Warning for future sweeps.** A "normalise the wire to camelCase" change must
  treat this key as a deliberate exception, or it will re-break the frontend.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-07-30 by **reading** the freshly-minted
  `provenance` golden during the M-T9.11 coverage expansion — one key out of
  camelCase in an otherwise camelCase body. Fixed on java, then **the rule was
  briefly recorded as all-five conforming — and it was 3-of-5.** The check that
  cleared dotnet grepped *generated text* for `total_provenance` and matched the
  **EF column mapping**, not the wire DTO; only booting dotnet (2026-07-31)
  showed it sending `totalProvenance` too. A generated-source grep is not a wire
  observation — that is the standing lesson, and it is why the loop's boot step
  is not optional.

  **The same grep misled twice.** Elixir stayed in `conforms` on that same
  evidence until its first real boot (2026-08-01), which showed vanilla omitting
  the key **entirely** — its REST serializer projects `wireShape`, and the
  provenance sidecar is not a `wireShape` member on *any* backend (node appends
  it separately, after the shape). So the rule was 3-of-5 twice over, cleared
  twice by the same non-observation. Fixed by appending the sidecar in
  `wire-serialize.ts` exactly as node does. Tier: **behavioral**.

### RS-19 · A declared `error` variant's fields ride the problem body
- **Guarantee.** An operation returning `T or <Error>` that selects the error
  variant answers with the RFC 7807 envelope **plus the payload's declared
  fields** as extension members: `error NotFound { resource: string }` puts
  `"resource": "OR1"` alongside `type`/`title`/`status`/`detail`.
- **Trigger.** `operation reject(): string or NotFound { fail NotFound { resource: code } }`
  — see [`payloads.md`](payloads.md).
- **Why it hid.** Java emitted the arm's status, title, type and detail and then
  dropped the payload entirely, so a client got a 404 with the right *shape* and
  **no data**. A `toThrow(404)` assertion passes on all five backends — the
  status is right; only the body differs. The emitted OpenAPI for the union
  already declared the fields, so this was a spec violation too.
- **A near miss worth noting.** Java's *sibling* arm — the find-absence 404 —
  already set `resource`. The two arms were written independently, which is why
  `union-find-absence` passed while `operation-returns` failed on the same
  release.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-07-30 by the M-T9.11 gate on the newly-minted
  `operation-returns` golden (java leg). Fixed in java by projecting the arm's
  declared fields through `setProperty`. **dotnet had the same bug** — its arm
  discarded the variant entirely (`case <Union>_<Tag> _:`), so it could project
  nothing — and that only surfaced when the dotnet leg was actually run
  (2026-07-31), after the rule had already been recorded as all-five conforming.
  Both verified on booted apps. Tier: **behavioral**.

### RS-20 · `rowVersion` counts persisted mutations, not entity-graph dirtiness
- **Guarantee.** `rowVersion` is `1` at create and `+1` per persisted mutation,
  **independent of which part of the aggregate graph changed** (RS-11 + RS-14)
  **and of whether any column value actually differs**. A command that ran and
  was persisted bumps the counter; that is what "optimistic concurrency token"
  means here.
- **Trigger.** An `optimisticallyConcurrent` aggregate whose mutation touches only a **child**
  (a single `contains`), whose create also writes a **value-object collection**,
  or whose command re-assigns a value the row already holds.
- **Observable — java diverged in every direction, from one cause.**

  | case | canonical | java (before) |
  |---|---|---|
  | `single-containment` — `ship` mutates the contained child | `2` | **`1`** (bump missed) |
  | `value-collections` — create writes a VO collection | `1` | **`2`** (extra bump) |
  | `saga` — an idempotent `markTracked()` re-assign | `3` | **`2`** (bump missed) |

  Java mapped `version` to JPA `@Version`, and Hibernate bumps that from the
  dirtiness of the **root entity's own state**. A change confined to a child or
  collection doesn't mark the root dirty; neither does re-assigning an unchanged
  value; a second flush that writes the collection during create does. The other
  four backends set the counter explicitly at the persist site, so they count
  *commands* the way the capability declares.
- **Relationship to RS-14.** This is RS-14's family — "the increment is
  shape-dependent and inverted between backends" — in shapes RS-14's fixture set
  never reached. RS-14 lists java as conforming; that holds for the shapes it
  measured (document/embedded) and not for these. This rule names the gap rather
  than rewriting RS-14's history.
- **Fix (java).** `@Version` is gone from both entity arms (flat and the TPH/TPC
  abstract base) — `version` is a plain `@Column` — and the counter is driven
  from the repository `save`, the same place node and elixir drive theirs:

  ```java
  @Modifying(flushAutomatically = true, clearAutomatically = false)
  @Query("update Order e set e.version = e.version + 1 where e.id = :id and e.version = :expected")
  int bumpVersion(@Param("id") OrderId id, @Param("expected") int expected);
  ```
  ```java
  var expectedVersion = aggregate.version();
  if (jpa.bumpVersion(aggregate.id(), expectedVersion) == 1) {
      aggregate.applyVersion(expectedVersion + 1);   // reflect it onto the live instance
  } else if (jpa.existsById(aggregate.id())) {
      throw new ObjectOptimisticLockingFailureException(Order.class, aggregate.id().value());
  }
  var saved = jpa.save(aggregate);
  ```

  One row affected == this command bumped, whatever it touched. **Zero** rows on
  a row that exists == another writer moved it inside the load→save window —
  the same `ObjectOptimisticLockingFailureException` the `If-Match` guard raises,
  so the 409 semantics are unchanged (the write-time CAS is now this guard rather
  than Hibernate's). Zero rows with no such row == a **create**: the factory
  already seeded `1` and the insert carries it. The five RS-20 waivers were
  deleted in the same change.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-07-30 by the M-T9.11 gate on the newly-minted
  `single-containment` and `value-collections` goldens; the idempotent-command
  face surfaced later on `saga`. Fixed in java by the command-driven guarded
  bump above. Tier: **behavioral**.

### RS-21 · A union response carries its `type` discriminator
- **Guarantee.** An operation returning `T or <Error>` that selects a **success**
  variant answers 200 with the tagged form — `{"type":"string","value":"OR1"}` —
  using the discriminator named by `_payload/union-wire.ts`, the single source of
  truth for the tagged-wire shape. A typed client narrows on `type`; without it
  the union is unreadable.
- **Trigger.** `operation accept(): string or NotFound`.
- **Why it hid.** dotnet's DTO carried the right attribute the whole time —
  `[JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]`. But
  System.Text.Json only **writes** the discriminator when it serializes through
  the **base** type, and `Ok(object)` leaves `ObjectResult.DeclaredType` null, so
  STJ used the runtime type and the tag vanished. The `(Union)` cast in the
  emitted source does not survive the boxing. **The code reads correct and the
  wire is not** — no static gate can see this; only a booted round-trip can.
- **Fix.** An explicit `ObjectResult { DeclaredType = typeof(<Union>) }`.
- **Then elixir broke the same rule, for the opposite reason.** One leg later
  (2026-08-01) the vanilla Phoenix backend shipped a bare `"OR1"`. The pairing is
  the interesting part: the *same* guarantee failed once because a framework
  silently declined to write the tag and once because the emitter never produced
  it. Vanilla carries a returning op's outcome as a **tuple** —
  `{:ok, value} | {:error, tag, data}` — and only the *error* arm ever put its
  tag in the tuple; the controller `json/2`s the success value straight through,
  so there was no later seam that *could* have added it. Fixed at the producer,
  from the `variantTag` / `variantShape` the IR already carries on the `return`
  statement (the same two fields the TS backend reads).
- **The aggregate success variant.** `operation withdraw(): Account or
  Insufficient` ending in `return this` answers the aggregate's wire projection
  tagged with its name — `{"type":"Account", "id":…, …}` — recorded by the
  `op-return-this` golden and booted on all five backends (elixir tags it in
  the persisted success arm). The fall-through form (no `return` at all) still
  has no conforming oracle: node's emitted method has no `return`.
- **Conforms.** node, dotnet, java, python, elixir — for the scalar / record /
  `none` variants and the aggregate `return this` arm.
- **Provenance.** Found 2026-07-31 by the M-T9.11 gate on `operation-returns`
  (dotnet leg); violated again 2026-08-01 on the elixir leg's first real boot.
  Tier: **behavioral**.

### RS-22 · The RFC 7807 envelope is exactly five members plus declared extensions
- **Guarantee.** An error body carries `type`, `title`, `status`, `detail` and
  `instance` (the request path) — and **nothing a framework adds on its own**.
  `instance` is never null; no `traceId`/correlation member rides the body,
  because trace correlation is deliberately an **`x-request-id` header** so the
  envelope stays byte-identical across backends. Only a declared error payload's
  own fields (RS-19) may extend it.
- **Trigger.** Any error response — framework problem or declared `error`.
- **Why it hid.** dotnet diverged **both ways at once** — `instance` null *and*
  an extra `traceId` — because those arms called `ControllerBase.Problem(...)`,
  which routes through `ProblemDetailsFactory`: the factory fills neither
  `instance` nor the content type, and injects `traceId` off the ambient
  Activity. The app's *own* exception filter already hand-built the envelope for
  exactly this reason; the union arms and the find-absence arm were simply the
  sites nobody had converted.
- **Why it is a rule and not just a fix note.** "The framework helper adds a
  member nobody else sends" is invisible to every static gate — the emitted
  source names none of it. This is the same class as RS-16 (java) and RS-21
  (dotnet): a wire shape decided by a framework rather than by the emitter.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-07-31 by the M-T9.11 gate on `operation-returns`
  and `union-find-absence` (dotnet leg). Tier: **behavioral**.

### RS-23 · An absent collection is `[]` on every **persistence adapter**
- **Guarantee.** An optional collection (`surcharges: Money[]?`) that was never
  written reads back as `[]` — on **every** `persistence:` adapter, not just the
  default one.
- **Trigger.** The same `.ddd`, the same backend, a different `persistence:`
  clause: `dapper` (.NET) or `mikroorm` (node).
- **Why RS-8 wasn't enough.** RS-8 already says a collection is `[]`, never
  null — but it was only ever *proven* on the default adapters, and they get it
  right **by accident of storage topology**: EF Core maps the collection to an
  `OwnsMany` child table and Drizzle to a join, and an empty child set
  materializes as an empty list. Both alternative adapters store it as **one
  nullable jsonb column** and faithfully round-trip SQL NULL. Two adapters, one
  class:
  - **dapper** — the row→domain hydrate emitted `is null ? (List<T>?)null`.
  - **mikroorm** — the shared `deserializeField` optional arm short-circuited on
    null *before* the array arm's `?? []` could apply.

  Fixed on the **read** in both, not the write, so rows already stored as NULL
  are repaired rather than only newly-written ones.
- **The generalisable lesson.** A persistence adapter is a **wire-visible**
  choice, not an internal one. Any rule proven only on the default adapter is
  proven on exactly one storage topology — which is why the `dapper` and
  `mikroorm` legs carry the goldens too, and why "the backend is correct" is not
  the same claim as "every adapter of that backend is correct".
- **Conforms.** node, dotnet, java, python, elixir (all adapters).
- **Provenance.** Found 2026-07-31 by the M-T9.11 gate once the expanded golden
  set reached the dapper + mikroorm legs. Tier: **behavioral**.

### RS-24 · A plain `decimal` is a JSON **number**; only `money` is a string
- **Guarantee.** A `decimal` field serializes as a JSON number (`9.99`, `5`) —
  and as the **same** number every other backend sends: the wire width is an
  IEEE-754 double (≤17 significant digits), whatever the backend computes in.
  This is the deliberate counterpart to [RS-12](#rs-12--money-wire-scale-is-consistent-across-backends),
  where `money` is a fixed-scale **string** (`"19.5000"`) so no float rounding can
  touch a monetary amount. The two types differ on the wire, and a backend must
  not collapse them into one.
- **Trigger.** Any GET returning an aggregate, a nested value object or a
  query-time projection row with
  a `decimal` field.
- **Why it hid.** Nothing in the vanilla emitter ever *chose* a string. Jason's
  `Decimal` encoder emits a JSON string, so every `%Decimal{}` that reached the
  serializer un-transformed shipped quoted. That is exactly right for money
  (RS-12 wants the string, and `round_money/1` leaves the value a `Decimal`)
  and exactly wrong for a plain decimal. **The same accident produced the correct
  answer for one type and the wrong one for the other** — which is why reading
  the emitter, where both types look equally untouched, would never have found
  it. It was root-caused by running `Jason.encode!/1` against the real library.
- **The fix.** A `decimal_to_number/1` helper (`Decimal.to_float/1`) applied to
  plain-decimal wire entries — property, *derived*, and `decimal[]` element
  alike. `to_float` reproduces the **oracle** exactly rather than merely
  narrowing the gap: node's value is a float64 to begin with.
- **The narrowing half.** "A JSON number" was never the whole rule — it is the
  *same* number. A backend whose domain type is wider than a double has to
  narrow at the **wire boundary**, response direction only:
  - **.NET** (#2563 / #2575): a response `decimal` is a `double`. `System.Decimal`
    carries ~15 significant digits, so a non-terminating `avg` shipped
    `2.33333333333333` where the oracle shipped `2.3333333333333335`.
  - **Java** (M-T6.46, amending this rule): the domain type is `BigDecimal` and a
    `derived` division renders through `MathContext.DECIMAL128`, so an
    un-narrowed response shipped up to **34** significant digits. Java's
    conformance here was **partial** until then — the wire *was* a JSON number,
    but only the projection `avg` arm was double-parity, and only by the
    provider's accident of typing an average as a `Double`; sums, per-row and
    derived reads all shipped exact digits.
  - The **request** direction deliberately stays on the wide type in both:
    a `double` request field turns an out-of-range **400** into a conversion
    **500**. A client may send more precision than it reads back.
- **Why the differential could not see the java half.** The wire-golden
  comparator JSON-parses both bodies before diffing (`test/_helpers/wire-record.ts`),
  which collapses every JSON number to a JS double. *Deficient* precision changes
  the parsed double and fails; **excess** precision parses to the identical double
  and can never fail. `WIRE_WAIVERS` is empty, and no golden moved when java was
  fixed. See the audit's F16 → **M-T9.37**.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-08-01 by the M-T9.11 gate on the elixir leg
  (`value-collections` `$.lineItems[*].amount`); extended to .NET by #2563/#2575;
  amended 2026-08-24 for java by the numeric-types audit
  ([F9](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/numeric-types-audit-2026-08-23.md), register #2644) → M-T6.46.
  Extended 2026-10-11 to the elixir **query-time projection** select (a joined
  `decimal` shipped `"2.5"`; wave C3 3d's D19), which now rides the same shared
  `decimal_to_number/1` — `corpus/datetime-wire`'s `venueFee`.
  Tier: **behavioral** (the java half is pinned statically by
  `test/generator/java/java-decimal-wire.test.ts`, since the behavioral gate is
  blind to it).

### RS-25 · `internal` / `secret` fields never reach the read wire
- **Guarantee.** A field declared `internal` (domain-only state) or `secret`
  (never disclosed) is **absent from the response body** — not null, absent.
  `forApiRead` is the read-boundary projection over `wireShape`, and every read
  surface applies it.
- **Trigger.** A GET on an aggregate carrying an `internal` field — for example
  the `tenant` that the `tenantOwned` capability injects
  ([`tenancy.md`](tenancy.md)).
- **Why it mattered.** The vanilla REST serializer projected the **raw**
  `wireShape` and never applied `forApiRead`, so a multi-tenant aggregate shipped
  its tenant key to every client on every GET, and a `secret` field would have
  leaked the same way.
- **Why it is more than a stray field.** The *same backend's* OpenAPI emitter
  **did** apply `forApiRead` — so the served spec promised a body the running
  server did not send. Spec and runtime disagreed **inside one deployable**, and
  a spec-diff gate compares specs: it can only ever see the half that was
  already right. That gap is the premise of this whole tier.
- **The fix.** `forApiRead` at both vanilla read boundaries — the REST
  serializer and the returning-op success body. Deliberately **not** applied to
  `eventsourced-emit.ts`'s `structFields`, which names the *in-memory struct's*
  fields: the domain needs its internal state.
- **Relation to [RS-3](#rs-3--no-persistence-internal-columns-leak-to-the-wire).**
  RS-3 is about *framework* bookkeeping leaking (`inserted_at`, soft-delete
  flags). This one is about *declared* fields whose access modifier says they
  stay behind the boundary. Same symptom, different mechanism — and RS-3's
  "the response key-set equals `wireShape`" should be read as
  `forApiRead(wireShape)`.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-08-01 by the M-T9.11 gate on the elixir leg
  (`tenancy-owned` `$.tenant`). Tier: **behavioral**.

### RS-26 · An omitted UPDATE field is a client error, never a silent default
- **Guarantee.** A field omitted from an operation body is **never** silently
  set to a zero value, and the create default is **not** re-applied. On a
  command it is **rejected** as missing required input. The generated `update`
  is a merge patch instead ([RS-47](#rs-47--the-generated-update-body-is-a-json-merge-patch-an-absent-key-keeps-the-stored-value-null-clears-a-t-field)):
  there the omitted field keeps its stored value — still not a default.
- **Trigger.** `active: bool = true`; an operation body omitting `active`.
- **Observable.** A command without `"active"` is rejected; the merge-patch
  `update` without it keeps the stored value. Neither stores `active=false`.
- **Relation to [RS-6](#rs-6--boolean-create-defaults-materialize-at-the-wire-boundary).**
  The exact inverse, and the half that eats data. RS-6 says an omitted *create*
  bool materializes its declared default. A default is a **construction** rule,
  so on update — where nothing is constructed — "absent" cannot mean "the
  default"; it can only mean a required field is missing.
- **Why it mattered.** The emitted `UpdateItemRequest` carried
  `active: z.coerce.boolean().default(false)` against a model declaring
  `active: bool = true`. A PUT omitting `active` flipped a stored `true` to
  `false` — not even the declared default, because the value came from a
  hardcoded implicit-bool rule rather than the model. The rule was a
  **create-input** rule (`hasImplicitDefault`) that leaked into every request
  body through one shared helper, so it hit every operation's bool parameter,
  not just `update`.
- **Prior art.** This is the proto3 lesson: a wire-level default makes "absent"
  indistinguishable from "the default value", which breaks partial and
  full-replacement updates alike. proto3 dropped custom field defaults for
  exactly this reason and had to re-add explicit field presence in 3.15.
- **The split.** 1-vs-4 with the **minority correct** — the inverse of RS-15's
  shape. Node's `.default(false)` was added deliberately to match .NET
  model-binding and Phoenix, so four backends agreed and the agreement was
  wrong.
- **Conforms.** node, dotnet, java, python, elixir — and **no two backends
  needed the same fix**, which is the case for numbering the rule rather than
  patching one emitter: node scoped `zodFor` to a `create-body` context; python
  gave `requestFieldDecl` a slot; elixir's runtime *already* conformed and only
  its **spec** disagreed (`@update_required` listed every bool while the
  OpenApiSpex schema did not — RS-25's divergence inverted); java had **both**
  halves wrong (primitive record components let Jackson supply `0`/`false` for
  an omitted key while `RequiredSet` claimed the field required) and needed
  boxing + `@NotNull`; and .NET could not express it with `[Required]` at all —
  that attribute tests for **null**, and an omitted value type binds to
  `0`/`false`, so presence had to become a *deserialization* question via
  `[property: JsonRequired]`.
- **The coercion is a default.** The node fix took two rounds, and the second is
  the reusable lesson: `.default(false)` was only the *visible* half.
  `z.coerce.boolean()` is `Boolean(input)` and `Boolean(undefined) === false`,
  so the coercion **is** a wire default — removing the `.default(` changed
  nothing. The first version of the static gate keyed on the *absence* of
  `.default(`, so it passed a backend that still had the bug; the divergence
  surfaced only in the 5-way OpenAPI parity run, because `zod-to-openapi`
  derives `required[]` from `schema.isOptional()` — literally "does it accept
  `undefined`". Body bools are now uncoerced `z.boolean()` (JSON carries real
  booleans; only query params, which are strings, keep the coercion), and the
  gate asks the behavioural question instead of the spelling one.
- **A gate can read the wrong artifact.** The Elixir regression later the same
  day is the twin lesson. `isRequiredUpdateInput` tested the implicit-`bool`
  rule and never reached the explicit default, so `active: bool = true` came
  back omittable and `@update_required` stopped listing it — while the
  OpenApiSpex schema still advertised the field as required. Elixir **promised
  what it did not enforce.** The gate missed it because its Elixir arm read
  `update_item_request.ex` (the schema, which *documents*) and not
  `item_changeset.ex` (`validate_required/2`, which *enforces*). Where a backend
  splits "what the server says" from "what the server checks" across two files,
  a conformance gate owes an assertion to each; otherwise it certifies the
  promise, not the behaviour. The predicate is now `!isNullable(f)` — a default
  of **either** kind is a construction rule, so neither relaxes a
  full-replacement update — and the fixture gained a bare `flag: bool`, the case
  that separates the create seam from the update seam.
- **Provenance.** Found 2026-08-01 reconciling where `= default` belongs (domain
  vs wire boundary); node fixed by scoping the implicit-bool rule to a
  `create-body` context in `routes-builder.ts`, then by uncoercing body bools.
  Tier: **static** — `create-input-default-parity.test.ts` asserts the rule on
  all five, and keeps an empty `UPDATE_BOOL_WAIVED` map as the ratchet so a
  regression is recorded rather than the assertion relaxed.

### RS-27 · A 404-**by-id** carries the sentence `"<Aggregate> <id> not found"`
- **Guarantee.** When a read addressed **by id** finds nothing, the RFC 9457
  body's `detail` is the sentence `"<Aggregate> <id> not found"` — the
  aggregate's PascalCase name, the requested id, the words "not found" — on
  every backend. Not a machine token, not a framework default.
- **Trigger.** `GET /api/<aggs>/{id}`, or `GET /api/<aggs>/{id}/history`, for an
  id that does not exist.
- **Scope.** *By id.* The 404 an **optional find** answers
  (`find byCode(...): Order option` with no match) is a different class and
  keeps the `"not_found"` token — node and python already agree there, and the
  rule deliberately does not touch its `detail`.
  > **Correction (2026-08-05).** "node and python already agree there" was read,
  > at the time, as *everyone* agreeing there — and no test drove that path, so
  > nothing checked. The caller census drain wrote the first callers for an
  > `option` find (`corpus/union-find-absence`'s `maybeFirst`) and an optional
  > find (`corpus/inheritance`'s `byEmail`), and **java answered an EMPTY body**
  > on both: `ResponseEntity.notFound().build()`, Spring's own bare 404, which
  > never reaches the `@RestControllerAdvice`. That is not an RS-27 `detail`
  > question — it is a straight [RS-22](#rs-22--the-rfc-7807-envelope-is-exactly-five-members-plus-declared-extensions)
  > violation (no envelope at all), and it is *this rule's own lesson* — "don't
  > hand-roll a 404" — at two arms nobody had converted, in the very controller
  > whose `error`-variant branch built a real ProblemDetail three lines away.
  > Fixed by throwing `AggregateNotFoundException("not_found")` so both arms land
  > in the shared producer (`emit/common.ts` → `JAVA_FIND_ABSENCE_THROW`);
  > `generator-java-api.test.ts` pins it, mutation-proven, with a list-find
  > scope guard. The `detail` token itself is unchanged and still out of scope.
  >
  > **And the same again on .NET, hours later (2026-08-05).** The dapper
  > behavioural leg then reported **28 wire divergences, all one bug**: both
  > .NET find-absence arms `return NotFound();` — ASP.NET's own bare 404, which
  > never reaches `DomainExceptionFilter` and is rendered by
  > `ProblemDetailsFactory` instead. Four wrong members at once, on every
  > declared-find miss across five cases (`by_sku`, `by_reference` ×2,
  > `by_code`, `by_email`, `maybe_first`): `type` = the rfc9110 §15.5.5 URI
  > rather than `about:blank`, `detail` = null rather than the token,
  > `instance` = null rather than the request path, plus an injected `traceId`.
  > RS-22 names that factory behaviour *exactly* and still listed dotnet as
  > conforming — because the arms nobody had converted were the arms nobody had
  > CALLED. The controller emitter is **shared** between the EF and Dapper
  > adapters (its only `usingDapper` branch is the destroy FK catch — the two
  > controllers are otherwise byte-identical), so the EF leg carried it
  > identically; the dapper leg simply reported first. Fixed the same way
  > (`emit/common.ts` → `dotnetFindAbsenceThrow`), pinned in
  > `union-emit.test.ts` with the same list-find scope guard, and both legs
  > re-booted to 0 divergences on all five cases.
  >
  > **And elixir, the same day, with TWO spellings at once.** Its `T?` arm sent
  > `"<Aggregate> not found"` — a sentence that *reads* like this rule's by-id
  > form but carries no id — and its `T option` arm sent `"Not Found"` (its
  > `problem_variant/5` helper sets `detail: title`). Nine of the elixir leg's
  > eleven wire divergences were those two arms, across `union-find-absence`,
  > `inheritance`, `provenance`, `audited` and `wire-contract`. Both now call
  > `ProblemDetails.problem_response(conn, 404, "Not Found", "not_found")` —
  > the same shared producer the by-id read already used.
  >
  > **Four backends, one rule, four separate discoveries** — and in each the
  > defect sat beside a *correct* sibling arm in the same file: java's
  > `error`-variant branch built a real ProblemDetail three lines from the empty
  > one; .NET's did the same; elixir's two arms disagreed with *each other*.
  > That is the shape to look for when adding a route class: not "is the
  > producer right", but "does **every** arm reach it". Only node and python —
  > the two that never hand-rolled a find 404 — were right from the start, which
  > is the rule restated: the arms that were wrong are exactly the arms that
  > answered locally instead of reaching the producer.
  >
  > **And a fifth discovery, at the two read sites nobody had counted
  > (2026-08-11, M-T6.31 / [#2520](https://github.com/Loom-Harness/Loc/pull/2520)).**
  > The four corrections above all concern the aggregate's own routes. Two more
  > by-KEY reads exist — the **projection show**
  > (`GET /api/projections/<p>/{key}`) and the **workflow-instance show**
  > (`…/instances/{id}`) — and on those, .NET was still `return NotFound();` at
  > six arms (projection EF + Dapper, instance ES/state × EF/Dapper) and java
  > still `ResponseEntity.notFound().build()` at three. Same bug, same
  > "correct sibling arm in the same file" shape, one route class further out;
  > **RS-22 listed both backends as conforming the whole time**, because no
  > golden reached those routes either. Elixir added a third variant of its own:
  > its instance 404 said `"<Wf> instance <id> not found"` where node and python
  > said `"<Wf> <id> not found"`. All nine arms now raise the shared carrier and
  > the sentence is byte-identical on all five. Gated statically per SITE
  > (`test/conformance/absent-read-envelope-parity.test.ts`) and at runtime by an
  > **absent-read probe** appended to the wire-golden dispatch — the structural
  > cause of the whole five-part story is that the emitted `test e2e` DSL has no
  > verb for "read a key that isn't there", so the probe manufactures one from
  > the URLs each tier already requested.
  >
  > **And a sixth, at the last by-key read of all (2026-08-23, M-T6.39 /
  > [#2645](https://github.com/Loom-Harness/Loc/pull/2645)).** `GET /files/{key}` —
  > the root file-download route over a bound `objectStore` — was the one
  > absent-read site outside all five discoveries above, and it was wrong on
  > **all five backends at once**: node/python/elixir answered
  > `{"error":"not found"}` as plain `application/json`, dotnet/java answered
  > bodiless. The bodiless pair is the subtler half — neither stays empty on the
  > wire, because `UseStatusCodePages` and the servlet container fill a bodiless
  > 4xx with the FRAMEWORK-miss problem, whose `detail` reads `no route for GET
  > /files/<key>`. That sentence is false: the route exists, the OBJECT does
  > not, so a client cannot tell a mistyped URL from a deleted upload. All five
  > now reach their one producer with `File <key> not found` — .NET through a
  > new static responder on `DomainExceptionFilter`, because the route is a
  > MINIMAL API and an `IExceptionFilter` never sees a throw from one. Same
  > gating shape as the fifth discovery: a per-SITE pin
  > (`test/conformance/files-absent-object-envelope-parity.test.ts`) plus an
  > absent-FILE probe on the wire-golden dispatch. The reason it survived the
  > 2026-08-11 sweep is the same reason RS-22 listed .NET and java as conforming
  > through all of the above — **no golden reached the route**, and none could:
  > the routes are emitted only for a system with BOTH a `File` field and an
  > `objectStore`, and no corpus fixture had one until `file-download.ddd`.
  >
  > **And a seventh — this time on the OTHER side of the scope line
  > (2026-09-21).** Everything above concerns a read addressed BY KEY, which is
  > what this rule governs. The sibling class it scopes out — the DECLARED-FIND
  > miss, whose `detail` is the bare `"not_found"` token because a predicate has
  > no id to name — turned out to be split too, and the scope note above
  > understated it by naming only the `option` carrier. A single-row `find` has
  > FOUR carriers (`: T`, `: T?`, `: T option`, `: T envelope`), and **node
  > spelled the token `"not found"` — with a space — on two of them**: `: T` and
  > `: T envelope` refuse the miss in the REPOSITORY
  > (`typescript/repository-find-builder.ts`), where the space-spelling lived,
  > while `: T?` and `: T option` refuse it in the ROUTE (`routes-builder.ts`),
  > which already answered the token. So it was a 4-vs-1 cross-backend split AND
  > an intra-backend one — the same "one service, two answers" shape as node's
  > by-id bypass above, one carrier axis further out. Fixed on node (the other
  > four already answered the token); gated per SITE across all five backends x
  > all four carriers by `test/conformance/find-miss-detail-parity.test.ts`,
  > whose last assertion pins the by-id SENTENCE alongside, so the two classes
  > cannot be collapsed into one answer by a later "tidy-up". It survived
  > because no fixture declares a non-optional single-row find AND drives it to
  > a miss: `envelope.ddd` was authored with a `test e2e` block and the block
  > was withdrawn precisely because the golden would have frozen node's
  > spelling as the answer key and reddened the other four legs.
- **The real rule: don't hand-roll a 404.** This was not five backends inventing
  five strings. **Two agreed out of the box**, because on each the message comes
  from one shared producer — the repository's `getById`
  (`python/repository-builder.ts`) or Phoenix's
  `ProblemDetails.not_found_response/3`. The **three** outliers were precisely
  the three routes that **bypassed** their own producer, and in every case it
  was the by-id **READ** — the one place `findById` returns `null` and tempts a
  local answer, while the writes were already correct:
  - **node** probed with `repo.findById` and raised its own
    `AggregateNotFoundError("not_found")` — no aggregate, no id. The *same
    service's* `DELETE` route already answered the sentence, because it loads
    through `repo.getById`. One service, two answers.
  - **.NET** returned `NotFound()`, ASP.NET's own bare 404, so it never reached
    `DomainExceptionFilter`'s `AggregateNotFoundException` arm that every other
    .NET 404 goes through. That also put this one route outside
    [RS-22](#rs-22--the-rfc-7807-envelope-is-exactly-five-members-plus-declared-extensions)
    — the factory omits `instance` and injects `traceId` — an unmeasured hole in
    an existing rule, closed by the same fix.
  - **java** returned `ResponseEntity.notFound().build()` — Spring's own bare
    404, an **empty body** — because the service read ended `.orElse(null)`
    while every java write path loads through `repository.getById`, which
    throws.
- **Why it survived so long.** Two independent blind spots, both of which
  generalize:
  1. **No caller.** Nothing in the repo had *ever* driven a `GET /<aggs>/{id}`
     404. It surfaced from the API-operation caller census
     (`test/ir/api-caller-census.test.ts`): draining the `destroy`/`all` pins
     needed a "the row is really gone" assertion, and that assertion was the
     first request of its kind any wire golden ever recorded.
  2. **Unbaselinable.** Even with a test, no golden could have held the field:
     the sentence embeds a per-run uuid, and `WIRE_NORMALIZE` templated only
     *path-shaped* strings — so `detail` differed on every run of every backend.
     **A field that cannot be recorded cannot be gated.** Generalizing the
     rewrite to a uuid embedded *anywhere* in a string
     (`test/_helpers/wire-record.ts`) is what makes this rule enforceable at all.
- **And a third, about the verification.** java's bypass was **missed on the
  first pass**: the emitter survey read the *repository* (which emits the
  sentence) and stopped there. The first parity pin then encoded the same
  mistake — a `.java`-wide `toContain` of the message, which the repository
  satisfies. So "java emits the sentence" was literally **true** while the route
  answered `""`, and the pin stayed green until a booted leg failed. **A 404 is
  a property of the route, so only a route-scoped assertion can pin it**; the
  per-file scoping in `not-found-by-id-detail-parity.test.ts` exists for that
  reason, and is mutation-proven per backend.
- **Conforms.** node, dotnet, java, python, elixir. **python and elixir** needed
  no change — and that is now *checked at the route*, not read: elixir's
  `show/2` and history action call `ProblemDetails.not_found_response/3`
  directly, python's route calls `repo.get_by_id`, which raises.
- **Provenance.** Found 2026-08-04 by the M-T9.11 golden gate on the python leg
  of `corpus/core-domain`, immediately after the caller-census drain added the
  first-ever getById-404 caller: `$.detail` — golden `"not_found"` vs python
  `"Order <uuid> not found"`. Fixed on node
  (`src/platform/hono/shared/routes-builder.ts`, getById + history) and .NET
  (`src/generator/dotnet/emit/api.ts`, throw instead of `NotFound()`); **java
  followed on the behavioural-java leg of PR #2429** (`emit/service.ts`
  `.orElseThrow(...)` + `emit/api.ts` `ResponseEntity.ok(...)`, with the five
  message sites unified behind `javaNotFoundThrow` in `emit/common.ts`).
  Runtime-verified on node, python and java — all three match the golden
  byte-for-byte on `core-domain`.
  Tier: **behavioral** — the wire golden now holds `"Order {id} not found"`, so
  every behavioral leg gates it per-PR.

### RS-28 · An unrecognised error term is a sanitized **500**, never a 400 that echoes it
- **Guarantee.** A fault that matches no declared `error` variant, no
  wire-validation failure and no denial rung answers **500 "Internal Server
  Error"** with `detail` = the fixed string `"internal"`. Two claims, both
  wire-visible:
  - **Status.** An error the server did not model is a *server* fault. 4xx tells
    the caller to fix a request that was never the problem.
  - **Detail.** The term is **never** rendered into the body. A serialized
    internal value leaks struct names, module paths, and sometimes the failing
    value itself, to an unauthenticated caller.
- **Modelled faults are unaffected.** A declared `error` payload, a
  wire-validation failure, and each denial rung (403 / 409 / 422) keep their own
  status and their occurrence-specific `detail`. This rule governs only the arm
  none of them matched.
- **Trigger.** A hand-written `extern` handler returning an unmodelled error, an
  unexpected fault escaping a workflow's `run`, or — the case both of those
  presuppose away — **a fault raised anywhere else in the app**, on a system that
  declares neither. That last one is the reason each backend needs an
  APP-GLOBAL handler and not only per-route arms: `app.onError` (hono),
  `DomainExceptionFilter` (.NET), `ApiExceptionAdvice` (java),
  `install_error_handlers` (python), `<App>Web.FaultHandler` (elixir). A rule
  checked only on the paths a fixture reaches is checked on the paths that were
  already fine — elixir's arm once existed solely inside the workflow/extern
  `respond/2` dispatchers, so the most common system shape (CRUD, no workflow)
  emitted none and answered an HTML debug page in dev and the exception's own
  message as `detail` in prod; the per-file gate now uses a plain-CRUD fixture.
- **Why it hid.** Elixir answered `400` and `inspect/1`'d the term straight into
  `detail`. It survived RS-15's 400 → 422 sweep *precisely because it is not the
  domain floor*: RS-15 moved the rejections the domain **makes**, and this is the
  rejection **nobody made**. And no system in the shared behavioural corpus
  reaches this arm — every error those fixtures produce is modelled — so all five
  behavioural legs were green with the divergence in place. An arm no fixture reaches
  is exactly the arm that needs a *name*.
- **A second, smaller divergence on the same arm — and how it was found.** The
  fix's own report proposed this rule as all-five-conforming. That list was
  **inferred**. Checking it showed node/.NET/java emit the literal `"internal"`
  while **python** emits `"An unexpected error occurred."`. Python has no *leak*
  — its string is fixed and reflects nothing — so it isn't the defect the rule
  was minted for; it simply isn't byte-identical, and byte-identity is the entire
  premise of the wire golden. Listed as a **target** until python moves.
- **The habit this rule family keeps failing at.** This is the **third** time an
  all-five `conforms` was asserted from reading rather than checking (RS-18
  twice, RS-19 once). Enumerate the other backends' emitted literal *before*
  writing the list, every time.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-07-29 by grepping the vanilla Phoenix denial
  protocol's edges. Python divergence found
  2026-08-01 by verifying the proposed `conforms` list instead of accepting it.
  The third trigger above (and elixir's floor for it) landed 2026-08-23, gated per-file on a plain-CRUD fixture in
  `test/conformance/internal-fault-parity.test.ts` and witnessed on a booted
  Phoenix app. Tier: **static** — promote to behavioral once a fixture reaches
  the arm.

### RS-29 · The wire-validation rung is `Validation failed`, distinct from the domain floor
- **Guarantee.** A 422 raised by **wire validation** — a malformed body, a
  missing required field, a boundary-expressible `invariant` — carries title
  **`"Validation failed"`**, detail **`"One or more fields are invalid."`**, and
  the `errors[]` pointer array.
- **Why the title is deliberately *not* the reason phrase.** The **domain floor**
  also answers 422 ([RS-15](#rs-15--a-domain-floor-rejection-is-422-not-400)), and its
  title *is* `"Unprocessable Entity"`. Both rungs are 422, so status alone cannot
  separate them: `title` plus `errors[]` is the only thing telling a client
  *"your JSON is malformed"* from *"your request was understood and refused"*.
  A backend that titles the validation rung with the status reason phrase
  **collapses the two rungs into one**.
- **Trigger.** Any `POST` with a body the wire schema rejects.
- **The split.** 4-vs-1, python the outlier — `"Unprocessable Entity"` /
  `"Request validation failed."` against the other four's `"Validation failed"` /
  `"One or more fields are invalid."`. **Both halves of the body differed.**
- **Where it sat is the point.** Wire validation is the **highest-traffic error
  path in any API** — every malformed request hits it — and it was invisible to
  every gate. The wire golden cannot see it because only **4 of the 31
  goldens record an error body at all** — and the single 422 among them
  (`wire-contract`) is the **domain floor**, i.e. the *other* rung.
  `conformance-parity` is no help either: it compares declared response
  *shapes*, not the values inside them.
- **How it was found.** The M-T9.25 census probe, on its **first run**:
  enumerate every 7807 arm each backend emits, then diff them. That probe exists
  because the two bugs before it were both *intra*-backend — a router that
  ignored an override, and `mergeContexts` dropping the override maps — a backend
  disagreeing with **itself**, which no compare-to-another-backend gate can see.
  This one turned out to be cross-backend, surfaced by the same sweep.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-08-01; confirmed by **generating all five and
  reading the emitted arm**, not by grepping the emitter. Pinned by
  `test/conformance/problem-arm-census.test.ts`, verified to fail on all three
  assertions with the fix reverted. Tier: **static** — promote to behavioral the
  moment a golden records a 4xx.

---

### RS-30 · A declared error's fields are camelCase extension members on the problem body
- **Guarantee.** When an operation or find declared `T or SomeError` returns the
  error variant, each field of `SomeError` reaches the RFC 7807 body as a §3.2
  extension member spelled in **camelCase** — the same casing every other wire
  key uses. snake_case there is a wire break: a client reading `minAmount` off
  four backends gets `undefined` from the fifth.
- **Trigger.** `error PriceTooLow { minAmount: int, … }` returned from an
  exception-less operation. **Multi-word field names are the trigger** — with
  one-word names the rule is untestable.
- **The split.** 4-vs-1, elixir the outlier: `%{min_amount:, offered_amount:,
  currency_code:}` against the other four's `minAmount` / `offeredAmount` /
  `currencyCode`. Elixir built the extension map by rendering the error record
  through the shared `object` expression leaf, which snakes names — *correctly*,
  because every other object literal in elixir is a domain-side Ecto map. The
  fix keys the map off the declared field names and renders only the **values**
  through the leaf.
- **The one casing divergence in the whole sweep.** At the six mainstream wire
  sites — read DTO, create input, paged carrier, projection read,
  workflow-instance read, nested parts and value objects — all five backends
  agree, camelCase, in identical `wireShape` order. That is `wireShape` doing
  exactly what it exists for. This site is the one that doesn't consult it.
- **Why it was invisible, and the transferable half.** The only golden recording
  a declared-error body (`operation-returns.json`) uses
  `error NotFound { resource: string }` — a **single-word** field, where snake
  and camel are the same string. **A fixture with one-word names cannot test a
  casing rule**, however many backends it runs on. (Secondarily:
  `conformance-parity` compares declared response *shapes*, and extension
  members aren't in the declared `ProblemDetails` component.)
- **It was also intra-backend**, which is the sharper half — elixir's own
  emitted OpenApiSpex schema declares `minAmount`/`offeredAmount`/`currencyCode`,
  so the spec the app published and the body it sent disagreed with each other
  inside one generated project.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-08-02 by the M-T9.25 casing/absence census sweep;
  confirmed by generating all five from a deliberately multi-word error record
  and reading the emitted body. Fixed in
  `src/generator/elixir/vanilla/operation-returns-emit.ts` (atom keys, matching
  the base map `problem_variant/5` merges into, so a field named `type` cannot
  duplicate in the JSON). Pinned by
  `test/conformance/error-extension-casing.test.ts`, verified to fail two of its
  three assertions with the fix reverted. Tier: **static** — widening
  `union-find-absence.ddd`'s error payload to a multi-word field would promote
  it at no new CI boot cost, and is the highest-yield single golden change
  available.

---

### RS-31 · A string `.length` bound counts Unicode code points, not the host's native string length
- **Guarantee.** `s.length` on a string — in an invariant, a precondition, or a
  plain domain read — is a count of **Unicode code points**. `"😀X"` is **2**,
  not 3: the emoji is one code point and two UTF-16 code units. This is the
  unit the emitted JSON Schema already publishes as `minLength`/`maxLength`, so
  the bound a backend *enforces* and the bound it *advertises* are the same
  number.
- **Trigger.** Any `len-*` bound (`code.length >= 3`, `label.length <= 16`,
  `currency.length == 3`) fed a value containing an astral character.
- **The split.** 3-vs-1-vs-1 before the fix: JS `s.length`, C# `s.Length` and
  Java `s.length()` count UTF-16 **code units**; python's `len` counts **code
  points**; elixir's `String.length/1` counts **graphemes**. The three
  code-unit backends accepted a value their own published `maxLength`/
  `minLength` forbade — the write side persisted data the read side could not
  legally serve.
- **Both carriers, or neither.** An unnamed single-field bound rides each
  backend's *native validator chain* (zod `.min`/`.max`, FluentValidation
  `.MinimumLength`, …); a named rule and the domain floor ride the
  *expression renderer*. They are separate code paths, so fixing one leaves the
  other wrong — which is why the pinned case exercises both directions.
- **The declaration survives.** zod cannot describe a `.refine` to the OpenAPI
  emitter, so the Hono routes re-attach `.openapi({ minLength, maxLength })`.
  The published bound is byte-identical to before; only what the server
  enforces changed.
- **Elixir is a signed residual, not a conformer.** Graphemes agree with code
  points on every astral character (so it passes the pinned case) and diverge
  only on combining sequences (`"e\u0301"` — one grapheme, two code points),
  which nothing in the corpus reaches. Ecto's `validate_length/3` has no
  `:codepoints` count, so closing it means hand-rolling Ecto's error tuples —
  a unit of its own.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Found 2026-08-06 by the M-T9.21 schemathesis leg (finding F5,
  waiver W6). Fixed via one shared definition,
  `src/generator/_expr/code-point.ts`, consumed by both the domain rule
  renderer and the wire-boundary validator emitter of each backend. Pinned in
  `test/fixtures/corpus/validation-messages.ddd` and recorded in
  `wire-golden/validation-messages.json` — a 2-code-point label DENIED by
  `>= 3`, a 9-code-point / 18-code-unit label ADMITTED by `<= 16` and
  round-tripped — verified to fail with each half of the fix reverted
  independently. Statically pinned per backend by
  `test/generator/string-length-code-points.test.ts`. Tier: **behavioral**.

### RS-32 · A malformed path `{id}` answers the declared 422, not a framework default
- **Guarantee.** `GET /api/orders/not-a-uuid` — a path `{id}` that will not
  parse — answers **422** with the same §3.2 `errors[]` envelope the body tier
  emits (`pointer: "/id"`), on every backend. It is a **client** fault, and
  reporting it as a 500 tells the caller to retry a request that can never
  succeed.
- **Why it is not a judgement call.** Every backend already *publishes* the 422:
  the per-operation error matrix (`src/ir/util/openapi-errors.ts`) says "a path
  `{id}` is parsed as a uuid and a query parameter is parsed against its
  declared type, and a failure at either answers the same 422 the body tier
  does", and each emitted spec declares the parameter `format: uuid`. What
  differed was what they *answered*.
- **Trigger.** Any route binding `{id}` — `getById`, `destroy`, the canonical
  `update`, each named operation, each `can_<op>` probe, the entity-history read,
  the workflow-instance read.
- **The split.** 2-vs-3 when first measured (#2652): node's
  `z.string().uuid()` param → `defaultHook`, and .NET's `[FromRoute] Guid` →
  `InvalidModelStateResponseFactory`, both answered 422. Java raised
  `MethodArgumentTypeMismatchException`, which does not implement
  `ErrorResponse`, so the catch-all reported **500**; python bound the param as a
  bare `str` carrying a documentation-only `format: uuid`, so nothing rejected
  it and the malformed value reached the repository. **Elixir was never
  measured** in that pass: it handed the raw string to `Repo.get/2`, where a
  malformed `:binary_id` raises `Ecto.Query.CastError` out of Ecto, leaving only
  the app-global fault floor — which answers whatever `Plug.Exception.status/1`
  says. Measured on a booted app: **`400 "Bad Request"`**, no `errors[]`, no
  pointer. (The ledger row that raised this said 500; the boot corrected it. It
  is the wrong rung either way — the app refused a request its own spec says
  answers 422, on a rung with nothing a client can bind to.)
- **Where the guard belongs is part of the rule.** On Phoenix it is a controller
  **`plug`**, not a per-action `case`: a controller gains actions over time and a
  per-action guard is the one the next action's emitter forgets. It is opt-in per
  controller rather than living in the shared `<App>Web` `controller` quote,
  because an api's explicit `route` list may declare a `{id}` of its own that is
  not an aggregate id.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Four backends aligned by #2652 and pinned in
  `test/generator/malformed-path-id-status.test.ts`; elixir added there in the
  W1b elixir packet (`renderPathIdCastPlug` +
  `ProblemDetails.invalid_path_id_response/2`). **Runtime-proven, not inferred**:
  a generated Phoenix app booted against Postgres answers
  `422 {"errors":[{"pointer":"/id","message":"Expected UUID."}]}`, and with the
  plug reverted (file-copy, regenerate, recompile, re-boot) the same request
  answers `400 {"title":"Bad Request"}` with no `errors[]`. Tier: **generator**,
  with the runtime half measured per backend.

### RS-33 · An `errors[]` pointer names the whole path to the offending field
- **Guarantee.** A 422 `errors[]` entry carries an **RFC 6901** JSON pointer to
  the field that failed, however deeply nested — `/lines/0/qty`, `/sku/code` —
  never just the top-level container it sits under, and never an empty array. It
  is what lets a frontend ACL (`applyServerErrors`) bind the denial to the form
  control that caused it.  A rule names a member only when it reads exactly
  one, not counting its `when` guard; a rule that reads several (`spent <= budget * 2`) is about none of them,
  so its pointer is `""`, or the value object itself (`/s`) for a value
  object's rule, on the wire rung and the domain floor alike.  Node does this;
  the frozen backends point at the first member at the wire rung.
- **Trigger.** A violation inside a containment part, a value-object collection
  row, or a value-object field.
- **The split.** 3-vs-1-vs-1. .NET's `PointerOf` converts `Items[0].Qty` to
  `/items/0/qty`, node joins the whole zod `issue.path`, python keeps every
  pydantic `loc` segment. **Java** emits `/lineTotals[0].unitPrice` — a field
  path, not a pointer. **Elixir was structurally depth-1**: the body was built
  from a flat `changeset.errors` walk into `pointer_of([field])`, and
  `Ecto.Changeset.errors` holds only the top level, so a `cast_embed` /
  `cast_assoc` child violation answered `errors: []` — a 422 naming no field at
  all.
- **A value object is a third carrier, not a nested changeset.** On Phoenix a VO
  persists as one jsonb `:map` column and is checked by `validate_change/3`, so
  there is no child changeset for the walk to find. It has to forward its own
  errors explicitly — with the inner field path *and* the authored message *and*
  the `msg_code` the i18n catalog is keyed by. Collapsing it to
  `[{field, "is invalid"}]` discarded all three.
- **Conforms.** node, dotnet, java, python, elixir. Java's bracket spelling
  (`/lineTotals[0].unitPrice`) is closed: every `errors[]` call site in
  `src/generator/java/emit/api.ts` now routes through a `pointerOf(String)`
  helper that splits on `.`, turns each `[i]` indexer into its own numeric
  segment and applies the RFC 6901 escapes.
- **Provenance.** Recorded as ledger rows `F2-W-03` and
  `nested-errors-pointer-shape`; the elixir arm fixed in the W1b elixir packet
  (`collect_changeset_errors/2` + the `field_path` opt on `validate_vo/3`),
  mutation-proven by deleting the recursion's call site — which the first version
  of the gate did **not** catch, because it asserted the helper clauses existed
  rather than that they were called. **Runtime-proven**: a booted Phoenix app
  answers a `{"sku":{"code":"ab"}}` create with
  `422 {"errors":[{"pointer":"/sku/code","message":"SKU code needs at least 3 characters"}]}`,
  and with `validate_vo/3` reverted the same request answers
  `{"pointer":"/sku","message":"is invalid"}` — the inner field, the authored
  text and the wire code all gone. Tier: **generator**; a wire golden carrying a
  VO-collection violation is still wanted (only 4 of 31 record any error body).

### RS-34 · A query-time projection `join` is LEFT, not INNER — the joined field is wire `null` when the target is absent
- **Guarantee.** `join <Agg> as c on <idRef>` in a query-time `projection`
  bulk-loads the followed aggregate **through its own repository** — so the
  joined aggregate's OWN capability filters (a `softDeletable` target that has
  been soft-deleted, an out-of-tenant target under `tenantOwned`, or an
  ordinary dangling `<idRef>` with no row on the other end) apply to that
  load, independently of whether the SOURCE row itself is visible. When the
  join target is absent from that bulk-load, the source row still ships and
  every `select`ed field read through the join alias carries the WIRE VALUE
  **`null`**, on every backend — never a thrown exception (`NullPointerException`
  / `KeyNotFoundException`), never a silently dropped source row.
- **Why "the wire carries `null`," not the backend's own scalar default.**
  Two shapes were on the table, and they disagree exactly at a non-nullable
  scalar joined field (a joined `int`, `bool`, `decimal`, or `datetime`, never
  exercised by the fixture that first pinned this rule — see Scope below): one
  language's own zero/default value (.NET's `default!` — `0` for `int`, `false`
  for `bool`, `DateTime.MinValue` for `datetime`) is NOT the same value as
  every other backend's `null`/`None`/`nil`, and the projection's Response
  schema declares the field's ordinary (non-nullable) type either way — so
  BOTH shapes read as a violation of their own declared wire type on a
  non-string field. The rule adopts **wire `null`, uniformly**, because it is
  the only value that means the same thing on every backend's wire
  serialization and needs no per-type default table. **Scope, stated plainly:**
  every backend's LANDED implementation was verified against a joined
  **`string`** field (the RS-15-adjacent fixture: `customerName = c.name`),
  where `null`/`default!`(`null` for a reference type) happen to coincide — so
  the rule as *implemented* is proven on reference-typed joined fields, and
  the value-typed case (a joined `int`/`decimal`/`bool`/`datetime`) is a
  DOCUMENTED GAP on .NET specifically (`default!` reads `0`/`false`/
  `DateTime.MinValue`, not `null`, for those kinds), not yet re-verified nor
  fixed — see Open below.
- **Trigger.** Any query-time `projection … join <Agg> as c on <idRef> …
  select f = c.<member>` where the target aggregate can genuinely be absent
  from its own bulk-load: `softDeletable`, `tenantOwned`, or simply a
  reference with no live row.
- **The split when raised (wave 1, `G2667-D3`).** All five backends indexed
  the bulk-load map/dictionary UNGUARDED — .NET
  `customerById[d.CustomerId].Name` (`KeyNotFoundException`), node
  `customerById.get(...)!.name` (undefined deref), python
  `customer_by_id[str(...)].name` (`KeyError`), java
  `customerById.get(a.customerId().value()).name()` (`NullPointerException`),
  elixir `Map.get(customer_by_id, record.customer_id).name` (`nil.name` —
  `FunctionClauseError`/`KeyError` depending on the struct access form) — every
  one a 500 on data the model **permits**, on a route that is not even about
  the missing row.
- **Rejected: dropping the source row instead.** A FOREIGN aggregate's
  filters would then change THIS projection's row count while the source
  aggregate's own list still shows the row unfiltered — one silent failure
  traded for another, and a worse one (the row disappears from a read that
  never mentioned the join target at all).
- **Per-backend shape.** .NET: `customerById.TryGetValue(d.CustomerId, out var
  joined) ? joined.Name : default!` — one `out var` PER joined select, all in one
  lambda scope (distinct temp names, `CS0128`-safe), the wire coercion sitting
  INSIDE the guarded arm. Node: `const customer = customerById.get(r.customerId as
  string); … customer === undefined ? null : customer.name` — one binding per row
  per join alias, reused across every select reading that alias. Python: a
  walrus-bound guard inline per select, `(joined.name if (joined :=
  customer_by_id.get(str(r.customer_id))) is not None else None)`. Elixir: a
  total `joined/2` reader, `joined(Map.get(customer_by_id,
  record.customer_id), :name)`, nil-safe by construction. Java (wave-2
  residue): a null-guarded ternary re-evaluating the map `.get(...)` (Java has
  no `out var`/walrus binding inside a record-constructor argument list),
  `customerById.get(a.customerId().value()) == null ? null :
  customerById.get(a.customerId().value()).name()`, the wire coercion
  (`domainToWire`) applied to the member-read expression INSIDE the guard's
  true-branch so a joined `money`/`decimal`/`datetime` field's non-null
  narrowing (`.setScale(…)`, `.doubleValue()`, `.toString()`) never runs on
  the absent row.
- **Conforms.** node, dotnet, python, elixir, java (all five arms landed:
  dotnet/python/elixir/node in wave 1, java in the wave-2 residue).
- **The value-typed arm — closed (wave C5 moment 5b, D-ABSENT-JOIN-DATETIME-WIRE).**
  The `.NET` gap named above (a joined `int`/`decimal`/`bool` read
  `default(T)` — `0`/`false` — not wire `null`; a joined `datetime` is a string
  on the .NET wire, so its `default!` already was `null`) is fixed: every member
  a `select` reads through a join alias is NULLABLE in the row record, and the
  absent branch is `null` (`joinReadFieldNames`,
  `src/ir/util/join-read.ts`, shared by .NET / java / python).
  The runtime witness that closed it —
  [`corpus/datetime-wire.ddd`](../test/fixtures/corpus/datetime-wire.ddd),
  which soft-deletes a join target and asserts its joined `datetime` and `int`
  read `null` — found the same class on three backends listed as conforming:
  python's row model declared the joined member non-nullable, so FastAPI's
  response validation answered **500**; java's primitive `int` component
  unboxed the guard's `null` (**500**, `NullPointerException`); and elixir's
  join load did not apply the JOINED aggregate's capability filter, so a
  soft-deleted target still joined (its fields leaked onto the row). All four
  are fixed, and the Response schema widens each joined member to nullable.
- **Provenance.** Raised as ledger row `G2667-D3-projection-join-unguarded-index`.
  Landed dotnet (`b75ce2c`) and node (`40202d9`) in wave 1 packets 1b/1c;
  python in wave 1 packet 1e; elixir in wave 1 packet 1d. Java landed in the
  wave-2 residue (`src/generator/java/emit/query-projection-reads.ts`'s
  `renderSelectWire`), pinned by
  `test/generator/java/query-projection-join-missing.test.ts` and the java arm
  of `test/ir/projection-comprehension.test.ts`'s Hono-emission describe
  block. **Mutation-proven**: reverting `renderSelectWire` to the pre-fix
  unguarded `<mapVar>.get(<key>).<member>()` (file-copy revert, never
  `git checkout --`) fails 4 named assertions across those two files. Tier:
  **behavioral** since wave C5 moment 5b —
  `test/behavioral/wire-golden/datetime-wire.json` carries a join-target-absent
  row diffed by all seven wire-gated legs. Before it the rule was string-pinned
  per backend only, which is exactly how three of the five value-typed arms
  stayed broken while the registry listed them as conforming.

### RS-35 · An absent optional is `null` on the wire, never an omitted key
- **Guarantee.** An optional scalar (`estimate: int?`) that a create body
  **omitted** reads back as the key CARRYING an explicit null —
  `{"estimate": null}` — on every backend and every persistence adapter. The
  key is never dropped from the payload, so a client can tell "declared but
  unset" from "not a field of this resource" without consulting the schema.
- **Trigger.** `absent-optional.ddd`: an aggregate with an optional scalar and
  a null-guard invariant over it (`estimate == null or estimate >= 0`), created
  by a body that omits the field entirely, then read back by id and by list.
- **Why the structural gate can't see it.** Both spellings satisfy the same
  emitted schema — an `estimate?: number` member is happy with a null and
  equally happy with nothing. Loom has **one** absence value; JSON has **two**
  spellings of it; nothing in the OpenAPI diff chooses between them.
- **Why this is documented rather than established.** Unlike most rules here,
  RS-35 records a contract the tier **already enforced** — the M-T5.36 packet
  that added the `toBeNull()` / `toBeAbsent()` matchers verified the gate
  rather than building one. Three things have to hold, and all three were
  checked at the code face:

  1. **Normalization keeps the evidence.** `normalizeBody`
     (`test/_helpers/response-diff.ts`) collapses volatile *values* to tokens
     but never drops *keys*, and returns `null` unchanged. Absent and null stay
     distinguishable through it — as its own comment puts it, "absence is
     contract, so it must remain visible to `diffBodies`".
  2. **The differ raises on it.** `diffBodies` unions both sides' key sets and
     raises a **`key-set`** divergence when a key is on one side only;
     `null-vs-empty` is a separate kind, covering `[]`/`{}` against null.
  3. **The subject is actually compared.** `wire-golden/absent-optional.json`
     records `"estimate": null` on both read bodies — the golden CARRIES the
     optional key, rather than only the fields a non-conforming backend would
     also have sent. (This is the "make the fixture able to falsify the rule"
     test above: a golden that omitted `estimate` could not fail on it.)
- **Reach, confirmed by derivation rather than assumed.** The recurring failure
  shape in this repo is a check that never reaches the thing it names, so the
  case-to-leg mapping was *derived*, not read: `requiredGoldenCases()` lists
  **all seven wire-gated legs** — `run.mjs` (node), `run-mikroorm.mjs`,
  `run-dotnet.mjs`, `run-dapper.mjs`, `run-java.mjs`, `run-python.mjs`,
  `run-elixir.mjs` — as recorders of `absent-optional`, and none of the three
  escape hatches covers it: `WIRE_WAIVERS` is empty, `GOLDEN_OPT_OUT` is empty,
  and `BEHAVIOURAL_SKIP` is drained for every platform clause. Four sibling
  optional-carrying cases (`embedded-optional`, `optional-reference`,
  `optional-valueobject`, `union-find-absence`) derive the same seven legs.
- **The shape of the guarantee, stated plainly.** Each leg is diffed against
  the committed **node-oracle** golden, so what is enforced is "all five agree
  with the reviewed recording", not "all five were compared to each other".
  Moving the contract means rebaselining a checked-in file
  (`LOOM_WIRE_UPDATE=1`), which lands as a visible diff a human approves —
  deliberate, not silent.
- **The DSL surface.** The absence **pair** (`docs/language.md`):
  `expect(<read>.<field>).toBeNull()` asserts the spelling above;
  `expect(<read>.<field>).toBeAbsent()` asserts the other one and therefore has
  **no passing subject on any backend today**. That is intentional — it is not
  special-cased into passing, so a backend that starts omitting a key turns a
  test red instead of drifting silently. `toBeAbsent()` is e2e-only
  (`loom.unit-absent-invalid`): in-process a declared field always exists.
- **Conforms.** node, dotnet, java, python, elixir (all adapters).
- **Provenance.** Contract enforced since #2577 / M-T9.11 (the per-PR wire
  differential); named and written down by M-T5.36/P11b. Tier: **behavioral**.
- **Registry.** RS-35 has its entry in `test/conformance/semantics-rules.ts`.
  When this clause was written the registry stopped at RS-31 — RS-32..RS-34 had
  merged as prose only, which made any new rule unlandable under the registry's
  gap-free assertion. That has since been closed: the registry was backfilled
  (it now holds RS-1 … RS-45, contiguous), and `semantics-rules.test.ts` gained
  the prose-vs-registry parity assertion this finding asked for ("the prose and
  the registry describe the SAME set of rules", plus a per-rule title check), so
  a prose-only rule now fails CI instead of slipping past it.

### RS-36 · `.first` on an EMPTY collection fails on every target; `.firstOrNull` is the total form
- **Guarantee.** `first` is declared `T` — **non-optional** — in
  `src/util/collection-ops.ts`, so reading it from an empty receiver FAILS on
  every target rather than yielding a value that lies about its own type.
  `firstOrNull` is declared `T?` and is the TOTAL form: null/nil on empty,
  never raising. The failure surfaces as the sanitized **500** RS-28 already
  governs, not a domain-floor 422 — the request was valid and the MODEL's
  assumption ("this collection has a first element") was not.
- **Trigger.** Any `.first` whose receiver can be empty: `lines.first.sku`
  after a `where` that matched nothing, a `find` result bound and read
  positionally, a `derived` over an empty containment.
- **The split when raised (`F2-EXPR-7`).** Three targets already failed at the
  point of the mistake and two degraded silently: dotnet `.First()`
  (`InvalidOperationException`), java `.get(0)` (`IndexOutOfBoundsException`)
  and python `[0]` (`IndexError`) — against node `${recv}[0]` (`undefined`) and
  elixir `List.first(${recv})` (`nil`). Elixir's `first` and `firstOrNull` were
  **literally the same snippet**, so the non-optional form had no distinct
  meaning at all, and on node a `string`-typed getter returned `undefined`,
  which then shipped on the wire or died later somewhere that never mentions
  the collection.
- **Rejected: making `first` total (`T?`).** That contradicts the declared
  signature and would break every `lines.first.sku` in the language for a case
  authors can already express with `firstOrNull`. A failure AT the read is
  diagnosable; a null that ships is not. (This is RS-34's argument reaching the
  opposite conclusion, and for the stated reason: there the absent value has a
  MEANING — no joined row — and here it does not.)
- **Per-backend shape.** node emits an arrow IIFE guard rather than a bare
  `[0]`, so the receiver is evaluated once and the message names the total
  form: `((__c) => { if (__c.length === 0) throw new Error("'.first' on an
  empty collection — use '.firstOrNull' for the total form"); return __c[0]; })(<recv>)`
  (`src/generator/_expr/js-collection-ops.ts`, shared with the JS frontend
  walkers — where a stdlib collection op in a page body is refused outright by
  `loom.frontend-collection-op-unsupported`, so the guard is backend-reachable
  only). elixir moves `first` to `hd/1` (`ArgumentError` on `[]`) and keeps
  `List.first/1` for `firstOrNull` (`src/generator/elixir/render-expr.ts`).
  dotnet / java / python are unchanged: their natural renderings already raise.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Ruled as **D-FIRST-ON-EMPTY** (`docs/decisions.md`); raised as
  ledger row `F2-EXPR-7`; built in wave C2 packet 2n. Tier: **generator**
  (per-backend arm test,
  `test/generator/collection-op-first-partial.test.ts`) — the edge itself is
  pinned as prose in `src/util/collection-ops.ts` the way
  `src/util/intrinsics.ts` pins scalar edge behaviour. The FRONTEND half is
  vacuous by construction today (the page-body gate above); should that gate
  ever widen, the frontends follow this same rule rather than degrading to
  `undefined`.

### RS-37 · `decimal` arithmetic is **EXACT** — `0.1 + 0.2` is `0.3` on the wire and in storage
- **Guarantee.** Every backend computes `decimal` arithmetic in DECIMAL, not in
  binary floating point: `+`, `-`, `*`, `/`, `%` whose result types as `decimal`
  (including the `int / int` division the type system widens to `decimal`), a
  `decimal` `sum` fold, and `decimal.round(n)` (half-even on the exact
  value, the same as money: `1.015.round(2)` is `1.02`). `0.1 + 0.2` answers `0.3`, and so does the value an operation
  writes to a stored column and a later read returns. RS-24 is unchanged — the result still *serializes* as a float64 JSON number; only
  the *computation* moved.
- **Trigger.** `test/fixtures/corpus/decimal-exact.ddd`:

  | expression | double | exact |
  |---|---|---|
  | `a + b` (0.1 + 0.2) | `0.30000000000000004` | `0.3` |
  | `c * c * c` (1.1³ — a chain) | `1.3310000000000004` | `1.331` |
  | `d / a` (0.3 / 0.1) | `2.9999999999999996` | `3` |
  | `(a + b) * 3 - d` | `0.6000000000000001` | `0.6` |
  | `tie.round(2)` (1.015) | `1.01` | `1.02` |
  | `parts.sum(p => p.weight)` over 0.1, 0.2 | `0.30000000000000004` | `0.3` |
  | `total := total + x` (0.1 + 0.2, stored, read back) | `0.30000000000000004` | `0.3` |

  Every literal is binary-INEXACT on purpose, and each pair differs AFTER the
  RS-24 narrowing — a value that differed only in the 20th digit would pass
  with the fix reverted. One more row witnesses the *chain*, not the double:
  `a / 3 * 3` (0.1) is `0.0999…9` exactly and narrows to `0.1` on the wire,
  while a backend that computed each step exactly but narrowed to a double
  between steps answers `0.09999999999999999` — so a chain stays decimal until
  its root. It is asserted on the wire only: in-process, the decimal-typed
  backends hold the un-narrowed `0.0999…9`.
- **Why it hid.** RS-24 pinned how a `decimal` serializes and nothing pinned
  how it computes. .NET (`System.Decimal`), Java (`BigDecimal`) and Elixir
  (`Decimal`) computed exactly; node (a JS `number`) and python (a `float`)
  computed in doubles — and persisted the result into the shared unbounded
  `DECIMAL` column. Single divisions of binary-exact operands agree by
  coincidence (double division is correctly rounded), which is why `7 / 3`
  never exposed it, and the corpus carried no float-error-visible decimal
  arithmetic at all: the witness could not be added first, because against the
  node oracle it alone would have turned the three CORRECT backends red.
- **The ruling.** **D-DECIMAL-EXACT-MOMENT**, given by the owner 2026-09-07:
  `decimal` exists precisely to avoid binary-float error, so a decimal that
  answers `0.30000000000000004` is broken by its own definition. It superseded
  the numeric-types audit's proposed float64/node-oracle default. `money` was
  never at stake (a fixed-scale-4 string, already exact on all five — RS-12).
- **Per-backend shape.** node lifts the operation into decimal.js and narrows
  with `.toNumber()` **once, at the root of the chain** — a nested decimal
  operand hands over its `Decimal` un-narrowed, so `c * c * c` is one exact
  product, not two re-rounded doubles (`src/generator/typescript/render-expr.ts`:
  `new Decimal(this._c).times(this._c).times(this._c).toNumber()`). python lifts
  each operand through `Decimal(str(x))` — the shortest-repr route, a no-op by
  value for an operand that already is a `Decimal` — and narrows with
  `float(...)` once (`src/generator/python/render-expr.ts`:
  `float(Decimal(str(self._a)) + Decimal(str(self._b)))`); a `decimal` `%` stops
  detouring through `trunc_mod`, because `Decimal`'s remainder already truncates.
  Both keep the domain and wire type a double, so no repository, DTO or codec
  changed. .NET / Java / Elixir are unchanged.
- **Historical rows.** Values node and python persisted before this rule are
  NOT rewritten — see [`migrations.md`](migrations.md).
- **Not part of the guarantee (named, handed off).** node computes with
  76 significant digits, enough for a product of two of the largest
  `decimal(p, s)` (python/.NET/Elixir 28; Java exact for `+ - *`,
  34 digits for `/`) — every value above agrees after the narrowing, and a
  result that differs only in its 18th–28th digit is the precision-alignment
  follow-up, not a conformance claim here. The wire-boundary zod `.refine` node
  emits for a cross-field invariant (`src/generator/zod-refine.ts`, shared with
  the JS frontends) still evaluates in doubles; the domain's own invariant
  check behind it is exact.
- **Numbering.** D-DECIMAL-EXACT-MOMENT's text says "take RS-38" because
  D-ABSENT-JOIN-DATETIME-WIRE reserved RS-37 for the datetime wire form. This
  rule landed first, and the registry's gap-free gate refuses an RS-38 with no
  RS-37, so it is RS-37; the datetime rule takes the next free number when it
  lands.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Raised by the numeric-types audit
  ([F11](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/numeric-types-audit-2026-08-23.md)); ruled as
  D-DECIMAL-EXACT-MOMENT; built as M-T5.22 (wave C5 moment 5a). Tier:
  **behavioral** — the witness's unit `test` block runs on all five unit tiers
  and its `test e2e` block records `test/behavioral/wire-golden/decimal-exact.json`,
  diffed by all seven wire-gated legs.

### RS-38 · A `datetime` crosses the wire in **milliseconds** — three digits when a fraction is present, none on a whole second
- **Guarantee.** Every `datetime` a backend serializes is ISO-8601 UTC with a
  `Z` suffix and **at most three** fractional digits: **exactly three** when the
  instant has a sub-second part (`2024-03-01T10:20:30.120Z` — the trailing zero
  is kept), **none at all** on a whole second (`2024-03-01T10:20:30Z`, RS-4's
  canonical form). Sub-millisecond input is **truncated at ingress, never
  rounded** — `…30.9996Z` is stored and read back as `…30.999Z` — so the stored
  value and the wire value agree and a read-back equals the write (RS-4).
  Rounding would carry `.9996` into the next second.
- **Trigger.** `test/fixtures/corpus/datetime-wire.ddd`, every value asserted as
  a STRING in its `test e2e` block (the spelling is the contract, so
  `datetime(...)`, which compares instants, would be the wrong assertion):

  | written | wire | what it separates |
  |---|---|---|
  | `…10:20:30Z` | `…10:20:30Z` | an unconditional three digits (`.000Z`) |
  | `…08:00:00.500Z` | `…08:00:00.500Z` | a minimal trim (`.5Z`) |
  | `…10:20:30.120Z` | `…10:20:30.120Z` | minimal trim (`.12Z`), microseconds (`.120000Z`), second precision (`…30Z`) |
  | `…10:20:30.9996Z` | `…10:20:30.999Z` | truncation vs rounding (`…31Z`) |
  | `…09:00:00.050Z` via an operation param | `…09:00:00.050Z` | the second ingress path (and elixir's `force_change` seam) |

  plus a query-time projection joining a `datetime` and an `int` off a
  soft-deleted venue — the RS-34 absent branch, wire `null` for both.
- **The split when raised (ledger `F2-W-06`).** One stored instant, four
  spellings, one mechanism each: node `toISOString().replace(/\.?0+Z$/, "Z")`
  stripped EVERY trailing zero (`.12Z`); java `Instant.toString()` printed
  groups of three (`.120Z`) but a microsecond column value in six; python
  `isoformat()` printed six (`.120000Z`); .NET trimmed its seven-digit `"o"` form
  the node way; and elixir's column was `:utc_datetime` — SECOND precision — so
  the fraction a client wrote was lost on the way into the database.
- **Why it hid.** The wire-golden normaliser collapsed every ISO-8601 spelling
  (`.12Z`, `.120000Z`, `+00:00`, a space separator, no fraction) to one
  `<timestamp>` token by design, so a differential tier comparing five backends
  could not see a form divergence at all — "normalisation is what hid F2-W-05
  and F2-W-06" (D-ABSENT-JOIN-DATETIME-WIRE). It is **narrowed** with this rule
  (`test/_helpers/response-diff.ts`): only the two canonical spellings collapse,
  anything else stays verbatim and diverges from the golden's `<timestamp>`.
- **Per-backend shape.** node `canonicalIsoExpr` →
  `.toISOString().replace(/\.000Z$/, "Z")` (a JS `Date` is millisecond-exact,
  so only the all-zero group moves); .NET `csCanonicalInstantWire` /
  `CanonicalInstant.Format` → the custom `yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fff'Z'`
  format (`fff` truncates) with `.000Z` dropped, and ingress truncates the parsed
  ticks to the millisecond; java `javaInstantWire` →
  `.truncatedTo(ChronoUnit.MILLIS).toString()`, and `WireFormatException.instant`
  truncates at ingress; python `iso()` → `isoformat(timespec="milliseconds")`
  (truncating) or no fraction below one millisecond, and `pyWireToDomain`
  truncates the parsed microseconds; elixir types every declared `datetime`
  field as `<App>.Datetime` — an Ecto type over `:utc_datetime_usec` on a
  `timestamptz` column that casts, loads and normalises to microsecond
  precision `{ms * 1000, 3}` (or `{0, 0}` on a whole second), which is exactly
  what `DateTime.to_iso8601/1` — and so Jason — prints as the canonical form;
  the second-truncation seams (`truncate_datetime/1`, the stamp writers, the
  projection fold, the grouped key) normalise through `<App>.Datetime.normalize/1`
  instead.
- **Correction carried from the ruling.** "Three digits on every backend" as
  first proposed contradicts RS-4 (PINNED): a whole-second instant keeps the
  `…00Z` form, and "exactly three digits" applies only when a fraction is
  present.
- **Extended by owner ruling (#3593, D-CODEC).** The same form applies to a
  `datetime` in a provenance lineage and inside a channel (CloudEvents)
  envelope or realtime frame. The lineage half is booted by
  `corpus/provenance-money` on every backend. In the envelope, node
  spells `time`, and a `datetime` and a `money` in a realtime frame and in the
  envelope's `data`, as a REST read does
  (`test/behavioral/realtime-tenant.mjs`, `test/behavioral/mixed-durability.mjs`); python
  spells all three through `iso()`; .NET spells all three through the same wire
  instant (`CanonicalInstant`); java spells all three through
  `javaInstantWire`; elixir spells the envelope `time` and a `datetime` in
  `data` through `<App>.Datetime.wire/1`, and its realtime frame is not yet
  audited (#3394). The envelope is goldened on no backend. Elixir's audit and provenance `at` is the same millisecond
  `<App>.Datetime` instant (its column is a `datetime`, so `timestamptz`). A deployed
  elixir database created before this rule keeps its `timestamp(0)` columns until
  an operator alters them — see [`migrations.md`](migrations.md).
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Ledger `F2-W-06`; ruled as D-ABSENT-JOIN-DATETIME-WIRE (which
  reserved RS-37 for it; RS-37 went to decimal-exact first, so this is RS-38);
  measured in wave C2 packets 2a / 2f / 2m, built as wave C5 moment 5b. Tier:
  **behavioral** — `test/behavioral/wire-golden/datetime-wire.json`, diffed by all
  seven wire-gated legs, plus the witness's string assertions on every leg.

### RS-39 · An empty request body is `{}` — a parameterless operation reads no body and accepts any request; a foreign media type is 415 where a body is read
- **Guarantee.** An operation that declares no parameters reads no request
  body, so it answers every request alike, whatever its content type or body:
  no 400, no 415, and no `requestBody` in the published contract. On every route
  that does read a body (an operation with parameters, a workflow, a create), a
  request with **no body** (and no `Content-Type`, or a JSON one) is answered
  exactly as `{}` is. A parameterless operation accepts all of these, and a
  workflow started with no input accepts the first three:

  ```bash
  curl -X POST /api/appointments/$ID/confirm                                       # 204
  curl -X POST /api/appointments/$ID/confirm -H 'Content-Type: application/json'   # 204
  curl -X POST /api/appointments/$ID/confirm -H 'Content-Type: application/json' -d '{}'  # 204
  ```

  and a command with required fields earns the same 422 `errors[]` an explicit
  `{}` does. On a route that reads a body, malformed JSON is
  `400 "Malformed JSON in request body"`, and a body under a foreign media type
  (`text/plain`, `application/x-www-form-urlencoded`) — or content with no
  `Content-Type` at all — is `415 "Content-Type must be application/json"`,
  **even when the body is empty**: a declared media type is the caller's
  intent. Multipart (the file upload transport) is untouched.
- **Trigger.**

  ```ddd
  operation confirm() when status == Requested { status := Confirmed }
  workflow Housekeeping { create() { … } }
  ```

  → `POST /api/appointments/{id}/confirm`, `POST /api/workflows/housekeeping`.
- **The contract.** A parameterless operation declares no `requestBody`. The
  body of a workflow or create with no input is not `required`
  (`commandBodyOptional`, `src/ir/util/command-body.ts`):

  ```ts
  // node — <api>/routes.ts
  body: { content: { "application/json": { schema: ConfirmAppointmentRequest } }, required: false },
  ```
  ```python
  # python — app/<api>/<segment>.py
  body: Annotated[ConfirmAppointmentRequest, Body(default_factory=ConfirmAppointmentRequest)]
  ```
- **The split when measured** (the booking DX trial's `confirm()`, each backend
  booted against Postgres):

  | request | node | python | dotnet | java | elixir |
  |---|---|---|---|---|---|
  | no body, no CT | 415 | 422 | 415 | 204 | 204 |
  | CT json, 0 bytes | 400 | 422 | 422 | 204 | 204 |
  | `{}` | 204 | 204 | 204 | 204 | 204 |
  | `{}` as `text/plain` | 415 | 422 | 415 | **204** | **204** |
  | malformed JSON | 400 | 400 | 400 | **204** | 400 |

  Java's zero-arg route never bound a body, so it accepted anything; elixir's
  `pass: ["*/*"]` handed a foreign body to an action that never read it; python
  had no 415 at all.
- **Where it lives.** One normaliser per backend, ahead of routing: hono
  `emptyBodyAsEmptyObject` (`http/problem-details.ts`), python
  `JsonBodyMiddleware` (`app/platform/http/problem.py`), .NET
  `Middleware/EmptyJsonBodyMiddleware.cs` (which also resets
  `IHttpRequestBodyDetectionFeature` — MVC's binder reads that, not the stream),
  java `config/EmptyJsonBodyFilter.java` plus a body-reading zero-arg route, and
  the Phoenix `BodyParser`. The 415 `detail` is one constant,
  `UNSUPPORTED_MEDIA_TYPE_DETAIL` in `src/ir/util/openapi-errors.ts`.
- **An absent required field is one 422 everywhere.** A command WITH
  parameters that receives an empty body (≡ `{}`) or a `{}` missing one answers
  422 with one `errors[]` entry per absent key —
  `{ "pointer": "/reason", "message": "reason is required" }` — before the
  row is loaded, on operations, workflows and `route`d handlers. (The generated
  `update` takes a merge patch, RS-47: `{}` is a valid no-op there, and only an
  explicit `null` on a required field earns this entry.) Elixir used to hand
  the nil to the operation body and answer **500**; the `require_command_params`
  controller plug refuses it first. The sentence was each framework's own
  (node `Invalid input: expected string, received undefined`, python `Field
  required`, .NET `The reason field is required.`, java `must not be null`).
  The owner ruling (#3881) fixes it as `"<field> is required"`, the field being
  the pointer's last key: `missingFieldMessage` in the `wirePolicy` fact
  (`src/ir/util/wire-policy.ts`), create and update included. Node renders
  it, and so do .NET, java, python and elixir: no backend sends the bare word
  `"Required"` and no golden carries a waiver for it. A `create` with no input fields publishes an
  optional `requestBody` like a parameterless command does.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** The booking DX trial. Tier: **behavioral** — the wire-golden
  `__emptyCommandBodyProbes` (`test/behavioral/wire-differential.mjs`) replays
  the first instance command each case POSTs `{}` to — against an absent id, so
  the probe moves no state — with no body, with zero JSON bytes and as
  `text/plain` (404, 404, 415), on all seven wire-gated legs; the emitted seams are pinned by
  `test/generator/empty-command-body.test.ts`.

### RS-40 · An optimistic-concurrency 409 carries the sentence `"<Aggregate> <id> was modified by another request"`
- **Guarantee.** When a write to an `optimisticallyConcurrent` aggregate loses its version check
  — a stale `If-Match`, or a guarded save that matched no row — the answer is
  409, `title` `"Conflict"`, and the RFC 9457 `detail` is the sentence
  `"<Aggregate> <id> was modified by another request"`: the aggregate's
  PascalCase name, the conflicting row's id, no trailing punctuation. The row
  keeps the write that won. Same sentence for an event-sourced stream whose
  append lost the `(stream_id, version)` race.
- **Trigger.** `concurrency-conflict.ddd`: read a note, update it with
  `If-Match` set to the version read, then update again with that same — now
  stale — version. The e2e call spells it `NotesApi.updateNote(id: n.id, …,
  ifMatch: read.version)`, which sends `If-Match: "<v>"`; on an operation whose
  route reads no such header it is refused (`loom.e2e-call-argument`).
- **The ruling (M-T6.91).** Node's sentence is canonical, the same call RS-27
  made for the 404-by-id: it names *what* conflicted. When ruled, node raised
  `ConcurrencyError(aggregate, id)` while .NET (EF and Dapper), java, python and
  elixir answered one fixed `"The resource was modified by another request;
  reload and retry."`. Status, `title` and `type` already agreed, so only a
  `detail` diff could see it — first done by #3224's
  `transactional-workflow-event-rollback` golden, which waived it on the two
  non-node legs it armed.
- **Per-backend shape.** The aggregate and id come from where both are already
  in scope. Node and python: the exception raised at each guarded write and
  event append (python's message already named both; its handler ignored it).
  Java: the `ObjectOptimisticLockingFailureException(<Agg>.class, id)` every
  raise site passes, read back in the advice. .NET Dapper:
  `ConcurrencyConflictException(aggregate, id)`; .NET EF: the event store's
  wrapped 23505 carries the sentence, and EF's *native* concurrency-token
  failure is described from the entry it reports (CLR type name — a document
  POCO's `Document` suffix dropped — and key value). Elixir:
  `conflict_response(conn, kind, id)`, shaped like `not_found_response/3`. The
  words after the id are one constant, `CONCURRENCY_CONFLICT_SUFFIX`.
- **Not part of the guarantee (named).** A two-handle conflict *inside* a
  workflow is not a shared behaviour yet — EF tracks one entity for both loads
  (M-T6.90) and elixir answers 500 inside a `transactional` one (M-T6.92). The
  elixir event-sourced *create* arm has no id in its path, so its sentence
  carries none.
- **Conforms.** node, dotnet, java, python. **Targets:** elixir: the workflow 409's `detail` names no aggregate or
  id (#3838).
- **Provenance.** M-T6.91. Tier: **behavioral** —
  `test/behavioral/wire-golden/concurrency-conflict.json`, diffed by every
  wire-gated leg; the `$.detail` waiver on `transactional-workflow-event-rollback`
  is deleted.

### RS-41 · A save is checked against the version its copy was loaded at — a `shape: document` row and a `persistedAs: eventLog` stream included — and a body holds one copy of a row
- **Guarantee.** Every save of an `optimisticallyConcurrent` aggregate is checked against the
  version the saved copy was loaded at, whatever the saving shape. A
  `shape: document` upsert is guarded on that version; an event-sourced
  (`persistedAs: eventLog`) copy remembers the stream version it was folded
  to and its save appends the versions after it, so a stream some other append
  has moved past rejects the first re-used version on the `(stream_type,
  stream_id, version)` key. The losing save answers the RS-40 409 and keeps
  nothing. Node checks an aggregate without the capability as well, and answers a lost
  check with `problem.concurrent-write`
  ([Concurrent saves](language-reference/03-domain-modeling.md#concurrent-saves));
  a frozen backend does not check it.
- **One copy per body.** Two reads that answer the same row in one body (by id, a
  `find`, a list, an `if let`, inside `with currentTenant` too) answer the same copy.
  What each variable changes adds up, one save stores it, and a `precondition` judges
  the row with the changes made before it. With two copies the later save would
  be a conflict with the request's own write. Three limits:
  - a query still asks the database, so a filter does not see a change that is not
    saved yet;
  - a handler a workflow sends to is a body of its own. A read after the `send`
    answers what the handler stored, and a row read before it stays as it was read;
  - a row somebody else changed between the two reads is a new copy, and saving the
    first is refused as a lost check.
- **What a caller may do is asked per act, not per copy.** An act asks the write rules
  for its own caller, whichever read made the copy, and a mask is applied for the
  caller an answer goes to.
- **Trigger.** `workflow-two-handles-document-eventlog.ddd`: load one document row
  twice and change it through both variables, and one stream twice and withdraw
  through both. Both changes are stored; two withdrawals that together pass the
  balance are refused by the second one's `precondition` (422), and nothing is stored.
  `row-read-twice.ddd` has the other shapes and ways to read.
- **Per-backend shape.** The folded version lives on the ES root
  (`_streamVersion` node/java, `_stream_version` python, `_StreamVersion` .NET,
  `__stream_version__` elixir), set by the fold to the folded count and
  advanced after the append. Document saves: java's upsert has `where
  <t>.version = ?` + `returning version`; EF sets the concurrency
  token's *original* value to the copy's version (or `If-Match`). Node keeps the copies
  of a body in `kit/node/platform/gate.ts`.
- **Conforms.** node (+ MikroORM). **Targets:** dotnet (EF + Dapper), java, python, elixir:
  every save is checked, but two loads in one handler are two handles, so a handler
  that changes both answers 409 and stores neither. On elixir, besides, a stale save
  inside a workflow names no aggregate or id, and each op call is persisted, so one
  handle changed twice bumps `version` twice.
- **Provenance.** M-T6.95 + M-T6.98 (#3285), #8862. Tier: **behavioral** —
  `test/behavioral/wire-golden/workflow-two-handles-document-eventlog.json`,
  `test/behavioral/wire-golden/row-read-twice.json`.

### RS-42 · A numeric wire value outside its type is refused AT ITS FIELD: one grammar, one range sentence
- **Guarantee.** A request number that does not fit its declared type is a
  **422** wire-validation refusal (RS-29's `Validation failed` rung) with one
  `errors[]` entry at the field's full pointer (RS-33), and the same message on
  every backend:

  | input | message |
  |---|---|
  | a `money` string outside node's grammar `^-?[0-9]+(\.[0-9]+)?$` — `"1.2.3"`, `"twelve"`, **`"12,50"`** | `Invalid decimal: "12,50"` |
  | a `money` string whose integer part overflows `NUMERIC(19,4)` | `Money out of range: "…"` |
  | an `int` literal outside int32 — `3000000000`, `-3000000000` | `Integer out of range` |
  | a `long`, sent as its decimal digits, outside int64 — `"9223372036854775808"` | `Integer out of range` |

  The money grammar admits no grouping, no exponent, no leading `+` and no
  surrounding whitespace, so `"12,50"` is never 1250 and never 12.5.
- **Trigger.** `test/fixtures/corpus/wire-ingress.ddd`: `reprice` with
  `"1.2.3"`, `"twelve"` and `"12,50"`; `restock` with ±3000000000.
- **The split when raised (wave C3 3d, D22 / D23).** `.NET` and Dapper parsed
  money with `decimal.TryParse(…, NumberStyles.Number, …)`, which carries
  `AllowThousands`, so `"12,50"` was **accepted as 1250** while the other five
  legs answered 422 — and the static test pinned `TryParse`'s presence, not its
  style. An int32 overflow had no contract at all: node 422 with zod's text
  (`Too big: expected number to be <=2147483647`, a zod-major-specific
  sentence), python 422 with pydantic's (`Input should be less than or equal to
  2147483647`), elixir 422 with `Integer out of range: 3000000000`, and java and
  .NET **400 `Malformed JSON in request body`** — Jackson and System.Text.Json
  fail the whole body on an integer they cannot hold, and both advice layers
  read that as an unreadable body.
- **Per-backend shape.** The sentence is `INTEGER_RANGE_MESSAGE`
  (`src/util/numeric-range.ts`), owned by Loom rather than any framework, like
  `MONEY_RANGE_MESSAGE`. node passes it to the int32 `.min`/`.max` pair; python's
  `Int32` / `Int32Param` raise it from `_int32` as a `PydanticCustomError`;
  elixir's op-param guard and changeset send it bare; java's
  `HttpMessageNotReadableException` arm finds the `InputCoercionException` in
  the cause chain and reads the field's path off Jackson's exception;
  .NET registers `Int32RangeJsonConverter`, which throws it for an integer
  LITERAL that does not fit (a fractional `1.5` still falls through to the
  reader's own error and the 400), and `ValidationProblem.FromModelState`
  answers it at the converted `$.n` path. .NET's money parse is gated by
  `WireFormatException.IsMoneyGrammar`, a hand loop of node's regex, before a
  `TryParse` whose style admits only what the grammar does.
- **Not part of the guarantee (named).** `long` crosses the wire on node only
  (`D-LONG-AVG-DEFAULTS`: the frozen backends refuse it at generation); a
  fractional value for an `int` is refused on every backend but its message is
  each framework's.
- **Conforms.** node, dotnet, dapper, java, python, elixir, mikroorm.
- **Provenance.** Wave C3F packet F4. Tier: **behavioral** —
  `wire-golden/wire-ingress.json` (node-minted; seq 4–6 are the three new
  refusals), diffed by all seven wire-gated legs; statically pinned by
  `test/generator/dotnet/wire-numeric-ingress.test.ts` (the money style and its
  grammar gate) and `test/conformance/numeric-ingress-parity.test.ts` (the
  range seam per backend).

### RS-43 · An unnamed rule's 422 carries node's sentence on every backend
- **Guarantee.** An unnamed rule that rides the wire validator —
  an `invariant` over request fields, an operation `precondition` over its
  params — refuses with the sentence node's zod chain sends for it, at the
  pointer node's chain names, and with **no** `errors[].code`:
  - a single-field shape (`amount >= 1`, `code.matches("^[A-Z]{3}$")`,
    `label.length <= 16`) → `singleFieldMessage` in `src/generator/zod-refine.ts`
    ("Amount must be at least 1", "Code is not in the expected format");
  - any other shape (`name.trim().length > 0`, a conjunction, a guarded or
    cross-field rule) → the generic `Business rule violated`
    (`problem.domain-floor`), at the field `pickErrorPath` names. The rule's
    source expression never reaches the response; the text is overridable in
    `locales/en/_chrome.json`.
- **Trigger.** `test/fixtures/corpus/validation-messages.ddd` seq 14/15
  (`ship(amount: 0)`, `retag(code: "abc")`) and
  `test/fixtures/corpus/intrinsics.ddd`'s blank-name create.
- **The split when raised (M-T6.86, M-T6.87, wave C3 D13; the quoted
  `Invariant violated: …` / `Precondition failed: …` sentences are the
  pre-generic-text defaults).** Five sentences for one rule: FluentValidation's `'Amount' must be greater than or equal to
  '1'.` on .NET and Dapper; java's generic `Invariant violated: amount >= 1` for
  a single-field shape it had already classified; elixir did not lift a
  unnamed precondition to the wire rung at all and answered the domain
  floor (`Precondition failed: …`, no `errors[]`); and python prefixed a
  unnamed `model_validator` raise with pydantic's `Value error, ` and,
  having no `loc`, pointed at `""`.
- **Why node's.** Ruled as `D-MESSAGELESS-DEFAULT` (which extends
  `D-MESSAGELESS-RULE-WIRE-MESSAGE` from python to every backend and from the
  single-field shape to every unnamed rule): node is the wire oracle, its
  sentence already names the field's label without the server's regex, and a
  code is the i18n key of AUTHORED text only.
- **Not part of the guarantee (named).** A MISSING required field's sentence is
  still each framework's (`M-T6.93`). Elixir's create/update changeset sends
  node's sentence for an unnamed single-field rule (`validate_number(:seats,
  greater_than_or_equal_to: 1, message: "Seats must be at least 1")`), and applies `validate_required` before the
  invariant, so a whitespace-only string is "can't be blank" there until wave
  C3F packet F1's D14 fix lands.
- **Conforms.** node, dotnet, dapper, java, python. **Targets:** elixir, which
  conforms on the operation (precondition) rung only.
- **Provenance.** Wave C3F packet F4 (the four `M-T6.86` waivers in
  `test/_helpers/wire-waivers.ts` deleted). Tier: **behavioral** —
  `wire-golden/validation-messages.json` and `wire-golden/intrinsics.json`.

### RS-44 · A string intrinsic counts and cases the same on every backend
- **Guarantee.** `s.substring(start, len?)` counts **code points**, the unit of
  `s.length` (RS-31): `"a😀bc".substring(1, 2)` is `"😀b"` and
  `"a😀bc".substring(2)` is `"bc"` everywhere. `s.toUpper()` applies the Unicode
  full mapping's `ß` → `SS`: `"straße".toUpper()` is `"STRASSE"` everywhere.
- **Trigger.** The evaluated value table
  (`test/generator/_expr/expr-value-table.ts` rows `string_substring_astral`,
  `string_substring_astral_from`, `string_upper_eszett`) and the derived
  `middle` / `shout` fields of `test/fixtures/corpus/intrinsics.ddd`.
- **The split when raised (wave C3 3d, D10 / D11).** node, java and .NET sliced
  UTF-16 units (`"😀"`), python sliced code points (`"😀b"`), elixir's
  `String.slice/3` sliced graphemes; the table recorded both as named
  divergences. .NET's `ToUpperInvariant` is a simple one-to-one mapping and kept
  `ß`.
- **Per-backend shape.** One snippet per language in
  `src/generator/_expr/code-point.ts` beside the `.length` ones (`[...s].slice`,
  `EnumerateRunes().Skip().Take()`, `codePoints().skip().limit()`,
  `Enum.slice(String.to_charlist(s), …)`; python's slicing already is); .NET's
  upper case is `ToUpperInvariant().Replace("ß", "SS", Ordinal)`.
- **Not part of the guarantee (named).** The rarer full-mapping expansions
  (ligatures such as `ﬁ`, polytonic Greek) follow each platform, and an
  intrinsic in a `where` follows the database's `upper()`. The Feliz and Flutter
  frontends still count `length` and `substring` in UTF-16 units, consistently
  with each other (`M-T6.94`).
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Wave C3F packet F4. Tier: **unit** (the value table runs each
  backend's real renderer) plus **behavioral** (`wire-golden/intrinsics.json`).

### RS-45 · An audit entry's `actor` is the principal's declared `user` shape — by declared name, nothing else — or null
- **Guarantee.** The `actor` a change-audited aggregate's command records — and its entity
  history (`GET /<aggregates>/{id}/history`) serves — is the request principal
  projected onto the system's declared `user { … }` fields, keyed by the
  declared names: exactly the body `/api/auth/me` answers. No undeclared claim,
  no server-side principal member (`operatingTenant`), no backend-specific key
  casing. `null` when no principal is bound, which is always the case on a
  deployable with no auth.
- **Trigger.** `test/fixtures/corpus/field-mask.ddd` — `auth: required`,
  `user { id, role, permissions }`, a change-audited aggregate;
  create, the audited `promote`, the crud update, then the history read as
  a caller whose token carries two claims the `user` block
  does not declare (`tenantId`, `orgId`). The auth-less null actor is
  `audit-history.ddd`'s golden.
- **The split when raised (wave C3 3d, D1).** Four shapes for one principal:
  node stored the principal object as-is, undeclared
  claims included; .NET serialised its `User` record, PascalCase
  keys plus computed tenancy members; python never passed an actor, so `null`;
  java handed Jackson the `User` record; elixir carried only `{ id }`.
- **Per-backend shape.** node `audit/actor.ts` → `auditActor()`; .NET
  `RequestContext.PrincipalJson()` over a declared-name dictionary; java a
  per-service `auditActor()` building a `LinkedHashMap`; python
  `app/platform/db/audit.py` → `audit_actor()`, read inside `record_audit`; elixir
  `Audit.record/2`'s `actor/0`, over the principal the Auth plug stashes in the
  process dictionary.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** Wave C3 packet 3d hand-off D1; fixed in wave C3F packet F5.
  Tier: **behavioral** — `test/behavioral/wire-golden/field-mask.json`, diffed by
  every wire-gated leg.

### RS-46 · Every named operation of an `optimisticallyConcurrent` aggregate reads `If-Match`, and two writers carrying one tag yield exactly one 409
- **Guarantee.** Which version a write is checked against is the `checksVersion`
  fact (`src/ir/enrich/version-check.ts`), not each backend's choice. Every
  named operation of an `optimisticallyConcurrent` aggregate (the canonical `update`, any other
  command, value-returning or not, any saving shape) reads the client's
  `If-Match`, and falls back to the version it loaded when the header is absent.
  A stale tag answers the RS-40 409 and the row keeps the write that won. Two
  writers that send the same tag at the same moment get exactly one 2xx and one
  409, and the version moves by one: the loser is refused by the header check
  when the winner committed first, and by the guarded save when both loaded
  before either saved. A lost check is a 409 the client may retry; the server
  never re-runs the command. The canonical `destroy` of a `versioned`
  aggregate reads `If-Match` the same way (a stale tag is the 409, the row stays);
  a `create` checks no version;
  a workflow or handler save is checked against the version its handle loaded
  (RS-41).
- **Trigger.** `test/fixtures/corpus/concurrency-two-writers.ddd`: stale tags on
  `rename` (void), `retitle` (returns a value) and a `shape: document`
  aggregate's `rewrite`. The concurrent half is the wire tier's two-writer probe
  (`__twoWriterProbe`, `test/behavioral/wire-differential.mjs`). It replays the
  case's first `If-Match` write as five pairs of simultaneous requests and
  records each pair's two answers in a fixed order.
- **The split when raised.** Node and elixir read `If-Match` only on the
  canonical `update`, so a stale tag on any other command overwrote newer data
  with a 204 (#3531). Java compared the header with the row it had just loaded
  and then saved without the version guard, so two simultaneous writers both
  landed (#3521).
- **Conforms.** node, dotnet, python, elixir. Targets: java (#3521), a tracked
  expected failure of the case (`BEHAVIOURAL_XFAIL`). Java's
  entry is a `race` entry: the lost write needs both requests to load before
  either saves, which only the server's timing decides, so a run whose pairs all
  serialise passes and still settles as expected. `race` is allowed only on the
  two-writer probe, and every other leg judges the probe strictly.
- **Provenance.** #3593 item 6. Tier: **behavioral**:
  `test/behavioral/wire-golden/concurrency-two-writers.json`, diffed by every
  wire-gated leg.

### RS-47 · The generated `update` body is a JSON Merge Patch: an absent key keeps the stored value, `null` clears a `T?` field
- **Guarantee.** The body of an aggregate's `update` operation that says
  `patch(…)` (`has crud` writes one) is a
  [RFC 7396](https://www.rfc-editor.org/rfc/rfc7396) merge patch on every
  backend:
  - a key the body leaves out keeps the stored value;
  - `null` clears an optional (`T?`) field;
  - `null` on a required field is refused at the wire with the missing-field
    entry, `{ "pointer": "/title", "message": "title is required" }`, before the
    row loads (422, `Validation failed`);
  - any other value sets the field.

  A workflow's `send Update<Agg> { … }` is the same patch: a field it leaves out
  keeps the stored value, and one written `null` clears.

  The handler loads the row, passes the stored value for every absent key and
  calls the operation as before, so its gates, invariants, lifecycle stamps and
  `If-Match` check (RS-46) run unchanged.  A `requires` that reads a parameter
  reads the same merged value, so it runs after the load
  (`mergePatchUpdateLadder`, `src/ir/plan/gate-ladder.ts`): with
  `requires amount < 100`, a patch that omits `amount` is judged on the stored
  amount.  A `mask unless` write gate runs after the load too, and only when the
  patch carries the masked key. An empty patch `{}` is a valid no-op
  that still counts as a persisted mutation (RS-20: the version moves). No key
  of the request schema is `required`; only a `T?` member is nullable.
- **Rules over a patch.** A wire rule (an invariant or precondition the request
  schema checks, `ruleStage`) is judged at the schema stage only when the patch
  carries every member it reads (`ruleMembers`, `src/ir/util/merge-patch.ts`).
  A patch that leaves one out passes the schema, and the domain floor judges the
  MERGED state — the RS-15 422 with the rule's `errors[]` entry. When the
  schema stage refuses, the domain floor never runs.
- **Trigger.** `test/fixtures/corpus/merge-patch-update.ddd`:

  ```ddd
  aggregate Memo has crud {
    title: string
    note: string?
    pages: int
    minPages: int = 0
    invariant pagesCannotNegative: pages >= 0
    invariant memoHasAtLeast: minPages <= pages
  }
  ```

  `update(m, { title: "Renamed" })` keeps `note` and `pages`;
  `{ note: null }` clears `note`; `{ title: null }` is a 422; `{ pages: -1 }` is
  the wire 422 (`/pages`); `{ minPages: 5 }` against a stored `pages: 3` is the
  domain-floor 422.
- **Where it lives.** One IR predicate decides which operation is a merge patch
  and which members a rule reads (`mergePatchFields` / `ruleMembers`,
  `src/ir/util/merge-patch.ts`); each backend reads it:

  ```ts
  // node — <api>/memo.schemas.ts
  const UpdateMemoRequest = z.object({
    title: z.string().refine((s: string) => !s.includes("\u0000")).optional(),
    note: z.string().nullish(),
    // …
  }).openapi("UpdateMemoRequest")
    .refine((data: any) => data.minPages === undefined || data.pages === undefined || (data.minPages <= data.pages), { /* … */ });
  aggregate.update((body.title === undefined ? aggregate.title : body.title), (body.note === undefined ? aggregate.note : (body.note == null ? null : body.note)), /* … */);
  ```
  ```python
  # python — app/<api>/<segment>.py: absence is `model_fields_set`
  memo.update((body.title if body.title is not None else memo.title), (body.note if "note" in body.model_fields_set else memo.note), ...)
  ```

  .NET's `Update<Agg>Request` and java's are classes whose setters record the
  keys the body carried (`PatchedKeys()` / `has(key)`), because a JSON
  deserializer calls a setter only for a key that is present, `null` included;
  the .NET handler and the java service pass the stored value for every other
  key. Elixir's update changeset is already a merge — `cast/3` leaves an absent
  key's stored value — so it drops the full-replacement presence and clearing
  checks, refuses a required `null` in the `refuse_null_patch_params` plug, and
  re-stages each named rule by the keys the patch carried
  (`validate_patch_invariants/2`).
- **Masked fields.** A caller who cannot read a `mask unless` field no longer
  has to send it, so an update no longer wipes what the caller could not see
  (#3600). A caller who sends one still writes it — the write side is not
  masked (`docs/auth.md`).
- **Relation to [RS-26](#rs-26--an-omitted-update-field-is-a-client-error-never-a-silent-default).**
  RS-26's half that still holds is "never a silent default": an absent key is
  not the declared default, not a zero value and not `null`; it is the stored
  value. Every operation that is not a merge-patch `update`, one that merely
  assigns each parameter to the same-named field included, stays a command with
  positional parameters, and RS-26 applies to it unchanged.
- **The split when ruled.** All five backends read the body as a full
  replacement: an `update` omitting `note` cleared it, and one omitting a
  required field was a 422 (#4109).
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** #4109 (owner ruling: the generated update is a JSON Merge
  Patch, D-ABSENCE-MODEL); #3600. Tier: **behavioral** —
  `test/behavioral/wire-golden/merge-patch-update.json`, diffed by every
  wire-gated leg; the per-backend emission is pinned by
  `test/generator/merge-patch-update.test.ts`.

### RS-48 · Integer arithmetic in domain code that leaves its declared range is a 422 "Value out of range", never a wrap and never a 500
- **Guarantee.** An integer `+`, `-`, `*` or unary `-` evaluated in domain code
  (an aggregate operation, a workflow, a handler, a domain service) whose result
  is outside the operand type's range — int32 for `int`, int64 for `long` —
  answers the domain floor: **422** `application/problem+json`, `title`
  `Unprocessable Entity`, `detail` `Value out of range`, no `errors[]`
  (wirePolicy rejection class `arithmetic-overflow`; the status follows
  `httpStatus DomainError`). The write is refused and the row keeps its stored
  value. A result is never wrapped and never reaches the database.
  Constant expressions (`2 + 3`), `money`/`decimal` arithmetic
  ([RS-49](#rs-49--a-number-its-column-cannot-hold-is-a-422-value-out-of-range-and-is-never-stored)) and integer
  division (which widens to `decimal`) are not covered.
- **Trigger.** `stock + n` where `stock` is `2147483647` and `n` is `1`;
  `a * b` over two `long`s; `-n` where `n` is `-2147483648`.
- **Observable.** `POST …/restock {"n": 1}` → `422`, `detail: "Value out of
  range"`; a following `GET` reads the old `stock`.
- **The split when ruled (#3585).** node, python and elixir computed the
  out-of-range value and failed at the database CHECK (a 500); java and .NET
  wrapped silently (`2147483647 + 1` stored as `-2147483648`).
- **Per-backend shape.** One predicate (`checkedBinaryKind` / `checkedUnaryKind`,
  `src/generator/_expr/checked-int.ts`) selects the checked nodes for all five.
  node wraps the result in an inline range guard throwing `DomainError`;
  python in `check_int(value, lo, hi)` raising `DomainError`; elixir in a `case`
  raising `<App>.Kernel.GuardError, kind: :precondition`; java renders
  `Math.addExact` / `subtractExact` / `multiplyExact` / `negateExact`, mapped
  from `ArithmeticException("integer overflow" | "long overflow")` by
  `ApiExceptionAdvice`; .NET renders `checked(...)`, mapped from
  `OverflowException` by `DomainExceptionFilter`. EF-query and Ecto-query
  filter renderings are unchecked (the database evaluates them).
- **Not part of the guarantee (named).** The refusal carries no `errors[]`
  pointer.
- **Conforms.** node, dotnet, java, python, elixir.
- **Provenance.** #3585 (owner ruling 2026-11-03). Tier: **static** —
  `test/generator/_expr/checked-int.test.ts`.

### RS-49 · A number its column cannot hold is a 422 "Value out of range" and is never stored
- **Guarantee.** A computed `money` with more than 15 digits before the point, a
  computed `decimal(p, s)` with more than `p - s`, or a `money` or `decimal` that is not finite (`NaN`, `Infinity`,
  `-Infinity`), is refused where the row is written, with the same answer as
  RS-48, and the row keeps its stored value. This covers an aggregate however it
  is stored, a workflow's own state, a folded projection's column and an event
  the outbox delivers, whose `decimal` or `money` is not finite. A fold runs
  after its event is stored, so its refusal does not reach the caller: the
  delivery is dead-lettered and the projection keeps its last good row.
- **Trigger.** `cost := salary * months` past 999,999,999,999,999.9999;
  `rate := rate / by` where `by` is zero.
- **Observable.** `POST …/split {"by": 0}` → `422`, `detail: "Value out of
  range"`; a following `GET` reads the old `rate`.
- **Not part of the guarantee (named).** The arithmetic itself is not checked: a
  value that is computed and answered but never stored is not refused.
- **Conforms.** node (both persistence adapters). The frozen backends keep the
  database's own error, a 500.
- **Provenance.** #8307, #8309, #8329. Tier: **behavioral** —
  `test/behavioral/wire-golden/stored-number-range.json`.

### RS-50 · A request key the route does not declare is a 422 at that key, never dropped
- **Guarantee.** An HTTP request carries only what its route reads. A query key
  the route does not declare, or a field its JSON body record does not declare,
  is refused with `field.unknown` at that key. The answer names the key and
  lists the accepted ones, in the message and in `params: { field, accepted }`,
  beside the other faults of the same input (a misspelt field also leaves a
  required one missing). Nested records, lists of records and the matching arm
  of a union are checked the same way. An answer lists at most 20 such keys.
- **A field the route does not write.** Where the route is one aggregate's
  create or operation, a body field the aggregate's response record has and the
  route does not take (`id`, `rowVersion`, a `protected` or `stamped` field) is refused with
  `field.read-only` instead, in the same shape: it exists and cannot be set
  here. The answer is the same for every caller, so it never confirms a name a
  caller may not see: an `internal`, `secret` or `mask unless` field is refused
  as `field.unknown`. So is every field but `id` and `rowVersion` where not all
  callers of the route may read the record: its by-id read has a gate, asks for
  a sign-in the route does not, or is not served, or a `deny`, a conditional
  read level or a filter on `currentUser` leaves some callers without a row.
- **What the runtime reads.** `page`, `pageSize`, `sort` and `dir` are declared
  by the routes that page. The `tenant` query parameter is accepted on the
  link-only `GET` routes that read it, and nowhere else. Headers are not checked.
- **Trigger.** `GET /api/orders?status=open` on a list with no such parameter;
  `POST /api/orders {"code": "A", "colour": "red"}`.
- **Observable.** `422`, `errors: [{ pointer: "/status", code: "field.unknown",
  params: { field: "status", accepted: ["page", "pageSize", "sort", "dir"] } }]`.
- **Not part of the guarantee (named).** A route whose body is a `raw body` or a
  form: a foreign client dictates that format, so what it adds, to the body or
  the query, is ignored. A route that takes no body, such as an operation
  without parameters or a `DELETE`, reads none and accepts any (RS-39); its
  query is checked.
  An event and a stored row are not requests, so a key that another version of
  the model wrote is still accepted.
- **Conforms.** node (both persistence adapters). The frozen backends drop the
  key.
- **Provenance.** #3868. Tier: **behavioral** — `test/behavioral/unknown-input.mjs`,
  since the typed client of a `test e2e` block cannot send such a key.

## Adding a rule

When a cross-backend runtime bug is fixed:

1. Add an `RS-N` entry to `test/conformance/semantics-rules.ts` (id, title,
   `.ddd` trigger sketch, conforming backends, provenance PR, lowest gating
   tier, `observedBy` and `gates`).  `observedBy` names what the gates see,
   from a closed set (`wire`, `persisted-row`, `schema`, `emitted-text`,
   `emitted-absence`, `compile`, `log`); `gates` names the tests and fixtures
   that see it, each one a file CI runs.  A title or observable that claims a
   storage, transaction or load fact needs an observer that sees it
   (`persisted-row` or `schema`); until one is built, the rule declares
   `unobserved: { classes: [...], tracked: "#N" }` with a live-fence issue.
   `semantics-observers.test.ts` holds all of this, and prints the matched
   phrase and the fixes when a claim outruns its observers.
2. Add the human clause here, mirroring the registry; its `- **Conforms.**`
   line lists the registry's `conforms`, and `**Targets:**` its `targets`.
3. If the rule is **T0-gateable**, add the static assertion in
   `test/conformance/`. If **T1/T2**, add the round-trip to
   `test/behavioral/corpus.json` (it then gates every backend's behavioral
   leg).
4. `semantics-rules.test.ts` fails until the registry entry is well-formed and
   its `backends` are a subset of the five — so a rule can't be added as prose
   only.
5. Regenerate the committed spec mirror:
   `UPDATE_SEMANTICS_SPEC=1 npx vitest run test/conformance/semantics-spec-sync.test.ts`
   and commit `test/conformance/semantics-spec.json` — `semantics-spec-sync.test.ts`
   gates the drift.

### Claim the NUMBER before you build

The registry is append-only with a monotonic counter and **no reservation
mechanism**, so two agents minting rules in parallel collide every time — and
`RS-26` was minted twice on 2026-08-03 by two branches that were both correct.
The `id` contract ("never renumbered") settles *who* moves — whichever landed
on `main` first keeps the number — but the loser then renames across every
citing file, which on that occasion was 23 of them.

**So: state the id you are taking in your draft PR title/body before you write
the rule**, the same way CLAUDE.md has you claim the work itself. Read the open
drafts first; if one already claims your number, take the next.

If you do have to renumber, note that applying `26→27, 27→28, 28→29` as a
left-to-right sweep **double-bumps** anything already advanced during conflict
resolution. Verify with a uniqueness check over the emitted ids rather than by
reading the diff:

```bash
grep -o 'id: "RS-[0-9]*"' test/conformance/semantics-rules.ts | sort | uniq -d
```

### Make the fixture able to falsify the rule

A rule is only as good as the data its fixture carries. **RS-30** (declared-error
extension members are camelCase) sat undetected because the one golden recording
a declared-error body used `error NotFound { resource: string }` — and
`resource` is the same string in snake_case and camelCase. Before trusting a new
gate, ask what its fixture would have to look like for the rule to *fail*:

| rule about | fixture must carry |
|---|---|
| casing | a **multi-word** field name |
| defaults | a value that differs from the type's zero value |
| an override being honoured | a **non-default** override — default emission cannot distinguish "resolved to the default" from "hardcoded" |
| an error arm | the path the rule's own `trigger` sentence names, not just the fall-through arm |

And verify the gate by reverting **the emitter line**, not by stashing the
working tree: if the fix is already committed, `git stash push -- src/` reverts
nothing and the test passes vacuously.

## Current state

- **Registry.** Every rule (RS-1 onward) lives in
  `test/conformance/semantics-rules.ts`, with a well-formedness gate. Each rule
  names the lowest tier that gates it.
- **T0 static.** Every rule assertable from emitted source is gated per-PR
  across all five backends (for example RS-2 `enum-casing-parity`, RS-3
  `wire-no-leak-parity`, RS-5 `union-find-absence-parity`).
- **T1/T2 behavioral.** The node leg boots the Hono deployable on PGlite; the
  python, dotnet, java and elixir legs, and the dapper and mikroorm persistence
  adapters, boot the generated backend on a Postgres sidecar and HTTP-dispatch
  the same emitted api e2e, per-PR and path-scoped.
- **Diffable spec artifact.** The registry is mirrored to a committed JSON spec at
  [`test/conformance/semantics-spec.json`](../test/conformance/semantics-spec.json)
  (the `langium-generated` "derived file + CI drift gate"
  precedent) so a contract change surfaces as a reviewable JSON diff. The
  registry is a **global toolchain contract**, not a per-generated-system fact,
  so the mirror lives here — it is **not** emitted into each system's derived artifacts
  bundle. The JSON is derived by `serializeSemanticsSpec()` in
  `semantics-rules.ts` and pinned by `semantics-spec-sync.test.ts`; regenerate
  after editing the registry with
  `UPDATE_SEMANTICS_SPEC=1 npx vitest run test/conformance/semantics-spec-sync.test.ts`
  and commit the result.
