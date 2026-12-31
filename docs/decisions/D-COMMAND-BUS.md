# D-COMMAND-BUS — a command or query record has one handler, decided once

**Reference:** [ch 13 § `send`](../language-reference/13-workflows.md#send)

**Status:** decided by the owner, 2026-11-16 (rulings 130, 153, 264–281 on the
transaction-scoping design).

**Question.** A request is a declared `command` or `query` record.  Which
handler catches it, and how does a route, a workflow or a test reach that
handler on each of the five backends?

**Decision.** A record has exactly one handler: a `commandHandler` /
`queryHandler` whose only parameter is that record, or a workflow `create`
whose only parameter is that command record.  The plan's `handlerFor`
(`src/ir/plan/command-bus.ts`) states which; `handlersOf` lists every
candidate so the validator refuses none and several, and `busEntries` lists a
context's dispatched records in declaration order.  A handler of the other
kind is not a candidate.

Each backend renders the dispatch generated and statically typed, in its own
idiom, so the generated project's compiler checks it; no backend looks a
handler up by name or reflection at run time.  A frozen backend also emits one
bus over a context's records (`src/generator/_workflow/command-bus.ts`).  Node
emits none: a sender imports the `dispatch<Record>` it calls, and a function
nothing calls checks nothing.

A record nothing catches is a contract record and legal.  Sending it is refused
in the model, from a route (`loom.route-send-handler`) and from a workflow's
`create` or `on` (`loom.workflow-send-handler`); a timer reaches a workflow
through its event, so its sends stand in those two.  Every handler takes `(record, ctx)`: `ctx` is one parameter on
all five backends, carrying the principal and the transaction handle, and
later work widens `ctx`, never a handler signature.

A route, a workflow `send` and a test call a handler only through its
`dispatch<Record>` function, so a later change of the handler shape touches
the dispatch bodies and the handler emitters only.  The history reader and the
workflow-instance reader are read functions that both a derived route and a
handler body call; they are not handlers and stay direct.

**Rationale.** Which handler catches a record is a decision, not a style: two
backends resolving it differently would send the same request to different
code.

**Proof.** `test/ir/plan/command-bus.test.ts` covers a command, a query, a
workflow create, a record with no handler, one with two, and a handler of the
wrong kind.  The `command-bus` rule of
`test/system/workflow-plan-census.test.ts` fails when a backend picks a handler
out of a context's handler list itself; each backend's remaining lookup is a
deferred waiver that the route-`send` change deletes.  On node every route and
workflow that sends a record imports its `dispatch<Record>` from
`<context>/dispatch.ts`; deleting the function fails the generated project's
`tsc` at each sender (`corpus-tsc-build`), and
`test/generator/node-command-bus.test.ts` holds that an uncaught record is
refused from each place a workflow sends.  Python's (`app/application/<context>_bus.py`) overloads `send` per
record, matches each record's class and ends in `assert_never`; deleting a case
fails `mypy --strict` (`corpus-python-build` over `send-routes`).  Java's request records implement a sealed
`<Context>Request`, and `<Context>Bus.send` is a pattern `switch` over it plus one
overload per record; a missing case fails `javac` (`corpus-java-build` over
`send-routes`).  .NET's bus is the Mediator source generator, which reports a request
with no handler only when it is sent, so each dispatched request record carries a
compile-time binding to its handler class (a type argument constrained to the
record's handler interface); a missing handler fails `dotnet build`
(`corpus-dotnet-build` over `send-routes`).  Elixir's `<Context>.Bus.dispatch/2` takes a
request tagged by its record and has one clause per entry, each calling the record's
`Dispatch` function, so a missing one fails `mix compile --warnings-as-errors`
(`corpus-elixir-build` over `send-routes`).

**Enforced by:** `test/ir/plan/command-bus.test.ts`, `test/generator/_workflow/command-bus.test.ts`, `test/generator/node-command-bus.test.ts`, `test/generator/python-command-bus.test.ts`, `test/generator/java-command-bus.test.ts`, `test/generator/dotnet-command-bus.test.ts`, `test/generator/elixir-command-bus.test.ts`, `test/system/workflow-plan-census.test.ts`
