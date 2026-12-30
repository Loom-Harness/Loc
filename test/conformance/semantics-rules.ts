// ---------------------------------------------------------------------------
// Runtime-semantics conformance rule registry (RS-rules).
//
// The machine-readable source of truth behind `docs/conformance-semantics.md`.
// Each entry names a cross-backend RUNTIME guarantee — the values a booted
// backend actually sends/accepts over the wire — that the STRUCTURAL parity
// gate (`docs/conformance.md`, the OpenAPI spec-diff) is blind to.
//
// Every rule here was established by a real fix (see `provenance`); the point
// of the registry is that the next regression is a NAMED rule violation, and
// that there is one target for the enforcement work (A6.2 — a second backend
// in the per-PR behavioral tier). `semantics-rules.test.ts` pins the shape so
// a rule can't be added as prose only.
//
// Boundary: a guarantee belongs here ONLY if a structural spec-diff cannot
// catch its violation. Spec shape (operationIds, schema names, field-name
// sets, enum value-sets, 7807 envelope) stays in `docs/conformance.md`.
// ---------------------------------------------------------------------------

/** The five backends the runtime contract spans. */
export const BACKENDS = ["node", "dotnet", "java", "python", "elixir"] as const;
export type Backend = (typeof BACKENDS)[number];

/** The lowest tier that can gate a rule today (see conformance-semantics.md
 *  § "How a rule is enforced"):
 *   - `static`      : assertable against emitted source, no boot (per-PR).
 *   - `behavioral`  : needs a booted round-trip; per-PR only for node today
 *                     (T1) until A6.2 widens the behavioral tier (T2).
 *   - `full`        : only the nightly/label 5-backend docker stack (T3). */
export type GatingTier = "static" | "behavioral" | "full";

/** What a gate can see of a running or generated system.  A rule names the
 *  observables its gates read, so a claim no observer can see is visible:
 *   - `wire`            : a booted backend's response (corpus goldens, probes);
 *   - `persisted-row`   : a booted test reads the stored row itself;
 *   - `schema`          : the emitted DDL or the live schema is compared;
 *   - `emitted-text`    : a string assertion on generated source;
 *   - `emitted-absence` : generated source must NOT contain something;
 *   - `compile`         : the generated project builds;
 *   - `log`             : log output is asserted. */
export const OBSERVABLES = [
  "wire",
  "persisted-row",
  "schema",
  "emitted-text",
  "emitted-absence",
  "compile",
  "log",
] as const;
export type Observable = (typeof OBSERVABLES)[number];

/** A class of fact a rule's text can assert that only some observables see
 *  (the phrases that detect each are `FACT_CLASSES` in
 *  `semantics-observers.test.ts`). */
export type FactClass = "storage" | "transaction" | "load";

export interface SemanticsRule {
  /** Stable id — `RS-<n>`. Never renumbered; a retired rule is marked, not
   *  deleted, so provenance links stay valid. */
  readonly id: `RS-${number}`;
  readonly title: string;
  /** One-line sketch of the `.ddd` construct that triggers the rule. */
  readonly trigger: string;
  /** The observable runtime behavior a conforming backend exhibits. */
  readonly observable: string;
  /** Backends that conform today. A backend flagged as a *target* (the rule
   *  is a guard against a known-open regression, not yet proven everywhere)
   *  is listed in `targets`, not here. */
  readonly conforms: readonly Backend[];
  /** Backends where the rule is asserted defensively against a known/possible
   *  regression rather than proven-conforming. Subset-disjoint from `conforms`. */
  readonly targets?: readonly Backend[];
  /** The fix(es) that established the rule — PR refs / gap-doc sections. */
  readonly provenance: readonly string[];
  readonly tier: GatingTier;
  /** What the rule's gates observe. */
  readonly observedBy: readonly Observable[];
  /** The tests and fixtures that observe the rule: a vitest file, a corpus
   *  fixture with a sidecar, a behavioural system or spec, or a script a
   *  workflow runs. */
  readonly gates: readonly string[];
  /** A fact class the rule asserts that none of its observers can see, with
   *  the live-fence issue that tracks building the observer — or `all` when
   *  nothing observes the rule. */
  readonly unobserved?: {
    readonly classes: readonly FactClass[] | "all";
    readonly tracked: `#${number}`;
  };
}

