# Handover: called operations and part operations (#5179)

## Heads

| Piece | Branch | State |
|---|---|---|
| A. A called operation's `requires` is judged at the call | `claude/called-operation-gates` | built, pushed, ready for its review |
| B. Operations declared on a part | none yet | designed, not started |

A stands on `claude/field-rules-everywhere` at 3d93c3b87 with main at 064882e77 merged in.
Merge the last fix round of that branch before A goes into a train.
B goes on top of A. No PR is open for either.

## A: how it works

- `src/ir/enrich/called-gates.ts` places the gates of every operation another body of its row
  calls. Where the call always happens and the gate reads nothing the body has changed, the
  gate joins the caller's leading `requires` (`calledOp` on the statement). Everywhere else the
  call is marked (`called.judged`). A `create` always judges at the call.
- `called.readsCaller` hands the caller to an operation that reads them, however deep.
- `can o.op()` answers a gate that leads. One judged at the call, or one that reads an argument
  or another row, is not known to it: `loom.called-operation-gate-not-in-can` (a suggestion).
- On node a judged call goes through `<op>$called`, which checks the gate and runs the operation
  (`calledMethod`, `src/generator/typescript/emit/aggregate.ts`).
- Refused: `loom.called-operation-gate-invalid` (a gate at the call, or a called `when`, that
  uses `exists`; an event-sourced `create` that calls an operation which asks about the caller)
  and `loom.operation-call-placement` (a call from a `when`, `requires`, `function`, `stamp`, …).
- Frozen targets refuse the shape: `call:gatedOperation@body`.
- The attack sweep judges a write per field (`WriteGates.fields`, `src/conformance/sweep-facts.ts`).

Known limits: the gates of one call stay together, so if one of them has to be judged at the
call, all are. `rateLimited` on a called operation is not counted.

## B: what to build

The note and its update are comments on #5179. `requires` is allowed, `emit` is refused.

- Grammar: a rule `PartOperation` with its own row in `src/language/callable-sites.ts`, so that
  `private`, `extern` and `rateLimited` are refused with a reason for parts.
- `EntityPartIR.operations`, lowered in `lowerEntityPart` (`src/ir/lower/lower-members.ts`).
- The call `l.change(q)` lowers today to a `method-call` whose `receiverType` is the part. It needs
  a resolved call kind that carries the part and `called`, so that the plans need no lookup.
- `called-gates.ts` treats a part operation as a callee whose row is the receiver. A gate over the
  part can lead only for a single part reached by its path; a reference (`lines.get(id)`) answers
  404 first, so its gate is judged at the call. A gate over the caller alone can lead in both.
- Follow the call in `part-writes.ts`, `lost-parts.ts`, `walked-lists.ts`, `mask-flow.ts`
  (`callOperation`), `mask-gates.ts` (`operationOf`) and `mask-scope.ts`.
- Node: a method keyed by a symbol of the file, as `assign$` is for a direct write.
- Invariants run once, at the end of the root's body.

## Traps

- The full unit suite takes about two hours on 4 cores (recorded weights: 20 500 s).
- Do not edit `src/` while it runs, and run `npx tsc -b` before anything that uses `bin/cli.js`.
- `test/behavioral` needs its own `npm ci`. MikroORM needs `DATABASE_URL` and a Postgres.
- A new optional IR member needs a line in `test/system/ir-types-optional/`; a new diagnostic
  needs a firing fixture, a line in `diagnostic-firing-table-keys.txt`, and a docs anchor.
