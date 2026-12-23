# AgenticOS (organizations, groups, sharing, budgets) in Loom

Source: `vstorm-co/agenticos` @ `9d9ecfb53` (v1.131.0; FastAPI, Pydantic AI, Next.js), read-only clone. Loom: `8a347d4a2`. Target: node.

## Result

- **Parses:** yes, 0 errors, 2 warnings (both on cross-tenant reads the membership entry needs).
- **Generates, `tsc --noEmit`:** yes, clean. 101 TypeScript files.
- **Runs:** the 11 `test e2e` scenarios pass on PGlite. Two of them carry an assertion marked `GAP:` that pins behaviour upstream refuses. Four seeded faults (group grant ignored, cap ignored, co-lead unprotected, seats kept after leaving) each fail exactly the scenario that covers the rule.
- **Not run:** the scenarios ran with the `auth { }` block removed, on the development login, because the behavioural runner has no tokens for a test's own principals. Removing it also turns `denyByDefault` off for the run, so the passes rest on the explicit gates. Real Postgres, OIDC sign-in and the binding of an invite to its first sign-in were not exercised; the members are seeded as active.
- **Size:** 266 model lines plus 153 test lines, against 2,070 upstream lines in the 11 files that hold this behaviour (comments, blanks and docstrings excluded on both sides). About 8×, and an upper bound: those files also hold the behaviour listed under "Not modelled".
- **Refusals:** F 7, E 3, W 6, M 1 (fixed by knowledge, existing gap, new gap with a workaround, misleading).

**Verdict.** This slice is what Loom is good at, and it is a small part of AgenticOS. The size gain is real. The safety gain is mixed: the compiler caught two mistakes that would have shipped, and the generated code brought two holes of its own that upstream does not have (G1, G2). Fix those before using Loom for a system where members administer each other.

## Coverage

| Upstream rule | Here |
|---|---|
| Only `members:manage` changes groups; another tenant's group is 404 | yes |
| Duplicate group name, duplicate seat: 409 | yes |
| Only active members of the organization join a group | yes |
| A lead adds and removes members in their own group only, names no lead, cannot unseat a co-lead | yes |
| Nobody changes or removes a member their role does not outrank | yes |
| An admin cannot invite an owner | **no** (G1) |
| An owner transfers before leaving | yes, as two commands instead of one atomic call (#8111) |
| Ending a membership ends group seats and direct shares | yes, by a reactor |
| Agent visibility: role scope, or a direct or group grant | yes |
| Edit through a direct grant | yes |
| Edit through a group grant | **no** (G3) |
| Group month spend; a person in two groups counts in both | yes |
| An exhausted cap refuses the next run | yes through `StartRun`; the raw create route skips it (G2) |

**Not modelled:** custom roles stored per organization (#7149), invitation tokens and links, directory mapping, the lead's warning at 80%, stopping a run midway when a cap is reached (here the cap is read only when a run starts), the exclusion of delegated and background runs, deleting the organization when its last member leaves, avatars and joined profiles in the member list, app admins and API keys. The spend read lists departments with charges only; upstream also lists idle ones and sorts by cost.

## Refusals, classified

| # | Kind | Diagnostic | Outcome |
|---|---|---|---|
| 1 | knowledge | `function` in a context | belongs at file or system level |
| 2 | knowledge | first `requires` in a workflow body | goes in the `create(…)` header |
| 3 | knowledge | `loom.workflow-gate-not-current-user` | a workflow with no state takes no header gate |
| 4 | knowledge | `ignoring` on a `return` | bind it with `let` first |
| 5 | knowledge | `loom.projection-where-not-queryable` | pass the month as a parameter |
| 6 | knowledge | `loom.exists-outside-query` in a level rule | use a row rule: `allow on X as x where exists …` |
| 7 | knowledge | `loom.policy-cross-tenant-unanchored` on a group share | start the rule from the caller's `GroupMember` row, then look for the grant |
| 8 | known gap | a command that only a workflow may call | #3844, see G2 |
| 9 | known gap | permission sets stored as data | #7149 |
| 10 | known gap | `let id = "…"` in a test is read as a created row | #3722; read the row first |
| 11 | new gap | an authored `create` on the membership host is refused | #8115, see G1 |
| 12 | new gap | `loom.share-create-ungated` on `GroupMember` | see G3 |
| 13–16 | new gap | no diagnostic; found by running | #8111, #8112, #8116, #8117 |
| 17 | misleading | `loom.default-deny-ungated` on four generated members | #8113: the hint names a parameter the macro does not have |

## Gaps

- **G1. The generated invite has no role ceiling (#8115).** It checks `manage` only, so an admin can invite an owner. The invite cannot be overridden. `changeRole` can, and the model does.
- **G2. The API also serves the raw aggregate commands (#3844).** `StartRun` checks the cap, but `POST /agent_runs` creates the run without it. A rule that spans aggregates can only live in the workflow, and nothing hides the command behind it.
- **G3. A group cannot grant Edit.** The compiler requires that whoever creates a `GroupMember` may write the shared agent, because a new seat hands out write access. Upstream allows it: adding a member checks `members:manage` or the lead flag, not access to what the group was granted. A lead holds the group's grants already, so this matters for a custom role with `members:manage` and no edit right, which can put itself in such a group (read from the code, not reproduced). The model refuses Edit on a group grant instead. This is a deliberate Loom rule, so no issue is filed.

## Defects in Loom

| Issue | Defect |
|---|---|
| #8111 | An operation's `exists` gate called from a transactional workflow reads through `db`, not `tx`. It hangs on a single connection. |
| #8112 | `X.get(id)` in a workflow that only reads the row uses the write-scope load, so a caller who may read it gets 404. |
| #8113 | `membership using` does not compile under `denyByDefault`; four generated bodies have to be copied into the model with a gate added. |
| #8115 | The generated invite has no role ceiling (G1). |
| #8116 | An update re-probes references it does not change, so a row is uneditable for a caller who cannot read what it points at. |
| #8117 | `today()` in a `test e2e` is emitted as code that throws. |

Five of the six produce no compile error; running the scenarios found four of them.

## Wire differences

- Upstream's single PATCH on a group or member is several operation routes here.
- A group with members cannot be deleted: the foreign key restricts, where upstream cascades.
- A caller outside a row's write scope gets 404 where upstream answers 403 when they can see it but not edit it.

## Better than the source

- **Offboarding.** The compiler warned that the reactor removing a leaver's seats and shares would be refused with 403 on every event (`loom.reactor-gate-unsatisfiable`). In the first draft it would have failed silently.
- **Tenant isolation** is stated once (`has multitenancy`) and applies to every read and write; upstream repeats the organization filter per query.
- **Who may see an agent** is seven policy lines, compiled into the query, and lists and by-id reads cannot disagree.
