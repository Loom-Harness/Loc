---
name: loom-model-author
description: How to WRITE a Loom model (`.ddd`), as opposed to developing the compiler. Use this whenever the task is to author, port or translate a system into Loom — "model X in Loom", "port eShop / RealWorld / this codebase to Loom", a porting spike or mission, "write the .ddd for …", "is X expressible in Loom?", "why does my model not parse", or judging whether something is a language gap. Reach for it even when the user only says "try Loom on this system" or "how would this look in Loom". It gives the authoring loop (sketch → `ddd parse` → classify each refusal → idiom table → only then call it a gap), a "coming from X" idiom table, the list of known open gaps so they are not rediscovered, and the findings template. NOT for changing the compiler, grammar, emitters or validators — that is `language-feature-developer`.
---

# Loom model author

The repo's `CLAUDE.md` and the other skills are written for people who change the
compiler. This one is for an agent who writes Loom: a port, a spike, a sample, a
customer model. Most of what you need is not in `CLAUDE.md`.

Four porting spikes (Meetings, eShop, RealWorld, IDDD; `spikes/*/FINDINGS.md`)
showed the same pattern: every spike that followed the loop below found that its
refusals were real; every wrong "gap" came from skipping it. The compiler is the
best teacher you have (IDDD learned the whole authorization model from one pass
of default-deny errors), so compile early and often.

## The loop

1. **Sketch the domain, not the source code.** Aggregates are consistency
   boundaries; parts (`contains x: Part[]` + `entity Part { … }`) live inside one.
   Rules become `invariant` (always true), `when` (state gate), `precondition`
   (argument check), `requires` (who may). Do not port the source's repositories,
   DTOs, controllers or handlers one-to-one: Loom derives them.
2. **Parse after every few lines.** `node bin/cli.js parse model.ddd` (run
   `npx tsc -b` once first in a fresh checkout). Fix errors before adding more.
3. **Classify every refusal** before you work around it:
   - **Knowledge** — the construct exists under another name. Check
     `references/idioms.md` first, then `docs/how-do-i.md`, `docs/stdlib.md`,
     `docs/capabilities.md`. Most misses are here.
   - **Decision** — the compiler asks you to choose (default-deny auth, a
     tenancy stance, an index). Answer it; do not silence it.
   - **Known gap** — listed in `references/before-a-gap.md`. Use the workaround
     there and cite the issue; do not re-file it.
   - **New gap** — only after the checklist in `references/before-a-gap.md`.
     Record the exact diagnostic and the two spellings you tried.
   - **Misleading** — the message sent you the wrong way. Note it; that is a
     finding too.
4. **Generate and typecheck.** `node bin/cli.js generate system model.ddd -o out`,
   then in `out/<deployable>`: `npm install && npx tsc --noEmit`. Target node
   (`platform: node`); other backends are frozen.
5. **Concurrency pass.** The compiler does not do this one for you. For each
   aggregate, ask what happens when two requests change the same row at once, and
   answer it in the model ("Two writers at once" below).
6. **Intent pass.** A model can parse clean, pass its tests and still be a bad system.
   Answer the five questions in "What the compiler cannot ask" below.
7. **Idiomatic pass.** Re-read the model against the idiom table: named policies
   instead of inline role checks, criteria instead of ad-hoc filters, derived
   values instead of stored copies, one `when` per transition.
8. **Write findings** with `references/findings-template.md`, and show the user the model
   with its assumptions.

## Where to look, in order

| Question | Read |
| --- | --- |
| "How do I …" | `docs/how-do-i.md` |
| A function on a string, date, list, money | `docs/stdlib.md` (authoritative for what exists today) |
| `is …` capabilities (optimisticallyConcurrent, timestamped, attributed, softDeletable, tenantOwned) | `docs/capabilities.md` |
| Who may call what; row visibility; masks | `docs/auth.md` |
| Workflows, sagas, timers | `docs/workflow.md`, `examples/timers.ddd` |
| Records, `T or E`, paging | `docs/payloads.md` |
| Tenancy | `docs/tenancy.md` |
| Complete working models | `examples/*.ddd`, `test/fixtures/corpus/*.ddd` (grep them for a keyword) |
| Where the language is going | `docs/target-language.md` — **direction only**. A row marked "coming" does not parse today; do not write it. |

