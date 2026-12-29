import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  latentSeams,
  openGaps,
  UNSUPPORTED_REGISTER,
} from "../../src/diagnostics/unsupported-register.js";
import { fenceProblem } from "../_helpers/live-fences.js";

// ---------------------------------------------------------------------------
// Gate for the `*-unsupported` register (M-T9.27).
//
// The register is only worth having if it cannot drift from the code it
// describes.  Three invariants, plus a ratchet:
//
//   1. every suffixed code EMITTED in src/ is registered — a new gap cannot be
//      minted silently, which is the failure mode the whole register exists to
//      stop (`allowlist-ratchet.test.ts`'s "SILENT GROWTH", one layer over);
//   2. every registered code is STILL EMITTED — a drained gap must delete its
//      row in the same PR, so the register ratchets down instead of becoming a
//      graveyard of codes that no longer exist;
//   3. no duplicate rows;
//   4. the `gap` count is pinned.  Lower MAX_OPEN_GAPS when you drain; raising
//      it is a deliberate, reviewed line in the diff.
//
// Mutation-proof (CLAUDE.md — a green first run proves nothing): delete any row
// from the register and (1) fails; rename a registered code at its emission
// site and (2) fails; drain a gap without lowering the pin and the "left slack"
// assertion fails.
//
// NOT registered in `allowlist-ratchet.test.ts` on purpose: that gate counts
// entries in a `Set`/record `const` against a `max`, and this register is an
// array of typed rows carrying its own pin (invariant 4) plus a
// still-emitted check the count-only ratchet cannot express.  It is
// deliberately self-ratcheting, not an omission.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcRoot = path.join(repoRoot, "src");

/** The register lists every code as a string literal, so it would match itself. */
const REGISTER_FILE = path.join(srcRoot, "diagnostics", "unsupported-register.ts");

