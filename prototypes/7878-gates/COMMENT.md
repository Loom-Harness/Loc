## Step 9 prototype: two ways to make a gated operation impossible to run without its gate (ARCHB9)

**Recommendation: (b), generated functions like `shipOrder(caller, order, "DHL")` over a read-only row.** The other option, (a), passes a proof to the operation. Its weakness decides it: the compiler does not catch a proof made for another order (that fails only when it runs), or one used after the order has changed (that simply runs). In (b) neither can be written, and the domain class stays as it is. Both work on a booted app and cost about the same.

**The problem.** The check on who may ship an order sits in each caller, and nothing forces a caller to have it. A hand-written handler that forgets it compiles and answers 200 (#8101):

```ts
const order = await orders.getById(request.order);
order.ship(request.carrier);          // today: nobody asked who the caller is
await orders.save(order);
```

**The model** (one operation; the prototype has four, plus a gated create):

```ddd
aggregate Order {
  code: string
  create(code: string) requires currentUser.role == agent { code := code }
  operation ship(carrier: string) requires currentUser.role == agent && code != "hold" { … }
}
```

### (a) The operation takes a proof

Generated:

```ts
// order.gates.ts: `Checked` is not exported, so only this file can make a proof
export function mayShipOrder(caller: SignedIn, order: Order): MayShipOrder {
  const currentUser = caller.user;
  if (!(…role === "agent" && order.code !== "hold")) throw new ForbiddenError(…);
  return new Checked("ship", order, undefined);
}
// order.ts: the domain class changes
public ship(allowed: MayShipOrder, carrier: string): void {
  allowed.on(this);                   // throws if the proof is for another row
  …
```

Hand-written handler:

```ts
const order = await orders.getById(request.order);
const allowed = mayShipOrder(caller, order);
order.ship(allowed, request.carrier);
await orders.save(order);
```

### (b) A generated function, and a loaded row with no operations

Generated:

```ts
// order.gates.ts: the domain class does not change
export type LoadedOrder = Loaded<Omit<Order, "ship" | "archive" | …>>;
export function shipOrder(caller: SignedIn, order: LoadedOrder | NewOrder, carrier: string): void {
  mayShipOrder(caller, order);        // the same check, throws 403
  writable(order).ship(carrier);
}
```

Hand-written handler:

```ts
const order = await orders.getById(request.order);
shipOrder(caller, order, request.carrier);
await orders.save(order);
```

### Creates are the same in both

```ts
const order = newOrder(caller, { code });   // checks the create gate, then builds the row
await orders.insert(order);                 // takes only that; `save` takes only a loaded row
```

### What the compiler catches

| Mistake in a hand-written handler | (a) proof | (b) function |
|---|---|---|
| Runs `ship` without its gate | refused | refused |
| Inserts or saves an order that skipped the create gate | refused | refused |
| Passes a hand-made or anonymous caller | refused | refused |
| Uses another operation's proof, or a hand-made one | refused | cannot be written |
| Checks one order, ships another | **compiles**, throws when it runs | cannot be written |
| Checks, changes the order, then ships on the old check | **compiles and runs** | cannot be written: checked at the call |
| Checks `discount 5`, runs `discount 50` | refused, because the proof carries the arguments | cannot be written |
| Changes a row with an operation that has no gate, in a read-only handler | **compiles** | `order.reopen()` refused; `reopenOrder(order)` compiles |

### What was measured

| | (a) proof | (b) function |
|---|---|---|
| This app: 2,694 code lines today | +87 | +74 |
| Gates modules over all 320 corpus models (964,000 generated lines) | 9,675 lines, 1.0% | 11,765 lines, 1.2% |
| Per aggregate that has a gate (123 of 608) | 25 lines | 27 lines |

- **Booted on Postgres**: today, (a) and (b) side by side, 51 recorded results each (statuses and stored rows) through routes, a command handler, a workflow and the hand-written handler. 48 are the same. The other 3 are the hand-written handler, which ships for anyone today and answers 403 in both spellings.
- **The checks can fail.** With one gate line removed from the gates module, 10 results through the generated entry points change in both apps. With the type marks removed, 7 compile cases go red.

### Costs of (b)

- **Some gates are checked twice.** A route must answer 403 before it compares versions (409) or looks for the row (404). So the generated route calls `mayShipOrder(caller, order)` early, and `shipOrder` checks again. For most gates that is a comparison in memory; I did not measure it. A gate with `exists` would run its query twice (see below). If a hand-written handler leaves out the early call, the act is still gated, but a refused caller can see 404 or 409 instead of 403. (a) does not have this problem.
- **Every operation becomes a function**, with or without a gate (`reopenOrder(order)`), so a loaded row is read-only with no exceptions.

(a) has its own cost: every unit test of the model that calls a gated operation needs a proof, and the domain class imports authorization types.

### Not covered yet

What I expect for each is judgement, not something I built.

| Gap | In the corpus | Does (b) carry over? |
|---|---|---|
| Generic update (`crudish`) | 54 of 147 gated operations | **Needs its own shape.** Its gate reads merged values, and some checks depend on which fields were sent |
| `remove` | 50 gated deletes | **Small shape of its own**, like `insert`: the store takes only the result of the gate (the design note above did this by hand) |
| Event-sourced aggregates | none with a gate | Operations: probably unchanged. Create: node refuses a gate there today (`loom.target-unsupported`), so there is no hole to close. *(Corrected: I first wrote that the gate runs inside the creation fold.)* |
| Gates that query the database (`requires exists …`) | 12 of 263 gated operations, creates and deletes | Same shape, but `async` and with a database handle. The prototype's output for these would not compile. A forgotten `await` is a new mistake to guard against; in (a) the compiler would catch it |

Also open, in both options:
- **Deliberate ways round it**: a cast, or a caller made with `principalScope({ … })`. The generator can refuse that import in generated code, but not in a hand-written file. In (b), `if (order instanceof Order)` also gives the operations back without a cast.
- **Reactors** were not in the booted app. That a reaction skips the create gate, and is judged by the others as the system user, was checked on the generated module only.
- **MikroORM**, the second database adapter, was not tried. The corpus gates modules were generated and counted, not compiled.
- **The call sites were rewritten by a script** after generation, to stay out of files other lanes own. The real change has to go into the route, handler and workflow builders; I have not estimated that.

### What the prototype's method does not show

Added after an independent review; I checked each point against the code.

- The model has no reactor, although its header comment names one.
- The script gives every body its own caller, always with a null tenant. So "a body cannot make a caller" is not shown.
- Only calls that are a whole statement were rewritten, not value-returning operations or operations inside an expression.
- Abstract aggregates and `can_<op>` probes were not tried.
- In (b) as shown here, a list field can still be changed in place: `order.tags.push("x")`.
- One review point does not hold: with MikroORM a change is *not* written without `save`, because its repository builds a separate domain object.

A second pass on the same branch closes most of these for the option the owner chose; see `prototypes/7878-gates/RESULTS.md`. The raw numbers are in `measurements.txt` beside it.

### Decision for the owner

**Use (b) for gated operations in step 9?** I recommend yes, on one condition: the generic update, `remove`, event-sourced aggregates and `exists` gates are designed before the step starts.

Branch: `claude/archb9-gate-proof-prototype` (no PR), start at `prototypes/7878-gates/README.md`.

---
_Generated by [Claude Code](https://claude.ai/code)_