export const SEMANTICS_RULES: readonly SemanticsRule[] = [
  {
    id: "RS-1",
    title: "Wire keys are camelCase, both directions",
    trigger: "an aggregate with a multi-word field (`commitSha: string`) on create/update",
    observable:
      'POST {"commitSha":…} persists commit_sha and reads back {"commitSha":…}; a multi-word field is never silently dropped to a 422',
    conforms: ["node", "dotnet", "java", "elixir"],
    targets: ["python"],
    provenance: ["#1620", "#1632", "#1636"],
    // Gated per-PR on node (behavioral-e2e) and now python (behavioral-e2e-
    // python, A6.2): the create→read round-trip asserts camelCase customerId/
    // placedAt survive both directions.
    observedBy: ["wire"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/payments.ddd",
      "test/behavioral/systems/ledger.ddd",
    ],
    tier: "behavioral",
    unobserved: { classes: ["storage"], tracked: "#6069" },
  },
  {
    id: "RS-2",
    title: "Enum values use declared casing on the wire",
    trigger: "enum BuildState = Passed | Failed; a field of that type on a create body",
    observable:
      'POST {"buildState":"Passed"} → 201 and reads back "Passed" (not "passed"/"PASSED")',
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["#1622"],
    // Gated statically per-PR by test/conformance/enum-casing-parity.test.ts —
    // the emitted enum definition fixes the wire value, no boot needed.
    observedBy: ["wire", "emitted-text", "emitted-absence"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/payments.ddd",
      "test/behavioral/systems/shapes.ddd",
      "test/conformance/enum-casing-parity.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-3",
    title: "No persistence-internal columns leak to the wire",
    trigger:
      "any read of a softDeletable/auditable aggregate, or an ORM that auto-stamps timestamps",
    observable:
      "GET returns exactly the wireShape keys — no inserted_at/updated_at, no internal jsonb envelope",
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["§14", "#1628"],
    // Gated statically per-PR by test/conformance/wire-no-leak-parity.test.ts —
    // asserts the framework-timestamp leak signature is absent at each backend's
    // wire-serialization site.
    observedBy: ["wire", "emitted-text", "emitted-absence"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/payments.ddd",
      "test/behavioral/systems/ledger.ddd",
      "test/behavioral/systems/shapes.ddd",
      "test/conformance/wire-no-leak-parity.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-4",
    title: "Declared temporal fields round-trip",
    trigger: "an aggregate declaring `createdAt: instant` with an explicit create",
    observable:
      'POST {"createdAt":"2026-01-01T00:00:00Z"} reads back the same instant (ORM auto-value does not clobber it)',
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["#1626", "RST-9"],
    // Gated behaviorally on node and python per-PR (A6.2): the order create→read
    // asserts placedAt reads back equal to the submitted instant.  The
    // corpus-dotnet order round-trip now asserts the same (RST-9 canonicalized
    // the .NET instant wire form — trailing zero fractional seconds trimmed to
    // `…00Z` — bringing it into parity with node/python).
    observedBy: ["wire"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/fixtures/corpus/declared-timestamp-columns.ddd",
      "test/fixtures/corpus/datetime-wire.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-5",
    title: "Union-variant absence match is a presence check everywhere",
    trigger: "`find one X or absent` feeding a match { X => … | absent => … }",
    observable:
      "the absent arm is taken when the row is missing, identically across backends (nullable-subject ternary)",
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["#1631"],
    // Gated statically per-PR by the pre-existing
    // test/conformance/union-find-absence-parity.test.ts — it anchors each
    // backend's absence-check leaf (node `result == null`, python `is None`, …)
    // and the 404 ProblemDetails mapping across all five.
    observedBy: [],
    gates: [],
    tier: "static",
    unobserved: { classes: "all", tracked: "#6069" },
  },
  {
    id: "RS-6",
    title: "Boolean create defaults materialize at the wire boundary",
    trigger: "`active: bool = true`; a create body omitting `active`",
    observable: 'POST {} (no active) reads back {"active":true}, not a zero-value false/null',
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    // dotnet/elixir were `targets` until verified: .NET binds the declared
    // value as a create-record positional default (`bool Active = true`), Phoenix
    // as an Ecto schema default + changeset `put_default(:active, true)`. Both are
    // pinned statically by test/conformance/create-input-default-parity.test.ts
    // and behaviourally by the `field-defaults` corpus case (its e2e asserts
    // `read.active` is true after a create omitting it; the wire golden records
    // on all seven wire-gated legs with no skip/waiver).
    //
    // Gated per-PR on node and python (A6.2), and on Java via the behavioral tier
    // (RST-10). The python behavioral gate surfaced (and the fix closed) a real
    // parity bug: the FastAPI create model hardcoded `active: bool = False` (the
    // zero value) instead of the declared default — omitting `active` arrived
    // False. Fix: the create request field uses the field's lowered `default`
    // expr (routes-builder.ts requestFieldDecl). Java (RST-10) hit the same class:
    // the Spring create record made the defaulted field a required primitive and
    // 400ed on an omitted key — fixed by boxing the create-DTO component and
    // materializing the declared default in the request→domain mapping (service.ts).
    provenance: ["full-code-review-2026-07 B14", "RST-10"],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/fixtures/corpus/field-defaults.ddd",
      "test/conformance/create-input-default-parity.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-7",
    title: "Value-object subfields survive a storage round-trip",
    trigger:
      "valueObject Money { amount, currency } as an aggregate field on a jsonb-storing backend",
    observable:
      "GET returns the nested {amount,currency}; a later op reading self.price.amount does not raise",
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["#1660"],
    // Gated per-PR on node and python (A6.2): the product create→read asserts
    // the nested Money VO round-trips.
    observedBy: ["wire"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/shapes.ddd",
      "test/fixtures/corpus/core-domain.ddd",
      "test/fixtures/corpus/nested-valueobject.ddd",
      "test/fixtures/corpus/vo-decimal-derived.ddd",
    ],
    tier: "behavioral",
    unobserved: { classes: ["storage"], tracked: "#6069" },
  },
  {
    id: "RS-8",
    title: "Associations persist and preload on round-trip",
    trigger: "an op mutating a containment or X id[] ref-collection (`lines += …`, `members += t`)",
    observable:
      "after the op, GET nests the added child / lists the added id — no in-memory projection that omits the join write",
    conforms: ["node", "java", "python", "elixir"],
    targets: ["dotnet"],
    provenance: ["§11c", "#1626"],
    // Gated per-PR on node and python (A6.2). The python behavioral gate
    // surfaced (and the fix closed) a real codegen bug on this exact path — the
    // emitted FastAPI route wrapped a cross-aggregate operation-param id as
    // `ProductId(...)` without importing it; the route import collector now
    // draws candidates from every context aggregate (routes-builder.ts).
    observedBy: ["wire"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/shapes.ddd",
      "test/behavioral/systems/wire-contract.ddd",
      "test/fixtures/corpus/acronym-names.ddd",
      "test/fixtures/corpus/contained-part-rebuild.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-9",
    title: "Error bodies converge on RFC 7807 with the 400/422 split",
    // The trigger now names the framework faults too.  Stating it as only "a
    // create violating an invariant vs a create with a malformed body" was why
    // the rule read as satisfied while a wrong verb, an unknown path and an
    // unreadable body answered five different shapes across three statuses:
    // those requests never reach an emitted arm, so nothing the rule described
    // ever exercised them.
    trigger:
      "a create violating an invariant, a create with a malformed body, and a request the FRAMEWORK refuses (unknown path, unserved verb, unreadable body)",
    observable:
      "malformed body → 400, well-formed-but-invalid → 422; identical problem-body shape (`type: about:blank`, application/problem+json) on every backend, whether the domain or the framework refused",
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["#1620", "generated-code-review-2026-06-30"],
    // Statically gated per-PR by framework-error-contract-parity.test.ts on the
    // framework half — the behavioural tier cannot reach it, since the emitted
    // suites only make requests the API serves.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/wire-contract.ddd",
      "test/conformance/framework-error-contract-parity.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-10",
    title: "Rehydration trusts the store — invariants guard transitions only",
    trigger:
      "an aggregate with an invariant; a persisted row that predates a tightened invariant is read back",
    observable:
      "GET/findAll return the stored row (no invariant re-run on load), so it can be repaired via an operation; create and every mutator still assert",
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: ["generated-code-ddd-review-2026-07 §S6"],
    // Gated statically per-PR by test/conformance/rehydration-trust-parity.test.ts
    // on the two backends that construct domain objects on load (node + python:
    // repos hydrate via the non-asserting `_rehydrate`, while `create`/ops keep
    // asserting). .NET/Java materialize via EF/JPA and elixir loads Ecto
    // structs — no invariant runs on those load paths by construction.
    observedBy: ["emitted-text", "emitted-absence"],
    gates: [
      "test/conformance/rehydration-trust-parity.test.ts",
      "test/adapters/node-mikroorm.test.ts",
    ],
    tier: "static",
    unobserved: { classes: ["load"], tracked: "#6069" },
  },
  {
    id: "RS-11",
    title: "A created `optimisticallyConcurrent` aggregate reads back at version 1",
    trigger: "an `optimisticallyConcurrent` aggregate created via POST, then read back",
    observable:
      "the optimistic-concurrency `version` on the first read is 1 — the `optimisticallyConcurrent` capability declares `token version: int = 1` (src/macros/prelude.ts), mirrored to `version INTEGER NOT NULL DEFAULT 1`. All five backends honor it: elixir carries the Ecto `default: 1`, and node/dotnet/java/python seed it in the domain `create` factory (`constructionSeededFields`) since a `token` field is dropped from the create body — node additionally stamps it in its versioned save, which is why it read back at 1 even while its factory left the in-memory aggregate at 0 (M-T6.63).",
    // Canonical value is 1 per the capability's `= 1` default — NOT a majority
    // vote (three backends agreed on the WRONG value).  Closed by M-T6.11
    // (#2255); re-verified per-PR by the M-T9.11 wire-golden gate, which pins
    // `version: 1` on the `payments` create→read round-trip on every backend.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "M-T9.11 differential run 30277275068",
      "PR #2220",
      "src/macros/prelude.ts (versioned `= 1`)",
      "fixed by M-T6.11 (PR #2255)",
      "pinned per-PR by the wire-golden gate (payments)",
    ],
    observedBy: ["wire", "schema"],
    gates: [
      "test/behavioral/systems/payments.ddd",
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/wire-contract.ddd",
      "test/fixtures/corpus/concurrency-conflict.ddd",
      "test/system/concurrency-version-column.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-12",
    title: "Money wire scale is consistent across backends",
    trigger: "a money-typed field serialized to the wire (e.g. `costFloor`)",
    observable:
      'a money-typed field serializes at a FIXED scale of 4 on every backend — the canonical NUMERIC(19,4) storage scale (`MONEY_WIRE_SCALE`, src/generator/money-scale.ts). `12.5`, `12.50` and `12` all read back as `"12.5000"`, stored or derived. The quantize is HALF-EVEN (banker rounding) on the exact value: `0.12345` reads back as `"0.1234"`, `0.12355` as `"0.1236"`. Each backend quantizes at the wire boundary: node `.toFixed(4, Decimal.ROUND_HALF_EVEN)`, .NET `Math.Round(x, 4, MidpointRounding.ToEven).ToString("F4")`, Java `setScale(4, RoundingMode.HALF_EVEN)`, Python `quantize(1e-4, ROUND_HALF_EVEN)`, Elixir `Decimal.round(x, 4, :half_even)` (`round_money/1`).',
    // Owner decision (2026-07-27, refined 07-28): fixed scale 4, NOT "preserve
    // the submitted scale" — node's decimal.js normalizes at parse time and so
    // cannot echo a submitted scale at all, making a fixed scale the only
    // representable consistent choice.  Closed by M-T6.22 (#2255).
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "M-T9.11 differential run 30277275068",
      "PR #2220",
      "owner decision 2026-07-27 (fixed scale 4)",
      "fixed by M-T6.22 (PR #2255)",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/behavioral/systems/wire-contract.ddd",
      "test/fixtures/corpus/projection-aggregation.ddd",
      "test/fixtures/corpus/optional-valueobject.ddd",
      "test/fixtures/corpus/provenance-money.ddd",
      "test/generator/projection-aggregate-money-scale.test.ts",
    ],
    tier: "behavioral",
    unobserved: { classes: ["storage"], tracked: "#6069" },
  },
  {
    id: "RS-13",
    title: "A create POST returns the id envelope, not the whole aggregate",
    trigger: "any aggregate created via `POST /api/<plural>`",
    observable:
      'the 201 body is the id envelope `{"id": …}` and nothing else, on every backend. Elixir used to return the FULL aggregate (`{"id":…,"owner":"alice","balance":0}`) — a client written against the declared create response could read fields on one backend it cannot read on the other four. The OpenAPI spec-diff was structurally blind to it: the specs AGREED (elixir publishes the `{id}` envelope too); only the bytes differed.',
    // Found by the M-T9.11 per-PR wire-golden gate on the shared `ledger` /
    // `payments` / `sales` / `shapes` systems: four backends agree on the id
    // envelope and elixir is the outlier.  Here the majority and the oracle
    // coincide — the emitted OpenAPI create response is the id envelope, so
    // elixir is over-returning against its OWN published contract.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "M-T9.11 slice (c) wire-golden gate",
      "test/behavioral/wire-golden/{ledger,payments,sales,shapes}.json",
      "found: elixir `create_result/2` json(serialize(record)) vs its own Create<Agg>Response `{id}` schema (openapi-emit.ts)",
      'fixed: elixir create actions now answer `%{"id" => record.id}` (api-emit.ts x2, eventsourced-emit.ts)',
    ],
    observedBy: ["wire"],
    gates: [
      "test/behavioral/systems/sales.ddd",
      "test/behavioral/systems/payments.ddd",
      "test/behavioral/systems/ledger.ddd",
      "test/behavioral/systems/shapes.ddd",
      "test/behavioral/systems/wire-contract.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-14",
    title: "`rowVersion` increments on every persisted mutation, document shapes included",
    trigger:
      "an `optimisticallyConcurrent` aggregate with `shape: document` (jsonb-stored): create, invoke an operation, read back",
    observable:
      "the optimistic-concurrency `version` reads back 1 + one per persisted mutation, for EVERY `shape:`. every backend now does. Historically the other three each dropped the bump on a DIFFERENT shape, which is why no single fixture caught it — document `Cart` / embedded `Wishlist` / plain `Order` (2 / 2 / 3 canonical) read back 1 / 2 / 3 on dotnet+java and 2 / 1 / 1 on elixir. dotnet/java: the ORM concurrency token is bound to a mapped column and a document aggregate's `version` lives inside the jsonb blob — the `dapper` persistence adapter (raw Npgsql, same .NET emitters, hand-rolled document SQL) increments correctly, which localizes the gap to the EF/JPA mapping rather than the .NET/Java wire emitters. elixir: the mirror image — the document path bumps, but an operation on an embedded/plain aggregate persists without touching `version` at all.",
    // RS-11 covered version at CREATE only; this is the INCREMENT path, and it
    // is shape-dependent AND inverted between backends.  Exactly the class the
    // differential exists to find: a field no test author thought to assert.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "M-T9.11 slice (c) wire-golden gate",
      "test/behavioral/wire-golden/shapes.json seq #3/#7; sales.json seq #12",
      "fixed (dotnet): the document SaveAsync resolves the next version first and stamps it into the serialized snapshot (`ToSnapshot() with { Version = … }`, emit/repository.ts)",
      "fixed (java): the document upsert writes the incremented counter back into the blob via `jsonb_set(excluded.data, '{version}', …)` (emit/document-store.ts)",
      "fixed (elixir): the relational/embedded operation persist path bumps `version` like the document path already did (context-emit.ts)",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/behavioral/systems/shapes.ddd",
      "test/behavioral/systems/sales.ddd",
      "test/fixtures/corpus/document.ddd",
      "test/fixtures/corpus/embedded.ddd",
      "test/fixtures/corpus/concurrency-conflict.ddd",
      "test/generator/java/generator-java-shapes.test.ts",
    ],
    tier: "behavioral",
    unobserved: { classes: ["storage"], tracked: "#6069" },
  },
  {
    id: "RS-15",
    title: "A domain-floor rejection is 422, not 400",
    trigger:
      "an `operation` whose `precondition` is false at call time, or a violated `invariant` — any rejection the DOMAIN makes on a well-formed request",
    observable:
      'every backend answers 422 "Unprocessable Entity" with the RFC 7807 body. The request is well-formed; the server refuses it on SEMANTIC grounds, which is exactly what RFC 9110 reserves 422 for — 400 stays for a malformed or unparseable request. This also makes the denial ladder identical everywhere: `when` state gate -> 409, `requires` -> 403, precondition/invariant -> 422.',
    // Owner decision (2026-07-29).  Found by the M-T9.11 wire-golden gate:
    // node/python/dotnet/java answered 400 while elixir answered 422 — and
    // elixir's was the DELIBERATE, documented ladder, not an accident.  So this
    // was RS-12's shape (an open canonical decision), NOT RS-13's (a
    // one-backend bug), and the majority was the side that moved.  RS-11 is the
    // standing reminder that a vote is not an oracle.
    //
    // The four backends that moved already DECLARED 422 on these routes
    // (wire-boundary validation), so the published OpenAPI contract did not
    // change — only which rejections land on it.
    //
    // NOTE the `detail` WORDING is still divergent and is tracked separately:
    // node/python/dotnet/java name the failed predicate ("Precondition failed:
    // <expr>"), elixir sends a generic "A precondition failed".  RFC 7807 wants
    // `detail` specific to the occurrence, so elixir is the side to move; that
    // needs the predicate source threaded through its `:precondition_failed`
    // denial atom, which is a mechanism change rather than a status one.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found by the M-T9.11 wire-golden gate (test/behavioral/systems/wire-contract.ddd)",
      "owner decision 2026-07-29: 422, adopting elixir's deliberate denial ladder",
      "node routes/workflow/projection/explicit-handler onError; python _domain handler; dotnet DomainExceptionFilter; java onDomain",
    ],
    observedBy: ["wire"],
    gates: [
      "test/behavioral/systems/wire-contract.ddd",
      "test/fixtures/corpus/domain-floor-messages.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-16",
    title: "The RFC 7807 `type` member is always present",
    trigger:
      "any error response — a tripped precondition, a wire-validation failure, a framework 404, a declared `error` payload — on a backend serving an api",
    observable:
      'the problem+json body carries all five RFC 7807 members — `type`, `title`, `status`, `detail`, `instance` — with `type` never omitted. Its VALUE depends on the kind of error: a FRAMEWORK problem (domain floor, wire validation, aggregate-not-found) carries "about:blank"; a DECLARED `error` payload carries its derived `/errors/<kebab-name>` URI (`errorTypeUri`, e.g. "/errors/not-found"). Omitting `type` is legal per RFC 9457 (absent means about:blank) but it is a WIRE divergence: a client reading `body.type` gets a string on four backends and `undefined` on the fifth.',
    // Found by the M-T9.11 wire-golden gate the moment the error envelope
    // joined it (RS-15) — the first time any golden contained an error body.
    // Java was the outlier for a framework reason, not an emitter oversight:
    // Spring's `ProblemDetailJacksonMixin` annotates `getType()`
    // `@JsonInclude(NON_DEFAULT)`, so the about:blank URI that
    // `ProblemDetail.forStatus` installs is silently dropped on the way out.
    // The fix writes it through `setProperty` instead, which serializes via the
    // mixin's `@JsonAnyGetter` (no suppression, and no duplicate key precisely
    // because `getType()` stays suppressed).  Verified on a real boot, not just
    // an emitted-string assertion.
    //
    // `instance` needed no help on any backend: Spring's message converter
    // fills a null instance with the request URI on the way out.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found by the M-T9.11 wire-golden gate (test/behavioral/systems/wire-contract.ddd seq #7) once RS-15 put an error body in the golden",
      "fixed (java): ApiExceptionAdvice's problem() sets `type` via setProperty to bypass Spring's NON_DEFAULT suppression",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/behavioral/systems/wire-contract.ddd",
      "test/fixtures/corpus/operation-returns.ddd",
      "test/conformance/problem-arm-census.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-17",
    title: "A `when` state-gate rejection names the operation it refused",
    trigger:
      "an `operation … when <pred>` invoked in a state the predicate rejects — the 409 rung of the denial ladder",
    observable:
      'every backend answers 409 with title "Disallowed" and the occurrence-specific detail "operation \'<op>\' is not allowed in the current state of <Agg>." — never the predicate source — and the code `problem.state-gate`, built once by `disallowedDetail` (src/ir/util/denial-detail.ts). The TITLE is the error NAME, not the status reason phrase — the sibling 409 rungs (UniquenessConflict / ConcurrencyConflict) are the ones titled "Conflict".',
    // Two independent divergences, and the split was NOT the one first recorded.
    //   * `detail` — elixir alone sent a fixed sentence ("Operation not allowed
    //     in the current state") because `:disallowed` was a bare atom carrying
    //     no message.  Same shape and same fix as RS-15: the reason is now a
    //     `{:disallowed, msg}` tuple built at the PRODUCER, which is why the
    //     event-sourced `command_error/2` clause being SHARED across an
    //     aggregate's commands never mattered — the consumer only binds it.
    //   * `title` — elixir AND **python** sent "Conflict".  The first draft of
    //     this rule recorded a 4-vs-1 split with python on the conforming side;
    //     that was inferred from python's (correct) DETAIL and never checked
    //     against its title.  It is 3-vs-2.  Recorded because it is the second
    //     time on this rule that the cheap inference was wrong.
    // Direction decided by Loom's own rule, not a vote: `errorTitle`
    // (src/util/error-defaults.ts) derives a title by humanising the ERROR NAME,
    // falling back to the status reason phrase only when there is no named
    // error — and `Disallowed` is a blessed stdlib name in STDLIB_ERROR_STATUS.
    //
    // NOT fixed here: elixir hardcodes the 409 literal where the other four
    // resolve it through `resolveErrorStatus("Disallowed", …)`, so an
    // `httpStatus Disallowed -> N` override moves four backends and not the
    // fifth.  That is the ladder-routing gap — mission M-T5.20.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-07-30 while extending the M-T9.11 golden set to the corpus feature cases — by READING the freshly-minted `state-gate` golden, before booting a second backend",
      "fixed (elixir): `{:disallowed, msg}` denial tuple + title Disallowed, via src/generator/elixir/vanilla/denial.ts",
      "fixed (python): the DisallowedError handler titled the response Conflict",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/state-gate.ddd",
      "test/generator/domain-denial-detail-parity.test.ts",
      "test/conformance/override-status-title-parity.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-18",
    title: "A provenanced field's lineage rides the wire as `<field>_provenance`",
    trigger: "a GET on an aggregate carrying a `provenanced` field (provenance.md)",
    observable:
      "the response body carries the lineage under the co-located snake_case key `<field>_provenance` (e.g. `total_provenance`), NOT a camelCase `<field>Provenance`. This is the one key in the wire shape that is deliberately NOT camelCase — it mirrors the backing jsonb column name, it is what `docs/provenance.md` documents, and it is what the SCAFFOLDED FRONTEND reads.",
    // Java emitted `totalProvenance` — its DTO record component name went
    // straight onto the wire.  A 4-vs-1 split where, unusually, the MAJORITY was
    // right: `<field>_provenance` is the documented key (provenance.md
    // §"Scaffolded UI") and the generated React detail page reads
    // `data.<field>_provenance` verbatim (scaffold/_body-builders.ts).  So the
    // camelCase key did not merely differ — it SILENTLY BLANKED the provenance
    // "?" disclosure on every generated UI pointed at a Java backend, with no
    // error anywhere: the frontend reads a key the backend never sends.
    //
    // Fixed with `@JsonProperty("<field>_provenance")` so the record keeps an
    // idiomatic Java component name while the wire key matches.  Verified on a
    // REAL BOOT (gradle:9-jdk25 + postgres), not an emitted-string assertion —
    // the whole failure mode here is a name that looks right in the source.
    //
    // Note this cuts AGAINST the general convention: every other wire key is
    // camelCase (`unitPrice`, `amountDue`, `createdAt`).  A future
    // "normalise the wire to camelCase" sweep must treat this key as a
    // deliberate exception, or it will re-break the frontend.
    //
    // A SECOND, LATER FINDING on the same rule, and the more instructive half.
    // This rule first shipped with elixir in `conforms` on the strength of a
    // GENERATED-SOURCE GREP.  When the elixir leg was finally BOOTED (2026-08-01),
    // it turned out vanilla never put the key on the wire AT ALL — its REST
    // serializer projects `wireShape`, and the provenance sidecar is not a
    // `wireShape` member on any backend (node appends it separately, after the
    // shape).  The grep had matched the co-located jsonb COLUMN, not the wire
    // key.  A generated-source grep is not a wire observation; only a boot is.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-07-30 by READING the freshly-minted `provenance` golden during the M-T9.11 coverage expansion — one key out of camelCase in an otherwise camelCase body",
      "confirmed by generating all five backends and diffing the emitted key, then by booting the Java project",
      "fixed (java): @JsonProperty on the DTO record component, src/generator/java/emit/dto.ts",
      "REOPENED 2026-08-01: the elixir leg's first real boot showed the key missing entirely — the earlier all-five close was inferred from a grep that matched the jsonb column, not the wire",
      "fixed (elixir): src/generator/elixir/vanilla/wire-serialize.ts appends the sidecar after the wire shape, as node does",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/provenance.ddd",
      "test/fixtures/corpus/provenance-money.ddd",
      "test/conformance/provenanced-wire-parity.test.ts",
    ],
    tier: "behavioral",
    unobserved: { classes: ["storage"], tracked: "#6069" },
  },
  {
    id: "RS-19",
    title: "A declared `error` variant's fields ride the problem body",
    trigger:
      "an operation returning `T or <Error>` (payloads.md) whose error variant is selected — e.g. `operation reject(): string or NotFound { fail NotFound { resource: code } }`",
    observable:
      'the RFC 7807 response carries the error payload\'s DECLARED FIELDS as extension members alongside type/title/status/detail — `NotFound { resource: string }` puts `"resource": "OR1"` on the body. The emitted OpenAPI for the union already declares them, so omitting them is a spec violation as well as a wire divergence.',
    // Java emitted the arm's status, title, type and detail and then dropped the
    // payload entirely: the client got a 404 with the right shape and NO DATA,
    // and `body.resource` read null on java alone.  The failure is quiet in a way
    // a status-only assertion cannot see — `toThrow(404)` passes on all five.
    //
    // Note java's sibling FIND-absence arm already set `resource` (hardcoded to
    // the aggregate name), which is why `union-find-absence` passed while
    // `operation-returns` did not — the two arms were written independently.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      'found 2026-07-30 by the M-T9.11 golden gate on the newly-minted `operation-returns` case (java leg): $.resource — golden "OR1" vs java null',
      "fixed (java): the union error arm projects `a.member.fields` via setProperty, src/generator/java/emit/api.ts",
      "fixed (dotnet, 2026-07-31): the same arm discarded the variant with `case <Union>_<Tag> _:` and so could project nothing — found only when the dotnet leg was actually run; the rule was briefly recorded as all-five conforming after the java fix alone",
    ],
    observedBy: ["wire"],
    gates: ["test/fixtures/corpus/operation-returns.ddd"],
    tier: "behavioral",
  },
  {
    id: "RS-20",
    title: "`rowVersion` counts persisted mutations, not entity-graph dirtiness",
    trigger:
      "an `optimisticallyConcurrent` aggregate whose mutation touches only a CHILD (a single `contains`), whose create also writes a value-object collection, or whose command re-assigns a value the row already holds",
    observable:
      "`version` is 1 at create and +1 per persisted mutation, independent of WHICH part of the aggregate graph changed (RS-11 + RS-14) and of whether any column value actually differs. Java diverged in BOTH directions: a `ship` op mutating a single containment read back 1 where the canonical value is 2 (the bump is missed), a create carrying a value-object collection read back 2 where the canonical value is 1 (an extra bump), and an idempotent command read back 2 where the canonical value is 3.",
    // Root cause was one mechanism, not three bugs: java mapped `version` to JPA
    // `@Version`, and Hibernate bumps that from the dirtiness of the ROOT
    // entity's own state.  A change confined to a child/collection does not mark
    // the root dirty (no bump); a re-assignment of an unchanged value does not
    // either (no bump); a second flush that writes the collection during create
    // does (extra bump).  The other four backends set the counter explicitly at
    // the persist site, so they count MUTATIONS the way the capability declares.
    //
    // This is RS-14's family — "the version increment is shape-dependent and
    // inverted between backends" — in shapes RS-14's fixture set never reached.
    // RS-14 lists java as conforming; that holds for the shapes it measured
    // (document/embedded) and not for these.  Rather than edit RS-14's history,
    // this rule names the shapes it missed.
    //
    // Closed by dropping `@Version` from the java entity emitter and driving the
    // counter from the repository save instead: a `@Modifying` JPQL
    // `update <Agg> e set e.version = e.version + 1 where e.id = :id and
    // e.version = :expected` (one row == the command bumped; zero rows on an
    // existing row == another writer won the race → the same
    // ObjectOptimisticLockingFailureException the If-Match guard raises → 409),
    // with the new value reflected onto the live instance.  A create matches no
    // row and keeps the factory's `1`.  Same idiom as the node
    // `eq(version, expected)` guarded update and the elixir `optimistic_lock`.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-07-30 by the M-T9.11 golden gate on the newly-minted `single-containment` and `value-collections` cases (java leg)",
      "single-containment #2 GET /api/orders/{id} $.version — golden 2 vs java 1",
      "value-collections #1 GET /api/invoices/{id} $.version — golden 1 vs java 2",
      "third face found later on `saga` (an IDEMPOTENT command): golden 3 vs java 2",
      "fixed (java): @Version dropped from src/generator/java/emit/entity.ts (flat + TPH/TPC base arms); the counter is bumped by a guarded `bumpVersion` JPQL update from the repository save, src/generator/java/emit/repository.ts",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/single-containment.ddd",
      "test/fixtures/corpus/value-collections.ddd",
      "test/fixtures/corpus/saga.ddd",
      "test/generator/java/generator-java-concurrency-conflict.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-21",
    title: "A union response carries its `type` discriminator",
    trigger:
      "an operation returning `T or <Error>` (payloads.md) that selects a SUCCESS variant — `operation accept(): string or NotFound`",
    observable:
      'the 200 body is the tagged form `{"type":"string","value":"OR1"}` — the discriminator named by `_payload/union-wire.ts`, the single source of truth for the tagged-wire shape. A typed client narrows on `type`; without it the union is unreadable.',
    // dotnet dropped the tag.  Its DTO carried the right attribute all along —
    // `[JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]` — but
    // System.Text.Json only WRITES the discriminator when it serializes through
    // the BASE type, and `Ok(object)` leaves `ObjectResult.DeclaredType` null,
    // so STJ used the runtime type and the tag vanished.  The `(Union)` cast in
    // the emitted source does not survive the boxing: the code reads correct and
    // the wire is not, which is why only a booted round-trip found it.
    // Fixed with an explicit `ObjectResult { DeclaredType = typeof(<Union>) }`.
    //
    // ELIXIR VIOLATED THE SAME RULE, found one leg later, for an unrelated
    // reason — and the pairing is the point: the same guarantee broke once
    // because a framework silently declined to write the tag (dotnet) and once
    // because the emitter never produced it (elixir).  Vanilla carries a
    // returning op's outcome as a TUPLE (`{:ok, value} | {:error, tag, data}`)
    // and only the ERROR arm ever put its tag in the tuple; the controller
    // `json/2`s the success value straight through, so no later seam could have
    // added it.  Fixed at the producer (`renderReturningStmt`) from the tag +
    // shape the IR already carries on the `return` statement (`variantTag` /
    // `variantShape`) — the same two fields the TS backend reads.
    //
    // TWO SHAPES REMAIN UNIMPLEMENTED EVERYWHERE, and naming them is part of
    // the rule.  The AGGREGATE success variant (`operation adjust(): Item or
    // NotFound` falling through, or ending in `return this`) has NO CONFORMING
    // ORACLE: node's emitted domain method for the fall-through has no `return`
    // at all — the route `c.json`s `undefined` — and its `return this` renders
    // `{ type, ...this }`, spreading the domain class's PRIVATE `_`-prefixed
    // fields.  Vanilla is deliberately left untagged there rather than guessing
    // at a contract no shipped backend implements.  `conforms` below is
    // therefore scoped to the shapes with an oracle: SCALAR, RECORD LITERAL and
    // `none`.  The aggregate variant is its own (unowned) gap.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      'found 2026-07-31 by the M-T9.11 golden gate on `operation-returns` (dotnet leg): $.type — golden "string" vs dotnet null',
      "fixed (dotnet): ObjectResult.DeclaredType on the union success arm, src/generator/dotnet/emit/api.ts",
      "VIOLATED AGAIN 2026-08-01 on the elixir leg's first real boot: operation-returns #1 POST /api/orders/{id}/accept at $ — golden {type,value} vs a bare string",
      "fixed (elixir): src/generator/elixir/vanilla/operation-returns-emit.ts tags the success value from StmtIR.return's variantTag/variantShape",
      "aggregate-variant gap confirmed by generating that shape on node and reading the emitted method — no return statement at all",
    ],
    observedBy: ["wire"],
    gates: [
      "test/fixtures/corpus/operation-returns.ddd",
      "test/fixtures/corpus/op-return-this.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-22",
    title: "The RFC 7807 envelope is exactly five members plus declared extensions",
    trigger: "any error response — a framework problem or a declared `error` payload",
    observable:
      "the body carries `type`, `title`, `status`, `detail` and `instance` (the request path) — and NOTHING a framework adds on its own. `instance` is never null, and no `traceId`/correlation member rides the body: trace correlation is an `x-request-id` HEADER, deliberately moved off the body so the envelope is byte-identical across backends. Only a declared error payload's own fields (RS-19) may extend it.",
    // dotnet diverged both ways at once — `instance` null AND an extra
    // `traceId` — because those arms called `ControllerBase.Problem(...)`, which
    // routes through ProblemDetailsFactory: the factory fills neither `instance`
    // nor the content type, and injects `traceId` from the ambient Activity.
    // The app's OWN exception filter already hand-builds the envelope for
    // exactly this reason; the union arms and the find-absence arm were the
    // sites that had not been converted.
    //
    // Worth stating as a rule rather than a fix note: "the framework helper adds
    // a member nobody else sends" is invisible to every static gate — the
    // emitted source names none of it.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-07-31 by the M-T9.11 golden gate on `operation-returns` + `union-find-absence` (dotnet leg): $.instance golden path vs dotnet null, and $.traceId golden absent vs dotnet present",
      "fixed (dotnet): the union + find-absence arms build ProblemDetails by hand with Instance = HttpContext.Request.Path, src/generator/dotnet/emit/api.ts",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/operation-returns.ddd",
      "test/fixtures/corpus/core-domain.ddd",
      "test/fixtures/corpus/state-gate.ddd",
      "test/generator/dotnet/union-emit.test.ts",
      "test/generator/java/generator-java-api.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-23",
    title: "An absent collection is `[]` on every PERSISTENCE ADAPTER",
    trigger:
      "an optional value-object collection (`surcharges: Money[]?`) never written, read back on a non-default persistence adapter — `persistence: dapper` (.NET) or `persistence: mikroorm` (node)",
    observable:
      "the collection reads back as `[]`. This is RS-8's absence shape, but the point of THIS rule is that it holds per ADAPTER: the wire contract for a collection is the empty array, never null, so a client can iterate without a guard.",
    // RS-8 was only ever proven on the DEFAULT adapters, and they get it for
    // free by accident of storage topology: EF Core maps the collection to an
    // `OwnsMany` CHILD TABLE and Drizzle to a join, and an empty child set
    // materializes as an empty list.  Both alternative adapters store it as ONE
    // NULLABLE JSONB COLUMN instead, and faithfully round-trip SQL NULL — so the
    // same `.ddd`, same backend, different `persistence:` clause put `null` on
    // the wire.  Two adapters, one class:
    //   * dapper   — the row->domain hydrate emitted `is null ? (List<T>?)null`
    //   * mikroorm — the shared `deserializeField` optional arm short-circuited
    //     on null BEFORE the array arm's `?? []` could apply
    // Fixed on the READ in both, not the write, so rows already stored as NULL
    // are repaired rather than only new ones.
    //
    // The generalisable lesson: a persistence adapter is a WIRE-VISIBLE choice,
    // not an internal one.  Any rule proven only on the default adapter is
    // proven on one storage topology — which is why the dapper/mikroorm legs
    // carry the goldens too.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-07-31 by the M-T9.11 golden gate once the expanded set reached the dapper + mikroorm legs: value-collections #1 $.surcharges — golden [] vs null on BOTH",
      "fixed (dapper): src/generator/dotnet/emit/dapper.ts hydrates an absent jsonb collection to an empty list",
      "fixed (mikroorm): src/generator/typescript/repository-document-builder.ts deserializeField delegates an optional ARRAY to the coalescing array arm",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: ["test/fixtures/corpus/value-collections.ddd", "test/adapters/node-mikroorm.test.ts"],
    tier: "behavioral",
  },
  {
    id: "RS-24",
    title: "A plain `decimal` is a JSON NUMBER; only `money` is a string",
    trigger: "a GET returning an aggregate (or nested value object) with a `decimal` field",
    observable:
      'the value is a JSON number (`9.99`, `5`) — and the SAME number every other backend sends: the wire width is an IEEE-754 double (≤17 significant digits), whatever the backend computes in. This is the deliberate counterpart to RS-12, where `money` is a fixed-scale STRING (`"19.5000"`) so no float rounding can touch a monetary amount — the two types differ on the wire, and a backend must not collapse them.',
    // 4-vs-1 again, and a textbook FRAMEWORK-MEDIATED shape: nothing in the
    // vanilla emitter chose a string.  Jason's `Decimal` encoder emits a JSON
    // string, so every `%Decimal{}` that reached the serializer un-transformed
    // shipped quoted.  That is exactly right for money (RS-12 wants the string,
    // and `round_money/1` leaves it a Decimal) and exactly wrong for a plain
    // decimal — the same accident produced the correct answer for one type and
    // the wrong one for the other, which is why reading the emitter would never
    // have found it.
    //
    // Fixed with a `decimal_to_number/1` helper (`Decimal.to_float/1`) applied to
    // plain-decimal wire entries — property, DERIVED, and `decimal[]` element
    // alike.  `to_float` reproduces the ORACLE exactly rather than merely
    // narrowing the gap: node's value is a float64 to begin with.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      'found 2026-08-01 by the M-T9.11 golden gate on the elixir leg: value-collections #1 GET /api/invoices/{id} at $.lineItems[*].amount — golden 9.99 / 5 vs "9.99" / "5"',
      'root-caused by running Jason.encode!(%{a: Decimal.new("9.99")}) against the real library rather than reading the emitter',
      "fixed (elixir): src/generator/elixir/vanilla/wire-serialize.ts decimal_to_number/1",
      "#2563 / #2575 (dotnet): a response `decimal` is a `double`, not a `System.Decimal` — the rule is not just 'a number', it is the SAME number, and .NET's ~15-significant-digit type could not reproduce the oracle's double",
      "amended 2026-08-24 by the numeric-types audit F9 (#2644) / M-T6.46: java conformed only PARTIALLY — the wire was a JSON number, but the VALUE carried up to 34 significant digits (domain `BigDecimal`, `MathContext.DECIMAL128` division) against everyone else's ≤17.  Only the projection `avg` arm was double-parity, and only by the provider's accident of typing an average as a `Double`",
      "fixed (java): src/generator/java/emit/wire.ts response-direction `double` + `.doubleValue()`, plus the JPQL aggregate / GROUP-BY-key coercions, the SSE realtime frame and the explicit-handler scalar return",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/value-collections.ddd",
      "test/fixtures/corpus/decimal-exact.ddd",
      "test/generator/java/java-decimal-wire.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-25",
    title: "`internal` / `secret` fields never reach the read wire",
    trigger:
      "a GET on an aggregate carrying an `access: internal` field — e.g. the `tenantId` / `dataKey` the `tenantOwned` capability injects (docs/tenancy.md)",
    observable:
      "the response body OMITS the key entirely. `forApiRead` is the read-boundary projection every backend applies over `wireShape`; `internal` is domain-only state and `secret` is never disclosed anywhere.",
    // 4-vs-1.  The vanilla REST serializer projected the RAW `wireShape` and
    // never applied `forApiRead`, so a multi-tenant aggregate shipped its tenant
    // key to every client on every GET, and a `secret` field would have leaked
    // the same way.  What makes this more than a stray field: the SAME BACKEND's
    // OpenAPI emitter *did* apply `forApiRead`, so the served spec promised a
    // body the running server did not send.  Spec and runtime disagreed inside
    // one deployable — a divergence no spec-diff gate can see, which is the
    // premise of the whole runtime-differential tier.
    //
    // Fixed at both vanilla read-boundary projections (the REST serializer and
    // the returning-op success body).  Deliberately NOT applied to
    // `eventsourced-emit.ts`'s `structFields`, which names the in-memory struct's
    // fields — the domain needs its internal state.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-08-01 by the M-T9.11 golden gate on the elixir leg: tenancy-owned #1 GET /api/invoices/by_number at $.tenantId — absent in the golden, present on elixir",
      "fixed (elixir): forApiRead applied in src/generator/elixir/vanilla/wire-serialize.ts and operation-returns-emit.ts",
    ],
    observedBy: ["wire"],
    gates: ["test/fixtures/corpus/tenancy-owned.ddd"],
    tier: "behavioral",
  },
  {
    id: "RS-26",
    title: "An omitted UPDATE field is a client error, never a silent default",
    trigger: "`active: bool = true`; an operation body omitting `active`",
    observable:
      'a command without "active" is REJECTED (the field is required input); the merge-patch `update` (RS-47) keeps the stored value — neither sets active=false or re-applies the create default',
    // The exact inverse of RS-6, and the half that eats data.  RS-6 says an
    // omitted CREATE bool materializes its declared default; a default is a
    // CONSTRUCTION rule, so on update — where there is nothing to construct —
    // "absent" cannot mean "the default".  On a command an omitted field is
    // simply a missing required one; on the merge-patch `update` (RS-47) it is
    // the stored value.
    //
    // Applying a wire default there silently rewrote stored state: for
    // `active: bool = true` a PUT omitting `active` set it to FALSE — not even
    // the declared default, because the value came from a hardcoded
    // implicit-bool rule rather than the model.  This is the proto3 lesson: a
    // wire-level default makes "absent" indistinguishable from "the default
    // value", which is why proto3 dropped custom field defaults and had to
    // re-add explicit field presence in 3.15.
    //
    // 1-vs-4, with the MINORITY correct.  Node's `.default(false)` was added
    // deliberately to match .NET model-binding and Phoenix, so four backends
    // agreed and the agreement was wrong (the RS-15 shape inverted).  All five
    // conform now, and NO TWO NEEDED THE SAME FIX (see `provenance`), which is
    // why the rule was worth numbering rather than patching one emitter.
    //
    // The node fix took two rounds, and the second is the reusable lesson: the
    // `.default(false)` was only the VISIBLE half.  `z.coerce.boolean()` is
    // `Boolean(input)` and `Boolean(undefined) === false`, so the coercion IS a
    // wire default — removing the `.default(` left the behaviour unchanged.  It
    // was invisible to the first version of the static gate (which keyed on the
    // absence of `.default(`) and surfaced only in the 5-way OpenAPI parity run,
    // because zod-to-openapi derives `required[]` from `schema.isOptional()` —
    // literally "does it accept `undefined`".  A gate that asks about SPELLING
    // rather than BEHAVIOUR passes a backend that still has the bug.
    //
    // The elixir regression later the same day is that lesson's twin.  A gate
    // can ask the right question in the right vocabulary and still ask the
    // WRONG ARTIFACT: the arm read the OpenApiSpex schema, which DOCUMENTS,
    // while the Ecto changeset, which ENFORCES, had quietly stopped listing the
    // field.  Where a backend splits "what the server says" from "what the
    // server checks" across two files, a conformance gate owes an assertion to
    // each — otherwise it certifies the promise, not the behaviour.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-08-01 while reconciling where `= default` belongs (domain vs wire): the emitted UpdateItemRequest carried `active: z.coerce.boolean().default(false)` against a model declaring `active: bool = true`",
      "fixed (node): zodFor gained a `create-body` context so the implicit-bool rule fires only on create — src/platform/hono/shared/routes-builder.ts",
      "fixed (node, round 2): dropping the `.default(false)` was not enough — `z.coerce.boolean()` is `Boolean(input)`, so a coerced bool still ACCEPTED an omitted key as `false` and zod-to-openapi (which reads `schema.isOptional()`) dropped it from the served `required[]`.  Body bools are now UNCOERCED `z.boolean()` — src/platform/hono/shared/routes-builder.ts",
      "fixed (python): requestFieldDecl gained a `slot` so the implicit bool `= False` fires only on create — src/generator/python/routes-builder.ts",
      "fixed (elixir): SPEC-only divergence — `@update_required` already listed every bool at runtime while the OpenApiSpex schema did not; renderProperties gained a slot — src/generator/elixir/vanilla/openapi-emit.ts",
      "fixed (dotnet): `[Required]` on a non-nullable value type cannot reject absence (RequiredAttribute tests for null; an omitted int/bool binds to 0/false). Operation params gained `[property: JsonRequired]` ALONGSIDE `[Required]` — presence is a deserialization question — src/generator/dotnet/dto-mapping.ts",
      "fixed (java): BOTH halves were wrong — the record used primitives (`int qty`, `boolean active`), so Jackson silently supplied 0/false for an omitted key while RequiredSet claimed qty required; operation components are now boxed + @NotNull (emit/dto.ts) and requiredParams no longer drops bare bools (emit/openapi-customizer.ts)",
      "regressed 2026-08-03 (elixir) by #2377's `isRequiredUpdateInput`, which tested the implicit-bool rule and never reached the explicit default, so `active: bool = true` came back omittable and `@update_required` stopped listing it — while the OpenApiSpex schema still advertised it. Elixir promised what it did not enforce; fixed by making the predicate `!isNullable(f)` (a default of EITHER kind is a construction rule, so neither relaxes a full-replacement update) — src/ir/enrich/wire-projection.ts",
      'extended 2026-08-24 (node): the query/path half kept `z.coerce.boolean()`, which is the SAME `Boolean(input)` defect one slot over — `?f=false` bound `true`, since a query value is always a string.  Both textual slots now parse the four legal spellings through `QUERY_BOOL` and still publish `{"type":"boolean"}` — src/platform/hono/shared/routes-builder.ts',
      "the gate missed that regression because its elixir arm read update_item_request.ex (the OpenApiSpex SCHEMA) and not item_changeset.ex (validate_required, which ENFORCES); it now asserts both, and the fixture gained a bare `flag: bool` — the case that separates the create seam from the update seam",
    ],
    // Static: assertable against each backend's emitted update-request contract
    // (zod schema / Pydantic model / record attributes / RequiredSet /
    // OpenApiSpex `required:`) with no boot.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/conformance/create-input-default-parity.test.ts",
      "test/fixtures/corpus/merge-patch-update.ddd",
      "test/fixtures/corpus/field-defaults.ddd",
    ],
    tier: "static",
  },
  {
    id: "RS-27",
    title: 'A 404-BY-ID carries the sentence `"<Aggregate> <id> not found"`',
    trigger:
      "`GET /api/<aggs>/{id}` (or `GET /api/<aggs>/{id}/history`) for an id that does not exist",
    observable:
      'the RFC 9457 body\'s `detail` is the sentence `"<Aggregate> <id> not found"` — the aggregate\'s PascalCase name, the requested id, and the words "not found" — on every backend. Not a machine token, not a framework default. The 404 an OPTIONAL FIND answers is a DIFFERENT class and keeps the `"not_found"` token; the rule is about reads addressed BY ID.',
    // The shape of the divergence is the interesting part: this was not five
    // backends inventing five strings.  FOUR agreed exactly, because on each of
    // them the message comes from one shared producer — the repository's
    // `getById` (`typescript/repository-builder.ts`, `python/repository-
    // builder.ts`, `java/emit/repository.ts`) or Phoenix's
    // `ProblemDetails.not_found_response/3`.  The two outliers were the two
    // routes that BYPASSED that producer:
    //
    //   • node's getById/history probed with `repo.findById` (returns null) and
    //     raised its own `AggregateNotFoundError("not_found")` — a machine
    //     token, no aggregate, no id.  The very same service's DELETE route
    //     already answered the sentence, because it loads via `repo.getById`.
    //   • .NET's getById returned `NotFound()`, ASP.NET's own bare 404, so it
    //     never reached `DomainExceptionFilter`'s `AggregateNotFoundException`
    //     arm that every OTHER .NET 404 goes through.  That ALSO put it outside
    //     RS-22's envelope (the factory omits `instance` and injects `traceId`)
    //     — an unmeasured hole in an existing rule, closed by the same fix.
    //   • java's getById returned `ResponseEntity.notFound().build()` — Spring's
    //     own bare 404, an EMPTY BODY — because the SERVICE read ended
    //     `.orElse(null)` while every java WRITE path loads through
    //     `repository.getById`, which throws.  Same bypass, third spelling.
    //
    // So the rule to remember is narrower than "agree on a string": a 404 must
    // be RAISED BY THE SHARED PRODUCER, never hand-rolled at the route. Every
    // hand-rolled 404 is a place where one route of one service answers
    // differently from the rest of itself.  THREE of five backends had it, and
    // in all three the bypass sat on the by-id READ while the writes were fine
    // — the read is where `findById`-returning-null tempts a local answer.
    //
    // WHY IT SURVIVED SO LONG — two independent blind spots, and both are worth
    // stating because they generalise:
    //
    //   1. NO CALLER.  Nothing in the repo had ever driven a `GET /<aggs>/{id}`
    //      404.  The API-operation caller census (`test/ir/api-caller-census.
    //      test.ts`) is what surfaced it: the destroy/list drain needed a
    //      "the row is really gone" assertion, and that assertion was the first
    //      request of its kind the goldens ever recorded.
    //   2. UNBASELINABLE.  Even had a test existed, the golden could not have
    //      held the field: the sentence embeds a per-run uuid and
    //      `WIRE_NORMALIZE` templated only PATH-shaped strings, so `detail`
    //      differed on every run of every backend.  A field that cannot be
    //      recorded cannot be gated.  Generalising the rewrite to any embedded
    //      uuid (`test/_helpers/wire-record.ts`) is what makes this rule
    //      enforceable at all.
    //
    // AND A THIRD, ABOUT THE VERIFICATION ITSELF.  java's bypass was missed on
    // the first pass because the survey read the REPOSITORY (which emits the
    // sentence) and stopped.  The first parity pin then encoded that same
    // mistake: a `.java`-wide `toContain` of the message, which the repository
    // satisfies — so "java emits the sentence" was literally TRUE while the
    // route answered `""`, and the pin went green until a booted leg failed.
    // The route-level assertions in `not-found-by-id-detail-parity.test.ts` are
    // scoped per FILE for exactly this reason: a 404 is a property of the ROUTE,
    // so only a route-scoped assertion can pin it.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      'found 2026-08-04 by the api-caller-census drain: adding a destroy followed by a by-id read that expects 404 to corpus/core-domain made the python leg diverge from the node golden at $.detail — golden "not_found" vs python "Order <uuid> not found"',
      "fixed (node): the getById and history routes raise `new AggregateNotFoundError(`<Agg> ${id} not found`)` — the message `repo.getById` would have thrown — src/platform/hono/shared/routes-builder.ts",
      "fixed (dotnet): the getById action throws AggregateNotFoundException instead of returning `NotFound()`, so it routes through DomainExceptionFilter like every other .NET 404 (which also puts it back inside RS-22) — src/generator/dotnet/emit/api.ts",
      'THIRD offender found 2026-08-04 by the behavioural-java leg on PR #2429 (NOT by the emitter survey, which had cleared java by reading the repository): core-domain #9 GET /api/orders/{id} — golden {…RFC-9457…} vs java "" (404, empty body)',
      "fixed (java): the service read ends `.orElseThrow(() -> new AggregateNotFoundException(...))` instead of `.orElse(null)`, and the controller returns `ResponseEntity.ok(...)` instead of `notFound().build()`, so the @RestControllerAdvice renders the envelope — src/generator/java/emit/service.ts + emit/api.ts.  Thrown in the SERVICE (not the controller) so the read stays read-scoped: `repository.getById` loads through the WRITE scope when one is narrower.",
      "hardening (java): the five sites that spell the message now render one emitter-side helper, `javaNotFoundThrow` — src/generator/java/emit/common.ts",
      "elixir/python needed NO change, and this is now CHECKED at the route (not read): `show/2` and the history action call `ProblemDetails.not_found_response/3` directly; python's route calls `repo.get_by_id`, which raises",
      "enabler: WIRE_NORMALIZE now templates a uuid embedded ANYWHERE in a string value, not only in a path — without it no golden can hold a 404-by-id body — test/_helpers/wire-record.ts",
      "runtime-verified on node (PGlite), python (uvicorn + postgres) and java (gradle:9-jdk25 boot + postgres): all three match the golden byte-for-byte on core-domain, 0 divergences",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/core-domain.ddd",
      "test/fixtures/corpus/audit-history-guarded.ddd",
      "test/conformance/not-found-by-id-detail-parity.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-28",
    title: "An unrecognised error term is a sanitized 500, never a 400 that echoes it",
    trigger:
      "an `{:error, <term>}` / thrown fault that no declared error variant, wire-validation failure, or denial rung matches — e.g. a hand-written `extern` handler returning an unmodelled error, or an unexpected fault escaping a workflow's run",
    observable:
      'the response is 500 "Internal Server Error" and its RFC 7807 `detail` is the fixed string "internal". TWO claims, both wire-visible. STATUS: an error the server did not model is a SERVER fault, so 4xx is wrong on its face — 400 tells the caller to fix a request that was never the problem. DETAIL: the term is never rendered into the body; a serialized internal value leaks struct names, module paths and sometimes the failing value itself to an unauthenticated caller. MODELLED faults are unaffected — a declared `error` payload, a wire-validation failure, and each denial rung keep their own status and occurrence-specific `detail`; this rule governs only the arm none of them matched.',
    // Elixir answered 400 and `inspect/1`d the term into `detail`:
    //
    //   def respond(conn, {:error, reason}),
    //     do: ProblemDetails.problem_response(conn, 400, "Bad Request", inspect(reason))
    //
    // It survived RS-15's 400 → 422 sweep precisely because it is NOT the
    // domain floor: RS-15 moved the rejections the domain MAKES, and this is
    // the rejection nobody made.  Fixed via the shared `respondErrorTail` in
    // `denial.ts`; `_reason` is bound underscore-prefixed so nothing reads it.
    //
    // PYTHON WAS A SECOND, SMALLER DIVERGENCE ON THE SAME ARM, and the way it
    // was found is the point.  The elixir fix's own report proposed this rule as
    // all-five-conforming.  That list was INFERRED — checking it showed
    // node/.NET/java emit the literal `"internal"` while python emitted
    // `"An unexpected error occurred."`.  Python had no leak (its string was
    // fixed and reflected nothing), so it was not the defect this rule was
    // minted for; it simply was not byte-identical, and byte-identity is the
    // whole premise of the M-T9.11 golden.  Fixed in the same change.
    //
    // This was the THIRD time in this rule family that an all-five `conforms`
    // was asserted from reading rather than checking (RS-18 twice, RS-19 once).
    // The habit the registry needs is: enumerate the other backends' emitted
    // literal before writing the list, every time.
    //
    // AND IT HAPPENED AGAIN TO THIS VERY RULE — the fourth time, and the most
    // instructive, because the `conforms` list was corrected once and was STILL
    // wrong.  The 2026-08-01 pass checked the arm each backend falls through to
    // and found python's string.  It did not check the arm named in this rule's
    // own `trigger`: the hand-written `extern` handler.  Node and .NET wrap that
    // throw in an ExternHandlerError/Exception whose `message` INTERPOLATES the
    // inner exception, then send the whole thing as `detail`:
    //
    //   problem(500, "Internal Server Error", err.message)
    //   → "Extern handler 'place' on 'Order' threw: <whatever user code threw>"
    //
    // In practice that inner message is a driver or HTTP-client exception
    // carrying SQL text, URLs, host names or connection strings — the precise
    // leak this rule's DETAIL claim forbids, on the precise trigger it names.
    // Java, python and elixir emit no such arm and were already correct.
    //
    // The lesson is sharper than "check the list": a rule's `trigger` enumerates
    // the paths that must be checked, and checking the DEFAULT fall-through arm
    // is not checking the trigger.  Found by the M-T9.25 census sweep 3, which
    // enumerated every 500 site per backend rather than one site per backend.
    //
    // Not caught by the M-T9.11 wire golden: no system in the shared corpus
    // reaches this arm, so all five legs were green with the divergence in
    // place — which is exactly why it needs a NAME.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-07-29 while landing RS-15 (#2300) by grepping the vanilla Phoenix denial protocol's edges; tracked as M-T6.24 (1)",
      'fixed (elixir): the shared respondErrorTail in src/generator/elixir/vanilla/denial.ts emits problem_response(conn, 500, "Internal Server Error", "internal")',
      'python divergence found 2026-08-01 by verifying the proposed conforms list instead of accepting it; fixed the same day — src/generator/python/index.ts now sends the literal "internal"',
      'node + dotnet EXTERN-HANDLER divergence found 2026-08-02 by the M-T9.25 census sweep 3 — the rule\'s own named trigger, missed by the 08-01 correction because that pass checked the fall-through arm rather than every 500 site. Fixed: hono routes-builder / explicit-handlers-builder / projection-query-routes-builder / workflow-builder and dotnet emit/api.ts now send "internal"; aggregate + op + the inner exception still reach the extern_handler_threw catalog event',
      "pinned by test/conformance/internal-fault-parity.test.ts, which asserts the arm on all five, and by its extern-arm sibling assertion",
    ],
    // STATIC: assertable against the emitted handler source on all five without
    // a boot.  Promote to `behavioral` when a corpus fixture reaches the arm —
    // an `extern` stub returning an unmodelled error would do it in one case.
    observedBy: ["emitted-text", "emitted-absence"],
    gates: ["test/conformance/internal-fault-parity.test.ts"],
    tier: "static",
  },
  {
    id: "RS-29",
    title: "The wire-validation rung is `Validation failed`, distinct from the domain floor",
    trigger:
      "a POST whose body fails wire validation — a missing required field, a wrong type, a tripped `invariant` expressible at the boundary",
    observable:
      'the 422 body carries title "Validation failed" and detail "One or more fields are invalid.", plus the `errors[]` pointer array. This is DELIBERATELY not the status reason phrase, because the DOMAIN FLOOR also answers 422 (RS-15) with title "Unprocessable Entity". Both rungs are 422; `title` plus `errors[]` is the only thing that tells a client "your JSON is malformed" from "your request was understood and refused". A backend that titles the validation rung with the reason phrase collapses the two.',
    // 4-vs-1, python the outlier: `"Unprocessable Entity"` / `"Request
    // validation failed."` against the other four's `"Validation failed"` /
    // `"One or more fields are invalid."`.  Both halves of the body differed.
    //
    // WHERE IT SAT is what makes it worth naming: wire validation is the
    // highest-traffic error path in any API — every malformed request hits it —
    // and it was invisible to every gate.  The M-T9.11 golden cannot see it
    // because only FOUR of the 31 goldens record an error body at all, and the
    // one 422 among them (`wire-contract`) is the DOMAIN FLOOR, not this rung.
    // conformance-parity is no help either: it compares declared response
    // SHAPES, not the values inside them.
    //
    // Found by the M-T9.25 census probe on its first run: enumerate every 7807
    // arm each backend emits and diff them.  That probe exists because the two
    // bugs before it (a router that ignored an override, and mergeContexts
    // dropping the override maps) were both INTRA-backend — a backend
    // disagreeing with itself, which no comparison-to-another-backend gate can
    // see.  This one turned out to be cross-backend, found by the same sweep.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-08-01 by the M-T9.25 7807-arm census, first run; confirmed by generating all five and reading the emitted arm, not by grepping the emitter",
      "fixed (python): src/generator/python/index.ts RequestValidationError handler",
      "pinned by test/conformance/problem-arm-census.test.ts, verified to FAIL on all three assertions with the fix reverted",
    ],
    // STATIC: assertable on emitted source.  Promote to `behavioral` the moment
    // a golden records a 4xx — that coverage hole is the larger finding here and
    // is tracked in M-T9.11's follow-on.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/core-domain.ddd",
      "test/fixtures/corpus/validation-messages.ddd",
      "test/fixtures/corpus/domain-floor-messages.ddd",
      "test/conformance/problem-arm-census.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-30",
    title: "A declared error's fields are camelCase extension members on the problem body",
    trigger:
      "an operation or find declared `T or SomeError` returning the error variant, where `SomeError` is a `payload`/`error` record with multi-word field names",
    observable:
      "the RFC 7807 body carries each of the error record's fields as an RFC 7807 \u00a73.2 extension member, spelled in camelCase \u2014 the same casing every other wire key uses. snake_case there is a wire break: a client reading `minAmount` off four backends gets `undefined` from the fifth.",
    // The ONE casing divergence in the entire M-T9.25 casing sweep.  At the six
    // mainstream wire sites \u2014 read DTO, create input, paged carrier, projection
    // read, workflow-instance read, nested parts/VOs \u2014 all five backends agree,
    // camelCase, in identical `wireShape` order.  That is `wireShape` doing
    // exactly what it exists for.
    //
    // This site does not go through `wireShape`.  Elixir built the extension map
    // by rendering the error record through the shared `object` expression leaf,
    // which snakes names \u2014 correctly, because every OTHER object literal in
    // elixir is a domain-side Ecto map.  The fix keys the map off the DECLARED
    // field names and renders only the VALUES through the leaf.
    //
    // Two structural reasons it was invisible, and the first is the more useful
    // lesson: the only golden recording a declared-error body
    // (`operation-returns.json`) uses `error NotFound { resource: string }` \u2014 a
    // SINGLE-WORD field, where snake and camel are the same string.  A fixture
    // with one-word names cannot test a casing rule, no matter how many backends
    // it runs on.  (The second: conformance-parity compares declared response
    // SHAPES, and extension members are not in the declared ProblemDetails
    // component.)
    //
    // It was also INTRA-backend, the sharper half: elixir's own emitted
    // OpenApiSpex schema declares `minAmount`/`offeredAmount`/`currencyCode`, so
    // the spec the app published and the body it sent disagreed with each other
    // inside one generated project.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "found 2026-08-02 by the M-T9.25 casing/absence census sweep, which censused every wire-key site per backend rather than one site per backend",
      "confirmed by generating all five from a deliberately MULTI-WORD error record and reading the emitted body",
      "fixed (elixir): src/generator/elixir/vanilla/operation-returns-emit.ts keys the extension map off the declared field names; atom keys, matching the base map problem_variant/5 merges into, so a field named `type` cannot duplicate in the JSON",
      "pinned by test/conformance/error-extension-casing.test.ts, verified to fail two of its three assertions with the fix reverted",
    ],
    // STATIC until a golden carries a MULTI-WORD error field.  Widening
    // `union-find-absence.ddd`'s error payload to one would promote this rule at
    // no new CI boot cost \u2014 the highest-yield single golden change available,
    // since it also starts covering RS-22's extension-member rule with a name
    // that can actually diverge.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/operation-returns.ddd",
      "test/conformance/error-extension-casing.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-31",
    title:
      "A string `.length` bound counts Unicode code points, not the host's native string length",
    trigger:
      "any `.length` on a string \u2014 a `len-*` invariant/precondition (`code.length >= 3`, `label.length <= 16`) or a bare `.length` read in a domain rule \u2014 evaluated against a value containing an astral character",
    observable:
      "the count is the number of Unicode CODE POINTS. `\u201c\ud83d\ude00X\u201d` is 2, not 3: the emoji is one code point and two UTF-16 code units. This is the unit the emitted JSON Schema already publishes as `minLength`/`maxLength`, so the bound a backend enforces and the bound it advertises are the same number.",
    // The host primitives disagree about what a "character" is: JS `s.length`,
    // C# `s.Length` and Java `s.length()` count UTF-16 CODE UNITS; python's
    // `len` counts code points; elixir's `String.length/1` counts GRAPHEMES.
    // Three of the five therefore accepted a value their OWN published
    // `maxLength`/`minLength` forbade — the write side persisted data the read
    // side could not legally serve (schemathesis F5).
    //
    // Both length CARRIERS are in scope, because they are separate code paths:
    // an unnamed single-field shape rides each backend's native validator
    // chain (zod `.min`/`.max`, FluentValidation `.MinimumLength`, …), while a
    // named rule and the domain floor ride the expression renderer.  A fix
    // to one carrier alone leaves the other wrong, which is why the pinned case
    // exercises both directions.
    //
    // ELIXIR was the last hold-out (`String.length/1` and Ecto's
    // `validate_length/3` both count GRAPHEMES) and was signed off as a residual
    // on the theory that graphemes and code points diverge only on combining
    // sequences.  They do — but NFD-normalised accented Latin, emoji ZWJ
    // sequences and regional-indicator flags are all combining sequences, so the
    // exposure was never as narrow as the residual note implied.  Both carriers
    // moved together: Ecto has no `:codepoints` option, so the native chain's
    // length arm is now a `validate_change/3` closure over the shared code-point
    // snippet, carrying Ecto's own error tuple (message text, `count`,
    // `validation: :length`, `kind`, `type`) so the 422 body is unchanged.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    targets: [],
    provenance: [
      "found 2026-08-06 by the M-T9.21 schemathesis leg (finding F5, waiver W6): a 2-code-point currency was accepted on write and then served back in violation of the `minLength: 3` the same server published",
      "fixed on node/.NET/java via one shared definition, src/generator/_expr/code-point.ts, consumed by BOTH the domain rule renderer and the wire-boundary validator emitter so the two cannot drift; python was already correct",
      "the Hono routes re-attach `.openapi({ minLength, maxLength })` because zod cannot describe a `.refine` to the OpenAPI emitter — the published bound is byte-identical to before",
      "pinned in test/fixtures/corpus/validation-messages.ddd and recorded in wire-golden/validation-messages.json (a 2-code-point label DENIED by `>= 3`, a 9-code-point/18-code-unit label ADMITTED by `<= 16` and round-tripped); verified to fail with each half of the fix reverted independently",
      "statically pinned per backend by test/generator/string-length-code-points.test.ts",
      "elixir closed 2026-08-30 (the last hold-out): `elixirCodePointLength` in the same shared module feeds render-expr.ts, the ExUnit value renderer, and a hand-rolled `validate_change/3` length arm in changeset-validators.ts — both carriers in one change, since moving one alone made elixir disagree with itself",
    ],
    // BEHAVIORAL: the golden records both directions, so every backend leg
    // gates it per-PR.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/validation-messages.ddd",
      "test/fixtures/corpus/intrinsics.ddd",
      "test/generator/string-length-code-points.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-32",
    title: "A malformed path `{id}` answers the declared 422, not a framework default",
    trigger:
      "any route binding `{id}` — `getById`, `destroy`, the canonical `update`, a named operation, a `can_<op>` probe, the entity-history read, the workflow-instance read — called with a value that will not parse as a uuid",
    observable:
      'GET /api/orders/not-a-uuid answers **422** carrying the same `errors[]` envelope the body tier emits (`{"pointer":"/id"}`), not a framework default. It is a CLIENT fault, so reporting it as a 500 (or a bare 400 with no `errors[]`) tells the caller to retry a request that can never succeed.',
    // Not a judgement call: every backend already PUBLISHES the 422. The
    // per-operation error matrix (`src/ir/util/openapi-errors.ts`) says a path
    // `{id}` is parsed as a uuid and a failure answers the same 422 the body
    // tier does, and each emitted spec declares the parameter `format: uuid`.
    // What differed was what they ANSWERED: node's `z.string().uuid()` param →
    // defaultHook and .NET's `[FromRoute] Guid` →
    // InvalidModelStateResponseFactory both answered 422; java raised
    // MethodArgumentTypeMismatchException, which does not implement
    // ErrorResponse, so the catch-all reported 500; python bound the param as a
    // bare `str` carrying a documentation-only `format: uuid`, so nothing
    // rejected it and the malformed value reached the repository.
    //
    // Elixir was never measured in that pass and was the fifth arm: it handed
    // the raw string to `Repo.get/2`, where a malformed `:binary_id` raises
    // `Ecto.Query.CastError`, leaving only the app-global fault floor — measured
    // on a booted app as `400 {"title":"Bad Request"}`, no `errors[]`, no
    // pointer. (The ledger row said 500; the boot corrected it. Wrong rung
    // either way.) On Phoenix the guard is a controller `plug`, not a per-action
    // `case`: a controller gains actions over time and a per-action guard is the
    // one the next action's emitter forgets. It is opt-in per controller rather
    // than living in the shared `<App>Web` `controller` quote, because an api's
    // explicit `route` list may declare a `{id}` of its own that is not an
    // aggregate id.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "four backends aligned by #2652 (node/.NET already 422; java gained a MethodArgumentTypeMismatchException arm, python's `{id}` Path() gained the uuid pattern it only published)",
      "elixir added in the W1b elixir packet: `renderPathIdCastPlug` + `ProblemDetails.invalid_path_id_response/2`, src/generator/elixir/vanilla/problem-details-emit.ts",
      'RUNTIME-PROVEN on elixir, not inferred: a generated Phoenix app booted against Postgres answers `422 {"errors":[{"pointer":"/id","message":"Expected UUID."}]}`; with the plug reverted (file-copy, regenerate, recompile, re-boot) the same request answers `400 {"title":"Bad Request"}` with no `errors[]`',
      "statically pinned per backend by test/generator/malformed-path-id-status.test.ts (one `it` per arm: java, python, elixir, and node/.NET keeping their mechanism)",
    ],
    // STATIC: every arm is asserted against emitted source with no boot (the
    // doc calls this tier "generator"). The runtime half was measured per
    // backend when the rule was established, but the per-PR gate is the
    // generator test above.
    observedBy: ["emitted-text"],
    gates: ["test/generator/malformed-path-id-status.test.ts"],
    tier: "static",
  },
  {
    id: "RS-33",
    title: "An `errors[]` pointer names the whole path to the offending field",
    trigger:
      "a violation inside a containment part, a value-object collection row, or a value-object field — anything whose failing field is not top-level",
    observable:
      "a 422 `errors[]` entry carries an RFC 6901 JSON pointer to the field that failed, however deeply nested (`/lines/0/qty`, `/sku/code`) — never just the top-level container it sits under, and never an empty array. It is what lets a frontend ACL (`applyServerErrors`) bind the denial to the form control that caused it.",
    // The split when raised was 3-vs-1-vs-1. .NET's `PointerOf` converts
    // `Items[0].Qty` to `/items/0/qty`, node joins the whole zod `issue.path`,
    // python keeps every pydantic `loc` segment. Java emitted
    // `/lineTotals[0].unitPrice` — a Java property path, not a pointer. Elixir
    // was structurally depth-1: the body was built from a flat
    // `changeset.errors` walk into `pointer_of([field])`, and
    // `Ecto.Changeset.errors` holds only the top level, so a `cast_embed` /
    // `cast_assoc` child violation answered `errors: []` — a 422 naming no
    // field at all.
    //
    // A VALUE OBJECT is a third carrier, not a nested changeset: on Phoenix it
    // persists as one jsonb `:map` column and is checked by
    // `validate_change/3`, so there is no child changeset for the walk to find.
    // It has to forward its own errors explicitly — inner field path AND
    // rule text AND the `msg_code` the i18n catalog is keyed by.
    // Collapsing it to `[{field, "is invalid"}]` discarded all three.
    //
    // Java's bracket spelling is closed: its advice routes every `errors[]`
    // call site through a `pointerOf(String)` helper that splits on `.`, turns
    // each `[i]` indexer into its own numeric segment and applies the RFC 6901
    // escapes, and the conversion is pinned (see provenance). The prose in
    // docs/conformance-semantics.md now agrees.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "ledger rows `F2-W-03` and `nested-errors-pointer-shape`",
      "elixir arm fixed in the W1b elixir packet (`collect_changeset_errors/2` + the `field_path` opt on `validate_vo/3`)",
      'elixir RUNTIME-PROVEN: a booted Phoenix app answers a `{"sku":{"code":"ab"}}` create with `422 {"errors":[{"pointer":"/sku/code","message":"SKU code needs at least 3 characters"}]}`; with `validate_vo/3` reverted the same request answers `{"pointer":"/sku","message":"is invalid"}` — inner field, rule text and wire code all gone',
      "java arm closed under M-T9.25 / F1 nested-errors-pointer-shape: `pointerOf` in src/generator/java/emit/api.ts, wired at every `errors[]` call site",
      'node `pointerOf(issue.path)` (src/platform/hono/shared/emit.ts, shared emitter), .NET `ValidationProblem.PointerOf` (src/generator/dotnet/emit/api.ts), python `_pointer(tuple(e["loc"]))` (src/generator/python/index.ts) were correct from the start',
    ],
    // STATIC: each arm is asserted against emitted source (plus a transcribed
    // pure-function table for the java converter's arithmetic). A wire golden
    // carrying a VO-collection violation is still wanted — only 4 of 31 record
    // any error body — which is why this is not listed behavioral.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/vo-param-invariant.ddd",
      "test/fixtures/corpus/vo-regex-invariant.ddd",
      "test/fixtures/corpus/value-collection-invariants.ddd",
      "test/fixtures/corpus/workflow-command-payload.ddd",
      "test/fixtures/corpus/validation-messages.ddd",
      "test/fixtures/corpus/vo-date-invariant.ddd",
      "test/fixtures/corpus/wire-ingress.ddd",
      "test/conformance/nested-payload-pointer.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-34",
    title:
      "A query-time projection `join` is LEFT, not INNER — the joined field is wire `null` when the target is absent",
    trigger:
      "any query-time `projection … join <Agg> as c on <idRef> … select f = c.<member>` where the target aggregate can genuinely be absent from its own bulk-load: `softDeletable`, `tenantOwned`, or simply a reference with no live row",
    observable:
      "the source row SURVIVES and the joined field reads wire `null` — the join is LEFT. It is never a 500 from an unguarded map index, and the source row is never dropped.",
    // When raised (wave 1, ledger row `G2667-D3`) all five backends indexed the
    // bulk-load map UNGUARDED: .NET `customerById[d.CustomerId].Name`
    // (KeyNotFoundException), node `customerById.get(...)!.name` (undefined
    // deref), python `customer_by_id[str(...)].name` (KeyError), java
    // `customerById.get(...).name()` (NullPointerException), elixir
    // `Map.get(customer_by_id, record.customer_id).name` (nil.name) — every one
    // a 500 on data the model PERMITS, on a route that is not even about the
    // missing row.
    //
    // Rejected: dropping the source row instead. A FOREIGN aggregate's filters
    // would then change THIS projection's row count while the source
    // aggregate's own list still shows the row unfiltered — one silent failure
    // traded for a worse one.
    //
    // HISTORY — why dotnet WAS a target rather than conforming (it now
    // conforms; see CLOSED below). The other four emit an absent
    // branch that is literally `null`: node `__j0 === undefined ? null : …`,
    // python `(… if (__j0 := m.get(…)) is not None else None)`, elixir's total
    // `__joined/2` reader (`defp __joined(nil, _field), do: nil`), java's
    // null-guarded ternary with the wire coercion INSIDE the true branch.
    // .NET's guarded arm ended `: default!`
    // (src/generator/dotnet/query-projection-emit.ts), which is `null` only for
    // a REFERENCE-typed joined field. For a joined `int`/`decimal`/`bool`/
    // `datetime` it was `0`/`false`/`DateTime.MinValue` — a value, not absence,
    // so .NET did not satisfy the guarantee as stated for those kinds. No
    // fixture in the corpus or the pinned suites exercised a joined field of
    // those kinds then, so the gap was UNVERIFIED as well as unfixed; the
    // reference-typed case (the one the unguarded-index fix was proven on) did
    // conform. At the time, listing dotnet under `targets` recorded exactly
    // that: the rule asserted against it defensively, not proven.
    //
    // CLOSED (wave C5 moment 5b, D-ABSENT-JOIN-DATETIME-WIRE): the .NET row
    // record widens every join-read member to nullable and the absent branch is
    // `null` (`joinReadFieldNames`, src/ir/util/join-read.ts) — and
    // the runtime witness that closed it found the SAME value-typed gap on two
    // backends listed as conforming: python's row model declared the joined
    // member non-nullable, so FastAPI's response validation turned the absent
    // branch into a 500, and java's primitive `int` component unboxed the
    // guard's `null` (NullPointerException, 500).  Elixir's follow load also
    // ignored the joined aggregate's capability filter, so a soft-deleted target
    // still joined.  All four are fixed and goldened.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "raised as ledger row `G2667-D3-projection-join-unguarded-index`",
      "landed dotnet (`b75ce2c`) and node (`40202d9`) in wave 1 packets 1b/1c; python in wave 1 packet 1e; elixir in wave 1 packet 1d",
      "java landed in the wave-2 residue (`renderSelectWire`, src/generator/java/emit/query-projection-reads.ts), pinned by test/generator/java/query-projection-join-missing.test.ts and the java arm of test/ir/projection-comprehension.test.ts",
      "MUTATION-PROVEN (java): reverting `renderSelectWire` to the pre-fix unguarded `<mapVar>.get(<key>).<member>()` (file-copy revert, never `git checkout --`) fails 4 named assertions across those two files",
      "the value-typed arm closed in wave C5 moment 5b (D-ABSENT-JOIN-DATETIME-WIRE): .NET `: default!` → a nullable row member + `: null`; python and java row models widened the same way (both 500'd on the absent row); elixir's join load now applies the joined aggregate's capability filter",
      "BEHAVIORAL witness: test/fixtures/corpus/datetime-wire.ddd soft-deletes a join target and asserts its joined `datetime` AND `int` read `null`; golden test/behavioral/wire-golden/datetime-wire.json, green on all seven wire-gated legs",
    ],
    // BEHAVIORAL since wave C5 5b: `datetime-wire.json` carries a
    // join-target-absent row on every leg (it was string-pinned per backend
    // only, which is how three of the five value-typed arms stayed broken).
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/datetime-wire.ddd",
      "test/generator/java/query-projection-join-missing.test.ts",
      "test/generator/dotnet/query-projection-join-missing.test.ts",
      "test/ir/projection-comprehension.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-35",
    title: "An absent optional is `null` on the wire, never an omitted key",
    trigger:
      "`absent-optional.ddd`: an aggregate with an optional scalar (`estimate: int?`) and a null-guard invariant over it, created by a body that OMITS the field entirely, then read back by id and by list",
    observable:
      'the key is PRESENT carrying an explicit null — `{"estimate": null}` — on every backend and every persistence adapter. The key is never dropped from the payload, so a client can tell "declared but unset" from "not a field of this resource" without consulting the schema.',
    // The structural gate cannot see this: both spellings satisfy the same
    // emitted schema — an `estimate?: number` member is happy with a null and
    // equally happy with nothing. Loom has ONE absence value; JSON has TWO
    // spellings of it; nothing in the OpenAPI diff chooses between them.
    //
    // Unlike most rules here, RS-35 records a contract the tier ALREADY
    // enforced (M-T5.36/P11b verified the gate rather than building one).
    // Three things have to hold and all three were checked at the code face:
    //   1. `normalizeBody` (test/_helpers/response-diff.ts) collapses volatile
    //      VALUES to tokens but never drops KEYS, and returns `null` unchanged
    //      — "absence is contract, so it must remain visible to `diffBodies`".
    //   2. `diffBodies` unions both sides' key sets and raises a `key-set`
    //      divergence when a key is on one side only (`null-vs-empty` is a
    //      separate kind, covering `[]`/`{}` against null).
    //   3. `wire-golden/absent-optional.json` records `"estimate": null` on
    //      both read bodies — the golden CARRIES the optional key, so it is
    //      able to FALSIFY the rule. A golden that omitted `estimate` could not.
    //
    // Reach was DERIVED, not read: `WIRE_GATED_LEGS`/`requiredGoldenCases()`
    // (test/_helpers/golden-coverage.ts) lists all seven wire-gated legs —
    // run.mjs, run-mikroorm.mjs, run-dotnet.mjs, run-dapper.mjs, run-java.mjs,
    // run-python.mjs, run-elixir.mjs — as recorders of `absent-optional`, and
    // none of the three escape hatches covers it (WIRE_WAIVERS empty,
    // GOLDEN_OPT_OUT empty, BEHAVIOURAL_SKIP drained for every platform
    // clause). Each leg is diffed against the committed NODE-ORACLE golden, so
    // what is enforced is "all five agree with the reviewed recording", not
    // "all five were compared to each other"; moving the contract means
    // rebaselining a checked-in file (`LOOM_WIRE_UPDATE=1`), a visible diff a
    // human approves.
    //
    // DSL surface: `expect(<read>.<field>).toBeNull()` asserts this spelling;
    // `toBeAbsent()` asserts the other one and therefore has NO passing subject
    // on any backend today. That is intentional — it is not special-cased into
    // passing, so a backend that starts omitting a key turns a test red instead
    // of drifting silently. `toBeAbsent()` is e2e-only
    // (`loom.unit-absent-invalid`): in-process a declared field always exists.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "contract enforced since #2577 / M-T9.11 (the per-PR wire differential); the golden is test/behavioral/wire-golden/absent-optional.json",
      "named, derived and written down by M-T5.36 / P11b (#3001), which also added the `toBeNull()` / `toBeAbsent()` matchers and recorded the RS-registry drift this entry closes",
      "four sibling optional-carrying cases (`embedded-optional`, `optional-reference`, `optional-valueobject`, `union-find-absence`) derive the same seven legs",
    ],
    // BEHAVIORAL: the guarantee is a booted round-trip recorded by the seven
    // wire-gated legs; there is no source-level assertion that can see the
    // difference between a null and an omitted key.
    observedBy: ["wire"],
    gates: [
      "test/fixtures/corpus/absent-optional.ddd",
      "test/fixtures/corpus/embedded-optional.ddd",
      "test/fixtures/corpus/optional-reference.ddd",
      "test/fixtures/corpus/optional-valueobject.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-36",
    title:
      "`.first` on an EMPTY collection fails on every target; `.firstOrNull` is the total form",
    trigger:
      "any `.first` whose receiver can be empty: `lines.first.sku` after a `where` that matched nothing, a `find` result bound and read positionally, a `derived` over an empty containment",
    observable:
      'the read FAILS rather than yielding a value that lies about its own type — `first` is declared non-optional `T` in src/util/collection-ops.ts. The failure surfaces as the sanitized 500 RS-28 already governs, not a domain-floor 422: the request was valid and the MODEL\'s assumption ("this collection has a first element") was not. `firstOrNull` is declared `T?` and is the TOTAL form: null/nil on empty, never raising.',
    // The split when raised (`F2-EXPR-7`): three targets already failed at the
    // point of the mistake — dotnet `.First()` (InvalidOperationException),
    // java `.get(0)` (IndexOutOfBoundsException), python `[0]` (IndexError) —
    // and two degraded silently: node `${recv}[0]` (undefined) and elixir
    // `List.first(${recv})` (nil). Elixir's `first` and `firstOrNull` were
    // LITERALLY THE SAME SNIPPET, so the non-optional form had no distinct
    // meaning at all; on node a `string`-typed getter returned `undefined`,
    // which then shipped on the wire or died later somewhere that never
    // mentions the collection.
    //
    // Rejected: making `first` total (`T?`). That contradicts the declared
    // signature and would break every `lines.first.sku` in the language for a
    // case authors can already express with `firstOrNull`. A failure AT the
    // read is diagnosable; a null that ships is not. (This is RS-34's argument
    // reaching the opposite conclusion, and for the stated reason: there the
    // absent value has a MEANING — no joined row — and here it does not.)
    //
    // Per-backend shape: node emits an arrow IIFE guard rather than a bare
    // `[0]`, so the receiver is evaluated once and the message names the total
    // form (src/generator/_expr/js-collection-ops.ts, shared with the JS
    // frontend walkers); elixir moves `first` to `hd/1` (ArgumentError on `[]`)
    // and keeps `List.first/1` for `firstOrNull`
    // (src/generator/elixir/render-expr.ts); dotnet / java / python are
    // unchanged — their natural renderings already raise.
    //
    // The FRONTEND half is vacuous by construction today: a stdlib collection
    // op in a page body is refused outright by
    // `loom.frontend-collection-op-unsupported`, so the guard is
    // backend-reachable only. Should that gate ever widen, the frontends follow
    // this same rule rather than degrading to `undefined`.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "ruled as D-FIRST-ON-EMPTY (docs/decisions.md); raised as ledger row `F2-EXPR-7`; built in wave C2 packet 2n",
      "the edge itself is pinned as prose in src/util/collection-ops.ts (`first` → `T`, `firstOrNull` → `T?`), the way src/util/intrinsics.ts pins scalar edge behaviour",
      "statically pinned per backend by test/generator/collection-op-first-partial.test.ts, which drives all five leaf tables (TS_/CS_/JAVA_/PY_/ELIXIR_COLLECTION_RENDERERS) and asserts three things per backend: `first` renders a form that FAILS on empty, `first` and `firstOrNull` are DIFFERENT renderings (the assertion that catches the elixir shape), and `firstOrNull` stays total",
    ],
    // STATIC: the per-backend arm test reads the renderer leaf tables directly
    // — no boot. The doc calls this tier "generator".
    observedBy: ["emitted-text"],
    gates: ["test/generator/collection-op-first-partial.test.ts"],
    tier: "static",
  },
  {
    id: "RS-37",
    title: "`decimal` arithmetic is EXACT — `0.1 + 0.2` is `0.3` on the wire and in storage",
    trigger:
      "`decimal-exact.ddd`: `derived sum = a + b` (0.1 + 0.2), a chained multiply `c * c * c` (1.1³), a division over binary-inexact operands `d / a` (0.3 / 0.1), a mixed chain `(a + b) * 3 - d`, a chain whose intermediate is non-terminating `a / 3 * 3` (wire only), `tie.round(2)` on the binary-inexact tie 1.015, a `sum` fold over a containment, and an operation writing `total + x` to a stored column",
    observable:
      "every backend computes a `decimal` +, -, *, /, % (any arithmetic whose result types as `decimal`, including the widened `int / int`), a `decimal` `sum` fold and `decimal.round(n)` (HALF-EVEN on the exact value, the same as money: `1.015.round(2)` is `1.02`, `18.50.round(0)` is `18`) in DECIMAL, not binary floating point: `0.3`, `1.331`, `3`, `0.6`, `1.02`, `0.3`, and a stored `0.3` read back; a chain stays decimal until its root, so `0.1 / 3 * 3` narrows to `0.1`, never the per-step `0.09999999999999999` — where a double answers `0.30000000000000004`, `1.3310000000000004`, `2.9999999999999996`, `0.6000000000000001`, `1.01`. RS-24 is unchanged: the result still SERIALIZES as a float64 JSON number; only the computation moved.",
    // THE RULING (D-DECIMAL-EXACT-MOMENT, given by the owner 2026-09-07):
    // `decimal` exists to avoid binary-float error, so a decimal that answers
    // 0.30000000000000004 is broken by its own definition. It superseded the
    // numeric-types audit's proposed float64/node-oracle default.
    //
    // The split when raised (audit F11): .NET (System.Decimal), Java
    // (BigDecimal, DECIMAL128 division) and Elixir (Decimal, context 28)
    // already conformed; node (JS number) and python (float) computed in
    // doubles and PERSISTED the result into the shared unbounded DECIMAL
    // column. No wire golden could see it — the corpus carried no
    // float-error-visible decimal arithmetic, because the witness alone would
    // have turned three backends red against the node oracle before the ruling.
    //
    // Per-backend shape after the fix: node lifts into decimal.js and narrows
    // with `.toNumber()` ONCE at the root of the chain — a nested chain hands
    // its `Decimal` over un-narrowed (src/generator/typescript/render-expr.ts,
    // `isDecimalArithmetic` / `decimalChainOperand`); python lifts through
    // `Decimal(str(x))` and narrows with `float(...)` once
    // (src/generator/python/render-expr.ts, `renderDecimalArithmetic`). Both
    // keep the domain/wire type a double, so no repository, DTO or codec
    // changed. Historical rows persisted before the change are NOT rewritten
    // (docs/migrations.md).
    //
    // Precision residue, NOT part of this rule's guarantee: node computes at
    // decimal.js's default 20 significant digits (python/.NET/Elixir 28, Java
    // exact for + - * and 34 for /). Every value above agrees after the RS-24
    // narrowing to a double; a result whose 18th–28th digits differ is the
    // precision-alignment hand-off, not a conformance claim here. The
    // wire-boundary zod `.refine` node emits for a cross-field invariant
    // (src/generator/zod-refine.ts, shared with the frontends) still evaluates
    // in doubles — also handed off.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "ruled as D-DECIMAL-EXACT-MOMENT (docs/decisions.md; the owner's ruling 2026-09-07); raised by the numeric-types audit F11 (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/numeric-types-audit-2026-08-23.md); built as mission M-T5.22, wave C5 moment 5a",
      "the witness is test/fixtures/corpus/decimal-exact.ddd — a unit `test` block (all five unit tiers) and a `test e2e` block whose golden is test/behavioral/wire-golden/decimal-exact.json; proven RED on node and python before the fix (`expected 0.30000000000000004 to be 0.3`, api and unit tiers) and green on every leg after",
      "numbered RS-37 rather than the RS-38 D-DECIMAL-EXACT-MOMENT's text names: this moment landed before the datetime wire rule D-ABSENT-JOIN-DATETIME-WIRE had reserved RS-37 for, and the registry's gap-free gate refuses RS-38 without an RS-37 — the datetime rule takes the next free number when it lands",
    ],
    // BEHAVIORAL: the value is only observable by running the arithmetic; the
    // seven wire-gated legs diff the witness golden and every backend's unit
    // tier runs the `test` block.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/decimal-exact.ddd",
      "test/fixtures/corpus/service-decimal-chain.ddd",
      "test/generator/decimal-exact-arithmetic.test.ts",
    ],
    tier: "behavioral",
    unobserved: { classes: ["storage"], tracked: "#6069" },
  },
  {
    id: "RS-38",
    title:
      "A `datetime` crosses the wire in milliseconds — three digits when a fraction is present, none on a whole second",
    trigger:
      "`datetime-wire.ddd`: a venue created at `…10:20:30Z` (whole second) and `…08:00:00.500Z`; slots at `…10:20:30.120Z` (a fraction ending in a zero) and `…10:20:30.9996Z` (sub-millisecond); an operation rescheduling to `…09:00:00.050Z` through an op parameter; a query-time projection joining a `datetime` and an `int` off a soft-deleted venue",
    observable:
      "every value reads back byte-exact as the canonical string: `…10:20:30Z`, `…08:00:00.500Z`, `…10:20:30.120Z`, `…10:20:30.999Z` (truncated, not rounded into `…31Z`), `…09:00:00.050Z`; the absent join is wire `null`. Never `.12Z` (a minimal trim), `.120000Z` (microseconds), `.000Z` (an unconditional fraction) or `…30Z` for a written fraction (second precision).",
    // THE RULING (D-ABSENT-JOIN-DATETIME-WIRE, applied 2026-09-13): milliseconds
    // is the only precision every target carries end to end (a JS `Date` is
    // millisecond-resolution); exactly three digits rather than node's minimal
    // trim, because `.12Z` and `.120Z` are the same instant in two spellings and
    // a string-comparing differential then has to normalise — which is what hid
    // this; RS-4's whole-second `…00Z` is PINNED, so "three digits" applies only
    // when a fraction is present.
    //
    // The split when raised (ledger F2-W-06): node `.replace(/\.?0+Z$/, "Z")`
    // → `.12Z`; java `Instant.toString()` → `.120Z` (six digits off a µs column);
    // python `isoformat()` → `.120000Z`; .NET's `"o"` trimmed the node way;
    // elixir `:utc_datetime` → SECOND precision, the written fraction LOST.
    // Invisible to every tier: the wire normaliser collapsed every ISO spelling
    // to `<timestamp>`. It is narrowed with this rule to the two canonical
    // spellings (test/_helpers/response-diff.ts), so a non-canonical one diverges.
    //
    // Per-backend shape: node `canonicalIsoExpr` (`/\.000Z$/`); .NET the `fff`
    // custom format (truncating) with `.000Z` dropped + ingress tick truncation;
    // java `javaInstantWire` (`truncatedTo(MILLIS)`) + `WireFormatException.instant`
    // truncation; python `iso()` (`timespec="milliseconds"`) + `pyWireToDomain`
    // truncation; elixir the `<App>.Datetime` Ecto type (µs `timestamptz`, values
    // normalised to `{ms * 1000, 3}` / `{0, 0}`, which `to_iso8601` prints as the
    // canonical form).
    //
    // NOT part of the guarantee: the channel / realtime envelope encodings
    // (python `isoformat()`, elixir `to_iso8601`, node's bare `toISOString()`),
    // none goldened; elixir's framework columns (`inserted_at`, audit `at`) stay
    // second-precision (canonically spelled).
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "ledger row `F2-W-06`; ruled as D-ABSENT-JOIN-DATETIME-WIRE (docs/decisions.md), which reserved RS-37 — RS-37 went to decimal-exact at the wave C5 5a fold, so this rule is RS-38",
      "measured in wave C2 packets 2a (the elixir site list), 2f and 2m (the re-capture is not elixir-only); built as wave C5 moment 5b",
      "the witness is test/fixtures/corpus/datetime-wire.ddd, whose golden is test/behavioral/wire-golden/datetime-wire.json; every assertion is an exact string, green on all seven wire-gated legs (node, python, dotnet, dapper, mikroorm, java, elixir)",
    ],
    // BEHAVIORAL: the spelling is only observable on a booted backend's wire.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/datetime-wire.ddd",
      "test/_helpers/response-diff.test.ts",
      "test/ir/codec.test.ts",
      "test/generator/hono/datetime-canonical-wire.test.ts",
      "test/generator/python/codec-spelling.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-39",
    title:
      "An empty request body is `{}` — a parameterless operation reads no body and accepts any request; a foreign media type is 415 where a body is read",
    trigger:
      "`operation confirm() when status == Requested { … }` → `POST /api/<aggs>/{id}/confirm`, and a workflow started with no input (`create() { … }` → `POST /api/workflows/<wf>`), each called with NO body and no Content-Type, with `Content-Type: application/json` and zero bytes, with `{}`, with malformed JSON, and with `{}` under `text/plain`",
    observable:
      'no body / zero JSON bytes / `{}` all answer exactly as `{}` does (2xx for the parameterless command; on a command WITH required fields, the 422 `errors[]` a `{}` earns); malformed JSON is 400 `Malformed JSON in request body`; any body under a foreign Content-Type — `text/plain`, `application/x-www-form-urlencoded` — and content with no Content-Type is 415 `Content-Type must be application/json`, even when the body is empty. A REQUIRED parameter left out (by an empty body or by `{}`) is 422 with one `errors[]` entry per absent key, `{ pointer: "/<key>", message: "<key> is required" }` (the `wirePolicy` sentence; node renders it, the other four still send `"Required"` until they do, #3881), answered before the row is loaded — on operations, workflows and `route`d handlers alike. The OpenAPI `requestBody` of a parameterless command, and of a `create` with no input fields, is not `required`.',
    // The split when measured (booted against Postgres, the booking trial's
    // `confirm()`): node 415 (no body) / 400 (JSON, 0 bytes); python 422 for
    // both and for EVERY foreign media type (FastAPI never answered 415);
    // .NET 415 / 422; java and elixir 2xx for everything including
    // `text/plain` and malformed JSON, because the zero-arg route never read
    // its body. One normaliser per backend (hono middleware, an ASGI
    // middleware, an ASP.NET middleware, a servlet filter, the Phoenix
    // BodyParser) plus a body-reading zero-arg route on java.
    //
    // A parametered command's empty body (≡ `{}`) answered 500 on elixir: its
    // operation params were not wire-validated, so the nil reached the body.
    // The `require_command_params` controller plug refuses it first. The absent-field
    // sentence was each framework's own ("expected string, received
    // undefined" / "Field required" / "The reason field is required." / "must
    // not be null"); it is the `wirePolicy` sentence `missingFieldMessage` on
    // node and the word `MISSING_FIELD_MESSAGE` on the other four (#3881).
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "the booking DX trial: `curl -X POST …/appointments/{id}/confirm` answered 415 on node, and 400 with `Content-Type: application/json`; only `-d '{}'` worked",
      "test/generator/empty-command-body.test.ts pins each backend's seam; the wire-golden `__emptyCommandBodyProbes` (test/behavioral/wire-differential.mjs) replays the first instance command each case POSTs `{}` to, against an absent id, three ways (404 / 404 / 415), and re-sends `{}` to the first instance command the tier sent a one-key body to (422 `<key> is required`), on all seven wire-gated legs",
    ],
    // BEHAVIORAL: what a request with no body is answered is only observable on
    // a booted backend; the static half is the generator test above.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/datetime-wire.ddd",
      "test/fixtures/corpus/concurrency-two-writers.ddd",
      "test/generator/empty-command-body.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-40",
    title:
      'An optimistic-concurrency 409 carries the sentence `"<Aggregate> <id> was modified by another request"`',
    trigger:
      "`concurrency-conflict.ddd`: an `optimisticallyConcurrent` aggregate's `update` sent with a stale `If-Match` (the version the row had before an accepted update)",
    observable:
      'the write is refused with 409, `title` "Conflict", and the RFC 9457 `detail` is the sentence `"<Aggregate> <id> was modified by another request"` — the aggregate\'s PascalCase name, the conflicting row\'s id, no trailing punctuation — on every backend; the row keeps the accepted write.',
    // THE RULING (M-T6.91): node's sentence is canonical (the C3F rule), the
    // same shape RS-27 gave the 404-by-id: it names what conflicted, which the
    // fixed sentence could not.  The split when ruled: node `ConcurrencyError`
    // (aggregate + id); .NET EF + Dapper, java, python and elixir one fixed
    // `"The resource was modified by another request; reload and retry."`.
    // Status, `title` and `type` already agreed, so it surfaced only when #3224
    // armed the first golden that recorded a non-node concurrency 409
    // (`transactional-workflow-event-rollback`) and was waived there.
    //
    // Per-backend shape — the aggregate and id come from wherever both are in
    // scope, never from a second copy of the rule: node `ConcurrencyError(agg,
    // id)` at every guarded write / event append; python `ConcurrencyError` at
    // the same sites (its message was already `<Agg> <id> was modified
    // concurrently` and only the handler ignored it); java the
    // `ObjectOptimisticLockingFailureException(<Agg>.class, id)` every raise
    // site already passed, read back in the advice; .NET Dapper
    // `ConcurrencyConflictException(agg, id)`, the EF event-store's wrapped
    // 23505, and EF's NATIVE concurrency-token failure derived from the entry
    // it reports (CLR type name — a document POCO's `Document` suffix dropped
    // — and key value); elixir `conflict_response(conn, kind, id)`, like
    // `not_found_response/3`.  The suffix is one constant,
    // `CONCURRENCY_CONFLICT_SUFFIX` (src/ir/util/openapi-errors.ts).
    //
    // NOT part of the guarantee: a two-handle conflict INSIDE a workflow, which
    // is not a shared behaviour yet (EF M-T6.90, elixir M-T6.92); the elixir
    // event-sourced CREATE arm, whose conflict has no id in the path.
    conforms: ["node", "dotnet", "java", "python"],
    targets: ["elixir"],
    provenance: [
      "M-T6.91 (#3858), found by #3224's `transactional-workflow-event-rollback` golden",
      "the witness is test/fixtures/corpus/concurrency-conflict.ddd, whose golden is test/behavioral/wire-golden/concurrency-conflict.json — a stale `If-Match` driven through the e2e call's `ifMatch` argument",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/concurrency-conflict.ddd",
      "test/system/e2e-call-options.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-41",
    title:
      "A save is checked against the version its copy was loaded at — a `shape: document` row and a `persistedAs: eventLog` stream included — and a body holds one copy of a row",
    trigger:
      "`workflow-two-handles-document-eventlog.ddd`: two `getById` loads of one document row (and of one event stream) inside one handler, both changed",
    observable:
      "both loads answer one copy: the changes made through both variables are stored by one save, and a `precondition` judges the row with the changes made before it; a document upsert is guarded on the copy's loaded `version`, an event append writes the versions after the one the copy folded (so a stream another append moved past rejects it on the `(stream_type, stream_id, version)` key); a row somebody else changed since it was loaded answers the RS-40 409.",
    // THE RULING (M-T6.98): EXPECTED-VERSION appends.  Every event store read
    // `max(version)` at append time, so two loads of one stream both appended
    // and a `precondition` decided on a stale fold was kept; the key only caught
    // two appends racing between their read and their insert.  The stream is
    // the event-sourced aggregate's concurrency control (why `optimisticallyConcurrent` is not
    // spliced onto it), so it is checked against what the handle saw.  Document
    // shape: java had no write-time guard (M-T6.95) and EF compared against the
    // re-read, already-advanced tracked row.
    //
    // NOT yet proven on elixir: its store refuses both writes, but the
    // workflows controller has no `{:error, :conflict}` arm (M-T6.92, #3247)
    // and it persists each op call, bumping `version` per op (M-T6.99).
    //
    // The frozen backends check the version too, but two loads are two handles
    // there, so a handler that changes both answers 409 and stores neither.
    conforms: ["node"],
    targets: ["elixir", "dotnet", "java", "python"],
    provenance: [
      "M-T6.95 + M-T6.98, #3285; one copy per body, #8862",
      "the witness is test/fixtures/corpus/workflow-two-handles-document-eventlog.ddd, whose golden is test/behavioral/wire-golden/workflow-two-handles-document-eventlog.json",
    ],
    observedBy: ["wire"],
    gates: [
      "test/fixtures/corpus/workflow-two-handles-document-eventlog.ddd",
      "test/fixtures/corpus/workflow-two-handles-containment.ddd",
      "test/fixtures/corpus/row-read-twice.ddd",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-42",
    title:
      "A numeric wire value outside its type is refused AT ITS FIELD: one grammar, one range sentence",
    trigger:
      '`wire-ingress.ddd`: `reprice` with `"1.2.3"`, `"twelve"` and `"12,50"`; `restock` with ±3000000000',
    observable:
      "a 422 `Validation failed` with ONE `errors[]` entry at the field's full pointer: `Invalid decimal: \"12,50\"` for a money outside node's grammar `^-?[0-9]+(\\.[0-9]+)?$` (never accepted as 1250), `Integer out of range` for an int past int32 — never a framework's own text, never a 400 for the whole body",
    // The split when raised (wave C3 3d, D22 / D23): .NET + Dapper parsed money
    // with NumberStyles.Number, whose AllowThousands accepted "12,50" as 1250;
    // an int32 overflow answered zod's / pydantic's / elixir's own texts at 422
    // and a 400 "Malformed JSON" on java (Jackson) and .NET (System.Text.Json),
    // which fail the whole body on an integer they cannot hold.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "wave C3 packet 3d D22 / D23; fixed by wave C3F packet F4 — `INTEGER_RANGE_MESSAGE` in src/util/numeric-range.ts, .NET `WireFormatException.IsMoneyGrammar` + `Int32RangeJsonConverter`, java's `integerOverflowPointer` arm, python's `_int32`",
      "the witness is test/fixtures/corpus/wire-ingress.ddd (golden test/behavioral/wire-golden/wire-ingress.json), green on all seven wire-gated legs; seams pinned per backend in test/conformance/numeric-ingress-parity.test.ts",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/wire-ingress.ddd",
      "test/conformance/numeric-ingress-parity.test.ts",
      "test/generator/int32-wire-bound.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-43",
    title: "An unnamed rule's 422 carries node's sentence on every backend",
    trigger:
      '`validation-messages.ddd` seq 14/15 (`ship(amount: 0)` against `precondition amount >= 1`, `retag(code: "abc")` against a regex precondition) and `intrinsics.ddd`\'s blank-name create against `invariant name.trim().length > 0`',
    observable:
      'the wire `errors[].message` is node\'s: `singleFieldMessage` for a single-field shape ("Amount must be at least 1", "Code is not in the expected format"), the generic `ruleText` ("Business rule violated" — never the rule source) at the `pickErrorPath` pointer otherwise; no `errors[].code`',
    // D-MESSAGELESS-DEFAULT (proposed, wave C3F): extends
    // D-MESSAGELESS-RULE-WIRE-MESSAGE from python to every backend. Elixir is a
    // TARGET, not a conformer: its operation rung and its create/update
    // changeset both emit the sentence, but no elixir leg witnesses the
    // create path yet, so it stays a target until one does.
    conforms: ["node", "dotnet", "java", "python"],
    targets: ["elixir"],
    provenance: [
      "M-T6.86 / M-T6.87 (rule half) / wave C3 3d D13; ruled D-MESSAGELESS-DEFAULT (docs/decisions.md); fixed by wave C3F packet F4, which deleted the four M-T6.86 wire waivers",
      "seams pinned in test/conformance/unnamed-rule-message.test.ts (node's sentence set derived from its emitted routes)",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/validation-messages.ddd",
      "test/fixtures/corpus/intrinsics.ddd",
      "test/conformance/unnamed-rule-message.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-44",
    title: "A string intrinsic counts and cases the same on every backend",
    trigger:
      '`s.substring(start, len?)` and `s.toUpper()` over an astral character and a `ß` — `intrinsics.ddd`\'s derived `middle` / `shout` fields over `"a😀bc"` and `"straße"`',
    observable:
      '`"a😀bc".substring(1, 2)` is `"😀b"` and `.substring(2)` is `"bc"` (code points, the unit of `.length`); `"straße".toUpper()` is `"STRASSE"`',
    // The split when raised (wave C3 3d, D10 / D11): node, java and .NET sliced
    // UTF-16 units, python code points, elixir graphemes; .NET's
    // ToUpperInvariant is a simple mapping that keeps ß.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "wave C3 packet 3d D10 / D11 (the value table's two named divergences); fixed by wave C3F packet F4 — one snippet per language in src/generator/_expr/code-point.ts",
      "rows `string_substring_astral`, `string_substring_astral_from`, `string_upper_eszett` of test/generator/_expr/expr-value-table.ts, run through each backend's real renderer; golden test/behavioral/wire-golden/intrinsics.json",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/intrinsics.ddd",
      "test/generator/dotnet/render-expr-kinds.test.ts",
      "test/generator/elixir/phoenix-render-expr.test.ts",
      "test/generator/_expr/expr-value.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-45",
    title:
      "An audit entry's `actor` is the principal's declared `user` shape — by declared name, nothing else — or null",
    trigger:
      "`field-mask.ddd` (`auth: required`, `user { id, role, permissions }`, an aggregate-wide `audited` aggregate): create, an audited operation and the crud update, then `GET /api/employees/{id}/history` as a caller whose token's claims carry two undeclared keys (`tenantId`, `orgId`)",
    observable:
      "every trail entry's `actor` is `{ id, role, permissions }` with the principal's values — the same body `/api/auth/me` answers — never an undeclared claim, a derived tenancy member (`orgPath` / `rootOrg`), a PascalCase key, a bare `{ id }`, or null under auth; with no auth (`audit-history.ddd`) it is null",
    // The split when raised (wave C3 3d, D1): node stored the request principal
    // object as-is, every undeclared claim included; .NET serialised the `User` record (PascalCase
    // keys plus its computed tenancy members); python never passed an actor
    // (null); java handed Jackson the `User` record (camelCase, but its keys
    // decided by record introspection); elixir carried only `{id}`.
    //
    // Per-backend shape — each projects the declared field list explicitly,
    // the `/auth/me` projection: node `audit/actor.ts` `auditActor()`; .NET
    // `RequestContext.PrincipalJson()` over a declared-name dictionary; java a
    // per-service `auditActor()` LinkedHashMap; python `app/platform/db/audit.py`
    // `audit_actor()` read by `record_audit`; elixir `Audit.record/2`'s
    // `actor/0` over the principal the Auth plug stashes.
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "wave C3 packet 3d hand-off D1; fixed in wave C3F packet F5",
      "the witness is test/fixtures/corpus/field-mask.ddd, whose golden test/behavioral/wire-golden/field-mask.json records the three history entries and their actors; the auth-less null actor is test/behavioral/wire-golden/audit-history.json",
    ],
    // BEHAVIORAL: the stored actor is only observable through a booted
    // backend's history read.
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/field-mask.ddd",
      "test/fixtures/corpus/audit-history.ddd",
      "test/generator/elixir/vanilla-audit.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-46",
    title:
      "Every named operation of an `optimisticallyConcurrent` aggregate reads `If-Match`, and two writers carrying one tag yield exactly one 409",
    trigger:
      "`concurrency-two-writers.ddd`: a stale `If-Match` on a void operation, a value-returning operation and a `shape: document` aggregate's operation; then the wire tier's two-writer probe replays the first checked write as pairs of simultaneous requests carrying the same tag",
    observable:
      "each stale write answers the RS-40 409 and the row keeps the winning write; each simultaneous pair answers one 2xx and one 409, and the version moves by exactly one per pair",
    // The contract is the `checksVersion` fact (src/ir/enrich/version-check.ts):
    // an operation of a versioned row is `if-match`, whatever its name, return
    // or saving shape.  When raised: node and elixir read the header only on the
    // canonical `update` (#3531), and java checked the header against the row it
    // had just loaded, then saved without the version guard, so two simultaneous
    // writers both landed (#3521).
    conforms: ["node", "dotnet", "python", "elixir"],
    targets: ["java"],
    provenance: [
      "#3593 item 6 (the `checksVersion` fact); #3531, #3521",
      "the witness is test/fixtures/corpus/concurrency-two-writers.ddd, whose golden is test/behavioral/wire-golden/concurrency-two-writers.json; the concurrent half is `__twoWriterProbe` in test/behavioral/wire-differential.mjs",
    ],
    observedBy: ["wire"],
    gates: ["test/fixtures/corpus/concurrency-two-writers.ddd"],
    tier: "behavioral",
  },
  {
    id: "RS-47",
    title:
      "The generated `update` body is a JSON Merge Patch: an absent key keeps the stored value, `null` clears a `T?` field",
    trigger:
      "`merge-patch-update.ddd`: a `has crud` aggregate with required and optional fields of every shape plus a one-member and a two-member rule, updated by patches that omit fields, null an optional one, null a required one, and carry one member of the two-member rule",
    observable:
      'an omitted key reads back unchanged; `null` clears an optional field; `null` on a required field is 422 `{ pointer, message: "<field> is required" }` before the row loads; `{}` is a 204 no-op; a rule is a wire 422 only when the patch carries every member it reads, otherwise the domain floor judges the merged state',
    // The update operation is recognised from its SHAPE — `update(...)` whose
    // body only assigns each parameter to the same-named field — so the crud
    // update keeps its contract after `unfold`.  One predicate decides it for
    // every backend (`mergePatchFields`, src/ir/util/merge-patch.ts), and the
    // same module says which members a rule reads (`ruleMembers`).  Before the
    // ruling every backend read the body as a full replacement, so an update
    // omitting an optional field cleared it, and a caller who could not read a
    // `mask unless` field could not update the row without wiping it (#3600).
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "#4109 (owner ruling, D-ABSENCE-MODEL); #3600",
      "the witness is test/fixtures/corpus/merge-patch-update.ddd, whose golden is test/behavioral/wire-golden/merge-patch-update.json; per-backend emission is pinned by test/generator/merge-patch-update.test.ts",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/merge-patch-update.ddd",
      "test/generator/merge-patch-update.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-48",
    title:
      'Integer arithmetic in domain code that leaves its declared range is a 422 "Value out of range", never a wrap and never a 500',
    trigger:
      "`stock + n`, `a * b`, `a - b` or `-n` over `int` / `long` operands in an aggregate operation, workflow, handler or domain service, with a result outside int32 (`int`) or int64 (`long`)",
    observable:
      'the request is refused 422 `application/problem+json` with `title` "Unprocessable Entity", `detail` "Value out of range" and `code` "problem.arithmetic-overflow", no `errors[]` (the domain-floor status, remappable via `httpStatus DomainError`), and the row keeps its stored value',
    // One predicate decides which nodes are checked for every backend
    // (`checkedBinaryKind` / `checkedUnaryKind`, src/generator/_expr/checked-int.ts);
    // the fact is the `arithmetic-overflow` rejection class of wirePolicy.  node
    // and python compare the result against the bound and raise their overflow
    // carrier (`DomainError.arithmeticOverflow()` / `ArithmeticOverflowError`),
    // elixir raises the typed GuardError with kind `:overflow` from a `case`, java renders `Math.*Exact` and .NET `checked(...)`,
    // the last two mapped from ArithmeticException / OverflowException by their
    // exception advice / filter.  Before the ruling node, python and elixir
    // persisted an out-of-range value (a 500 from the database CHECK) and java and
    // .NET wrapped silently (#3585).
    conforms: ["node", "dotnet", "java", "python", "elixir"],
    provenance: [
      "#3585 (owner ruling 2026-11-03)",
      "gated statically by test/generator/_expr/checked-int.test.ts; both types' range is their declared one, int32 and int64 (D-LONG-AVG-DEFAULTS)",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/error-codes.ddd",
      "test/generator/_expr/checked-int.test.ts",
      "test/generator/_expr/expr-value.test.ts",
    ],
    tier: "static",
  },
  {
    id: "RS-49",
    title: 'A number its column cannot hold is a 422 "Value out of range" and is never stored',
    trigger:
      "`cost := salary * months` past 999,999,999,999,999.9999; `rate := rate / by` with `by` zero (`Infinity`, `-Infinity`, `NaN`), in an aggregate operation, a handler, a workflow's own state or a folded projection's column",
    observable:
      'the request is refused as RS-48\'s is (`detail` "Value out of range", `code` "problem.arithmetic-overflow") and a following read answers the old value; a fold, which runs after its event is stored, keeps its last good row instead and does not fail the request',
    // Checked where the row's value is encoded (`storedMoney` / `storedDecimal`
    // / `finite`, src/generator/typescript/numeric-codec.ts), before any SQL
    // runs: an error from the database would abort the enclosing transaction,
    // and Postgres accepts a non-finite `numeric` without one.
    conforms: ["node"],
    provenance: [
      "#8307, #8309 (coordinator rulings 2026-12-23); the frozen backends keep the database's error, a 500",
    ],
    observedBy: ["wire", "emitted-text"],
    gates: [
      "test/fixtures/corpus/stored-number-range.ddd",
      "test/generator/typescript/stored-numbers.test.ts",
    ],
    tier: "behavioral",
  },
  {
    id: "RS-50",
    title: "A request key the route does not declare is a 422 at that key, never dropped",
    trigger:
      "`GET /api/orders?status=open` on a list with no such parameter; a create body with a field the record does not declare, at any depth; a row sent back whole to its update",
    observable:
      "`422` with `errors[].code: field.unknown` at the key's pointer, `params: { field, accepted }`; `field.read-only` for a field every reader sees and the route does not write; a raw-body or form route ignores it",
    conforms: ["node"],
    provenance: [
      "#3868 (owner, 2026-12-27); test/behavioral/unknown-input.mjs asks the booted node app; the frozen backends drop the key",
    ],
    observedBy: ["wire"],
    gates: ["test/kit/node-known-input.test.ts", "test/ir/plan/read-only-input.test.ts"],
    tier: "behavioral",
  },
];

