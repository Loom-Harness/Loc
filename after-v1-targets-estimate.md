# After v1: what it costs to bring the frozen targets back

Analysis of 26 December 2026 on `main` at `8121c09fe`. No code was changed and no suite was run; numbers come from the tree, `git log`, and the GitHub REST API. Estimates are ranges with a stated confidence, not commitments. Security detail is deliberately left out of this file.

## Summary

- Bringing every frozen target to v1's bar is about **1,500–2,500 pull requests**: 12–20 weeks if the whole fleet did nothing else, more realistically 5–9 months, because CI capacity limits how many targets move at once.
- One backend to v1's bar is **240–620 pull requests** (Python cheapest, Elixir dearest). One frontend is **50–150**. A React pack is **8–15**.
- A much cheaper first level exists: a backend that renders about half the language, refuses the rest honestly, and has isolation and authorization proven by the conformance gate. That is **40–100 pull requests** per backend.
- Recommended: bring back one backend and at most one frontend, chosen by demand; serve every other stack through `ddd generate skeleton` plus `ddd conform`, which already exist and cost nothing per feature afterwards.

## How the pace was measured

Merged pull requests with base `main`, by merge date (REST `pulls?state=closed`, 1,107 rows; a train counts as its members).

| ISO week | Merged to `main` |
|---|---|
| 49 (30 Nov – 6 Dec) | 105 |
| 50 | 120 |
| 51 | 136 |
| 52 (to 26 Dec) | 211 |

