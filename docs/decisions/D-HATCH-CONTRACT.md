# D-HATCH-CONTRACT — a hand-written handler is `(record, ctx)` inside a generated wrapper

**Reference:** [ch 21 § `extern` commandHandler / queryHandler](../language-reference/21-externs.md#extern-commandhandler--queryhandler)

**Status:** decided by the owner, 2026-11-22.

**Question.** What does a hand-written (`extern`) command or query handler
receive, and what does the generated code around it guarantee?

**Decision.** The generated handler keeps its backend's idiomatic shape; only
the hand-written body has one shape on every backend: it takes the handler's
request and one context object, `(record, ctx)`. The request is the handler's
one declared `command` / `query` record; a handler that declares other
parameters receives them as one object keyed by name.

`ctx` has these members, spelled in each backend's casing:

- `repositories` — the owning context's repositories, one per repository,
  keyed by the repository's name and constructed on the handler's unit of
  work, so tenant scope, row rules, invariants and audit apply to every write
  exactly as they do in a generated body. They sit under one key, not beside
  `emit`, so a repository name can never shadow another member;
- `emit(event)` — raises the owning context's own events; the wrapper
  buffers them and dispatches them after commit. Node records a durable one in the
  unit of work, so it commits with the write it is about (`D-WRITE-TX`);
- `currentUser` — the caller (`D-CTX-SHAPE`), present exactly when the
  hosting deployable requires sign-in (`auth: required` and the system
  declares a `user`, `requiresSignIn`). Without sign-in no caller is
  resolved, so there is none to copy and the member is absent from the type,
  not null. The plan decides this (`ctx.principal`); no backend does;
- `work` (node) — the handler's unit of work, which a body passes to the generated
  operations (`D-GATED-WRITES`). Its type opens no transaction and names no other
  caller.

**On node** a command's `ctx` carries `work` as well: the value a gated function takes
([D-GATED-WRITES](D-GATED-WRITES.md)). It has no `transaction`, `as`, `apart` or
`run`, so a hand-written body cannot open a transaction, name another caller or
reach the database. Its repositories are the ones a generated body holds: a row
they answer is read-only, and a command's `save`, `insert` and `remove` take only
what a gated function returned. A query opens no transaction and raises no events, so
its `ctx` has no `work`, and its repositories have the reads alone. A hand-written
change is therefore gated like a generated one:

```ts
const order = await ctx.repositories.orders.getById(request.id);
await ctx.repositories.orders.save(await shipOrder(ctx.work, order, "DHL"));
```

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
   and writes inside it, and a store call it does not await rolls it back on node;
3. **call** — the hand-written body; an unimplemented body answers 501. A
   handler declared `T or E` returns one variant; an `error` variant (the
   step's `declaredErrors`) keeps nothing — the unit of work rolls back, no
   event is dispatched — and is answered at its mapped status as
   problem+json;
4. **commit**;
5. **events** — what `ctx.emit` raised is dispatched once the unit of work has
   committed.

A log event and a span go around the call, named by the hatch's owner key
(`Ctx.Handler`). A hand-written handler that is the one catcher of a declared
record is dispatched through the command bus like any other handler.

**The gate step reads the gates-only body.** An `extern` handler declares its
gates as a body of `requires` statements in place of `;`; the plan's gate step
lists them in order, and every backend renders the step from that list with the
renderer its bodied handlers' `requires` statements use. Node renders it; the
frozen backends refuse a gated hatch (`loom.target-frozen-unsupported`).

The facts live once in `src/ir/plan/handler-hatch.ts` (`handlerHatch`); every
backend's hand-written-handler wrapper renders them.

Every backend's wrapper reads `handlerHatch` (the census's `hatch-wrapper`
rule), and no backend reads a body's `.isolation` by property, element or
destructuring (its `isolation` rule): the plan's unit-of-work step carries the
answer as `transaction`.

**Enforced by:** `test/ir/plan/handler-hatch.test.ts`, `test/generator/hono/hatch-wrapper.test.ts`, `test/system/workflow-plan-census.test.ts`