// ---------------------------------------------------------------------------
// Diffable spec artifact.
//
// `SEMANTICS_RULES` above is the single source of truth; `serializeSemanticsSpec`
// derives a committed, pretty-printed JSON mirror (`semantics-spec.json`) so a
// contract change surfaces as a reviewable JSON diff — the `langium-generated` "derived file + CI drift gate" precedent.
//
// The registry is a GLOBAL toolchain contract, not a per-generated-system fact,
// so the mirror is committed here (test/conformance/), NOT emitted into each
// system's `.loom/` bundle. `semantics-spec-sync.test.ts` fails if this output
// drifts from the committed file; regenerate with `UPDATE_SEMANTICS_SPEC=1`.
// ---------------------------------------------------------------------------

/** Bump when the envelope shape (not the rules) changes. */
export const SEMANTICS_SPEC_VERSION = 1;

/**
 * Deterministic, pretty-printed JSON mirror of `SEMANTICS_RULES`.
 *
 * Stable across runs: rules sorted by numeric id; per-rule field order fixed
 * (id, title, trigger, observable, conforms, targets, provenance, tier,
 * observedBy, gates, unobserved); `targets` and `unobserved` omitted when absent. 2-space indent, trailing newline.
 */
export function serializeSemanticsSpec(): string {
  const rules = [...SEMANTICS_RULES]
    .sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3)))
    .map((r) => {
      const out: Record<string, unknown> = {
        id: r.id,
        title: r.title,
        trigger: r.trigger,
        observable: r.observable,
        conforms: r.conforms,
      };
      if (r.targets) out.targets = r.targets;
      out.provenance = r.provenance;
      out.tier = r.tier;
      out.observedBy = r.observedBy;
      out.gates = r.gates;
      if (r.unobserved) out.unobserved = r.unobserved;
      return out;
    });
  return `${JSON.stringify({ version: SEMANTICS_SPEC_VERSION, rules }, null, 2)}\n`;
}
