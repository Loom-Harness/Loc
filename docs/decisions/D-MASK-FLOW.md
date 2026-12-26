# D-MASK-FLOW — a mask follows the value, and `exposed(…)` is the only way out

**Reference:** [ch 17 § `mask unless`](../language-reference/17-auth.md#mask-unless--field-read-redaction), [ch 03 § What `internal` and `secret` promise](../language-reference/03-domain-modeling.md#what-internal-and-secret-promise)

**Status:** PINNED (owner rulings on `exposed(…)`, 2026-12-22, and on predicates that pick rows, 2026-12-26).

**Decision.** A field declared `mask unless <predicate>` protects its value, not
only the place it is stored. One pass, `src/ir/enrich/mask-flow.ts`, says which
masks a value was computed from. Every place a value can go then does one of
two things with them: it **applies** the predicate (redacts the value, or gates
the request with 403), or the model is **refused** (`loom.mask-flow`). The
labels are computed when asked for and are never stored on the IR.

Who receives the value decides what a gate is worth:

- **The caller of this request** (a result, an error): `requires <predicate>`,
  or a branch on it, admits the value.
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
queryHandler Echo(id: Contact id): string {
  let contact = Contact.get(id)
  return exposed(contact.email)      // without `exposed`: loom.mask-flow
}
```

```ddd
api PeopleApi has routes(of: People) { route GET "/contacts/{id}/email" -> Hr.Echo }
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

**Rejected.**

- *A check per position* (one for sorts, one for projections, one for handler
  results, …). A new way out of a body had no check until somebody added one.
- *A modifier on the masked field* that lets it out. It opens the field at every
  exit, when the author meant one.
- *The opt-out on the receiving field.* A mailer, a port or a plain `int` result
  has no field to mark.
- *A 403 on every read a filter or a rule shapes.* It refuses exactly the callers
  the rule was written for, and the author finds out at run time.
- *Refusing rules that depend on a masked value.* A caller who may set `price`
  can learn about a masked `cost` through `invariant price >= cost`, but
  refusing such rules would stop every unprivileged write. This is a documented
  limit: [what a mask does not promise](../auth.md#where-a-masked-value-flows--the-visibility-taint).

**Enforced by:** `test/ir/mask-answers.test.ts`, `test/ir/mask-stores.test.ts`, `test/ir/mask-projections.test.ts`, `test/ir/mask-gates.test.ts`, `test/ir/mask-row-predicates.test.ts`, `test/system/mask-point-census.test.ts`
