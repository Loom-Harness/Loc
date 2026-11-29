# D-HATCH-CONTRACT — a hand-written handler is `(record, ctx)` inside a generated wrapper

**Status:** decided by the owner, 2026-11-22.

**Question.** What does a hand-written (`extern`) command or query handler
receive, and what does the generated code around it guarantee?

**Decision.** The generated handler keeps its backend's idiomatic shape; only
the hand-written body has one shape on every backend: it takes the handler's
request and one context object, `(record, ctx)`. The request is the handler's
one declared `command` / `query` record; a handler that declares other
parameters receives them as one object keyed by name.

`ctx` reaches:

- the owning context's repositories, so tenant scope, row rules, invariants
  and audit apply to every write exactly as they do in a generated body;
- `ctx.emit`, which raises the owning context's own events;
- the caller: the `currentUser` slice of the request context (`D-CTX-SHAPE`).

It does not reach raw database access, another context's repositories,
command sends, the HTTP response, the DI container or workflow state.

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

**Enforced by:** `test/ir/plan/handler-hatch.test.ts`