/** Pinned `gap` count.  LOWER when you drain; raising it is reviewed.
 *
 *  37 → 38: `loom.store-lifetime-target-unsupported`.  The gap it names is not
 *  new — `persist: local|session|url` has always been dropped to in-memory by
 *  the feliz and flutter store emitters (flutter leaves a `// TODO(flutter
 *  full-parity)` comment in the emitted Dart; feliz has no `.lifetime`
 *  reference at all).  What is new is that the degradation is now HONEST
 *  rather than silent, which is exactly the trade this register exists to
 *  record: a gap that appears here is a gap that stopped shipping broken
 *  output.  Drained by the wave-2 tasks that implement the ladder on both
 *  targets, which delete the row and lower this back to 37.
 *
 *  38 → 39: `loom.flutter-async-effect-unsupported`.  Same trade again — the gap
 *  is not new (the Flutter component emitter has always filtered out a component
 *  whose action carries a `match await`, emitting NO widget and rendering every
 *  call site as `SizedBox.shrink()`), only the honesty is.  Feliz gated the
 *  identical component-host limitation from the start; Flutter dropped it
 *  silently.  Drained by the M-T1.20 slice that gives the Flutter component
 *  emitter the notifier/route-id path, which deletes the row and lowers this
 *  back to 38.
 *
 *  39 → 39 (2026-08 prose audit, no count change).  Re-reading every row against
 *  the Set / emitter it names showed the register had frozen in a three-backend
 *  era: ~20 rows said "missing on some backends" while their gate already named
 *  every shipping target.  Those rows' PROSE was rewritten (they are now marked
 *  "latent seam" / "dormant" / "unreachable backstop"); their `kind` was NOT,
 *  because the codes are still emitted in `src/` and invariant (1) demands a row
 *  for each.  Consequence for this pin: it counts LIVE gaps and LATENT gates
 *  together, so it is not a backlog depth — a latent row lowers it only when the
 *  seam itself is deleted, a live one when the last target ports.  Do not "drain"
 *  a latent row by deleting it while its code still fires from `src/`; test (2)
 *  is the thing that would catch the reverse mistake.
 *
 *  39 → 40: `loom.toast-message-unsupported`.  The trade this register exists to
 *  record, in its sharpest form yet — the gap is not new and the degradation was
 *  not even a degradation: an `on <chan>.<Event> { toast(<expr>) }` message
 *  outside the v1 subset (a literal, the event binding, single-level member
 *  access off it, paren, binary) THREW a raw `Error` out of all three realtime
 *  renderers, aborting `ddd generate system` with a stack trace and no `loom.*`
 *  code.  The validator bounded the handler STATEMENT vocabulary and never
 *  looked inside the `toast(…)`.  Drained by the renderers growing the general
 *  expression path (M-T1.10), which deletes the row and lowers this back to 39.
 *  (Two corrections since, recorded here rather than by rewriting the entry:
 *  there are FOUR such renderers, not three — `flutter/realtime.ts` was missed —
 *  and on 2026-09-02 the subset grew MULTI-LEVEL member access off the binding,
 *  so the row NARROWED to conversions / method calls / ternaries / chains rooted
 *  elsewhere.  The count does not move: the code still fires.)
 *
 *  40 → 41: `loom.audited-returning-operation-unsupported` (generator review
 *  2026-08-24, A6).  Same trade as the rows above, and the same reason to raise
 *  rather than dodge: the gap is not new — the Hono route builder has always
 *  routed an `audited`/`provenanced` operation that DECLARES a return type into
 *  the void-204 handler, discarding the tagged result and auditing `status:
 *  "ok"` even on the error variant.  What is new is that it stopped shipping a
 *  contract the backend silently drops.  Python already emits both halves, so
 *  this is a one-backend gap; draining it folds the audit transaction into
 *  `emitReturningOperationRoute`, deletes the row, and lowers this back to 40.
 *
 *  41 → 42: `loom.tph-filter-unsupported`.  Same trade, and the sharpest example
 *  of it in this register: the .NET config emitter replaced the WHOLE query-filter
 *  list with `[]` for any TPH participant, so a declared read restriction on a
 *  subtype (`filter Live`, a `softDeletable` visibility rule, a tenancy filter)
 *  was absent from every emitted query with no compile error and no diagnostic.
 *  Most of that gap is now EMITTED rather than gated — filters reading root
 *  columns move to the root config discriminator-guarded — and only the residue
 *  EF Core structurally cannot express (a subtype-only column) is gated here.
 *  Drains when .NET moves capability filters off `HasQueryFilter` onto the
 *  per-read LINQ `.Where(...)`, which is per-`DbSet` and therefore subtype-typed.
 *
 *  42 → 43: `loom.seed-event-sourced-unsupported` (targets-completeness
 *  2026-08-30, `F2-SEED-EVENTSOURCED`; M-T6.52).  The gap is not new — no
 *  backend has ever had an event-append seed path.  What is new is that it
 *  stopped being INVISIBLE: elixir dropped the row and still wrote the
 *  dataset's ship-once marker, while java/.NET emitted a `create(...)` call
 *  that does not compile against the declared factory.  Raising the pin buys
 *  five backends refusing identically instead of three diverging silently;
 *  M-T6.52 lands the seed path, deletes the row, and lowers this back to 42.
 *
 *  43 → 42 (net −1: two rows out, one in).  OUT, as PHANTOMS:
 *  `loom.java-projection-field-unsupported` and
 *  `loom.java-workflow-instance-field-unsupported` (M-T6.36).  Both refused an
 *  ENTITY-typed read-model field; probing the mission's premise showed the shape
 *  is unreachable — a part type resolves only inside its own aggregate, so
 *  `projection P { line: Line }` fails at phase ③ on EVERY platform.  Two rows
 *  nothing could ever drain, against a backend that was never limited.  This is
 *  the one case where deleting a row is right even though its cause was never
 *  implemented: there was nothing to implement.  IN:
 *  `loom.java-reserved-identifier-unsupported` (F2-ADP-7's java arm) — the trade
 *  this register records, again: `aggregate T { case: string }` used to emit
 *  `String case;` and fail javac with zero diagnostics; it now refuses.
 *
 *  42 → 44: `loom.table-filter-unsupported` and
 *  `loom.modal-controlled-op-form-unsupported` (targets-completeness W1,
 *  `M-T1.1-table-filter-silent-drop` / `F2-CFE-12`).  Same trade, and the same
 *  reason to raise rather than dodge: NEITHER gap is new.  `Table { filter: q }`
 *  has always been dropped on HEEx (whose `renderTable` never reads the arg) and
 *  on any server-paged table.  `Modal { open: …, OperationForm { … } }` has always collapsed the
 *  whole modal to a comment on react/vue/svelte/flutter.  What is new is that
 *  both stopped being silent.  Draining the first is a `filter` param on the
 *  generated `list/4` plus a LiveView `handle_event` (and a server-side filter
 *  on the paged read); the second is the controlled shell rendered around the
 *  recorded OperationFormState on the four JSX/Dart targets.  Each deletes its
 *  row and lowers this by one.
 *
 *  44 → 45: `loom.scaffold-filter-param-unsupported` (targets drain wave 3).
 *  Again the gap is not new — M-T1.15 widened the scaffolded filter bar to
 *  `string`/`guid`/`datetime`/`int`/`long`/`bool`/`<X> id` and left `enum` and
 *  `decimal`/`money` out, which the macro handled by dropping the whole find
 *  from the bar with no diagnostic anywhere.  What is new is that the drop is
 *  announced.  Draining it is two frontend-side changes, not a macro change:
 *  typing an `enum` `state {}` field as the emitted enum union instead of bare
 *  `string` (`stateTypeAsTsString` and its React/Vue/Angular twins), and a
 *  per-target zero-literal seam for `decimal`/`money`.  Both land the macro arm,
 *  delete the row, and lower this back to 44.
 *
 *  45 → 46: `loom.heex-component-host-state-unsupported` (W1b elixir packet,
 *  ledger row `G2646-open-heex-in-component-degradation`).  The sharpest version
 *  of this trade so far, because the thing it replaces is not a degradation at
 *  all — it is a CRASH the compile gate cannot see.  A `CreateForm` (or
 *  `OperationForm` / `WorkflowForm` / `DestroyForm` / `QueryView` / `Table` /
 *  `FileUpload` / `Chart`) inside a `component` on phoenixLiveView emitted
 *  `<.simple_form for={@form} phx-submit="save_thing">` into a function
 *  component whose host LiveView has an empty `mount/3`, no `@form` assign and
 *  no matching `handle_event` — output that passes `mix compile
 *  --warnings-as-errors` and then raises on page load.  #2646 built exactly the
 *  hoisting this needs for a component's `state { … }` and named `action`s and
 *  stopped there; draining this extends the same `ComponentActionInfo` +
 *  `gather*` seam to the walker's form / query / upload / table-control
 *  accumulators, deletes the row, and lowers this back to 41.
 *
 *  46 -> 47: `loom.sensitive-wire-unsupported` (W1 validator packet, ledger row
 *  `M-T3.8-sensitivity-phases-2-4`).  A raise taken deliberately on a
 *  SECURITY-class row, because the alternative was worse than a gap: the word
 *  `sensitive(pii)` reads as protection, and the only consequence that ships is
 *  the synthesized `inspect` printing `<redacted>` -- the DEBUG surface, not the
 *  API one.  Every backend builds its response DTO from the wire shape with no
 *  sensitivity arm, so the field is served in cleartext to any caller allowed to
 *  read the aggregate, and it is unmarked at every log / event / resource sink.
 *  A silent almost-protection is the one shape a security marker must never
 *  have.  The warning suppresses itself where the author already HAS the
 *  guarantee (`mask unless`, `internal`, `secret`), so it marks real cleartext
 *  exposure only.  Draining it is M-T3.8 phases 2-4 -- route `sensitivity`
 *  through the same response-boundary seam `mask unless` already uses on all
 *  five backends -- which deletes the row, the check module, and lowers this
 *  back to 46.
 *
 *  47 → 46: `loom.seed-event-sourced-unsupported` DRAINS (M-T6.52, Wave 2
 *  packet 2.5).  A shared seeder model (`src/generator/_persistence/
 *  seed-datasets.ts`'s `seederAggregate`/`seederAggregates`) now derives one
 *  aggregate's create-call shape ONCE — the event-sourced `create` action's
 *  OWN declared params, not `forCreateInput(agg.fields)` — and all five
 *  backends read it: elixir appends the creation event through the SAME
 *  `create_<agg>/1` command seam an ordinary create request uses (not a
 *  repository `insert/1`, which an event-sourced aggregate never had); java
 *  and .NET build the `create(...)` call from that shared param list instead
 *  of the full field set, closing the param-count/name mismatch
 *  (`Account.create("seeded-alice", null)` against `create(String owner)`).
 *  The row does not merely drain to zero — it SPLITS into two permanent,
 *  non-gap validation rules (sibling to `loom.seed-raw-document-shape` /
 *  `loom.seed-abstract-aggregate`, so neither carries a register row of its
 *  own): `loom.seed-raw-eventsourced` (an event-sourced aggregate's table is
 *  its `<agg>_events` stream, which a raw column INSERT cannot target) and
 *  `loom.seed-eventsourced-no-create` (zero `create` actions is a legitimate
 *  event-sourced shape, but then there is no creation event for a seed row to
 *  append — the same silent-shrink hazard the mission closed for every other
 *  crossing).
 *
 *  RAISED by M-FT.11 (`loom.elixir-if-stmt-unsupported`), the slice
 *  that added the `if` statement.  A raise taken deliberately, because the
 *  alternative was worse than a gap: elixir's body renderers thread their
 *  result through a REBOUND `record`, and an Elixir `if` block's bindings do
 *  not escape the block, so the naive rendering compiles clean under
 *  `--warnings-as-errors` and then silently does nothing.  The statement ships
 *  on the other four backends; refusing it on the fifth is the honest half.
 *  Draining it is M-T6.59 (value-producing branches in every vanilla body
 *  renderer), which deletes the row and lowers this back to 47.
 *
 *  48 → 49: `loom.page-form-locals-unsupported`.  The same trade this register
 *  exists to record — the gap is not new (two forms on one page have always
 *  redeclared the bare `create` / `form` / `register` / `handleSubmit` the
 *  design packs emit), only the honesty is.  It was a TS2300 in the GENERATED
 *  project on react/svelte and, on vue, no error at all: the shell deduped the
 *  declarations, so the second form silently posted the first form's mutation
 *  with the first form's schema.  Scoped to react/vue/svelte: ANGULAR emits the
 *  shape correctly (aggregate-scoped locals, plus #2734's ordinal suffix for a
 *  second same-aggregate form), so it is the reference implementation and not a
 *  gap — an earlier revision of this row listed it, which made the gate refuse
 *  a shape that works and hid #2734's own test behind the refusal.  Draining
 *  the remaining three means threading that same per-FORM ordinal through the
 *  ~68 pack templates that hardcode the names, which deletes the row and lowers
 *  this back to 48.
 *
 *  49 → 50: `loom.component-children-unsupported`.  Same trade — the drop is
 *  not new (angular's `renderUserComponent` has always dropped the children
 *  positional, with only its own doc comment admitting it), only the honesty
 *  is.  The child markup appeared NOWHERE in the emitted project.  Drained by
 *  the selector-tag call site, which deletes the row and lowers this back to 49.
 *
 *  50 → 49 here: packet 2.5 DRAINS `loom.seed-event-sourced-unsupported`.  It
 *  implements the event-append seed path that row's own comment named as its
 *  drain condition (elixir appends the creation event through the context
 *  facade; java/.NET build the call from the declared `create` params), and the
 *  validator no longer raises the code — it is replaced by two permanent,
 *  narrower rules (`loom.seed-raw-eventsourced`, `loom.seed-eventsourced-no-create`)
 *  which are refusals of genuinely unseedable shapes, not gaps.  The pin is
 *  exact (`toBe`, not an upper bound), so this number is measured: if the count
 *  and the pin disagree the test names both.
 *
 *  49 → 51: Wave C1 packet 1d-ii, the §18 emitter-sentinel drain.  BOTH raises
 *  are the same trade this register exists to record — neither gap is new, only
 *  its honesty is, and each was measured on a `.ddd` the CLI had just reported
 *  `0 error(s), 0 warning(s)` for.
 *
 *  `loom.flutter-action-body-unsupported` — `navigate("/x")` / `toast("hi")` in
 *  a Flutter page action, and `match await` on one of the five STANDARD
 *  aggregate ops.  Both emitted a `// TODO(flutter full-parity)` comment INTO
 *  the generated Dart: valid Dart, a clean `flutter analyze`, and a button
 *  wired to an action that does nothing.  Every other frontend renders both.
 *  Drained by M-T1.32 (route the view effect out of the Notifier into the
 *  widget layer; resolve a standard op through the route surface instead of
 *  `agg.operations`), which deletes the row and lowers this back to 50.
 *
 *  `loom.frontend-prop-type-unsupported` — `money`, `File` and a `valueobject`
 *  as a `component` param or `extern` function signature type.  These were the
 *  `default: throw new Error(...)` arms in `_frontend/component-prop-type.ts` /
 *  `extern-functions.ts`: a raw stack trace mid-generate, no code to look up.
 *  Throwing rather than emitting `any` was always right — a prop the frontend
 *  cannot type voids the contract the generated props interface exists to
 *  enforce — it was just happening at phase ⑧ instead of ⑦.  All three types
 *  HAVE wire shapes (a decimal string re-parsed to `Decimal`, a fixed
 *  `FileRef` object, a VO DTO), so this drains by teaching the prop layer to
 *  spell them, which deletes the row and lowers this back to 50. */