Working figure: **about 125 a week for the whole fleet**. A target that gets roughly a quarter of the fleet moves at **about 30 a week**; the "weeks" below use that. Calibration: since the freeze (1 December, #6847/#6848) the node, React and shadcn directories took 216 merged pull requests (+40,175 / −16,017 lines) in 3.6 weeks with the fleet's full priority.

## 1. What each target is missing

### Refused constructs

83 constructs were added after the freeze (`src/util/post-freeze-constructs.ts`). The refusal has no per-target variation:

| Target group | Refuses |
|---|---|
| Each frozen backend (.NET, Java, Python, Elixir) | 73 of 83 |
| Each frozen ui framework (Vue, Svelte, Angular, Feliz, Flutter, LiveView) and each of the 12 frozen packs | 14 of 83 |

Of the 73 backend refusals, 26 are tenancy (13), authorization (9) or masks and hidden fields (4). The rest: results and entry shapes (11), routes/sends/workflows (13), queries and reads (13), storage (3), audit and observe (3), test hooks (2).

Corpus effect: 98 of 432 fixtures are refused on every frozen backend (38 of 74 tenancy fixtures, 15 of 34 mask fixtures, 22 of 33 `permissions` fixtures).

Older refusals are few: 2–5 rows per target in `src/diagnostics/unsupported-register.ts`, plus 2–4 capability cells per frontend (no `Dropdown` on Vue, Svelte, Feliz, Flutter, LiveView; no `DataGrid` on Flutter and LiveView). The frozen packs lack the five frame templates.

Two items named in the brief are decided but not on `main` yet: `long` as a string on the wire (#4707; `main` still sends an integer) and public pages (#7423; `main` has only anonymous routes, `requires true`). Both add to the gap when they land: frozen targets will refuse them or keep the old wire.

### What changed on node and never reached the others

| Rework item | Decision shared? | Frozen backends today |
|---|---|---|
| Rules at the repository (gated rows as the only write path, split floor/reach scope) | `src/ir/plan/row-scope.ts`, `gate-ladder.ts` shared; the gated-row protocol is node only | Accept the model, keep the old filter-in-repository mechanism; gate order differs |
| Typed exits for masks | Mask facts shared; many leaks are validator errors for all targets; the typed door is node only | Read mask facts in 1–6 files against node's 21; four mask constructs refused |
| Durable listeners | `delivery.ts`, `channel-plan.ts` shared; fact `durableListeners` set on node only | Accepted, in-process listeners stay inline: weaker delivery guarantee |
| Tenant blocks (`tenancy using`, `tenant:`, membership, org switch) | Mostly shared plan, node the only renderer | Single registry with a claim source works; 13 tenancy constructs refused |
| Import by use | Node only, no semantic effect | Unchanged |
| Ports, observe, rate limit, effect key, several databases, Money v2, frame/nav | Plan facts, node/React render | All refused |

Node reads 98 `src/ir/plan` modules; the four frozen backends together read 40. About 62 plan modules have no frozen reader.

Beyond refusals there is a third category: models a frozen backend accepts and renders with weaker semantics than node (the docs call these known differences). They concern isolation and authorization and are the first thing to close; the list is with the coordinator, not here.

### Known open bugs

529 open issues carry `frozen-target`; 15 were ever closed. An issue counts once per target it names; 145 name several backends. Severity is from titles and labels (about ±10%).

| Target | Open | Single-target | Security-class | Wrong behaviour | Does not build |
|---|---|---|---|---|---|
| Elixir (with LiveView) | 260 | 137 | 29 | 124 | 36 |
| .NET | 192 | 60 | 23 | 84 | 37 |
| Java | 182 | 46 | 25 | 91 | 26 |
| Python | 161 | 35 | 26 | 73 | 22 |
| Flutter | 49 | 23 | 1 | 17 | 2 |
| Angular | 39 | 14 | 2 | 15 | 7 |
| Feliz | 36 | 12 | 1 | 8 | 6 |
| Svelte | 29 | 5 | 1 | 9 | 7 |
| Vue | 28 | 6 | 1 | 11 | 4 |
| Non-shadcn packs | 12 | 2 | 1 | 6 | 1 |

39 distinct issues are security-class; most name all four backends.

### What no test proves

| Behaviour fixtures (of 405) | node | .NET | Java | Python | Elixir |
|---|---|---|---|---|---|
| Pass against the wire golden | 405 | 213 | 223 | 231 | 223 |
| Tracked expected failures | 0 | 97 | 87 | 79 | 87 |
| Never booted | 0 | 95 | 95 | 95 | 95 |

| Fixtures passing, by concern | node | each frozen backend |
|---|---|---|
| Tenancy | 70 | 16–17 |
| `requires` | 106 | 27–29 |
| `policy` | 90 | 22–24 |
| `permissions` | 33 | 4 |
| `mask unless` | 32 | 9–10 |
| `has sharing` | 2 | 0 |

- The attack sweep, the `ddd conform` probes and the planted-leak proof run on node only. No frozen backend has been judged by them, so the bug counts above are a floor.
- The dedicated tenancy suite runs on all five backends (nightly on the frozen ones; green on 26 December).
- Frozen legs run nightly or on the `run-frozen` label, never in the merge queue. On 25–26 December these were red or timing out at least once: the Java, .NET and Python behaviour legs, the corpus compile for .NET and Python, Schemathesis on all four, the Flutter full-stack cells, the Elixir timer cell.
- Frontends: Feliz and Flutter have no SPA smoke; Flutter's native builds are ungated; mui and chakra have a build, an accessibility run and one behaviour case.
- The output lock proves a frozen target's bytes did not change, not that they compile or behave.

## 2. Shared against per target

| Layer | Lines | Shared? |
|---|---|---|
| `src/ir` (of which `src/ir/plan` 25,535; +18,982 since the freeze) | 124,583 | Shared; decisions are made once |
| Walker + frontend commons | 30,082 | Shared by all frontends |
| Conformance gate and sweep | 7,423 | Shared; judges any server |
| node backend emitter | 64,264 | Per target |
| .NET / Java / Python / Elixir emitters | 50,010 / 38,297 / 30,083 / 62,941 | Per target |
| React / Vue / Svelte / Angular / Feliz / Flutter | 6,655 / 4,970 / 5,324 / 10,009 / 15,654 / 15,348 | Per target |
| Runtime kit (node + React only) | 3,446 | Enforces shape (types), not the rules |

The design work is done and need not be repeated. What remains per backend is rendering: readers for about 62 plan modules, the 73 constructs, and the node architecture (unit of work, gated rows, typed answers), which has no equivalent elsewhere. Judged against node's own churn, that is 15,000–25,000 changed lines per backend.

Cheaper routes:

| Route | Verdict |
|---|---|
| One shared runtime | Not across languages: the kit is 3.4k lines against a 64k emitter and the rules are emitted per model. A per-language kit would cut later maintenance, not the catch-up. |
| Fewer targets | The main lever. Cost is close to linear in targets; shared root causes save perhaps 20–30% on the second and later backends. |
| Dropping parts | Dapper (a second .NET adapter with its own 93 expected failures and a 57–90 minute leg), Elixir (dearest by far), and all but one pack per frontend. |
| Skeletons plus `ddd conform` | Already built (form A for any stack). No compiler work per stack and none per feature. A reference skeleton walkthrough per stack is 5–15 pull requests. The user or their agent owns the code. |

## 3. Estimate per target

Pull requests, cumulative levels. Weeks at about 30 pull requests a week for that target.

- **Usable (honest subset):** every accepted model is as protected as on node or refused; security-class issues fixed; expected failures pass or are refused; conformance gate and sweep green on what it renders. About half the language.
- **Full language:** the 73 (or 14) constructs rendered, node's architecture adopted.
- **Stable:** filed bugs fixed, legs green and running before the merge.
- **Bug-free to v1's bar:** a real test app built and used on it, sweep-clean, about zero serious bugs.

| Target | Usable | + Full language | + Stable | + Bug-free | Total | Weeks | Confidence |
|---|---|---|---|---|---|---|---|
| Python | 40–70 | 80–120 | 80–120 | 40–80 | 240–390 | 8–13 | medium-low |
| Java | 45–80 | 90–130 | 90–140 | 40–80 | 265–430 | 9–14 | medium-low |
| .NET (EF + Dapper) | 50–90 | 100–150 | 100–150 | 50–90 | 300–480 | 10–16 | medium-low |
| Elixir + LiveView | 60–100 | 130–200 | 150–220 | 60–100 | 400–620 | 13–21 | low |
| Vue | 10–20 | 15–25 | 15–25 | 10–20 | 50–90 | 2–3 | medium |
| Svelte | 10–20 | 15–25 | 15–25 | 10–20 | 50–90 | 2–3 | medium |
| Angular | 12–22 | 18–30 | 18–33 | 12–25 | 60–110 | 2–4 | medium |
| Feliz | 12–25 | 20–35 | 20–35 | 18–25 | 70–120 | 2–4 | low |
| Flutter | 15–30 | 25–45 | 30–45 | 20–30 | 90–150 | 3–5 | low |
| mantine, mui, chakra (each) | 2–4 | 3–5 | 2–4 | 1–2 | 8–15 | under 1 | medium |

Assumptions:

- v1 is cut and the language stops moving; otherwise the gap grows by roughly 50 node pull requests a week.
- Decisions are reused from `src/ir/plan`; no redesign per target.
- One pull request fixes about 1.5 filed issues; the sweep and the gate will find 30–50% more than is filed.
- Frozen legs get CI room. The .NET and Java behaviour legs already hit their 80–90 minute limits and need sharding first.
- "Usable" is the firmest column. The rest is ±50%: nobody has yet unfrozen a target, so the first one will reprice the others.

## 4. Cost of keeping a target alive

| Cost | Today (frozen) | Once live |
|---|---|---|
| CI | 7–8 runner-hours a night for all frozen legs; nothing per pull request | A backend's behaviour leg per pull request: 36–38 min Python, 41–52 Elixir, 65–90 .NET, 80+ Java, plus compile, tenancy, channels and migration cells. Frontends: 5–15 min each. |
| Work per backend feature | A refusal row | About +15–25% per live backend (node's render side was 216 of 445 merges since the freeze) |
| Work per ui feature | A refusal row | About +5–10% per live frontend, +1–3% per live pack |
| Bug inflow | Filed and parked | Before the freeze, 40 of the newest 100 open issues were bugs on targets now frozen (#6842) |

## 5. Recommendation

1. **Before anything else, for every frozen backend that stays selectable:** turn the accepted-but-weaker isolation and authorization cases into refusals. Shared validator work, about 5–10 pull requests in total.
2. **Offer other stacks through skeletons plus `ddd conform` now.** It is built, proves isolation and authorization against the model, and costs nothing per feature.
3. **One second backend, to the usable level first, then decide.** Python is cheapest on every measure (smallest emitter, fewest issues, most fixtures passing, fastest leg). Java or .NET if that is where the users are; .NET without Dapper.
4. **At most one second frontend:** Vue (smallest, fewest issues). The React packs are cheap and can follow demand one at a time.
5. **Not at all, unless demand says otherwise:** Elixir with LiveView (twice a Python, backend and ui welded together), Feliz, Flutter (unless native mobile is a requirement), Dapper, and second and third packs per frontend.

What decides it: which stacks users ask for; whether they need Loom-generated code in that stack or accept a hand- or agent-written server that passes the gate; and how much CI the project will spend per pull request.

## 6. Calendar time at the fleet's real pace

The "weeks" column in section 3 assumes 30 pull requests a week for one target, which understates what the fleet does. Two measured rates replace it: the fleet merges about 125 a week (105–211 over the last four weeks), and one target's directories can absorb about 60 a week (node, React and shadcn took 216 in the 3.6 weeks since the freeze).

Grouped figures assume the waves of work run construct by construct across a group (Python, Java, .NET without Dapper; Vue, Svelte, Angular; the three React packs), which saves about 20% on the later members.

| Scope | Pull requests | Merge time at 125 a week | Calendar, with set-up and soak |
|---|---|---|---|
| Gate and sweep running on three frozen backends, CI legs split | 10–20 | under 1 week | 1 week |
| Usable: backend group + frontend group + packs | 140–250 | 1–2 weeks | 2–4 weeks |
| v1's bar: backend group | 650–1,050 | 5–8.5 weeks | 8–12 weeks |
| v1's bar: backend group + frontend group + packs | 800–1,330 | 6.5–10.5 weeks | 9–13 weeks |
| v1's bar: every frozen target | 1,500–2,500 | 12–20 weeks | 3.5–6 months |

One target alone, at 60 a week: Python 4–6.5 weeks, Java 4.5–7, .NET 5–8, Elixir 7–10, each plus 2–3 weeks of use on a real test app for the last level. Usable alone is about 1 week per backend.

What the calendar column adds: about a week to wire the gate and split the Java and .NET behaviour legs, and 2–3 weeks for the test app, which merge volume cannot compress. What could stretch it: CI. A pull request on a live backend runs a 36–90 minute leg, so the work has to land as trains (one run of the heavy legs per train), as the architecture work on node did.

## 7. Digesting recent work into context for target agents

Most of what was learned on node since the freeze is not in the repository's memory. In that time `experience_gathered.md` (7,120 lines, 160 sections) took 6 commits and `docs/decisions/` gained 7 records, against 216 merged pull requests on node, React and shadcn. The knowledge sits in pull-request bodies (the trains list behaviour changes, what was changed while combining, known gaps and what was tried) and in issue comments.

What to produce:

| Product | Content | How it is made |
|---|---|---|
| Porting card per construct (83) and per architecture item | The decision and its `src/ir/plan` module, the node files that render it, the fixtures and probes that prove it, the fixes that followed it, what it depends on | Skeleton by script from `post-freeze-constructs.ts`, the detectors, the `frozenRefused` sidecars and the pull-request file lists; only the "traps" part is written by a digesting session |
| Bug-class catalogue | Each class from the bug and security trains (52, 43 and 21 fixes in three of them) as a question: "does target X have this?" | Digest of train bodies and their linked issues |
| State card per target | Expected failures, open issues grouped by root cause, red nightly legs | Script over the gate ledger and the issue list |
| Order of work | Which constructs come first and what unlocks what | From the cards' dependencies |

Where it lives: lessons in `experience_gathered.md`; the cards as references of a skill (a target-unfreeze skill, proposed through `.claude/skills/PROPOSALS.md`); the per-construct work as sub-issues of one parent issue. Generated parts are regenerated, not hand-kept.

Size: a script (2–3 pull requests), then about 8–10 digesting sessions by theme over one week, 5–10 prose-only pull requests. It costs almost no CI, so it can start before the v1 cut. Test before trusting it: give a fresh agent one card and one construct on one frozen backend, and record what it still had to rediscover.

Expected saving: unknown until the pilot; the target is the "30–50% more bugs than are filed" assumption in section 3.

## 8. Architecture work before the targets

A few narrow changes pay for themselves; a broad rework first does not, because a seam extracted from one implementation guesses wrong.

| Change | Why (evidence) | When | Size |
|---|---|---|---|
| Split the one `frozen` switch into per-capability facts | A frozen backend gets a different view of the model (`src/system/deployable-view.ts`) and reads 33–35 plan modules against node's 80+; with one flag a target must adopt everything at once. `durableListeners` already works as a fact. | Before the wave | 5–10 pull requests |
| Enforce the tenant floor in the database (row-level security from the shared migrations) | Isolation predicates are rendered per ORM in every backend, twice on node (Drizzle and MikroORM). The database is the one runtime all targets share, and it would also guard hand-written servers. Proposed in #6518, folded into #7080 as low-priority defence in depth. | Owner decision first | First slice (tenant filter, node) perhaps 15–30 |
| Typed contracts for repository, gates, answers and stores | Expressions, statements, types and workflows have leaf tables the typecheck completes; these four do not and live in node-only builders (`emit.ts` 4,318 lines, `auth-emit.ts` 2,708, `repository-find-predicate.ts` 1,382). | During the first target, not before | Part of that target's work |
| Move decisions still made inside node's builders into `src/ir/plan` | Each one is a place a second target would decide differently. How many exist is unknown; the digest (section 7) should flag them per card. | With the digest | Unknown |
| Split the .NET and Java behaviour legs | Both hit their 80–90 minute limits nightly. | Before the wave | 2–4 |

Not worth doing first: per-language runtime kits, restructuring frozen emitters, or unifying ORMs. They are the port itself.

A caution from node's own second persistence adapter: MikroORM sits behind the existing seams on the same target and still passes 373 of 405 fixtures with 32 expected failures. Seams shorten a port; they do not finish it.
