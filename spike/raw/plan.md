# The merged plan (plan of record + build plan), one document — APPROVED after fixes (row 414)

## OPEN WITH THE OWNER (2026-11-30; rows to 598)
1. Read-hook member name and I19 (#6650; the owner's design in progress) — with it, whether read events share the one delivery table (#6651, row 585).
Ruled 2026-11-30 (rows 557–598): workflow Q1–Q4 (557–560); scaffold naming kept (561); language slot starts with #6531 (562) as a reserved-names list, `Money` joins at #4135 (568); frames stay mounted on Flutter/LiveView (563); `layout:` under a `frame:` ui is an error (564); #6704 = step 0b (565), no safety rule (566), `stamp onUpdate` update-only (569), eventLog refused (570), `ConcurrencyConflict` only (571), `else` names a field-less error (575); auto-paging diagnostic only in window 1 (567); #6284 stays in #6375 (572); wave-2 plan-only parts run now (573); #6676 nested field group (574); #6539 toast (576); dead letters = built-in aggregate with `retry()`/`discard()`, replaces 464 (577); `with optimisticallyConcurrent` written in source only (578); sensitivity catalogue required, wave 2 (579); `/info` gated (580); `Dropdown` `empty:` rule kept (581); #6696 after the language settles (582); no paged sends (583); `shareable` slices of #6000/#5903 before window 1 (584); #6683 in wave 2 before window 1 (586); context move across databases = `migrate add` refuses, explicit flag (588); CI legs unchanged (589); failed step adds a `step` member, steps only (590); the window-1 sweep writes `with optimisticallyConcurrent` per aggregate (591, refines 578); standing rule: no new language surface where an existing construct, an error or a macro does the job (594; row 587 withdrawn — a context-level capability reaching an unsupported shape is an error); cross-tenant events: the 11 Nov #5240 design stands, completed with no new syntax (595–598: channel `tenant: f` decides the event's tenant on every path; raise-time live-share check; `requires` required on `on` handlers of such events; only the sending org crosses, invisible to handler code; row 592 withdrawn, row 523 narrowed).
Ruled since the pause: #6220–#6222 → wave 3 (552); row 410 lifted, #6360 starts now (553); wave 2 starts for frontend pieces only (554); #6591 two handlers an error, none allowed (555).

## WORK PACKETS (2026-11-29; owner rule: small sessions, an Opus sub-coordinator reviewing and Sonnet subagents doing; full packet texts were sent to the coordinator)
- **Authorization facts (row 553):** A1 #6360 plan (`src/ir/plan/row-scope.ts`: `{base, floor, reachArms, shares, crossTenantRules, deny}` per access, `authzTruth`, `systemAdmits`; Opus alone) → A2–A6 one backend each, in parallel (node, .NET, Java after SYMBOL #6440, Python, Elixir; Sonnet). Wave 2, after `send`/`step` (554): A7 #6372 (grammar slot), A8 #6373, A9 #6374, A10 #6375, A11 #6568 (as four packets), A12 #6371.
- **Wave-2 frontend (row 554):** B1 #6401 landmark harness (today) · B2 `Dropdown` core + four web targets (today) · B3 `Dropdown` on Feliz / Flutter / HEEx · B4 #6404 packs + #3472 · B5 `Frame` / `Subframe` / `Nav*` primitives · B6 `loom.frame-local-state` + `loom.page-unlinked` (warning) · B7 `Session.signOut` + scaffold-written brand / sign-out · B8 `frame:` grammar (slot, after #6642) · B9 typed page refs (check the parse first) · B10 frame renderers on Feliz / Flutter / HEEx. Primitives are `BuilderCall` names — no grammar slot for B2–B7.

## UNRULED WATCH ITEMS (not owner questions yet; raise before the named packet)
- B1: the Flutter accessibility-tree runtime cost (354) is unmeasured; B1 measures it.

## STATE (2026-11-29; at the pause 2026-11-23, then)
- **2026-11-30:** #6360 row-scope fact is the single source on five backends (#6678, #6697, #6699–#6702, #6706–#6711; `authzTruth`/`systemAdmits` wiring + P-2 behaviour legs remain). `send`/`step` grammar merged (#6642); #6231 unblocked by rows 557–560. Hand-written wrapper #6364: node #6712, python #6713 merged; .NET/Java/Elixir in progress. Scaffold record shape merged (#6614, #6691); two-handlers refusal merged (#6714, row 555); paged record binding #6715 armed. Frontend: parity gate #6688, `Dropdown` plan #6677 + React packs #6693 merged; forms fixes #6641, #6645, #6671 merged; #3334 parked with WIP branches.
- **Merged:** the command bus on five backends (#6224); dispatch (#6438); `can` slices 1–2 (#6583, #6584); gateway apps list (#6470); FORMS' first assignment (#6397, #6405, #6308, #6309, #6208 pre-fill, #6462); EXPR lane complete (#6443, #6465, #6460, #6572, #6576); SYMBOL partly (#6567 reserved table, #6582 Java census, #6587 Decimal).
- **Wave 1:** frontend list EXHAUSTED; the forms lane drains structural frontend point fixes (#4103, #3334, #4637, #5952, #3506, #6339, #6260, #6140, #6106, #3489, #3472). Workflow lane STARTED (lead session): #6225 plan as #6600; #6223 grammar PR arming (no unruled refusal); bus tail #6435 (value-or-error: node merged, python/java/elixir queued; extern → #6364; paged = owner question).
- **Merged after the pause:** everything queued at the pause (#6600, #6602, bus value-or-error on all backends, gateway slices, six forms fixes, #6612). Armed: #6642 (#6223 `send`/`step`), #6643 (#6364 d1). Re-running: #6614 (#6590 slice 1). Filed: #6644 (paged handler with a record emits a broken route).
- **LANG audit of #6227:** not complete → #6590 (scaffold record shape; held), #6591 (handler count; owner question), #6592 (`RouteIR.sends`; PR #6602 armed), #6347.
- **Filed today:** cross-context reads #6550–#6554 (under #4051; design #5249 comment 7087143731); Authorization 8 / mask points #6568 (under #6283); node migration silent skip #6555; python "Alembic" comments #6564; elixir `Dispatch` clash #6569; python image build resolves deps at build time #6578; `prequeue --quick` misses the reserved-type-names census #6585.

Row 408: paperwork only, no reordering. This merges the plan of record (#5438 comment 6894632554 and its later rows) with the approved build plan (#5438 comment 7076275653; rows 385–386). Every leftover item of the old plan is either placed in a wave or parked with its reason. Where a placement is a real choice it is listed as a **question for the owner** (Q1…), and nothing is decided here.

How to read it:
- **Issue numbers** are references.
- **Lane types:** L = the language slot (one grammar change at a time); W = a wide lane (all backends; a plan-only PR, then one backend per PR; one wide lane at a time, row 36); N = a narrow lane; F = a frontends lane.
- **Done** means every promise the wave touches reads PROVED on every backend its fixtures declare (rows 304, 324, 336). Merged alone is not done.
- **Estimates are GUESS** and are not part of the approval (row 385).
- **Status (2026-11-23, saved at the usage pause; rows to 551):** see OPEN WITH THE OWNER and STATE AT THE PAUSE above. Earlier status (2026-11-22): approved after fixes (row 414), effective once the coordinator verifies them. Section C and section D are NOT decided by the approval (Q1–Q13 ruled by rows 418–429, 447). All pass-2 blockers are ruled (rows 396–407). Wave 1 is released (row 409). Waves are released one at a time, and the owner re-confirms at each boundary.

## The mission (the owner's words)
> "do big changes in architecture / core that will make the design better and will fix a lot of issues downstream later as they won't be able to appear.. or simply will be easier to track and fix."

What each wave makes **impossible** (a plan fact + census, a refusal, or a promise gate a new case cannot bypass) or **easier to trace**:

| Wave | Bug classes it closes |
|---|---|
| 0 | **Impossible:** a model name clashing with generated code (one reserved table, row 341); a handler/route signature drifting from its record (`handlerFor`, #6227); the tool's name leaking into output (census, #5942). **Easier:** dispatch differences per backend (one generated dispatch function per record). |
| 1 | **Impossible:** partial commits and save-order bugs in workflows (`workflowWritePoint` / `workflowSteps` / `sendDelivery` + census — the #5603, parent-first and loop-save class); an absent claim or a negated gate admitting a caller (`authzTruth` + `systemAdmits` — the #6257 class); an entry point mounted without being listed and probed (`entrySurface` census); hand-written code running outside the unit of work or tenant scope (`hatchContract`); per-target form coercion (one parse rule, `form-spec` — the #6293 class). |
| 2 | **Impossible:** a tenant leak on any route kind merging unseen (`rowScope` per entry + the promise probes with planted leaks — the #6284 / #6280 / #6306 class); an event carrying the wrong tenant (`eventTenant`, the #6343 / #6331 class); hidden cross-context reads and dependencies (`published`, qualified names, `contextSurface` / `contextReads`, the projection refusal); a split deployable creating another context's tables (per-context migration chains). **Easier:** every remaining divergence, because P-10 judges every backend against the plan. |
| 3 | **Impossible:** two spellings of one thing (the old forms stop parsing); an endpoint no API declares (mounting switches to `entrySurface`). |
| 4 | **Impossible:** cross-context imports in generated code (import census by context); untyped outside calls from handlers (ports). **Easier:** double effects (`effectKey` on routes). |
| 5 | **Impossible:** per-backend delivery divergences — lost folds, before-commit notices, unlocked relay picks, sibling handlers killing each other (`deliveryRows` / `listenerDelivery` / `listenerOrderKey` + census; the #5094 / #5322 class held by row 198). |
| 6 | **Impossible:** work answered as success and silently dropped (runs + `failureClass` / `stepOutcome` + P-7 — the #5400 class); double effects on retry (`effectKey` on runs). |

Wave 1 also gains the structural expression/IR lane (#6350, #6355–#6357; row 429). It makes operator-grouping loss and `??` double evaluation **impossible**, because both are decided once in `_expr/target.ts`.

**Point fixes inside the waves** (not structural; listed so you can see them):
- #6361 absent string claims on .NET/Java (wave 1);
- the #6308 / #6309 styling defects inside #6405 (wave 1);
- #6241, the Java projection join loading a whole table (wave 2 with #6375, row 428);
- #6253 projection join on a local projection (a gap, wave 2);
- #6294 part lines (re-scope first);
- #6369 sidecars and #6365 eject (tooling, wave 2);
- #6404 design packs (a feature, wave 2);
- #5966 `cron:` semantics (wave 5).

Companions:
- pass 2 (the clash check): #5438 comment 7078389872;
- issues filed: #5438 comment 7077254846;
- "Rulings as they stand": #5438 comment 7078917824.
- the open-issue sweep (all 1,194 open issues, one disposition each): #5438 comment 7079053090.

## Wave 0 — in flight (given)
| Lane | Issues | Type |
|---|---|---|
| Command records, `send` routes, dispatch functions; the webhook binding block in the route grammar (row 352) | #6227 | L |
| Docs and decision records for records-as-requests and `send` routes (follows the #6227 row) | #6229 | N |
| The HEEx / walker emitters onto the symbol plan (follows the symbol-plan row) | #5292 | W |
| Command dispatcher step 2: generated handlers in each backend's idiom (row 309); in flight as PRs #6445, #6451, #6458, #6461, #6463 (the WF lane, reporting to the coordinator). On .NET the bus sends the existing `<Handler>Command` Mediator request rather than a type named after the record (allowed by row 309) | **DONE 2026-11-23 (five backends).**  #6224 | W |
| Workflow plan + shared binding fact | #4856, #5743 | W |
| Symbol plan, remaining slices; the reserved-name table (rows 341, 412: Java stops wildcard imports first; 413: `aggregate User` stays legal, Node emitter fixed) | **Partly done: reserved table #6567, Java census #6582, Decimal #6587 merged.**  #5290, #5291 | W |
| Java: single-name imports (#6432, row 412 step 1) → qualify platform names a unit's type takes (#6441, step 2) → domain-type names spelled bare outside the project-reference finalizer, census to zero (#6440, ~1,670 sites). Caveat: until #6440 lands, the reserved-name table's "Java 0" rests on the tested shapes only | #6432 → #6441 → #6440 | W |
| No tool name in generated output | #5942 | W |
| Gateway (the apps list #6402 is held in the wave-1 gateway row); the gateway's own `/_gateway/health` and `/_gateway/apps` as infrastructure entries on `entrySurface` (#6437, reads the entry-surface plan: #6359, PR #6433) | #6136, #6437 | N |
| Ruled stdlib additions (rows 169–178, 306–308) | #6006, #6007, #6010 (#6008 closed: done) | L |
| Review-sweep remainder | #5864 | N |

## Wave 1 — workflows on the dispatcher (RELEASED, row 409)
The fresh coordinator starts the lanes after you approve this document and the digest. The wide workflow lane also waits for #6227's `id`-field work and #6224 to merge. Row 410: the authorization lane may start once the workflow lane's plan-only PRs are in; the coordinator sequences their handler-emitter PRs. Otherwise one wide lane at a time.

| Order | Issues | Type | Contests |
|---|---|---|---|
| 1 | **STARTED** (lead session; #6225 plan as #6600; #6223 grammar PR arming; bus tail #6435 in the queue — extern → #6364, paged = owner question). #6220–#6222 → WAVE 3 after window 1 (row 552). `send`/`step` plan + grammar (#6223) → its backends half (#6231, named in #6223's body as step 2 of 2) → unit of work (#6220 plan, #6221 four backends, #6222 Elixir) → isolation (#6225) → effect hint and 409/503 (#6226) → `create`'s in-request undo (#6362) | W | `src/ir/plan/workflow-*`, the workflow emitters on all five backends, `ddd.langium` (`send`/`step`/`undo`/`final`/`isolation`) |
| 2 (STARTS NOW, row 553; 410's stagger lifted) | Authorization piece 1: `rowScope` + `authzTruth` + `systemAdmits` (#6360) | W | `src/ir/plan/gate-ladder.ts` and the new `rowScope`, each backend's repository/filter emitter (tenant floor, row rules) |
| 3 | Hand-written wrapper (#6364); after lane 1's handler-emitter PRs | W | each backend's handler/dispatcher emitter (shared with #6224 and lane 1), `extern` lowering |
| ∥ | Entry-surface plan (#6359) — DONE (PR #6433 merged) | N | `src/ir/plan/` (new), route-mounting readers (read-only census) |
| ∥ | Absent required string claims (#6361) — DONE (PR #6436 merged; #6321 closed with it) | N per backend | each backend's auth/claims middleware |
| ∥ | **DONE (#6443, #6465, #6460, #6572, #6576).**  Structural expression/IR fixes, starting with #6350 (PR #6443 MERGED, absorbing #6351/#6352), then #6355, #6356, #6357 (row 429), then list `==` element by element (row 456, after #6356) and value-object `==` absence-safe (row 457, #6464, with #6356) | N | `src/generator/_expr/target.ts` and each backend's `render-expr.ts` leaf table; lowering for #6356 |
| ∥ | Wording (#6442, row 448): `crossTenant`'s four uses defined once; "permission query" / "admission check" replace two senses of "probe". Docs, diagnostics and comments only; lands before the wave-2 diagnostics are written | N | `docs/`, `src/diagnostics/messages/**`, `src/diagnostics/code-docs/**`, comments |
| ∥ | **DONE (#6397, #6405, #6308, #6309, #6208, #6462).**  Form correctness (#6397) with pre-fill (#6208, rows 533, 537–538: server-filled defaults pre-filled, editable, stored as shown if unchanged; P-UI-7 rewritten); tokens and fonts (#6405) | F | `src/generator/_frontend/form-spec.ts`, design packs, Feliz/Flutter emitters |
| ∥ | **Apps list DONE (#6470).**  Gateway apps list (#6402) and its `/_gateway/*` entries on `entrySurface` (#6437, reading the entry-surface plan: #6359, PR #6433), held by the gateway lane that runs #6136 (listed only here) | N | gateway emitter, `src/ir/plan/` entry surface |

`can` slices 1–2 merged (#6583, #6584). Wave-1 frontend list exhausted; the forms lane drains structural frontend point fixes (#4103, #3334, #4637, #5952, #3506, #6339, #6260, #6140, #6106, #3489, #3472). Promises: P-2 (#6360), P-6 for in-request failures (#6362), P-UI-5/6/7 (#6397, #6208; P-UI-7 = a server-filled, client-writable default is shown pre-filled, editable, and stored as shown if unchanged — rows 537–538). Ruled spellings: rows 114–157, 361–364, 402–407. GUESS 5–8 weeks.

## Wave 2 — the remaining grammar, plus safety
**Row 554:** wave 2 starts NOW for its FRONTEND pieces only — shell / frames (#6400), design packs with `Dropdown` (#6404), parity gate (#6401). Its language and backend pieces wait until the workflow lane's `send` / `step` work is merged. Row 562: the language slot starts now with #6531.
**Language slot, in this order (row 378):**
0. STARTS NOW (row 562): built-in type names as keywords of the type rule (#6531; rows 435, 468: the FIRST step; `Done`/`Rejected`/`Exhausted` are NOT on the list — row 477: contextual soft keywords only), before Money v2 and before #6412 adds its own reservation.
0b. Save-time `precondition onUpdate|onDelete <expr> [else <Error>]` with `persisted`, failing with the existing `ConcurrencyConflict` → 409 (no `StaleWrite`, row 571) (#6704, row 565); `stamp onUpdate` fires on update only (row 569); refused on `eventLog` aggregates as a language error (row 570). No safety rule: a mutable aggregate without it is last-write-wins, no diagnostic (row 566). The capability is `optimisticallyConcurrent` (replaces the implicit `versioned` splice in window 1).
1. API remainder (#4057): `serves:` / `serves: none`, one scaffold macro, `prepare` dropped, the B2 reads (row 299), the create record (#6407). Acceptance includes row 434: `Orders.history(id)` returns `paged AuditEntry`, and `P.all()` / `W.instances()` are legal only under a `paged` return (today they ship unpaged, returning arrays).
2. Stateless reactions (#4071). L2 ruled (row 458: `eventSourced`, `apply`, header `requires` are errors); L3 ruled (row 495: a repeat start for an existing instance is skipped and logged).
3. Boundaries language (#6250) + foreign references (#6374, rewritten by 518: a foreign id is checked on save wherever reachable; strict models refuse unreachable targets; `loom.tenancy-ref-unresolvable` stays) + qualified permissions (row 373). Sibling reads (520): the plan facts + census and the producer's gate / row rules / masks on today's in-memory merge (#6550), `readers:` + the other-subdomain refusal (#6553, with #6250) are built HERE. Design: #5249 comment 7087143731. Rows 509–510 (`published` = events only; `Context.Name` confirmed): #6250 keeps qualified names (189, 510; the 48-reference rewrite in window 2), the subdomain-level projection refusal and `readers:`; it DROPS `loom.context-internal-type`, the non-published-use error, `contextSurface` and `published` on value objects/enums/records. #6252: a sent query returns "its declared result type" (205). OPEN: 208's import rule for types (#5377, #5379); whether a `published event`'s payload types need a check. Changed by 501–505: #6250's projection refusal now applies only ACROSS subdomains and under `readers: own`; sibling joins are allowed (SQL join / merge / API path). A sibling reads every field of the producer's aggregate with its masks, row rules and tenant scope applied (517); two storages go through a generated read port (515); no view (511). A design rewrite on #5249 is owed first.
   - 3b. Authorization narrowing grammar + `crossTenant` events + `as tenant o { … }` (#6372). Cross-tenant event delivery itself is #5240 (rows 595–598), not this step.
4. `extern` language (#6363) + webhook binding / `bytes` (#6367) + ports language (#6368). The webhook tenant is ruled (row 460): `as tenant o { … }` after a payload lookup, no new syntax; #6367 owes the compile hint and the forged-account attack test.
5. Money v2 (#4135).
6. Identity language: `crossTenant` rung #5165, `tenantMembership` #5167, `accessRecord` #5168, `loom.sensitive-flow` (#6371).
7. Compensation language (#6387).
8. Eventing language (#6242).

**Runtime alongside (file-disjoint):**
- the promise register and attack tests (#6378–#6385, #6376), reading #6359; the node behavioural leg on real Postgres before or with them (#5890, row 471; with #6532);
- tenant floor: `ignoring` per-part filters (#6373), route kinds (#6375, fixing #6284 and #6280), event tenancy (#6343, fixing #6331);
- anonymous routes (#6377), with the `/metrics` scrape token (row 470);
- Authorization 8 (#6568, row 420): gate order on every route kind, mask points (incl. sibling joins, #6550), claim mapping, the 401/403/404 table;
- personal-data hygiene (#6371);
- cross-context query sends (#6252);
- per-context migrations (#5380);
- eject (#6365), UI hatches (#6366), sidecars (#6369);
- a projection joining a local projection (#6253);
- frontends: API-shaped pages (#6398), then frontend layout #5401 + #5389's frontend half (row 424), shell (#6400; retires `layout` / `menu {}`, row 491; providers deferred, row 492; prerequisite inside it: #4003, answered by #6400, Angular/Feliz/Flutter drop named `layout`s, so row 439's "in a `layout`" cannot be written on those three until it is fixed), parity gate (#6401), front-door session (#6403; C1 ruled, row 411), design packs (#6404).
- plan-only facts now, one at a time (row 573): #6375 → #6373 → #6568; behaviour halves held; #6284 is fixed in #6375 (row 572).
- sensitivity catalogue #6652 with #6371 — catalogue required, undeclared tag always an error (row 579); advisory #6653 after it.
- `/info` route #6660, gated like `/metrics` (row 580), with #6377.
- OpenAPI document replaces `wire-spec.json` (#6683, row 586) after the spike fixes #6558, #6719, #6720, #6721; closes #5797; before window 1.
- frontends: #6676 nested field group for payload-typed workflow parameters (row 574); #6539 refused delete/action shows a toast (row 576).

GUESS 16–26 weeks.

## Wave 3 — two source rewrite windows (rows 386, 466: kept; re-judged at the window-1 boundary)
- After window 1: the workflow unit of work #6220 → #6221 → #6222 (row 552).
- **Window 1**, after wave 1 + the API remainder: API, handler, route and workflow-body forms (#6228). The old arms are removed. Output-unchanged proof is shown first. Also in window 1 (owner comments on #6228/#6698): the `with optimisticallyConcurrent` sweep, per row-stored aggregate (row 591; needs #6704), `shareable` as an explicit expansion, removal of the always-on expander passes incl. `autoPagePagedTables` with its diagnostic (error) + quick fix landing only here (row 567). Before the window (row 584): the sibling-emission slice of #6000 and the macro-dependency-library slice of #5903, so `shareable` is an ordinary `with` expansion. `with optimisticallyConcurrent` is written by the sweep and `ddd new`, never by a macro (row 578).
- **Window 2**, after the eventing grammar: everything else (#6251, the model part of #6250, the hand-written/identity/Money models, timers gaining `crossTenant`, #6396's source half; `layout` / `menu {}` → `frame:`, 21 shipped places, row 491; string links → checked page references `Area.Page(args)` — about 68 sites (64 `to: "…"` + 4 `navigate(…)`, some external URLs that stay strings), row 545).
- Then endpoints mount only from served APIs (row 92), as a switch on #6359.
- Expectation changes ride their runtime piece (row 363).

## Wave 4 — layout by context, ports, identity runtime
- Layout by context, one backend per change (#5377 narrowed, #5379 narrowed, #5381–#5385, `directoryLayout:` removed #5378), with the import rule of 519 (only what the model names with `Context.Name`, plus the sibling read port) and 526 (inside a context, `domain` imports nothing from `db` / `http` / `handlers`). With it (520): the one-SQL-join emitter (#6551) and the generated read port (#6552); the read-port check of foreign ids (518).
- Per-context migration history in each context's schema on every backend, plus a per-deployable platform chain for shared runtime tables (#5380, row 535); it also ends the node runner's silent skip with two owners on one database (#6555, filed as a bug now). A context moving to another database: `migrate add` refuses and the author records the move with an explicit flag (row 588).
- Ports runtime (#6368); route and request keys (#6391); `Idempotency-Key` per submit (#6406; rows 440, 444, 481: one dedupe table on every command route, storing the OUTCOME only — status and where the result lives — and re-reading the result through the normal authorised read).
- Identity steps 3–6 runtime (#5165–#5168); `OrgSwitch {}` (#6400).

GUESS 6–10 weeks; it can overlap wave 5.

## Wave 5 — eventing (command-model step 5)
- With it (520): the batched API read for sibling reads across deployables (#6554; refused with a clear message until then).
- Plan facts (#6244).
- One delivery table, relay and inbox, with the command outbox and its row shape folded in (#6245); the command outbox itself (#6232, named in #6223's body) is built here, and lifts row 151's refusal.
- Broker hop (#6246); every new listener starts at the EARLIEST on every broker incl. Redis Streams (row 536); the in-process path has no backlog, as today (540).
- Live stream (#6247).
- Dead-letter routes (#6248): dead letters are a built-in aggregate under ordinary `policy`, with `retry()` and `discard()` (#6657, row 577; replaces row 464's `deadLetters requires …`).
- Stored-event compatibility (#6249).
- `cron:` (#5966).
- Service credentials (#6286).
- Docs (#6254).
- Non-HTTP attack tests (part of #6379); `settle` expectations.
- Cross-tenant events (#5240, rows 595–598): event-tenant fact arm for a channel's `tenant:`, raise-time live-share check, receiver `requires`, sending-org-only origin; after #4071 and bug #6737; related bugs #6736, #6738.

Promises P-7 and P-8. GUESS 8–12 weeks.

## Wave 6 — durable compensation
- Run rows (#6388), outcome rows (#6389), undo on runs (#6390), run/message keys (#6391), 202 + instance read (#6392; rows 445, 465: `W.instance(id)`), deploy gate (#6393), tests (#6394), docs (#6395), expectations (#6396).
- Run pages (#6399; rows 445/465: `InstanceView` over `W.instance(id)`; row 482: the page POLLS while a run is pending, no new notice kind).
- From here, a start answers 202 (row 405) and a crashed `create` is undone (row 406).

GUESS 6–10 weeks.

## Issues filed 2026-11-29 (owner) — placed 2026-11-30
Placements are suggested, not ruled, except those fixed by rows 565–567.

| Track | Issues in order | Placement |
|---|---|---|
| Explicit macros | #6703 census → #6698 identical-output slices → #6704 → #6698 in window 1 → #6703 migrations | census and `spliceParseServices` / `desugarMultiKeySorts` slices now (wave 1); #6704 = language step 0b (row 565); sweep, `shareable`, always-on pass removal in window 1 (row 567); #6703 migrations waves 2–3 |
| Built-ins as aggregates | #6654 vision; #6656 → #6655 → #6658 → #6660 → #6657 → #6659 → #6661 | #6656 wave 2 with #6375; #6655 wave 2 after #4057; #6658 wave 2 (step 1 reads); #6660 wave 2 with #6377 (ruled, row 580: gated); #6657 wave 5 (ruled, row 577); #6659 after wave 5 (after #4865); #6661 wave 4 |
| Sensitivity and audit | #6652 → #6653 → #6651 → #6650 | #6652 wave 2 with #6371 (ruled, row 579); #6653 wave 2 or now; #6651 wave 5; #6650 after wave 5 (I19 first) |
| Loom Surface / conformance | #6679 plan; #6680, #6681 spikes may start now → #6682 → #6683 → #6684, #6696 → #6685 → #6686 → #6687 | spikes now; #6682 after both; #6683 wave 2 before window 1 (ruled, row 586); #6696 after the language settles (ruled, row 582); rest product track |
| Runtime / split compile | #6672 → #6673 → #6674, #6665 → #6662 → #6663 → #6664 | parked per #6679 §4, after the language settles |

Start-now candidates without a further decision: #6698's two output-identical slices; #6703's census (deferred waivers); the #6681 / #6680 spikes.
Conflicts settled by rows 572, 577–580, 582, 584–586; still open: read hooks / read-event delivery (#6650, #6651).

## Leftover items of the plan of record

| Item | Placement | Reason |
|---|---|---|
| Sweep fixes (#3633, #5900, #5868–#5870, #5939, #5937, #5944, #5945, #4886, #5943), #5925, #5603, #5289, Frontend Contract #5429–#5431, #4863, #3457, #3894, #3895 | done (closed) | — |
| #4860 channels semantic plan, remainder | wave 5 — RULED (row 418) | Close into wave 5; its uncovered points (CloudEvents envelope fields, consumer dedupe keys) and its attached bugs #5948, #5927, #5988 are first written onto #6244 as acceptance lines. |
| #4859 projections semantic plan, remainder | split — RULED (row 419) | Scope rules → #6375 (wave 2); fold-delivery rules → wave 5 (#6244/#6245); rules 21–22 (masks) → the mask-points piece, #4861's remainder (row 474); rule 16 superseded by rows 338–339 (row 475); #4859 narrowed to the rest (rebuild/replay, value-object fields, paged folded lists …) and placed after wave 5. Mapping posted on #4859. |
| #4861 authorization semantic plan, remainder | wave 2, one named wide piece — RULED (row 420); filed as #6568 (Authorization 8) | Every backend reads the ruled gate order with a census, mask points, claim mapping, the 401/403/404 table; a behaviour change per backend. `filter write` (#5245) stays held. Accepted cost: wave 2 grows by one wide piece. |
| #4862 handlers reuse the workflow plan | wave 1, after #6224 / with #6364 | Row 24 places it after #4856. |
| #4864 audit/provenance/history plan | wave 2, with #6371 | Row 24: after #4856. It overlaps personal-data hygiene (rows 238–239, 249). |
| #4865 scheduler + resources plan, and decision-queue I1–I4 | I1–I4 ruled before wave 2 — RULED (row 421; I1–I4 themselves rows 449–452); #4865 after wave 5 | Wave 2 builds only what it needs: the not-found-vs-error split (449), the one-`/` join and absolute-URL refusal (450), empty = unset (451), JSON bodies from one shared place (452). Retries stay off except repeat-safe object-store calls (449); this answers #6431's "one policy" question. The rest stays with #4865 after wave 5. |
| Runtime kits #5742 (+ K1/K2) | after wave 5 | Row 5: after #4860 and #5942. K1/K2 unruled. |
| IR/validator #3592 → #4028; #3593 and #4120 remainders | from wave 2, sequenced — RULED (row 422) | Each its own lane where files are free; #4028 beside the pairwise cover (#6382); the tenant-scope part of #3593 after `rowScope` (#6360). Accepted cost: more lanes on a saturated CI pool. |
| Boundaries #4051 → #5249 → #5377 | #5249 superseded (row 218); #5377 narrowed, wave 4 | Proposed close of #5249 as superseded (still open; the owner or coordinator closes it). |
| Structural moves: #5378 | wave 4 | Row 208. |
| Structural moves: #3405 (packaging split) | parked — RULED (row 423) | Waits under row 4 until an outside consumer exists; off the active list. |
| Frontend layout #5401 + #5389 | wave 2 after #6398; #5389's backend half in wave 4 — RULED (row 424) | The frontend files are reshaped once, right after API-shaped pages (the wave-2 frontends lane grows to six pieces); #5389's backend file-splitting rides layout by context. |
| Composable Loom #4509 and children | parked | Row 8: behind #4068 and #4051. Both designs are now built in waves 2/5, so re-ask after wave 5. |
| `filter write` #5245 (decision-queue P1–P4) | held | Rows 9, 21, 256: with #4861 (Q3). |
| Vision: #4165, #5261, #4907 | parked | They need owner designs. #5261 is largely answered by the boundaries and authorization designs, so it is a candidate to narrow. |
| Shared-kernel construct #6255 | parked | Row 301: decided after the build plan. |
| Random model generation #6386 | after wave 2 | Row 323. |
| Ratchet drain #5853, then mixed lanes by area; #3607 (census → type/IR guarantees, holds #4645) as a structural piece in it | after wave 6 | Rows 25, 49, 50, 447. |
| Playground drafts #5848, #5676 | parked — RULED (row 425) | Draft PRs closed with a note; branches and issues kept for the mixed lanes after wave 6. The playground is not part of the mission. |
| Regeneration journey #5395, `.loom` retirement #5993 (in progress) | in flight outside the waves | Rows 30–33, 75. They touch the CLI, not the waves' files. |
| #3790 testing of side effects and time | split — clock control RULED (row 426) | `settle` in wave 5; fault injection in wave 6; clock control in wave 5 with eventing and `cron:`, as one plan fact. Accepted downside: time-based domain rules stay untestable until wave 5. |
| #4804 service-to-service principal | wave 5 | Through #6286 (row 236). |
| #5221 rung 4 (UI operation-form paths) | wave 2 | With the promise attack tests. |
| #5101, #5119 pairwise | wave 2 | Absorbed by #6382 (row 322). |
| #6117 leftovers: G3, H2, V2, V3, W1, W2, W4 | one batch before wave 2 — RULED (row 427); G1 by 417; H2/V2 by 455/456; G3 469 (#4864, wave 2); W1 470 (with #6377); W2 471 (#5890, before/with the wave-2 promise tests); W4 472 (not now); V3 ruled by 493 (client tables search every field; an override is wanted, spelling open) and 494 (server-paged: refusal stays) | The coordinator brings them as questions (two dialogs at most). W3 is answered by row 29: a proposed close of #5211 (still open). |
| Pass-2 ambiguities — ALL RULED (rows 411, 430–437, 440–446, 448; W3 answered) | per pass 2 | #6406 is no longer held. The webhook-tenant question is ruled (row 460). |
| #6294 (part lines missing) | re-scope | It did not reproduce over Node. Likely a .NET reply gap. |
| Eventing defects held by row 198 (#5094, #5322, lost folds, before-commit notices, unlocked relay picks) | wave 5 | Row 198. |

## Questions for the owner (placement only)
- ~~**Q1** Close #4860 into wave 5, or keep a residue?~~ — RULED (row 418)
- ~~**Q2** Split #4859 between #6375 (wave 2) and wave 5, or place it whole after wave 5?~~ — RULED (row 419)
- ~~**Q3** Fold #4861's remainder into the wave-2 authorization pieces, or keep it, with `filter write` still held?~~ — RULED (row 420)
- ~~**Q4** Rule decision-queue I1–I4 now (wave 2, needed by the file routes), or wait for #4865 after wave 5?~~ — RULED (row 421)
- ~~**Q5** #3592 → #4028, #3593, #4120: in file-disjoint slots from wave 2, or parked until after wave 6?~~ — RULED (row 422)
- ~~**Q6** #3405: park under row 4, or keep it?~~ — RULED (row 423)
- ~~**Q7** #5401 + #5389: wave 2 after #6398, or after window 2?~~ — RULED (row 424)
- ~~**Q8** Playground drafts #5848/#5676: park, or a narrow slot?~~ — RULED (row 425)
- ~~**Q9** Clock control in tests (#3790): which wave?~~ — RULED (row 426)
- ~~**Q10** Decision-queue leftovers G3, H2, V2, V3, W1, W2, W4: one batch before wave 2, or after wave 6?~~ — RULED (row 427)
- ~~**Q11** #6241 (Java projection join loading a whole table): fix it with the projection-scope piece #6375 (wave 2), or with layout by context (wave 4)?~~ — RULED (row 428)
- ~~**Q12** The structural expression/IR fixes found by the sweep, with no wave: #6350 (one precedence-aware parenthesization in `_expr/target.ts`; it would absorb #6351 and #6352), #6355 (`??` recovered by object identity), #6356 (resolve money/decimal operators at lowering), #6357 (record runtime-helper use at the emit site). Options: a narrow IR lane in wave 1 or 2, file-disjoint from the workflow lane; or with the IR/validator chain of Q5.~~ — RULED (row 429)
- ~~**Q13** The two architecture umbrellas #3590 (seven root causes behind the backlog, 2026-10-19) and #3607 (replace grep-census sprawl with type/IR guarantees; it holds #4645). Options: map their remaining children onto the waves and close the umbrellas; or keep #3607 as a later structural lane (it overlaps the promise census and Q5).~~ — RULED (row 447): close #3590 after its open parts are mapped onto the waves; #3607 stays as a structural piece in the drain after wave 6.

## Language surface — final list (THE status source, row 499; kept current to row 500)

Spellings are quoted from the rulings. Status meanings:
- **built** — on `main` @ `4f25f84a` and later (READ: `ddd.langium`);
- **in flight** — wave 0;
- **unbuilt** — the wave and issue are named.

"Keyword exists" means the word parses today, but the ruled use of it is not built yet.

### A. Ruled spellings
| Spelling | Rows | Status |
|---|---|---|
| `command X { … }` / `query X { … }` records, `id` allowed as a field | 129, 141, 145 | keywords built; one-record rule in flight #6227 |
| `commandHandler <Record>Handler(cmd: X)` / `queryHandler <Record>Handler(q: X)`; record = the operation (`ShipOrder`, `GetOrderById`) | 129, 141, 156 | in flight #6227 |
| `route POST "/orders/{id}/ship" send Ordering.ShipOrder` | 146 | SHIPPED (#6418). Not yet: sending a record caught by a workflow `create` (`loom.route-send-workflow-unsupported`, #6347) |
| `route … send X { payload: raw body, signature: header "…" }` | 352, 294, 483 | PARSES; every backend refuses it (`loom.route-send-binding-unsupported`); built in wave 2 #6367, which needs `bytes(max: N)` |
| `api SalesApi with scaffoldApi(of: Sales) { }`; contexts `with scaffoldHandlers` | 93–95 | macros built; the `of:` form and removing `from`: wave 2 #4057, window 1 |
| `serves: none` | 91 | unbuilt, wave 2 #4057 (`serves:` itself built) |
| `scaffold(api: X)` on a ui | 379 | unbuilt, wave 2 #6398 |
| `send <Command> { … }`; `let r = send …` | 128, 138 | unbuilt, wave 1 #6223 |
| `step <name> { … } undo { … }`; `final` (the ONLY form: no one-line `send … undo`, row 479) | 125, 127, 137, 479 | unbuilt, wave 1 #6223 (in-request undo #6362) |
| `fail <Error>` / `fail <error value>` in handlers, operations and workflows, also inside `match` arms; `return` is success only; an unmatched value-or-error return stays refused; `notFound` stays | 478, 485–488 | unbuilt; window 1 (#6228) rewrites 2 shipped-model, 9 docs and 26 test-model `return <Error>` sites plus the `scaffoldHandlers` re-raise arm |
| `payload: bytes(max: 65536)` (required size parameter) | 483 (amends 436) | unbuilt, #6367 |
| `transactional(<level>)` on a workflow | 118, 126 | built (meaning per 126); on steps: wave 1 #6225 |
| `isolation(<level>)` on a handler | 118 | unbuilt, wave 1 #6225 |
| `match send X { Done => … Rejected e => … Exhausted x => … }` (arm names contextual only, row 477); `let o = send …` (only in a workflow with a run) | 230, 231, 351 | unbuilt, wave 2 #6387 (runtime wave 6) |
| `published event` | 158 | unbuilt, wave 2 #6242 (stands) |
| `Catalog.Product id`, `Catalog.Dimensions`, `send Catalog.GetProduct { … }`, `Sales.OrderAccepted` | 166, 189, 510 | unbuilt, wave 2 #6250; the 48-reference rewrite in window 2 |
| `Sales.permissions.ordersCancel` | 254, 373 | unbuilt, wave 2 #6250 |
| `allow local on Quote as q when … where …` | 311 | `local` keyword exists; `where` on a level rule unbuilt, wave 2 #6372 |
| `allow crossTenant [read\|write] on X as x where …` / `allow crossTenant on X when …` | 313, #5165 | `crossTenant` keyword exists (aggregate stance); rules unbuilt, wave 2 #6372 / #5165 |
| `ignoring tenantOwned` / `ignoring *` | 270, 320 | keyword exists; floor-only meaning wave 2 #6373 |
| `event NightTick crossTenant { at: datetime }` | 357 | unbuilt, wave 2 #6372 |
| `as tenant o { … }` | 399, 404 | unbuilt, wave 2 #6372; #5240: the 11 Nov channel clause `tenant: <field>` stands (rows 595–598); `as tenant o { … }` is only for tenant-less bodies (399/404/460); #5240's prerequisites are #4071 and bug #6737 |
| `channel X { carries: … over: <broker> }` + deployable `channels: [...]` | 176, 179 | `carries` exists; `over:` unbuilt, wave 2 #6242 |
| `on(e: X, meta: EventMeta)` | 191 | unbuilt, wave 2 #6242 |
| `create(e: X) by …` required; a field-less workflow = stateless, keyless `on` only | 184, 185 | unbuilt, wave 2 #4071 |
| ui `on Sales.OrderAccepted(e) { … }` (toast and refetch only); `on OrderBoard.updated(k) { refetch(OrderBoard) }` | 177, 181, 186 | unbuilt, wave 2 #6242 / wave 5 #6247 |
| tests: `settle`; `expect(settle).toPark(PlaceOrder.charge)`; `crash after step reserve`; `fail step charge with Declined {…}`; `fail send Payments.ChargeAccount` | 183, 228 | unbuilt: language wave 2 #6242 / #6387, runtime waves 5–6 |
| `… extern` after the whole signature, gates-only body; `component RiskBadge(score: int) extern`; `function initials(name: string): string extern` (no `from`) | 262, 263, 279 | old form built; new form wave 2 #6363 |
| `port P { read op(…): T  effect op(…): T or E }`; `adapter X for Ctx.P extern { use: s  config { apiKey: secret, … } }`; deployable `adapters: [...]` | 272, 290 | unbuilt, wave 2 #6368 (`port` is already the deployable's `port:` keyword) |
| `use order = SalesApi.getOrderById(id)` / `use ship = SalesApi.shipOrder`; `enabled: can …` (the scaffolded permission query returns `response CanResult { allowed: bool }`, wire unchanged) | 329, 339, 497 | unbuilt, wave 2 #6398 |
| a projection may not read another context's aggregate (`loom.projection-foreign-source`); the `readers:` / views plan dropped | 203, 207, 218, 501–505 | SUPERSEDED for reads inside one subdomain by 501–505: siblings may `from` / `join` (one SQL join on one storage in one deployable; two queries + merge on two storages; API path across deployables, 505); other subdomains never join in the database; `readers: own | module` on the resource opts out (504). Fields: EVERY field, the producer's masks, row rules and tenant scope applied inside the join, no marking (507 → 517); no database view (511); a refused producer gate gives empty joined fields (512); two storages: a generated read port on the producer, then a merge (515); (507's `published` sentence withdrawn by 509.) Design rewrite owed on #5249 before #6250/#6252/#5377/#5380 build it; today's cross-context projection code stays (no longer to be removed for siblings). Today such a projection compiles to one SQL query over the other context's table (node, RAN) |
| reads: `Orders.history(id)`; `can o.ship()` (result `response CanResult { allowed: bool }`, 497); `W.instances()` / `W.instance(key)`; `P.all()` / `P.get(key)`; zero-arg `Repo.all()` under a paged return | 102, 110, 299, 434, 497 | SHIPPED UNPAGED: `Orders.history(id)` returns `AuditEntry[]`; `P.all()` / `W.instances()` are legal in any queryHandler and return arrays (row 434's `paged` rule is an acceptance line of #4057). `Repo.all()` shipped (#6344) for single-table relational aggregates only; event-log, document, embedded, inheritance member and abstract base are refused (`loom.paged-list-unsupported`, #6349). The derived `GET /{id}/can_<op>` probe still ships on all five backends for every `when`-gated operation until the `can` slice 2 lands (row 101) |
| shell (rows 473, 489–492, 543–548): `frame: Frame { banner: { start, center?, end }, nav?, aside?, footer?, loading?, error?, notFound? }`, area `frame:` / `subframe:` / `frame: none` / `frame: extern from "…"` (546); `Nav` / `NavSection` / `NavLink` (hand-written, written once by the scaffold; a page nothing links to is the WARNING `loom.page-unlinked`, 549); checked page references `Area.Page(args…)` (545); `Dropdown` (548; wave 2 with #6400 and #6404, 551); `OrgSwitch {}`, `LocaleSwitcher {}`, `Apps {}` primitives in frame regions; brand and sign-out plain scaffold-written markup — sign-out is `Action { "Sign out", Session.signOut }` with `Session.signOut` a small built-in (548, 550); `loom.frame-local-state` (547); crash catch generated (489); sign-in outside the frame (490) | 347–350, 355, 356, 380, 437, 439, 473, 489–492, 543–548 | unbuilt, wave 2 #6400 (`OrgSwitch` wave 4) |
| gateway `apps { app backoffice label "Back office"  app ops label "Operations" }`; `/_gateway/…` reserved; `targets:` as a list | 380, 387, 395 | unbuilt: #6402 (with #6136), #6403 wave 2 |
| `implements tenantMembership`; `implements accessRecord` | 243, 248 | unbuilt, waves 2/4 #5167 / #5168 |
| built-in types: `File`; `AuditEntry`; `Money`; `bytes`; `ParseError { input, expected, reason }` with enums `reason` (empty, malformed, outOfRange) and `expected` (int, long, decimal, date); `EventMeta` | 85, 152, 191, 291, 306–307 | `File`, `AuditEntry` built; `ParseError` in flight #6006; `Money` wave 2 #4135; `bytes` wave 2 #6367; `EventMeta` wave 2 #6242 |
| stdlib: `contains`/`toLower` in queries; `date.addDays(n)`; `toDays()`/`toHours()`/`toMinutes()`; `addMonths`, `addYears`, `startOfMonth`, `endOfMonth`, `monthsUntil`; `toInt()`, `toDecimal()`, `toDate()` (`int or ParseError`); `padStart(n, ch)`, `padEnd(n, ch)`, `.format("yyyyMMdd")`, `.format(places)` | 169–175, 178, 306 | in flight #6006–#6008, #6010 (some date methods already on main) |
| reserved generated-binding names (Repo, Errors, Page, Request, Promise, Record, String, Object, Error, Enum, List, Symbol, Instant …) | 341 | in flight, symbol plan |

### B. Spellings removed or replaced by a ruling
- `api X from S`, and the bare `api … from …` (93, 94). The implicit record splice (95).
- `-> Ctx.Handler` routes (146). Multi-parameter handlers (129). The `prepare` endpoint (87, 108). The separate read macros: one scaffold macro remains (88).
- `run Handler(args)` (115 → 128, never built). An anonymous `atomic { }` (125, declined). The commit-points view (123, declined).
- `extern … from "path"` and `extern` before the signature (262, 279).
- `delivery:` / `retention:` knobs and `channelSource` (176). A `channel` inside a ui (177).
- `reaction` as a keyword (184, declined). An `emits` clause (167, declined). A declared context map (168, declined).
- `published aggregate` (188, 192, declined). `published` on value objects, enums and records (187/188 → 509: events only). `loom.context-internal-type` and `contextSurface` (dropped with 509). A `sharedKernel` keyword (197, declined for now — see open S1).
- `directoryLayout:` (208). `platform: react|vue|svelte|angular|static` → `platform: web` (57–59, done).
- User `Money` declarations (85). A user `error ParseError` (308). Parse results returning `T?` (175 replaced).
- Translation format codes in domain code (178, refused). `date + duration` (170, refused).
- Tick events with fields other than `at` (199). A timer event without `crossTenant` (357).
- A bare `allow … where` (310, refused). An event-started `create(e: X)` without `by` (185).
- `in o { … }` (399 → 404). `serves: []` (91). The diagnostic `loom.tenancy-ref-unresolvable` (315).
- `return <Error> { … }` → `fail <Error>` (478, 485–488; rewritten in window 1). `bytes check payload.length <= N` → `bytes(max: N)` (436 → 483).
- `layout X { … }`, page `layout:` and `menu { … }` → the `frame:` form (491, when #6400 lands; window 2). A one-line `send … undo` / `final` (453 → 479, never built).

### C. Language surface still OPEN after rows 1–500 (nothing decided here)
Standing rule (row 594): no new keyword, clause or construct where an existing one, an error or a macro does the job.
Open now: nothing in the language surface; the cross-context design rewrite on #5249 is owed (rows 501–507). Held: S13 `filter write`. Everything else below is ruled and kept for its record.
Ordered by when the grammar needs the answer: wave 1 first, then the wave-2 language slot in its step order (row 378), then the frontends and wave 6. Evidence was READ on fresh `main` (`src/language/ddd.langium` unless another file is named). Ruled and no longer listed: S2 (row 435), S10 (row 416), S11 (row 434), S6's subject (row 445: the instance). S13 (`filter write`) stays held (rows 9, 21, 256) and is not on this list.

| # | Needed by | Question | Options | Recommendation | Evidence today |
|---|---|---|---|---|---|
| S5 | ~~wave 1, lane 1: `send`/`step` grammar (#6223)~~ — RULED (row 453 → amended by 479: NO short form; only `step name { … } undo { … }` / `step name { … } final`) | — | — | — | — |
| S15 | ~~wave 1, lane 1: `send StartX` binding (row 405, #6223/#6362)~~ — RULED (row 454: `<Workflow> id`) | — | — | — | — |
| H2 | ~~wave 0/1 handler work (#6224, #4856, #6364)~~ — RULED (row 455: refused) | — | — | — | — |
| V2 | ~~wave 1, expression lane (row 429, after #6356)~~ — RULED (row 456: element by element, in order) | — | — | — | — |
| S12 | ~~wave 2, step 2 (stateless reactions #4071)~~ — RULED (row 458: all three are errors) | — | — | — | — |
| S1 | ~~wave 2, step 3 (boundaries #6250)~~ — RULED (row 459: root level until #6255) | — | — | — | — |
| WT | ~~before wave 2, step 4 (#6367's webhook binding; row 430)~~ — RULED (row 460: `as tenant o { … }` after a payload lookup; event hand-off documented) | — | — | — | — |
| S14 | ~~wave 2, step 4 (ports language #6368)~~ — RULED (row 461: reuse `port`) | — | — | — | — |
| S3 | ~~wave 2, step 7 (compensation language #6387)~~ — RULED (row 462 → amended by 478: `fail <Error>` ONLY, everywhere; `return` is success only; existing `return <Error>` rewritten in window 1). Completed by 485–488: `fail` inside a `match` arm allowed; `fail v` allowed; an unmatched value-or-error return stays refused; `notFound` stays | — | — | — | — |
| S4 | ~~wave 2, step 7 (#6387)~~ — RULED (row 463 → amended by 477: `Done / Rejected / Exhausted` contextual only, soft keywords as `match`-on-`send` arm names, not reserved) | — | — | — | — |
| S9 | ~~wave 2, step 8 (eventing language #6242)~~ — RULED (row 464: `deadLetters requires <permission>`; refused when durable listeners have no clause) — REPLACED by row 577: dead letters are a built-in aggregate under ordinary `policy` with `retry()` / `discard()` (#6657) | — | — | — | — |
| S8 | ~~wave 2 frontends: shell (#6400)~~ — CLOSED (rows 473, 489–492: the `frame:` form; crash catch generated and uniform; sign-in outside the frame; `layout` / `menu {}` retired with #6400 in window 2; providers deferred; `SignOut` / `LocaleSwitcher` / `OrgSwitch` / `Apps` stay primitives) | — | — | — | — |
| S6 | ~~wave 6 (#6392 instance read, #6399 run pages)~~ — RULED (row 465: reuse `W.instance(id)`, steps and runs nested) | — | — | — | — |
| S7 | ~~wave 6 (#6399)~~ — RULED (row 465: `InstanceView`) | — | — | — | — |

**Added 2026-11-30 (from #6704, #6698, #6652, #6658, #6659, #6650; ruled where a row is given):**
- `precondition onUpdate|onDelete … else <Error>` + `persisted` (ruled surface per #6704, slot row 565; error is `ConcurrencyConflict`, no `StaleWrite` — row 571; `stamp onUpdate` update-only — row 569).
- `optimisticallyConcurrent` replaces `versioned` (owner comment on #6698; `versioned` moves to list B at window 1).
- `sensitivity { … }` catalogue (#6652; ruled, row 579: required, undeclared tag always an error).
- `Dropdown` `empty:` only with a single `For` (#6404; ruled, row 581).
- `Accounts.events(id)` (#6658, proposal).
- Read-only resource verbs (#6659, open).
- Read-hook member (#6650, open).
- `payload: json` used in #6654/#6657 is not a type on list A (open).
- `requires` on an `on(e: …)` handler — legal and REQUIRED for events carried by a `tenant:` channel (row 596; grammar already parses it).
- channel `tenant: <field>` (11 Nov, confirmed row 595).
- NOT added: capability applies-to clause (587 withdrawn), `event … to target`, authored cross-tenant `policy` rules (592 withdrawn).

### D. Could the remaining grammar land together, ahead of window 1? — RULED (row 466): the two windows stay; re-judged at the window-1 boundary on "whatever pushes Loom development further faster"
Today's order puts window 1 after wave 1 + the API remainder, and window 2 after the eventing grammar.

**The alternative:** run the whole wave-2 language slot (steps 1–8) first, then do one rewrite.
- **What it buys:**
  - the language surface is frozen early;
  - every model is rewritten once (rows 96 / 220 as first written), not twice;
  - docs and the language reference are written once.
- **What it costs:**
  - window 1 moves back by the length of the language slot (GUESS 10–16 weeks of grammar);
  - the old command-model forms (`-> Ctx.Handler`, multi-parameter handlers, `from`) keep parsing that much longer, and every lane handles both;
  - many new spellings would parse for months while their runtime is "not built yet" (catalogued refusals), which is extra surface to keep honest.
- **The risk:** grammar changes still land one at a time (row 100), so "together" only means "all before any rewrite". Langium ambiguities compound when many new keywords arrive with no runtime to exercise them.

The plan as approved (two windows) keeps the command-model window early. The question is yours.

## The three biggest risks (unchanged)
1. **Each rewrite window is one large change that is hard to bisect** (row 220). The non-command old forms still coexist through wave 2.
2. **Estimates are soft** (about 2.5× history). Unmeasured per-language costs:
   - an outbox in every deployable with a listener;
   - mypy-clean generated Python;
   - a database context per step;
   - Flutter's accessibility tree;
   - the Feliz upgrade;
   - **Measured, two sources.** (1) #6428 (PR, open; successful runs over each leg's last ~30–40 runs) found five behavioural legs at their caps, cancelled while everything else was green; the caps are being raised in PR #6428 (open). (2) This session, from the step timings of each leg's last 12 successful runs (`gh api …/actions/runs/{id}/jobs`):

     | leg | job median / p95 (#6428) | job median / p95 (last 12) | setup before the test step, median / p95 | cap now → in PR #6428 |
     |---|---:|---:|---:|---:|
     | `behavioral-dotnet` | 21.4 / 39.5m | 32.2 / 38.7m | 0.8 / 1.1m | 40 → 60 |
     | `behavioral-dapper` | 26.8 / 34.3m | 27.8 / 34.1m | 0.9 / 1.0m | 35 → 55 |
     | `behavioral-java` | 36.8 / 51.1m | 39.2 / 47.1m | 0.9 / 1.1m | 55 → 80 |
     | `behavioral-mikroorm` | 33.7 / 43.5m | 37.6 / 43.3m | 0.8 / 0.9m | 45 → 70 |
     | `behavioral-python` | 16.2 / 24.1m | 18.7 / 23.2m | 0.8 / 1.0m | 25 → 40 |

     - Setup (checkout, node/SDK setup, cache restore, toolchain install and build, harness deps) is under 1.1 min per leg; teardown is under 0.1 min. Over 97% of each job is the one test step (`node run-<backend>.mjs`), which generates, builds and boots each corpus case in turn.
     - A PR touching all five spends ~155 runner-minutes at the median and ~186 at p95 on these legs (last 12 runs; #6428's sample gives ~135 / ~193). Raising caps buys headroom, not speed. Wave 2 adds attack tests on every backend (#6378–#6385) to exactly these legs.
   - **Row 467 (split) → amended by 480, then 484: the split is NOT merged (#6534 stays draft); a lane reports what work can be REMOVED from the five legs.** (Missing from the first question: today's delays were mostly runner WAIT, and a split PR holds ten runners instead of five on a ~20-slot pool.) The options as first asked:
     - **A. Split each leg into shards.**
       - Cost: about +1 runner-minute per extra shard (the measured setup), so 2 shards each come to ~+5 min per PR (~+3%). Not visible in step timings: any one-time warm-up inside the test step (the first NuGet/Gradle restore, the first image pull). It is likely small but unmeasured.
       - Effect: wall time per leg roughly halves (median ~9–20 min), so headroom to the caps comes back without raising them. It takes 10 runner slots at once instead of 5 from the ~20-slot pool.
       - Risk: more queue wait when the pool is saturated. The shards must be derived from the corpus manifest (index % N), as the Java workflow's own comment already requires, so that a new case cannot fall in no shard.
     - **B. Move part of each leg to the merge-queue or nightly tier (row 331).**
       - Cost: per-PR minutes fall by the moved share (half moved: ~155 → ~78 per PR). In the queue, the moved half runs once per queue entry instead. Nightly, it runs once a day, ~78 min whatever the PR count.
       - Risk: a defect is found later. In the queue it ejects an entry after the PR looked green. Nightly, it reaches `main` and opens an issue per promise (row 332). The promise register must name the tier that proves each promise.
     - **C. Leave as is (with PR #6428's caps).**
       - Cost: no change.
       - Risk: the caps leave +50% headroom over today's p95. Wave 2's attack tests grow the same test step, so cancellations at the cap return once that growth reaches ~50%. There is no measure yet of how much each attack-test case adds.
     - No recommendation from me: it trades runner budget and pool slots against detection time, which is yours.


---
_Generated by [Claude Code](https://claude.ai/code)_