/** Wave C2 coordinator commit (2026-09-13): 51 → 27.  Not a drain — the 24
 *  rows whose gate set already names every shipping target (the "latent seam"
 *  / "dormant" / "fires only when no backend hosts the context" rows) moved to
 *  `kind: "seam"`, so this pin now counts exactly what the completion plan's
 *  exit criterion names: LIVE gaps on a shipping target.  The seam rows are
 *  pinned separately below (`LATENT_SEAMS`) so the move cannot hide a gap.
 *
 *  Wave C2 packet 2c (node): 27 → 26.  `loom.audited-returning-operation-
 *  unsupported` DRAINED — the Hono operation route dispatches an `audited` /
 *  `provenanced` returning operation to `emitReturningOperationRoute` with the
 *  audit/provenance transaction wrapped around it and the tagged result carried
 *  out of the transaction, so node emits both halves the other four backends
 *  always did.  Gate, message, register row and firing-census fixture deleted
 *  together (`test/generator/typescript/provenanced-returning-route.test.ts` is the
 *  replacement, mutation-proved). */
/** 26 -> 25 at the fold (wave C2 packet 2b, written as 27 -> 26 on its own branch): `loom.tph-filter-unsupported` re-classified
 *  `gap` -> `scope` under D-TPH-SUBTYPE-FILTER, owner M-T6.72.  A re-class, not
 *  a drain — the code still fires, and the pin moves because the row stopped
 *  being half-built work on a shipping target: the EF-only refusal is true and
 *  narrow (the same model generates under `persistence: dapper`), and its drain
 *  is a ~30-site read-path rewrite whose failure mode is a silent leak. */
