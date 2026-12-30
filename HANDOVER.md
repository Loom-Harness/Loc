# Handover: the caller and event origins in the node app (#7877), 30 December 2026

Follows `claude/handover-archa4`. Its tools and traps still hold; they are repeated here only where they changed.

## Open PRs, a stack: #9098 <- #9107 <- #9111

| PR | Branch | State |
|---|---|---|
| #9098 | `claude/archa3-frame-readers` @ 76730b50b | Reviewed (LAND), auto-merge armed, CI was still running. If green and not in the queue, see #9072 |
| #9107 | `claude/archa5-file-address` @ 1b9aa9704, draft | `file-address.ts` takes the caller. The review said DO NOT LAND; findings 1 and 2 are fixed and sent back to session_01EvP37HRcH39yuQeKiwUzTb, who checks those two only |
| #9111 | `claude/archa5-event-record` @ c07f0f549, draft | Step 6, piece 1. Pushed, not announced yet, no attack review yet |

- When a base merges, GitHub moves the next PR to main. Mark it ready first, then push the last real commit.
- #9107's four older, low findings are issue #9112.
- `and`/`or`/`not`: #8923 is the issue, not a PR. When its PR lands, `file-link.ddd` holds `||` and `!=` to rewrite.

## What #9107 decided
- `src/ir/plan/file-links.ts` says which answers link a file; `ctx.linksNameTenant` is set at the top of `generateTypeScriptForContexts`.
- An address is always written by the server for whoever receives it. `ADMITTED_ADDRESS` (keep the value's own) is for events alone; `store-module-imports.test.ts` pins that.
- No caller, so no tenant in the address: `snapshot(this)` in an operation's body, and a value object's rule that fails while a body is read.

## What #9111 decided
- `recordDurable(events, tx, origin)`: the outbox stores the origin it is handed. `raisedBy` (`auth-callers.ts`) alone decides it, a partner event's tag included (`raisedOrigin(event, origin)`).
- `Delivery.record` no longer opens a frame, and writes neighbours of one origin together, so row order is the raise order.
- `AMBIENT_READERS` stays at 6: `host/workflows.ts` shared its entry with the outbox.

## Step 6, what is left
The readers: `host/workflows.ts`, `host/channels.ts`, `<ctx>/realtime.ts`, `platform/delivery.ts`, `host/reactions.ts`, `host/closed-orgs.ts`.
They all sit behind `DomainEventDispatcher.dispatch(event)` (`emit/events.ts`). Same move as in #9111: `dispatch(event, origin: unknown)`, required, so `tsc` finds each caller. Suggested pieces, each its own PR:

1. **`dispatch` takes the origin; the room of a notice and the closed-tenant check read it.**
   Every wrapper forwards it: `realtime-builder.ts:358,538` (two templates, and text replacements at 101 and 173 that match the call), `closed-org-builder.ts:43`, `workflow/outbox.ts` (`createOutboxDispatcher`), `projection-builder.ts:480`, `emit/channels.ts:1175`, `scheduler-builder.ts` (`noOrigin` is there already), `workflow-builder.ts:882`, `delivery.ts`. `publishRealtime` is also called by the consumer (`channels.ts`, two places).
   The room uses the operating tenant, else the claim (`orgOf`); check that `origin.tenant` is the same value.
2. **The envelope carries the origin it is given** (`emit/channels.ts`, about line 1090).
3. **A reaction runs for the origin it is given**: `reacting(on, events, why, origin, body)` (`delivery.ts:74`), and the frames `workflow-builder.ts:900` opens. Then `within` in `delivery.ts` can go, unless a body still needs the frame; that is step 7's question.

When all three are in, `change-audited`, `observe-command` and `row-rules-without-tenant` should leave `test/behavioral/ambient-readers.txt`.
After step 6: propose how to cut step 7 in at most 15 lines (the assignment asks for it; not written yet).

## How to check
- `node file-link.mjs`, `dead-letters.mjs`, `closed-org.mjs`, `history-actors.mjs`, `delivery-relay.mjs`, `envelope-sender.mjs`, `reactor-emits.mjs`, `mixed-durability.mjs`, `consumed-fold.mjs`, `erase-closed-tenant.mjs`, `cron-tick.mjs`: each under two minutes, no Docker. For piece 1 also `realtime*.mjs` and `browser-backplane.mjs`.
- `node run.mjs tenant-links tenant-links-sharing tenant-with change-audited`: under two minutes. It fails when a partner's origin is lost.
- `repository-work.mjs` needs a Postgres; not run for #9111.
- `test/platform/hono-callers.test.ts` compares the new path with the frame, per nesting of `with` blocks. Its stub already takes the origin for `recordDurable`; `dispatch` needs the same.
- `handover-tools/tsc-file-link.sh <name> '<sed>'`: strict `tsc` on a variant of `file-link.ddd`. Paths are this machine's; 14 errors are the base's own.

## Traps
- Before a push run `observer-plan-census`, `generator-throw-census` and `typing-differential` (3 minutes) by hand: a new `throw` needs a row in the manifest, a bare `null` in a fixture an allowance. The push hook let one failing census through.
- Read the notifications (`ReadNotifications`) between steps: a review waited here for half an hour.
- `biome` needs `--colors=off`, or its output fills the context.
- The renamer gives `__name` locals their final spelling. A `__name` left in the output is one that nothing declared.
