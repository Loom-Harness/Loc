# D-HATCH-CONTRACT — a hand-written handler is `(record, ctx)` inside a generated wrapper

**Status:** decided by the owner, 2026-11-22.

**Question.** What does a hand-written (`extern`) command or query handler
receive, and what does the generated code around it guarantee?

**Decision.** The generated handler keeps its backend's idiomatic shape; only
the hand-written body has one shape on every backend: it takes the handler's
request and one context object, `(record, ctx)`. The request is the handler's
one declared `command` / `query` record; a handler that declares other
parameters receives them as one object keyed by name.

`ctx` has exactly three members, spelled in each backend's casing:

- `repositories` — the owning context's repositories, one per repository,
  keyed by the repository's name and constructed on the handler's unit of
  work, so tenant scope, row rules, invariants and audit apply to every write
  exactly as they do in a generated body. They sit under one key, not beside
  `emit`, so a repository name can never shadow another member;
- `emit(event)` — raises the owning context's own events; the wrapper
  buffers them and dispatches them after commit;
- `currentUser` — the caller (`D-CTX-SHAPE`), present exactly when the
  hosting deployable requires sign-in (`auth: required` and the system
  declares a `user`, `requiresSignIn`). Without sign-in no caller is
  resolved, so there is none to copy and the member is absent from the type,
  not null. The plan decides this (`ctx.principal`); no backend does.

It does not reach raw database access (the repositories are the only handle
on the unit of work), another context's repositories, command sends (no bus
or mediator), the HTTP response (the wrapper answers from the body's return),
the DI container (`ctx` is a plain value built per call, never the service
provider) or workflow state.

The generated wrapper runs, in order:

1. **gates** — the handler's `requires` gates, checked against the caller
   before anything else;
2. **unit of work** — the transaction `bodyIsolation` gives the handler: a
   command handler holds one, a query handler none; the hand-written body reads
   and writes inside it;
3. **call** — the hand-written body; an unimplemented body answers 501, and a
   declared error answer keeps nothing (the unit of work rolls back);
4. **commit**;
5. **events** — what `ctx.emit` raised is dispatched once the unit of work has
   committed.

A log event and a span go around the call, named by the hatch's owner key
(`Ctx.Handler`). A hand-written handler that is the one catcher of a declared
record is dispatched through the command bus like any other handler.

**The gate step is a slot.** A handler cannot declare a gate yet: the gates-only
`extern` body that carries one is a later language change. The plan's gate step
is in the step list now, with an empty list of gates, and every backend renders
the step from that list with the renderer its bodied handlers' `requires`
statements use. A unit test with a synthetic gate proves the step on each
backend. When handlers can declare gates, only the list fills; no wrapper
changes.

The facts live once in `src/ir/plan/handler-hatch.ts` (`handlerHatch`); every
backend's hand-written-handler wrapper renders them.

Every backend's wrapper reads `handlerHatch` (the census's `hatch-wrapper`
rule), and no backend reads a body's `.isolation` by property, element or
destructuring (its `isolation` rule): the plan's unit-of-work step carries the
answer as `transaction`.

**Enforced by:** `test/ir/plan/handler-hatch.test.ts`, `test/system/workflow-plan-census.test.ts`