/** 25 -> 24 at the fold (wave C2 packet 2d, M-T6.36, written as 27 → 26 on its own branch).  `loom.java-reserved-identifier-unsupported`
 *  is DRAINED, not reclassified — a `.ddd` member / parameter / operation named
 *  after a Java reserved word now emits a mangled host identifier plus an
 *  explicit `@JsonProperty` (and, for an enum value, a JPA `AttributeConverter`)
 *  at every wire site, so the JSON body, the springdoc schema, the query
 *  parameter, the RFC-7807 error pointer and the stored column all keep the
 *  `.ddd` spelling.  Compile- and BOOT-proved on a real Postgres
 *  (`test/generator/java/java-reserved-identifier.test.ts`,
 *  `test/fixtures/corpus/java-reserved-words.ddd`). */
/** 25 -> 24 (wave C2 packet 2j): `loom.flutter-async-effect-unsupported`
 *  re-classed `gap` -> `scope` under **D-FLUTTER-COMPONENT-BINDINGS**.  A
 *  component's `match await` on an INSTANCE op needs the ROUTE `id`, and a
 *  component has no route by construction — the decision refuses the only
 *  candidate binding, so the row can never DRAIN and `gap` was the wrong
 *  kind for it.  M-T1.34 owns the `ref`-backed half of the same family.
 *
 *  (`loom.entity-part-param-unsupported`, minted in the same packet, does NOT
 *  move this number: it is `scope` — a declared limit pending a language
 *  proposal on replace-vs-merge identity, per decision D-2.) */
/** 25 -> 24 (wave C2 packet 2h; written as 24 -> 23 on its branch, composed at the fold with M-T5.34's +1 above): `loom.component-children-unsupported` re-classified
 *  `gap` -> `scope` under D-ANGULAR-EXTERN-CHILDREN, owner M-T1.33.  Half drain,
 *  half re-class — the WALKED flavour the row was opened for is BUILT (a walked
 *  component's Angular call site is now its own kebab tag, with the class in the
 *  page's standalone `imports: []`, so children project into the body's
 *  `Slot { }` / `<ng-content>`), and the gate no longer fires for it.  What
 *  remains is `extern` only, and that is not half-built Angular work: an extern
 *  component's selector belongs to the author, so addressing it by tag needs a
 *  LANGUAGE surface (a selector clause on `extern from`) — M-T1.33. */
/** 24 -> 25 (wave C2 packet 2i, audit F66; composed at the fold on top of the two deltas above).  NOT a regression and NOT a new
 *  gap: one row SPLIT in two.  `loom.feliz-async-effect-unsupported` carried a
 *  second, target-agnostic half — a `match await` whose awaited SUBJECT is not
 *  an aggregate instance operation — behind a `platform: feliz` check, so the
 *  identical model was refused on Feliz and reported `0 error(s), 0 warning(s)`
 *  on React (which then emitted `await Promise.reject(new Error("no remote op
 *  for variant-match"))`) and THREW at codegen on LiveView.  That half is now
 *  `loom.async-effect-subject-unsupported`, raised for every mounted ui; the
 *  Feliz row keeps only the component host.  The two rows' `what` sets are
 *  disjoint and their union is exactly the old row's. */
