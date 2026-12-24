# D-TYPED-EXITS — on node, a handler route answers only serialized values and scalars

**Status:** PINNED (node).

**Decision.** In a generated node app each aggregate has one serializer module,
`<context>/<aggregate>.wire.ts`, with pure functions:

- `<agg>Wire(root)` — the response. When the aggregate has a mask it is
  `<agg>Wire(root, currentUser)`, and each masked field is one expression that
  chooses between the value and `null`. No object is built and then edited.
- `<agg>Snapshot(root)` — for an aggregate with a mask: every field in full, for
  the audit trail.

The results carry type marks from the kit (`platform/wire.ts`): `Wire<T>` for a
response and `Snapshot<T>` for a full copy. An aggregate with no mask has only
`<agg>Wire(root)`. Only a serializer module
(`*.wire.ts`, `record-wires.ts`) may import the functions that make them; the
generator fails on any other importer.

```ddd
aggregate Person {
  name: string
  salary: money mask unless currentUser.permissions.contains(permissions.salaryUnmask)
  create(name: string, salary: money) { }
}
```

```ts
// generated (node) — hr/person.wire.ts
export function personWire(root: Person, currentUser: User | null) {
  return wire({ id: root.id as string, name: root.name, salary: currentUser !== null && ((currentUser.permissions).includes("people.salaryUnmask")) ? root.salary.toFixed(4, Decimal.ROUND_HALF_EVEN) : null });
}

/** Every field in full, for the audit trail: `answer()` does not take it. */
export function personSnapshot(root: Person) {
  return snapshot({ id: root.id as string, name: root.name, salary: root.salary.toFixed(4, Decimal.ROUND_HALF_EVEN) });
}
```

**The exit.** A handler route and an aggregate read route answer a success
through the kit's `answer(c, body, status)`, `answerEmpty(c, status)` for none.
`answer` takes a `Wire<T>` or a scalar; a list, a page or a union arm is built
with `wireList`, `wirePage` or `wireArm`, which keep the mark. A route that
answers a domain object, a snapshot or a hand-built object does not compile in
the generated project.

```ts
// generated (node) — routes.ts
return answer(httpCtx, wirePage(result, (e) => personWire(e, __maskUser)), 200);
```

The history, audit-trail and workflow-instance reads, the refusals
(`application/problem+json`) and the platform routes (health, sign-in, files)
write their responses with hono's own `c.json` / `c.body`.

**What the door promises.** It promises that a serializer ran. It does not check
the fields inside a serializer: those come from the generator, one expression
per field.

**Why.** The serializer is the one place a mask is applied to an aggregate. As a
pure function with one expression per field, the `null` is visible in its type,
and a full copy cannot be mistaken for a response.

**Rejected.**

- *A second method that edits the unmasked object.* The unmasked form and the
  response had the same type.
- *A `unique symbol` as the mark.* Object spread keeps a symbol key, so
  `{ ...wire, salary: raw }` would still compile. The mark is a private class
  member.
- *One serializer module for all aggregates.* Two branches that each add an
  aggregate would edit the same file.

- *A check on types only, with `c.json` still the normal way out.* Forgetting
  the check would compile.

**Enforced by:** `test/generator/typescript/serializer-module-imports.test.ts`, `test/kit/node-wire.test.ts`
