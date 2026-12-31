# D-MASK-FLOW — a mask follows the value, and `exposed(…)` is the only way out

**Reference:** [ch 17 § `mask unless`](../language-reference/17-auth.md#mask-unless--field-read-redaction), [ch 03 § What `internal` and `secret` promise](../language-reference/03-domain-modeling.md#what-internal-and-secret-promise)

**Status:** PINNED (owner rulings on `exposed(…)`, 2026-12-22, and on predicates that pick rows and on refusals, 2026-12-26).

**Decision.** A field declared `mask unless <predicate>` protects its value, not
only the place it is stored. One pass, `src/ir/enrich/mask-flow.ts`, says which
masks a value was computed from. Every place a value can go then does one of
two things with them: it **applies** the predicate (redacts the value, or gates
the request with 403), or the model is **refused** (`loom.mask-flow`). The
labels are computed when asked for and are never stored on the IR.

Who receives the value decides what a gate is worth:

- **The caller of this request** (a result, an error): `requires <predicate>`,
  or a branch on it, admits the value. A branch means what it says, so one on an
  optional claim must ask for the claim as well
  ([docs/auth.md](../auth.md#where-a-masked-value-flows--the-visibility-taint)).
- **Somebody who reads it later or elsewhere** (a stored field, an event, a
  mailer, a port, a `send`): the caller's own right does not help. Only a target
  that carries the same masks accepts the value.

**A predicate that decides which rows a caller gets** reads a masked field only
through `exposed(…)`; otherwise it is refused at compile time, on every target.
It covers every such predicate: a capability `filter`, a policy rule's `when` and
`where`, and an `exists` in one, where a masked field of the other aggregate
counts too.  Comparing with the caller's own claim is no exception.  A rule that
holds only for callers the mask admits is.  A field that a generated predicate
reads (the tenant field, the owner field of `own`) cannot be masked at all, and
the error names the rule.  A read whose own `where` or `sort:` names the field is
another matter: there the caller asks, and answers to a 403.

```ddd
desk: string mask unless currentUser.role == admin
policy { allow local on Memo as m where exposed(m.desk) == currentUser.desk }
```

```ts
// generated (node) — the rule in the query; `exposed` leaves no trace
eq(schema.memos.desk, whose(use).desk)
```

**A refusal that a masked value decides** needs the caller held to the mask, by
the body's own `requires` or by the gate the compiler adds to a masked write, or
the read written `exposed(…)`; otherwise it is refused at compile time (owner,
26 December 2026). It covers preconditions, gates, `when`, declared errors,
value-object rules, invariants, and a row or a part not found by a masked key. A `secret` key is refused for every caller. A caller who
sees the outcome finds the value by trying. What can still be inferred is listed
under [what a mask does not promise](../auth.md#where-a-masked-value-flows--the-visibility-taint):
the effects of a branch, hand-written code, a rule tightened after rows were
stored, and a computation that fails.

```ddd
invariant aboveCost: price >= exposed(cost)   // without `exposed`: loom.mask-flow
```

**One request is one body.** What a caller sent is followed through everything
one request runs: a handler or a workflow is read like one body with the operations,
domain services, `create` bodies, stamps and sent commands it reaches. A masked field
they write it into takes the gate, on the operation where one alone writes it, else on
the handler or workflow. A query in the request that filters or sorts by a field written
earlier in it carries what was written. `exposed(…)` around what the caller sent, in the
condition of a handler's or a workflow's `if`, accepts that the caller chooses between
calls, and no value. What is stored in one request and copied in a later one is
not followed ([what a mask does not promise](../auth.md#where-a-masked-value-flows--the-visibility-taint)).

`exposed(expr)` accepts one value at the one place it is written. It warns on
every build (`loom.mask-exposed`), renders as plain parentheses, and is refused
where it accepts nothing (`loom.mask-exposed-nothing`). There is no field
modifier that opens a field everywhere.

The full table of exits is in
[Where a masked value flows](../auth.md#where-a-masked-value-flows--the-visibility-taint).

```ddd
aggregate Contact {
  email: string mask unless currentUser.role == hr
  create(email: string) { }
}
query Echo { id: Contact id }
queryHandler Echo(q: Echo): string {
  let contact = Contact.get(q.id)
  return exposed(contact.email)      // without `exposed`: loom.mask-flow
}
```

```ddd
api PeopleApi has routes(of: People) { route GET "/contacts/{id}/email" send Hr.Echo }
```

```ts
// generated (node) — the route; `exposed` leaves no trace
return answer(c, contact.email, 200);
```

**Why.** A mask that only nulls a response field is bypassed by copying the
value. With `pay: int mask unless currentUser.role == hr`, an operation
`note := pay` puts the salary in an unmasked field that every reader of the row
gets; a result, a comparison, an event or an email does the same. Asking where a
value came from answers all of these with one analysis.

Each called body has one summary while it is read: what its arguments carry, what it
answers, what decided that it runs, and what it writes. It is read again until none of
them grows, so a body that calls itself is followed like any other.

**Rejected.**

- *A check per position* (one for sorts, one for projections, one for handler
  results, …). A new way out of a body had no check until somebody added one.
- *A modifier on the masked field* that lets it out. It opens the field at every
  exit, when the author meant one.
- *The opt-out on the receiving field.* A mailer, a port or a plain `int` result
  has no field to mark.
- *A 403 on every read a filter or a rule shapes.* It refuses exactly the callers
  the rule was written for, and the author finds out at run time.
- *Leaving a rule's outcome alone.* It stops no unprivileged write, but a caller
  who may set `price` finds a masked `cost` through `invariant price >= cost` in a
  few calls. The author now writes that down, or gates the operation.

**Enforced by:** `test/ir/mask-answers.test.ts`, `test/ir/mask-branch-claims.test.ts`, `test/ir/mask-stores.test.ts`, `test/ir/mask-projections.test.ts`, `test/ir/mask-gates.test.ts`, `test/ir/mask-row-predicates.test.ts`, `test/ir/mask-refusals.test.ts`, `test/ir/mask-calls.test.ts`, `test/ir/mask-requests.test.ts`, `test/system/rule-flow.test.ts`, `test/system/mask-point-census.test.ts`