/** 24 -> 21 (wave C2 packet 2f; composed at the fold on top of the deltas above — its -4 lands on the 24 the batch stood at): the three CONFIG-SHAPED rows renamed OUT of the
 *  suffix, per this file's own header rule ("a plain misuse error does not carry
 *  the suffix and does not get a row").  None of the three was ever a target gap:
 *
 *   - `loom.context-filter-unsupported` -> `loom.context-filter-no-principal`.
 *     Its backend×shape half died when the last family wired capability filters;
 *     what was left is "this `filter` reads `currentUser` and the deployable has
 *     no auth", which no backend can ever implement — there is no principal.
 *   - `loom.persistence-mode-unsupported` -> `loom.datasource-binding-missing`.
 *     Its own `what` already said "NOT a backend gap": a hosted aggregate whose
 *     deployable lists no matching `dataSource`.  The name also outlived its
 *     subject twice (the persistence-ADAPTER axis, then the mode).
 *   - `loom.ui-realtime-unsupported`'s BACKEND arm (`#backend-serves-no-sse`) is
 *     DELETED, not renamed.  It is unreachable from valid source: every shipping
 *     backend serves realtime, and the two ways to point a ui at something that
 *     does not are already phase-④ errors in `validators/deployable.ts` (a
 *     frontend deployable with no `targets:`, and one targeting another
 *     frontend).  Minting a code no source can raise would only add a register
 *     row nothing can close.  The code KEEPS its row for its other arm (an
 *     unknown FRONTEND), which is a genuine latent seam — see LATENT_SEAMS.
 *
 *  A drain sprint stalls on rows nothing can close; these three could not close
 *  because there was nothing to build.
 *
 *  21 -> 20: `loom.sensitive-wire-unsupported` re-classed `scope` under
 *  **D-SENSITIVE-INSPECT-ONLY**.  Not renamed and not narrowed — the warning
 *  keeps firing on every reachable `sensitive(...)` field, and no backend masks
 *  on the wire.  What changes is the claim about WHO closes it: M-T3.8's three
 *  phases are a type-system change, a masking arm in five DTO emitters and a
 *  sink census with no chokepoint, and four fifths of that is indistinguishable
 *  from success in any test that asserts by shape.  `scope` says "declared limit,
 *  named successor"; `gap` said "a sweep can close this", which for a
 *  security-shaped feature is how it ends up half-ported.
 *
 *  20 -> 19 (wave C2 packet 2k): `loom.frontend-prop-type-unsupported` is now a
 *  `seam`.  The three shapes it was opened for — a `money` / `File` /
 *  `valueobject` component parameter or extern signature type — are spelled on
 *  all four TS-prop frontends, so nothing a `.ddd` can currently declare
 *  reaches the gate: what remains is the carrier kinds, whose emission is
 *  blocked a layer up by their own gates.
 *
 *  19 -> 18 (wave C2 packet 2n): `loom.find-predicate-unsupported` DRAINED.  It
 *  was never an adapter narrowing: `firstNonQueryableNode` was position-blind,
 *  so a predicate with no column in it (`where true`, a bool parameter, a
 *  `currentUser` claim, `1 == 1`) was admitted and went four different ways
 *  across the five backends.  Closed target-neutrally by
 *  `firstNonQueryablePredicate`, plus the emitter arms the census found missing
 *  (drizzle and MikroORM reach a value object's flattened bool column; Dapper
 *  gained the VO-flattened arm it never had).  The descriptor module, its gate,
 *  message and row are gone; a 17-shape x 4-adapter census replaces them.
 *
 *  18 -> 17 (wave C2 packet 2m): `loom.table-filter-unsupported` became a
 *  `seam`.  The HEEx engine now renders `Table { filter: … }` — the bound
 *  search box plus `DataTable.filter_rows/2` — so `TABLE_FILTER_FRAMEWORKS`
 *  names every `framework:` the grammar admits and the arm is latent for a
 *  frontend nobody has written yet.  `diagnostic-firing-census.test.ts`
 *  re-derives that claim from the GRAMMAR on every run (`LATENT_GATES`,
 *  `covers-every-frontend`), so a seventh frontend turns the pin red rather
 *  than letting the seam quietly become a gap again.
 *
 *  17 -> 16 (wave C2 packet 2m): `loom.elixir-if-stmt-unsupported` re-classed
 *  `scope` under **D-ELIXIR-IF-BRANCH**.  Not narrowed and not renamed — all
 *  four `#slug` arms keep firing with the advice they carry.  What changes is
 *  the claim about who closes them: each needs a change to how a Phoenix body
 *  is BUILT, and two members of the closed branch vocabulary are cross-backend
 *  (`opHasProvSite` is target-neutral; a conditional `emit` is an ordering
 *
 *  16 -> 17 (2026-09-27, the "Assure" dev-experience evaluation):
 *  `loom.ui-multi-backend-unsupported` minted.  A RAISE, and deliberately so —
 *  the alternative was not fewer gaps but a silent one.  A `ui` binding its api
 *  handles to two different backends validated `0 error(s)`, wrote 101 files
 *  and produced a frontend that did not typecheck (the second handle's api
 *  module is never emitted), with every request that did go out addressed to
 *  the `targets:` backend, which does not serve that contract.  The gate turns
 *  that into a refusal; **M-T1.35** owns the drain (per-handle api clients +
 *  one base URL per handle).  Landing the easy half alone — the context union,
 *  already measured to make the two-backend fixture typecheck — would be
 *  strictly worse than the refusal, because the tree would then compile and
 *  route every call to the wrong backend.
 *
 *  17 -> 18 (wave CR1 packet CR1-f, audit row P0-2b): `loom.ui-gate-expr-unsupported`.
 *  The same trade this register exists to record, and the closest twin it has —
 *  `loom.toast-message-unsupported`, found by the identical method two rows
 *  above.  The gap is not new: the three closed page-gate renderers
 *  (`_frontend/gate-expr.ts`, `feliz/auth-gate.ts`, `flutter/auth-gate.ts`) have
 *  always implemented one narrow currentUser-only subset and THROWN on the rest,
 *  while `RequiresProp: 'requires' expr=Expression` admits any bool expression.
 *  What is new is that `page X { requires string(currentUser.role) == "admin" }`
 *  stopped printing `0 error(s), 0 warning(s)` and then aborting `ddd generate
 *  system` with `Error: UI gate: expression kind 'convert' is not supported in a
 *  UI gate` and a bare stack trace.  Drained by the same work that drains
 *  M-T1.10 — routing the gate through each frontend's own expression emitter
 *  rather than three hand-written subsets — which deletes the row and lowers
 *  this back to 17.
 *
 *  18 -> 19: `loom.ui-body-feature-unsupported`, the per-target frontend body
 *  vocabulary (`UI_BODY_FEATURE_RENDERERS`).  The same trade once more: every
 *  refused cell either crashed `ddd generate system` with an uncoded `Error`
 *  (the Feliz MVU renderer, the Flutter notifier)
 *  or emitted code that does not compile (`s.matches(…)`, `xs.filter(…)`
 *  verbatim in F# / Dart).  Drains row by row as an emitter learns a feature —
 *  the census then asks for the table row to grow — and the row goes when the
 *  table names every frontend in every row.
 *
 *  18 -> 17: `loom.workflow-handle-unsupported` drained by REMOVAL, not by an
 *  emitter — the workflow `handle` member left the grammar (D-HANDLE-REMOVAL);
 *  a leftover one is a parse error naming `commandHandler`.
 *
 *  17 -> 16: `loom.scaffold-filter-param-unsupported` is gone with the
 *  scaffolded filter bar it reported on — list finds are an error
 *  (`loom.list-find-removed`), so the bar had nothing left to render.
 *
 *  16 -> 17: `loom.elixir-match-stmt-unsupported`, the statement `match` on
 *  Phoenix.  The four other backends render it through the shared statement
 *  spines; the Phoenix operation and workflow renderers each need a `case`
 *  form, and until they have one the emitters' `variant-match` arms would
 *  throw — the gate turns that crash into a diagnostic.
 *
 *  17 -> 16: `loom.elixir-match-stmt-unsupported` re-classed `scope` under
 *  D-ELIXIR-IF-BRANCH once Phoenix rendered the statement (`case` in an
 *  operation / domain service, a `case` with-clause in a workflow / handler);
 *  what stays refused is the `if` statement's four body-building sub-shapes
 *  plus a union of two success variants.
 *
 *  16 -> 17: `loom.elixir-bound-mutating-call-unsupported`.  `let r =
 *  a.withdraw(x)` (and `let r = Transfer.run(…)` over a `mutating` service) in
 *  a workflow / handler body lowers to the call statement plus a binding; the
 *  four other backends render it, and Phoenix — whose op calls persist inside
 *  the context function and match `{:ok, _}` away at every with-chain site —
 *  refuses it instead of dropping the binding.  Drains when the Phoenix
 *  with-chain sites bind the call's tuple.
 *
 *  19 -> 20: `loom.policy-scope-inheritance-unsupported`.  Row rules (and the
 *  share rules `shareable` unfolds to) on an inheritance hierarchy are refused
 *  on every backend; the code predates its row, which the capability table's
 *  shareable × hierarchy cells made visible to this scan.  Drains with #5074.
 *
 *  19 -> 20: `loom.test-throw-unsupported`.  The elixir unit tier skipped a
 *  `toThrow(invariant)` over an operation silently (`@tag :skip`) or crashed
 *  `generate` on it.  Its pure core now checks invariants at the end of an
 *  operation; the one shape it cannot reach (an operation of a document
 *  aggregate) is refused instead of skipped.  Drains with #6023.
 *
 *  20 -> 21: `loom.projection-read-unsupported`.  A queryHandler body reads a
 *  folded projection's rows through the reader its routes call; a query-time
 *  projection is refused there instead, until its query builders are lifted
 *  the same way.  Drains with #6267.
 *
 *  21 -> 23: `loom.route-send-binding-unsupported` and
 *  `loom.route-send-workflow-unsupported`.  The `send` route's binding block
 *  parses and validates (ruling 352) but needs `bytes` to bind the raw body;
 *  a record caught by a workflow `create` needs each backend's dispatch to
 *  start the workflow.  Drain with #6367 and #6347.
 *
 *  23 -> 24: `loom.paged-list-unsupported`.  A paged queryHandler pages every
 *  row with `Repo.all()` through the aggregate's list read; over a storage
 *  shape whose list read is not paged in SQL it is refused instead.  Drains
 *  with #6349, which completes ruling 299.
 *
 *  24 -> 23: `loom.projection-read-unsupported` left.  A queryHandler body reads
 *  a query-time projection on the reference backend through the reader its
 *  derived route calls; a frozen backend refuses an authored read as
 *  `loom.target-frozen-unsupported` and omits the reads a macro wrote.
 *
 *  23 -> 24: `loom.workflow-send-create-unsupported`.  A workflow `send` of a
 *  record whose one catcher is another workflow's `create` (ruling 416) crashed
 *  `generate` on every backend; it is refused instead.  Drains with #6774.
 *
 *  24 -> 16: the eight gaps only a frozen target left (elixir's bound mutating
 *  call, paged list, document residue and document `toThrow`; Dapper's
 *  residue; Feliz's component `match await`; the Feliz / Flutter store codecs;
 *  Flutter's standard-op `match await`) re-classed `scope`.  A frozen target
 *  takes no new rendering, so each refusal is the target's standing limit,
 *  not work, until the target is unfrozen.
 *
 *  16 -> 14: `loom.workflow-send-create-unsupported` and
 *  `loom.route-send-workflow-unsupported` left.  A send or a route to a record
 *  a workflow `create` catches starts that workflow on the reference backend;
 *  a frozen backend refuses it as `loom.target-frozen-unsupported`.
 *
 *  14 -> 13: `loom.route-send-binding-unsupported` left.  A `send` route's
 *  binding block binds the raw body to a `bytes(max: N)` field and a header to
 *  a `string` field on the reference backend; a frozen backend refuses it as
 *  `loom.target-frozen-unsupported`.
 *
 *  13 -> 14: `loom.datasource-several-databases-unsupported` joined.  A node
 *  deployable keeps state in several databases; a workflow `send` into another
 *  one is refused under `persistence: mikroorm` until it renders (#7843).
 *
 *  14 -> 15: `loom.observe-read-unsupported` joined.  `observe onRead` and
 *  `onDisclose` are checked, and the node response that would run them does not
 *  render yet, so it refuses them (#7283).
 *
 *  15 -> 14: `loom.observe-read-unsupported` left.  The node response records
 *  what it serves (#7283).
 *
 *  14 -> 15: `loom.disclosure-dead-letter-unsupported` joined.  A dead letter's
 *  `payload` shows a stored event, and its read is not recorded; where that
 *  would hide a disclosure the model is refused (#8376).
 *
 *  15 -> 14: `loom.disclosure-dead-letter-unsupported` left.  A read of a dead
 *  letter is recorded (#8376).
 *  `loom.audit-store-persistence-unsupported`: Drizzle keeps two contexts' audit
 *  stores apart by schema, and MikroORM's entities name no schema (#4551).
 *
 *  15 -> 14: `loom.mikroorm-unsupported` left.  Its last refusal was a table
 *  prefix, which the language no longer has.
 */
