## Step 9 prototype: two ways to make a gated operation impossible to run without its gate (ARCHB9)

**Recommendation: (b), generated functions like `shipOrder(caller, order, "DHL")` over a read-only row.** Both spellings work, cost about the same, and give the same answers as today on a booted app. (b) leaves fewer ways to get it wrong, and the domain class stays as it is.

**The problem.** The check on who may ship an order sits in each caller, and nothing forces a caller to have it. A hand-written handler that forgets it compiles and answers 200:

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

- **Some gates are checked twice.** A route must answer 403 before it compares versions (409) or looks for the row (404). So the generated route calls `mayShipOrder(caller, order)` early, and `shipOrder` checks again. If a hand-written handler leaves out the early call, the act is still gated, but a refused caller can see 404 or 409 instead of 403. (a) does not have this problem.
- **Operations without a gate become functions too** (`reopenOrder(order)`), so that a loaded row has none.

(a) has its own cost: every unit test of the model that calls a gated operation needs a proof, and the domain class imports authorization types.

### Not covered by either

- **Deliberate ways round it**: a cast, or a caller made with `principalScope({ … })`. The generator can refuse that import in generated code, but not in a hand-written file. In (b), `if (order instanceof Order)` also gives the operations back without a cast.
- **The generic update** (`crudish`): 54 of the 147 gated operations in the corpus. Its gate reads merged values and some checks depend on which fields were sent. The biggest open piece.
- **Event-sourced aggregates**: no corpus model has one with a gate, so nothing shows how it should look.
- **`remove`**: not built here; the design note above prototyped it by hand. The second database adapter (MikroORM) was not tried.
- **Reactors**: not in the booted app. That a reaction skips the create gate, and is judged by the others as the system user, was checked on the generated module only.
- **The call sites were rewritten by a script** after generation, to stay out of files other lanes own. The real change has to go into the route, handler and workflow builders; I have not estimated that.

### Decision for the owner

**Use (b) for gated operations in step 9?** I recommend yes, with the generic update designed before the step starts.

Branch: `claude/archb9-gate-proof-prototype` (no PR), start at `prototypes/7878-gates/README.md`.

---
_Generated by [Claude Code](https://claude.ai/code)_