`docs/language.md` is long; for a topic, the topic docs and the corpus are
quicker to read.

MCP tools (`src/tools/`): `loom_validate`, `loom_hover` and `loom_quickfix` on the
refused line often name the construct you were looking for.

## The worked example

`references/worked-example.md` is one model that uses the core idioms (policies,
permissions, `when`/`requires`, parts, derived values, an event, a criterion and
query handler, a document aggregate, the OIDC block and the wiring). It parses,
generates and typechecks on node. Copy its shape rather than starting blank.

## Rules that bite on the first compile

- `requires` and `when` go in the operation **header**:
  `operation submit() requires buyer == currentUser.id when status == Draft { … }`.
- A `create` takes field-named parameters and its body holds only
  `requires` / `precondition` / `emit` / `let` (no assignments, no list
  parameters, no named creates on state aggregates — #5809).
- Read an aggregate through its own name (`Order.get(id)`, `Order.all(ForBuyer(x))`); there is no `repository` declaration to write.
- `auth { enforcement: denyByDefault }` needs an `oidc { issuer: …, clientId: …, audience: … }` block.
  Under default-deny every route needs a `requires` or a `policy { read X requires … }` line;
  the errors list each one — answer them, they are the authorization design.
- Value objects and `function`s go at file top level or in a context, not directly in `system { }`.
- String interpolation uses backticks: `` `{x}` ``. `"${x}"` is a literal string.
- A `shape: document` (or event-sourced) aggregate cannot hold an `X id` into **another
  context** unless the field says `unchecked` (`product: Catalog.Product id unchecked`): the
  save-time "may the caller read it" probe exists only on relational saves (#5565). The same
  marker is the legal spelling for an `X id` into a context another deployable or storage hosts.
  An `unchecked` id is stored as given (no probe, no FK, may dangle) and following it types as
  `X?`. Don't use it on a same-context id (warning); there the default `X id` is the guarantee.

## What the compiler cannot ask

The compiler checks what the model says, not what it leaves out. Do this pass before you
show a model to anyone, a quick demo included.

1. **Who may call each action?** Start every model with `enforcement: denyByDefault`; the
   compiler then lists each route without an answer. Never write a bare `has crud`: use
   `has crud(requires: NamedPolicy)`. What only a reaction calls says
   `requires currentUser.isSystem`.
2. **Which inputs does the system already know?** A price, a total, an owner or a status
   is not the caller's to send. Look it up ("A value the caller must not choose" below),
   compare it (`requires customer == currentUser.id`), or give it a default.
3. **Can every state be reached and left?** For each enum value of a status, name the
   operation that sets it and the one that leaves it, or say it is final. Remove a value
   nothing sets.
4. **What should each event change elsewhere?** For each event, go through the other
   contexts and say what happens there, also when the answer is "nothing".
5. **What did you assume?** List every answer above that the user did not give.

**Ask or assume.** Ask when a wrong guess changes the domain (does an order reserve stock,
may a placed order be cancelled). Otherwise take the safe answer and list it. Show the
list right under the model, one line each, the riskiest first:

```markdown
**Assumed, please check**
- Only the customer who made an order may change it.
- An order cannot be cancelled once placed.
- Placing an order does not change stock.
```

An empty list usually means the pass was skipped.

### A value the caller must not choose

Two generated doors are open by default, and usually nothing warns about either:

**An operation's parameters.** `has routes(of: …)` gives every public operation a route that
takes all of them, so `addLine(…, unitPrice: money)` lets the caller set the price. A safe
handler on a route of its own leaves that door open. Route the handler **at the operation's
own path** (`/<plural>/{id}/<operation>`): a route you write replaces the generated one.

```ddd
command AddProduct { id: Order id, product: Catalog.Product id, units: int }
commandHandler AddProduct(cmd: AddProduct) requires currentUser.id != "" {
  let price = send Catalog.PriceOf { product: cmd.product }
  let o = Order.get(cmd.id)
  o.addLine(cmd.product, cmd.units, price)
}
api ShopApi has routes(of: Sales) {
  route POST "/orders/{id}/add_line" send Ordering.AddProduct
}
```

In one context the handler reads it directly: `Product.get(cmd.product).price`. An operation
body cannot load another aggregate, and a handler cannot call a `private` operation. With
`has pages` the generated Detail page breaks on the replaced route (#9062); there, start a
workflow that reads the price, or do not store it on the line. `internal operation` (#3844)
will replace all of this.

**The fields of `has crud`.** `has crud` is for a simple record: plain fields, nothing to
protect (a product, a category, an address book entry). Its `update` writes every plain
field, so a client can set `status: Confirmed` or a `balance` without going through
`confirm()` or `debit()`. Two ways out:

- **One or two such fields: `protected status: OrderStatus = Draft`.** Clients read it, no
  `create` or `update` takes it, and only an operation that assigns it changes it.
- **Most fields move by operations: no `has crud`.** Write the `create` and the operations.

A field that a rule fills by itself is `stamped`, with its rule beside it
(`stamped filedAt: datetime  stamp onCreate { filedAt := now() }`): no operation may assign it.

```ddd
aggregate Product is optimisticallyConcurrent, has crud(requires: CatalogAdmin) {
  sku: string
  price: money
}
aggregate Order is optimisticallyConcurrent {
  buyer: string
  protected status: OrderStatus = Draft
  create(buyer: string) requires buyer == currentUser.id { }
  operation confirm() requires buyer == currentUser.id when status == Draft { status := Confirmed }
}
```

`loom.update-gate-suggestion` finds some of these mistakes, not all: say `protected` yourself.
Write `immutable` only on a field that never changes after creation; an operation that
assigns one is an error (`loom.assign-to-immutable`).

Then **check the contract**: read the request schemas in `out/contracts/<deployable>.openapi.json`
and look for a field the caller should not send. The full model is in
`references/worked-example.md`.

## Two writers at once

A save without `is optimisticallyConcurrent` is last-write-wins: the second of two
overlapping requests overwrites the first, both answer success, and **no diagnostic
says so**. This is the author's decision, not a compiler gap; do not file it as one.

- **Write `is optimisticallyConcurrent` on every row-stored aggregate that is changed
  after it is created**, last in its `is` list. A stale save then answers 409.
- It is **required** when an operation computes from what it read: `count := count + 1`,
  a list it extends, a `when` on a status, an `invariant` over the written fields, or
  a load and save in an `extern` handler.
- Leave it out only when losing the earlier write is fine (a "last seen" time, a
  preference), and say so in a comment above the aggregate.
- Say who handles the 409. A reaction is retried by the outbox. An HTTP caller has to
  send the request again.

```ddd
aggregate Run is optimisticallyConcurrent {
  open: int = 0
  operation taskDone() requires Works() { open := open - 1 }
}
```

**Prove it.** A `test e2e` that calls one step after another can pass with and without the
capability. When a rule depends on what was read, start the generated app, send the
competing requests together, and check the stored result, not only the status codes.
In one measured model 49 of 50 runs hung under simultaneous requests without the
capability, and none with it.

## One rule, one transaction

An `emit` plus a reaction commits in two transactions: the second one runs later and is
retried until it succeeds. Two `send`s in one workflow block commit together.

| The follow-up | Write |
| --- | --- |
| Belongs to the same rule, in the same database (a task is done, its run moves on) | One workflow that `send`s both commands |
| Is another context's or module's business (an order is placed, a report updates) | `emit` and a reaction: a failure there does not refuse the order |
| Calls something outside (mail, payment, a worker) | `emit` and a reaction that makes the call |

```ddd
workflow Finish {
  create(task: Task id) {
    let t = Task.get(task)
    send TaskDoneRun { id: t.run }   // the shared row first, in every workflow
    send FinishTask { id: task }
  }
}
```

- The choice changes behaviour. In one transaction a failing follow-up refuses the whole
  request, and a lost version race reaches the caller as a 409. A reaction is retried.
- **Change shared rows in the same order everywhere.** If finishing changes the task and
  then its run, while cancelling changes the run and then its tasks, two requests can
  wait for each other and the database refuses one (a deadlock). No diagnostic says so.
  Pick one order, usually the row that most workflows share first, and keep it.

## When to stop

Stop and report when the remaining refusals are all known or new gaps with
recorded diagnostics, the model generates, the generated deployable
typechecks, every aggregate has an answer for two writers at once, and the assumptions
are listed for the user. Do not paper over a gap with an `extern` unless the task asks for a
running system; say in findings which `extern`s stand in for which gap.