const MAX_OPEN_GAPS = 13;

/** Exact count of `seam` rows.  Changes only for a reviewed reason: a gate
 *  deleted (down), a new target registered that turns a seam back into a live
 *  `gap` (down), or a gap re-classified as latent with the membership set
 *  named in its `what` (up — the line a reviewer reads).
 *
 *  24 -> 25 (wave C2 packet 2f): `loom.ui-realtime-unsupported`, once its CONFIG
 *  arm left under its own name.  What remains fires only for a frontend whose
 *  framework has no realtime consumption, and
 *  `SSE_REALTIME_FRONTENDS ∪ NATIVE_REALTIME_FRONTENDS` already names every
 *  shipping one — the seam the next frontend gates on, which is what this kind
 *  is for.
 *
 *  25 -> 26 (wave C2 packet 2k): `loom.frontend-prop-type-unsupported`, moved
 *  down from `gap` — see the MAX_OPEN_GAPS note above for what landed and what
 *  the remaining membership set is.
 *
 *  26 -> 27 (wave C2 packet 2m): `loom.table-filter-unsupported`, whose last
 *  non-member (phoenixLiveView) joined `TABLE_FILTER_FRAMEWORKS` when the HEEx
 *  engine grew the filter.  Its membership set is named in the row's `what`
 *  and re-derived from the grammar by the firing census.
 *
 *  27 -> 14: thirteen BACKEND seams deleted outright, gate and code together —
 *  every one's support set named all five backends and the gate had no other
 *  arm, so it fired for nothing (owner decision: a set naming every backend is
 *  dead weight; partial support, when it reappears, gets a live `-unsupported`
 *  code).  Gone: paged-query-handler / projection query-time /
 *  whole-table-aggregation / group-by / workflow-source / projection-source,
 *  event-sourced-workflow, generic-carrier, union, when, operation-return,
 *  remote-api-op and filter-bypass.
 *
 *  14 -> 13: `loom.chart-unsupported-target` and `loom.datagrid-unsupported-
 *  target` folded into the capability table's one code,
 *  `loom.target-unsupported`. */
