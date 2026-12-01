## Delta list: `docs/target-language.md` against the rulings log (rows to 701) and the plan in #6842

This is input for a docs PR, written after the owner has corrected the principles (#6855). It does not edit the document. Each row number refers to the ledger on #6853, which links every row to its source comment. Baseline: `docs/target-language.md` on `main` at `313962c1`, 441 lines.

**Scope and method.** I checked every in-force or narrowed row from 493 to 701 against the text. I also checked rows 440–492, because the document was written at row 492 and some of them are missing. Below row 440 I checked only the rows that a later row replaced or narrowed; the earlier rows were not re-read exhaustively.

For each section:
- **(A)** in-force rows the text does not reflect;
- **(B)** statements a later row replaced or withdrew;
- **(C)** markings that #6842 changes.

### Throughout

- **(C)** The "When" vocabulary (`today` / `today, changing` / `coming` / `not planned`) has no way to say "ruled for the language, rendered on node only, frozen elsewhere". Under #6842 (rows 621, 639), every `coming` item is rendered on node first. Frozen targets refuse it honestly. Either add a column or note for this, or state once at the top that `coming` means "language plus node rendering".
- **(C)** `version 1` is the full language surface with its validators, generated documentation of the generated system, and skeletons (rows 631, 633, 650, 652, 653, 635: built-ins as aggregates are in v1). Until then, breaking changes owe nothing (row 630). The intro could say that this page *is* the `version 1` surface.

### 1. System shape

**(B) Replaced**
- L33, "Publishable: value objects, enums, records, events". **Row 509** replaces this (with 187, 188): `published` covers **events only**. Value objects, enums and records stay usable by other contexts with no word: "No new surface, no 'internal type' error."
- L34, `Context.Name`: "A foreign declaration is written qualified outside its context". **Row 610** narrows this: it applies inside contexts only, and a bare name stays legal at system level (tenancy `of X`, ui types, migration steps, `covers`/`entitles`, timers).
- L37, deployable. **Row 640** removes `directoryLayout:` on all five backends. If the clause is listed elsewhere, drop it. **Row 628**: a deployable mounts an api's routes only if it `serves:` that api; serving an api whose context it does not host is an error.
- L41, generated layout. **Row 622** (replaces 618): a target gets the context-first layout when it is unfrozen; Bun is born in it. **Row 526** adds one census rule: `domain` imports nothing from db/http/handlers. **Row 519**: generated code imports only what the model names, plus the read port. **Row 535**: migration history per context, in the context's own schema, plus one platform chain per deployable for shared runtime tables. This refines "One migration chain per context".
- L43, "Every target is a full target; none is dropped or tiered". **Rows 621, 639** contradict it. The ledger lists it as a conflict with row 29, which no row withdraws. #6842 freezes everything except node + React/shadcn.

**(A) Not reflected**
- **Row 672**: one context hosted by two deployables on different storages is an error (`loom.datasource-context-split`).
- **Row 532**: a front door may sit over apps on different backends; the gateway owns the session. Already in L39, so no change needed.

**(C) Marking**
- L43 targets paragraph: rewrite for the freeze. Node (Hono) + React with the `shadcn` pack are the reference pair. Bun + React/shadcn follows as a separate mission (rows 621, 629). Every other target is frozen, experimental, and listed with known leaks (row 625). It comes back through the conformance gate.

### 2. Domain model

**(A) Not reflected**
- **Rows 566, 578, 591**: optimistic concurrency is opt-in with `with optimisticallyConcurrent`, written in source on every row-stored aggregate (the window-1 sweep and the `ddd new` templates write it). There is no rule requiring it. The capabilities table (L83) lacks the capability; add it.
- **Rows 570, 571, 575**: a save-time `precondition onUpdate|onDelete … else <Error>`:
  - on a `persistedAs: eventLog` aggregate it is a language error;
  - its 409 name is `ConcurrencyConflict` (no `StaleWrite`);
  - `else` may name only a field-less error.
- **Row 569**: `stamp onUpdate` fires on update only; a stamp meant for insert too names both events.
- **Row 604**: names that `shareable` generates are always prefixed with the host (`DocGranteeIsMe`). **Row 603**: `ShareGranteeKind` is an ambient stdlib built-in. L85 should say both.
- **Rows 674–677, 696** (Money, L103):
  - no built-in non-negative rule; a model writes `invariant total.amount >= 0`;
  - `Currency` is a reserved built-in enum of ISO 4217 codes, and an author's own `enum Currency` is an error;
  - no string coercion (`currency: USD`, not `"USD"`; the wire still carries the string);
  - stored as an ordinary enum (`TEXT` + `CHECK`);
  - half-even rounding on all five backends.
- **Rows 568, 671, 675** (L109, built-in names):
  - one reserved-names list refuses any authored declaration with a listed name;
  - built-in aggregate names (`DeadLetter`, …) join it "Reserved everywhere", with the repository name `DeadLetters` too (comment 7323834868);
  - `Currency` is added.
- **Row 477**: `Done` / `Rejected` / `Exhausted` are **not** reserved; they are contextual arm names only. L109 does not list them; keep it that way.
- **Rows 577, 635, 669, 700, 701**: built-ins as aggregates (#6654–#6660; in v1 per row 635) are a new construct family with no row in the document:
  - ambient and opaque, not unfoldable, documented in the stdlib reference (669);
  - their operations are gated by `policy { write X requires … }` (700);
  - covered by default-deny like any aggregate (701).

  Suggest a row under Declarations or Types: "Built-in aggregates (`DeadLetter`, …) | ambient, opaque, gated like any aggregate | coming".
- **Row 673**: the repository verb `Orders.events(id)` is allowed beside `history` as a stdlib verb (section 6 is fine too).

**(B) Replaced**
- L74: `token` "round-trips as an optimistic-concurrency value". This stays true. But rows 566/578 make the opt-in capability the way optimistic concurrency is declared. Check that the two descriptions agree (#6704).

### 3. Commands, queries, routes and the wire

**(B) Replaced**
- L131, "zero or two handlers is refused". **Row 555**: two handlers are always an error; **none is allowed** (a record may be a pure contract). Sending a record with no handler stays an error.
- L136, permission queries. **Row 497**: the scaffolded `can<Op><Agg>` handler returns a declared record (`response CanResult { allowed: bool }`). **Rows 541, 542**: `can o.op()` may omit arguments no gate reads. An operation whose gate reads a parameter gets no scaffolded query; the server decides on submit.
- L143, "OpenAPI document, `contracts/wire-spec.json`, `ddd diff`". **Rows 616, 617, 586** replace this:
  - the compiler renders the reference OpenAPI document from the plan facts;
  - `wire-spec.json` is retired;
  - `ddd diff` and the parity gate read the OpenAPI document, and removing an operation is breaking;
  - backends keep serving their own document, compared against the reference.

  **Row 602**: the tag is the `api` block; status codes are derived from the handler and its gates. **Rows 661, 663, 667**: per-operation rules are carried in the `x-rules` extension. **Row 664**: `x-org-context` is declared only where the model reads `organizationContext`.

**(A) Not reflected**
- **Row 615**: a result of type `X id` is always serialised as `{"id": …}`. The status is 200 unless the api block says `httpStatus <Command> -> 201`, which `scaffoldApi` writes for creates. This parses today (see `test/fixtures/corpus/create-handler-answers-created.ddd`). L36 says an api is "exactly its route lines": add `httpStatus` lines.
- **Rows 478, 485, 486** (missing although ruled before row 492): `fail <Error>` replaces `return <Error>` everywhere. It may sit inside a match arm and may re-raise a bound error value (`fail v`); `return` is success only. L138's failure model and L102 should say so. **Row 487**: a value-or-error result must be matched.
- **Row 600**: a parameterless operation accepts a bodyless request.
- **Row 601**: a hand-written record whose name the scaffold would generate is an error naming both.
- **Row 697**: the same `Idempotency-Key` with a different body answers 422 (a stored body hash). **Row 670**: a durable start retried with the same key returns the run already started; a different caller presenting that key gets 403.
- **Row 583**: a `paged` query is never a bus entry; `send` of a paged query is an error.
- **Rows 580, 687, 692, 694, 470** (infrastructure routes):
  - `/metrics`, `/info` and `/openapi.json` are gated by the scrape token;
  - `/info` reports the model hash and toolchain version;
  - `/health` and `/ready` stay anonymous through a declared infrastructure role.
- **Row 590**: a failure inside a named `step` adds `"step": "<name>"` to the problem+json; a lone `send` adds nothing.

### 4. Workflows

**(A) Not reflected**
- **Row 557**: a lone `send` outside a `step` needs no `undo`/`final`; it commits on its own and is never undone. L187 talks only about steps; add the lone-send rule. **Row 479**: `undo`/`final` attach only to a named `step` (no short form on a send).
- **Row 558**: under `transactional(<level>)` every transaction the workflow opens (handlers, reactions) runs at the declared level.
- **Row 560**: step names are unique within a workflow. **Row 559**: the workflow's own state write counts as able to fail, so the last step of a stateful workflow carries `undo` or `final`.
- **Rows 665, 666, 668** (durable runs):
  - a step under `if` or in a loop records its path, and resume jumps there;
  - a stateless durable workflow's start answers 202 with a `Location` naming the run, and `W.instance(id)` reads it;
  - a change between steps of a durable workflow is an error.
- **Row 495**: a repeated start event for an existing instance is skipped and logged; "start or continue" is written as an `on` beside the `create`.
- **Row 454**: `let w = send StartX {…}` binds `<Workflow> id` when `create` returns nothing. Present in L185; no change.
- **Row 574**: a payload-typed `create` parameter in a scaffolded `WorkflowForm` is a nested field group (section 9 also fits).

**(C) Marking**
- **Rows 623, 634, 651**: durable compensation, the eventing core, the identity runtime and the ports/idempotency runtime run on node **before** `version 1`. The section's `coming` rows are rendered on node first; other targets are frozen.

### 5. Events, channels and time

**(B) Replaced**
- L208 `deadLetters requires Ops.ManageDeadLetters` and L221 "Dead-letter routes … gated by a model permission; none generated without the clause". **Row 577** replaces row 464: dead letters are a **built-in aggregate** read through ordinary queries and pages, gated by ordinary `policy`, with `retry()` and `discard()`. There is no deployable clause. **Row 700**: `retry()`/`discard()` are gated by `policy { write DeadLetter requires … }`. **Row 669**: they are opaque and not unfoldable.
- L225 `timerSource` / `cron:`. **Row 659**: `in:` and `overlap:` **stop parsing** (today they parse and are refused with `loom.reserved-not-emitted`). Shipped models are rewritten.

**(A) Not reflected**
- **Rows 595–598, 593** (cross-tenant events, L223):
  - tenants exchange events only between share-related tenants;
  - a forwarder workflow raises an ordinary event with the target in its payload, and the channel declares `key: target` and `tenant: target`;
  - the channel's `tenant: f` decides the event's tenant on every path, in-process included;
  - the raise refuses a target without a live share;
  - every `on` handler of such an event must carry `requires`, which is checked in the receiving tenant on each delivery; a refusal is dropped with a log line and a metric, not dead-lettered;
  - only the sending org crosses, into the delivery row and audit, invisible to handler code;
  - no new syntax; **row 592 is withdrawn** (no authored sender rule).
- **Row 655**: existing `_outbox` tables move to the delivery shape by adding nullable or defaulted columns. **Row 656**: `_inbox` stays a separate table. L218 is consistent.
- **Rows 531, 536, 540** (listener start position): a newly deployed broker listener starts at the earliest retained event, and duplicates are dropped by the inbox. A listener added inside a deployable has no in-process backlog. **Row 527**: own events are delivered locally at commit, not through the broker.
- **Row 585**: whether read-path events share the delivery table is not ruled; it is decided with the read-hook design.
- **Row 442**: no ui may listen to a `crossTenant` event. Already in L222.

### 6. Reads

**(B) Replaced**
- L258, "A projection that joins another context's aggregate | Refused: `loom.projection-foreign-source`". **Rows 501–505, 511, 517, 613** replace this for contexts of the **same subdomain**:
  - a sibling's projection may join another context's aggregate in SQL when both are declared on one database;
  - with two storages it becomes two queries and a merge through a generated read port (503, 515);
  - every field is readable, with the producer's masks, row rules and tenant scope applied inside the join (517);
  - no `readers:` opt-out (613);
  - no database view (511);
  - other subdomains never join; across deployables, use the API path (504, 505);
  - a caller without the producer's read permission gets the rows with the joined fields empty (512).

  L259 "not designed yet" is now largely designed by these rows. The ledger flags rows 203, 207, 218 as narrowed by 504 (digest), and row 498 records that the owner's recollection differed. Show the owner the new text.
- L260, "an unchecked foreign id: no foreign key, no existence check". **Rows 518, 611** replace this: an id into another context is **checked wherever reachable**. In one deployable the save runs the producer's ordinary by-id read as the caller (gate, row rules, tenant floor); a row the caller could not read is refused like a missing id. A strict model refuses the rest.

**(A) Not reflected**
- **Row 693**: a masked field used in `where`/`order by` reads as NULL for a caller the mask hides it from ("The mask applies at the source"). **Row 474**: one shared fact decides where masks apply on every read path, projections included.
- **Row 475**: pages read projections only through an API operation and a `use` handle.
- **Row 673**: `Orders.events(id)` is a stdlib repository verb beside `history`.

### 7. Concurrency, transactions and idempotency

**(B) Replaced**
- L268, "Row version on every aggregate | A write checks the version it read … | today". **Row 566**: there is **no** requirement. Optimistic concurrency is opt-in through `with optimisticallyConcurrent` (578, 591), and an aggregate without it is last-write-wins with no diagnostic. L264's intro ("Writers are separated by row versions and nothing else") also needs rewording. **Row 662**: the conformance gate binds `If-Match`/`ETag` only for aggregates that carry the capability.

**(A) Not reflected**
- **Rows 570, 571, 575**: save-time preconditions and `ConcurrencyConflict` (see section 2).
- **Row 697**: key reused with a different body → 422 (see section 3).

### 8. Authorization, identity and tenancy

**(B) Replaced**
- L318, "A bare `allow … where` is refused: the level is always named". **Rows 698, 699** (which rework 642): a bare `allow [write] on X as x where exists S as s where …` is legal when the compiler **proves from the rule itself** that `s` is a share record:
  - it belongs to the shared row's own org (`s.tenantId == x.tenantId`);
  - it is addressed to the caller;
  - it is writable only by its own org.

  There is no marker; anything else is an error. When a rule grants write through a share record, that record's `create` must carry a `requires` proving the creator may write the shared row. The example in `test/fixtures/corpus/policy-row-rules.ddd` parses today.
- L323, `enforcement: denyByDefault | opt`. **Row 701**: default-deny covers built-in aggregates like any aggregate, with no special rule. **Row 700**: the new `policy { write X requires … }` rule form, beside `read … requires`, for every aggregate.

**(A) Not reflected**
- **Row 643**: a caller matching no level `when` reads nothing (with 397).
- **Rows 522, 534, 539**: a plain row rule only narrows inside the tenant. A share always shows the row even to an `own`-limited role; a write share allows the edit; deny still wins.
- **Rows 579, 686**: a model using `sensitive(…)` declares `sensitivity { pii, phi }` in the **subdomain**, merged across files like `permissions`; an uncatalogued tag is an error.
- **Row 556** (first of the two rows numbered 556): generated machinery never copies tagged values into logs, audit or traces. The exception: a field `encrypted by <subject>` (or inside a `shreddable` aggregate) may be copied as ciphertext.
- **Row 523, narrowed by 597**: every copy of the caller carries the fixed list `{id, role, permissions, homeOrg, operatingOrg, isSystem, causedBy}`. For cross-tenant deliveries, only "system + sending org".
- **Rows 678–681** (Identity, L332–333):
  - after a switch the registry's `crossTenant` rule admitted, the caller acts under their token role;
  - membership `name`/`email` are `internal`, never on the wire, and resolved at read time for callers allowed to see them;
  - the registry `create` must write the founder's membership (error otherwise);
  - `OrgSwitch {}` lists memberships plus orgs a rule admits.
- **Row 660**: the conformance gate presents callers through a mock OIDC issuer only; there is no bypass header (relevant to `x-dev-claims` wherever the document mentions the dev login; section 12 also fits).

### 9. UI language

**(B) Replaced**
- L377, "A default the server fills … is not pre-filled: the field shows 'set when saved'". **Rows 533, 537, 538** reverse row 391: server-filled defaults are **pre-filled and editable**. `now()` is computed in the browser and `currentUser.x` comes from the session. An unchanged pre-filled value is sent and stored as shown.
- L375, `frame: Frame { banner, nav, footer, … }`:
  - **Row 689** drops the `error:` region; the crash panel is always the generated one (489: generated, uniform on all targets, wraps the page);
  - **Row 688** replaces row 550's `Session.signOut`: sign-out is the author's own action calling the view effect `signOut()` (like `navigate()`/`toast()`, legal only in an action body), and the scaffold writes it into the frame as visible source;
  - **Row 695**: `Nav` takes no `collapse:` argument.
- L375, typed page references `Area.Page(args)`:
  - **Row 684**: a top-level page is written bare (`Board()`);
  - **Row 685**: in-page anchors (`#…`) and absolute URLs stay strings, and an internal-looking path string is an error;
  - **Row 691**: a page with route placeholders **declares its parameters** (`page Detail(id: Customer id) { route: "/customers/:id" … }`), and links are checked against them;
  - **Row 690**: a component receives a link as a slot, with no `page` parameter type.
- L369, design packs. **Row 657**: `design:` is **required** with no default; shipped models are rewritten to name the pack they use.

**(A) Not reflected**
- **Row 548**: the new `Dropdown` primitive. **Row 581**: `Dropdown`'s `empty:` is allowed only with a single `For` child.
- **Row 546**: `frame: extern from "…"`.
- **Row 547**: local state in a frame region is an error (`loom.frame-local-state`).
- **Row 564**: `layout:` under a ui with `frame:` is an error.
- **Row 563**: frames stay mounted on every target.
- **Row 549**: a page nothing links to builds with a **warning** and no mark (reverses 543).
- **Row 490**: sign-in stays outside the frame.
- **Row 576**: a refused delete or action shows a toast with the server's message.
- **Rows 493, 494, 500**: a client-side table search covers every field, with no override. On a server-paged table it stays refused (`loom.table-filter-server-paged`); a declared query with a text parameter is the pattern.
- **Row 476**: "Could not reach the server. Try again." chrome key.
- **Row 521**: a `theme {}` token a pack cannot honour is an error.

**(C) Marking**
- L350 "seven targets" and L376 "New primitives land on React first; every other target refuses with a dated diagnostic". Under the freeze, React with `shadcn` is the only rendered frontend; the other six are frozen and refuse (rows 621, 639). The rest of #6397–#6407 is parked for them.

### 10. Integration: hand-written code, ports, resources

**(B) Replaced**
- L383, "Today's `extern` works with older spellings"; L392, L402. **Row 658** replaces row 644: `extern` sits **after the whole signature**, right before the body or `from`. Examples: `commandHandler PlaceOrder(customerId: string): Order id extern { requires … }`; `operation ship() extern { … }`; `function fmt(x: int): string extern from "./fmt"`. The prefix and before-return-type forms stop parsing, with no transition. L392's example already matches; L371's `component X(…) extern` should be checked against the same placement.
- L406, inbound webhooks. **Row 645** refines this: the hand-written handler (`commandHandler OnStripe(cmd: StripeEvent) extern`) verifies the signature and emits one `crossTenant` event (`ctx.emit` is the only thing it may do); a Loom `on(e…)` reaction does the tenant work. Check that L406's "looks the tenant up … writes inside `as tenant o`" path (row 460) and the extern-verifies path (row 645) are described as one design, not two.

**(A) Not reflected**
- **Row 654**: corpus fixtures may ship a hand-written node implementation file only if it adds nothing the compiler generates.
- **Rows 449–452**: resource call semantics (JSON both ways, empty env means unset, base path appended, absent only on not-found and 502 otherwise). L405 says only "today".
- **Row 525**: a user's added packages go in the real manifest plus native sidecars, with a scaffold-once `renovate.json`.

### 11. Evolution: schema, contracts, compatibility

**(A) Not reflected**
- **Row 535**: migration history per context (see section 1). **Row 588**: moving a context to another database makes `migrate add` stop and name the move; the author records it with an explicit flag ("moved" entry). There is no generated data copy.
- **Row 616**: `ddd diff` reads the compiler's OpenAPI document, and removing an operation is breaking (L422 "today, changing").
- **Rows 630, 631**: until `version 1` no compatibility is owed (no production use, no hand-written code outside the repo). `version 1` is the stable language surface, after which a breaking change needs a version bump (#6235, #6454).

### 12. Testing, tooling and artifacts

**(A) Not reflected**
- **Rows 646–649**: requirements and test cases may point at every named node except masks, gates and row rules. A requirement body takes `rationale`, `tags`, `owner`, `description`, `source`. `solution … entitles` stays, with gaps per requirement. There is no `scenario`/`holds:` construct; a `verifies` test with no `expect` is an error and its stub is scaffolded. `Quality` and `Constraint` are requirement type values.
- **Rows 650, 652, 653**: at `version 1` the compiler generates the documentation **of the generated system**: the set it emits today (traceability, workflow Mermaid diagrams, …), kept complete.
- **Rows 626, 627, 660–664, 667** (Surface/conformance, no row in the document):
  - skeleton forms A (contract + briefs + tests + harness) and C (node, bodies as `extern` stubs);
  - the conformance gate runs its own mock OIDC issuer;
  - the contract carries the model's rules in `x-rules`;
  - concurrency and merge-patch semantics are binding on a foreign backend.
- **Row 470**: `/metrics` needs a scrape token (observability row, L440).

**(C) Marking**
- L441, runtime image "Node backends only": consistent with the freeze. **Row 624**: Bun uses raw `Bun.sql` over a shared `_sql/` core, after the node ship (row 629).

---

### Where the principles should go

**Recommendation: the opening section of `docs/target-language.md`, as short present-tense rules with no row numbers. The cited version stays on #6855 and #6853.**

Why:
- **One page to read.** The area specs are going into this document, and the principles are what decide between its "When" markings (e.g. why `published` covers events only, why a share needs no marker, why `in:` is removed rather than built). Sessions that read one page get both.
- **The document rules (CLAUDE.md) forbid row and issue references in reference docs.** A separate doc would either break that rule or repeat the rule text without its evidence. Keeping the citations on the issue and the plain rules in the document follows the existing split: decisions on GitHub, current rules in docs.
- **Size.** The principles are about a page. As an opening section they stay short enough not to bury the tables.

The tensions and open questions on #6855 should **not** move into the document. They are open decisions, and open decisions live on GitHub.

---
_Generated by [Claude Code](https://claude.ai/code)_
