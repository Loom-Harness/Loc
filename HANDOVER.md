# Handover: frame readers and event origins of the node app (#7877), 30 December 2026

Follows `claude/handover-archa3`. That session's step 5 is done; this file is for `file-address.ts` and step 6.

## Step 5
PR #9098, `claude/archa3-frame-readers` @ 04ff7c77e, open and ready, waiting for CI and its attack review.
The session that wrote it still drives it. What it proves is in the PR body.
`AMBIENT_READERS` (`src/generator/typescript/store-imports.ts`) is at 7, `test/behavioral/ambient-readers.txt` at 15.

## Next, each its own PR, on top of #9098 (or main once it is in)

### A. `platform/file-address.ts` takes the caller (not started)
- Emitter: `renderFileAddress(source)` in `src/platform/hono/shared/file-address.ts`. It reads
  `requestContext()?.currentUser` only when the deployable can switch tenants (`switches`, `emit.ts` about line 3258);
  otherwise the function takes a key alone and needs nothing.
- One spelling: `fileUrlExpr` in `repository-wire-builder.ts:124`. Its readers: `wireProjectionValue` (the `File` arm),
  `record-wire.ts` (`fileRefWire`), `files-store-builder.ts` (`fileWire`, and the `url` the admission writes on a file).
- In the corpus three fixtures reach it (`file-download`, `raised-file`, `file-ref-persisted`), in six modules. None
  switches tenants, so the corpus cannot show a wrong answer. `test/behavioral/file-link.ddd` + `file-link.mjs` do:
  run them, and mutate there.
- Suggested: a serializer takes the viewer when its value reaches a `File` and the deployable switches tenants, by
  the same parameter a masked field adds (`aggregate-wire.ts`: `employeeWire(employee, currentUser: User | null)`).
  Records take no principal today (`record-wire.ts`, header), so `answerWire` needs it in `AnswerEnv`. Every other
  deployable's output should stay byte-identical.
- Ends: `AMBIENT_READERS` at 6, all of them step 6.

### B. Step 6: an event carries its origin from where it is raised
#9064 is on main, so nothing blocks this. The six readers left:

| Module | Emitter | Asks the frame for |
|---|---|---|
| `host/workflows.ts`, `host/outbox.ts` | `workflow/outbox.ts:158,269`, `workflow-builder.ts:900` | the origin an event is stored and delivered with |
| `host/channels.ts` | `emit/channels.ts:1090` | the origin an envelope carries |
| `<ctx>/realtime.ts` | `realtime-builder.ts:497` | the room of a notice |
| `platform/delivery.ts` | `delivery.ts:30` | whether an event goes out in the frame it was raised in |
| `host/reactions.ts` | `delivery.ts:74` (`ambient-work.ts:49` registers it) | the origin a reaction runs for |
| `host/closed-orgs.ts` | `closed-org-builder.ts:46` | the tenant whose events are dropped |

- `work.raise([{ event, origin }])` already takes an origin (`Raised` in `kit/node/platform/work.ts:32`). What fills
  it still asks the frame (`ambient-work.ts:92,111`; `raisedOrigin` in `auth-emit.ts:2738`, with a fallback to the frame).
- Pieces that look useful alone: the room of a notice; the closed-tenant check; then delivery, outbox and channels.

### C. After step 6 (step 7, not this assignment)
`runInOrg` and `runAsPrincipal` (`auth-emit.ts`) take a `with` block's caller from the frame. By the plan on #7878,
`inTenant` and `asPrincipal` move to `callers.ts` once nothing inside a block reads the frame.

## The 15 cases still on the list, traced on 04ff7c77e
- **Event origin only** (`currentEventOrigin`): `change-audited`, `observe-command`, `row-rules-without-tenant`.
- **`with` block only** (`runInOrg` / `runAsPrincipal`): `block-bindings`, `extern-caller`, `refusal-params-in-blocks`,
  `service-principal`, `support-cause`, `support-permission`, `tenant-with-role`.
- **Both**: `membership-second-database`, `read-audit-tenant`, `tenant-links`, `tenant-links-sharing`, `tenant-with`.

So step 6 should take the first three off the list; the other twelve need step 7.

## Traps
- Never edit `src/` in a checkout where a behavioural run goes: the CLI refuses a stale build and the run is void.
  Work in a second worktree, with `node_modules` linked.
- `emit/aggregate.ts` is in an import cycle. A constant that `gates-builder.ts` or `emit/observe.ts` needs goes in a
  leaf module (`emit/created-by.ts`); otherwise the CLI dies at load, which the unit tests do not show.
- The corpora need `test/behavioral/node_modules` (`npm ci` there), Docker, and a Postgres for some cases.
- The update switch of `run-ambient-caller.mjs` only counts on a full run; edit the list by hand after a partial one.
- The run sees the Drizzle adapter only. MikroORM is proved by its own corpus and by the import rule.
- 20 MikroORM projects fail strict `tsc` in `history.store.ts`, on main too: compare with main, do not chase them.

## Tools (`handover-tools/`)
- `trace-ambient.sh <case>...`: prints who reads the replaced caller, per case. 15 cases took under 3 minutes.
- `dump.mjs`, `tscall.mjs`, `sum.mjs`: as in the handover before.