const LATENT_SEAMS = 11;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Matches an emission site: a `code:`/`code =` assignment naming a `loom.*`
 *  diagnostic code, capturing the bare code (no `#slug`). Shared by the
 *  existence scan below and the per-row site-resolution check. */
const EMIT_RE = /code\s*[:=]\s*["'`](loom\.[a-zA-Z0-9-]+)["'`]/;

/** `src/<file>.ts#<declaration>`. */
const SITE_RE = /^(src\/.+\.tsx?)#([A-Za-z_$][\w$]*)$/;

/** The names a top-level statement declares (function, class, variable). */
function declaredNames(st: ts.Statement): string[] {
  if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) return [st.name.text];
  if (ts.isVariableStatement(st))
    return st.declarationList.declarations.flatMap((d) =>
      ts.isIdentifier(d.name) ? [d.name.text] : [],
    );
  return [];
}

/** Why `site` does not resolve to a top-level declaration raising `code`,
 *  or null when it does. */
function siteProblem(code: string, site: string, read: (rel: string) => string): string | null {
  const m = SITE_RE.exec(site);
  if (!m) return `malformed site ${site}`;
  const [, rel, name] = m;
  let text: string;
  try {
    text = read(rel);
  } catch {
    return `site file does not exist (${site})`;
  }
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);
  const decls = sf.statements.filter((st) => declaredNames(st).includes(name));
  if (decls.length === 0) return `no top-level declaration \`${name}\` in ${rel}`;
  const raises = decls.some((st) =>
    st
      .getText(sf)
      .split("\n")
      .some((line) => EMIT_RE.exec(line)?.[1] === code),
  );
  return raises ? null : `\`${name}\` in ${rel} does not raise ${code}`;
}

/** Codes actually emitted from a `code:`/`code =` position in src/. */
function emittedSuffixedCodes(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of walk(srcRoot)) {
    if (path.resolve(file) === REGISTER_FILE) continue;
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      const m = line.match(EMIT_RE);
      if (!m) return;
      const code = m[1];
      if (!/unsupported|-backend$/.test(code)) return;
      if (!found.has(code)) {
        found.set(code, `${path.relative(repoRoot, file)}:${i + 1}`);
      }
    });
  }
  return found;
}

describe("`*-unsupported` register (M-T9.27)", () => {
  const emitted = emittedSuffixedCodes();
  const registered = new Set(UNSUPPORTED_REGISTER.map((e) => e.code));

  it("registers every suffixed code emitted in src/", () => {
    const unregistered = [...emitted.entries()]
      .filter(([code]) => !registered.has(code))
      .map(([code, site]) => `${code}  (${site})`);
    expect(
      unregistered,
      "New `*-unsupported` code(s) with no register row. Add each to " +
        "src/diagnostics/unsupported-register.ts, classified (gap | seam | scope | never | rule) " +
        "— a `gap` is a commitment under the no-permanent-skips policy.",
    ).toEqual([]);
  });

  it("has no rows for codes that are no longer emitted", () => {
    const stale = UNSUPPORTED_REGISTER.map((e) => e.code).filter((c) => !emitted.has(c));
    expect(
      stale,
      "Register row(s) whose code is no longer emitted anywhere in src/. " +
        "A drained gap deletes its row in the same PR — the register ratchets down.",
    ).toEqual([]);
  });

  it("has no duplicate rows", () => {
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const e of UNSUPPORTED_REGISTER) {
      if (seen.has(e.code)) dupes.push(e.code);
      seen.add(e.code);
    }
    expect(dupes).toEqual([]);
  });

  it("keeps the open-gap count at or below the pin", () => {
    const gaps = openGaps();
    expect(
      gaps.length,
      `${gaps.length} open gaps against a pin of ${MAX_OPEN_GAPS}. Raising the pin is a ` +
        "reviewed decision — every gap is an eleven-target commitment.",
    ).toBeLessThanOrEqual(MAX_OPEN_GAPS);
    // Tracks reality: drain a gap, lower the pin in the same PR.
    expect(
      gaps.length,
      `Only ${gaps.length} open gaps remain — lower MAX_OPEN_GAPS to ${gaps.length}.`,
    ).toBe(MAX_OPEN_GAPS);
  });

  it("pins the latent-seam count exactly, so a gap cannot hide as a seam", () => {
    const seams = latentSeams();
    expect(
      seams.length,
      `${seams.length} seam rows against a pin of ${LATENT_SEAMS}. A seam is a gate whose ` +
        "membership set already names every shipping target — say so in the row's `what` " +
        "and move the pin in the same reviewed diff.",
    ).toBe(LATENT_SEAMS);
    // Every seam row says why it is one, in the words the header names.
    const unexplained = seams
      .filter(
        (e) =>
          !/latent|dormant|all five|every (shipping )?(frontend|backend)|EMPTY set|no backend deployable|frontend-only host/i.test(
            e.what,
          ),
      )
      .map((e) => e.code);
    expect(unexplained, "seam row(s) whose `what` does not name the full membership set").toEqual(
      [],
    );
  });

  it("cites a site for every row", () => {
    const bad = UNSUPPORTED_REGISTER.filter((e) => !SITE_RE.test(e.site)).map((e) => e.code);
    expect(
      bad,
      "Every row needs a `src/<file>.ts#<declaration>` site naming the top-level declaration " +
        "that raises its code.",
    ).toEqual([]);
  });

  // A site names the top-level declaration that raises the row's code, not a
  // line.  A line pin moved whenever anything above it in the same file grew,
  // so two unrelated changes to one validator file each passed alone and
  // failed together in the merge queue.  A symbol pin moves only when the
  // raiser itself is renamed, moved to another file, deleted, or stops
  // raising the code — each of which is exactly the drift this check exists
  // to catch.
  it("resolves every row's site to a declaration that raises its own code", () => {
    const bad: string[] = [];
    for (const e of UNSUPPORTED_REGISTER) {
      const problem = siteProblem(e.code, e.site, (rel) =>
        fs.readFileSync(path.join(repoRoot, rel), "utf8"),
      );
      if (problem) bad.push(`${e.code}: ${problem}`);
    }
    expect(
      bad,
      "Row(s) whose site does not resolve to a declaration raising their own code — re-point " +
        "`site` at the top-level declaration that raises it now.",
    ).toEqual([]);
  });

  it("the site resolver follows a moved raiser and refuses a deleted or silent one (positive control)", () => {
    const raiser = (name: string, code: string) =>
      `export function ${name}(out: unknown[]): void {\n  out.push({ code: "${code}" });\n}\n`;
    const file = (body: string) => () => body;
    const code = "loom.probe-unsupported";
    const site = "src/probe.ts#validateProbe";
    // The same raiser, 500 lines further down the file: still resolves.
    expect(
      siteProblem(code, site, file(`${"// pad\n".repeat(500)}${raiser("validateProbe", code)}`)),
    ).toBeNull();
    // An arrow-function const is a declaration too.
    expect(
      siteProblem(code, site, file(`const validateProbe = () => ({ code: "${code}" });\n`)),
    ).toBeNull();
    // Deleted (only a different declaration remains): refused.
    expect(siteProblem(code, site, file(raiser("validateOther", code)))).toMatch(/no top-level/);
    // Still there, but raising another code: refused.
    expect(siteProblem(code, site, file(raiser("validateProbe", "loom.other")))).toMatch(
      /does not raise/,
    );
    // The file is gone: refused.
    expect(
      siteProblem(code, site, () => {
        throw new Error("ENOENT");
      }),
    ).toMatch(/does not exist/);
  });

  // --- ownership (slice 3) -------------------------------------------------
  // A gap with no owner is work nobody has agreed to do — the state 53 of the
  // original 69 were in, and the reason the list could not be sprint-planned.

  it("gives every gap an owning mission", () => {
    const unowned = openGaps()
      .filter((e) => !e.mission)
      .map((e) => e.code);
    expect(
      unowned,
      "Gap(s) with no `mission`. Every gap is a commitment under the no-permanent-skips " +
        "policy — assign it to a GitHub issue (`#NNNN`), filing one if none fits.",
    ).toEqual([]);
  });

  it("cites every owner as a GitHub issue or PR ref", () => {
    // Work state lives on GitHub, so the only well-formed owner is `#NNNN`;
    // anything else is a typo or a pointer into a plan that no longer exists.
    const owners = [
      ...new Set(UNSUPPORTED_REGISTER.flatMap((e) => (e.mission ? [e.mission] : []))),
    ];
    expect(owners.length, "no row cites an owner; the check stopped reaching them").toBeGreaterThan(
      10,
    );
    const malformed = owners.filter((m) => !/^#\d+$/.test(m));
    expect(malformed, "Register `mission` must be an issue/PR ref `#NNNN`.").toEqual([]);
  });

  it("cites only owners that are still open (test/_helpers/live-fences.ts)", () => {
    // A row whose owning issue closed is owned by nobody: the issue was closed
    // without draining it, or the gap moved to another issue the row does not
    // name.  Offline: the register of open owners is committed; its nightly
    // leg checks that register against GitHub.
    const stale = UNSUPPORTED_REGISTER.flatMap((e) =>
      e.mission && fenceProblem(e.mission) ? [`${e.code}: ${fenceProblem(e.mission)}`] : [],
    );
    expect(stale).toEqual([]);
  });
});
