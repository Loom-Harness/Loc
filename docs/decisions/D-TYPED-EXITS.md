# D-TYPED-EXITS — on node, a handler route answers only serialized values and scalars

**Reference:** none — the layout of the generated node serializers; what a response carries does not change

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
subdomain Hr {
  permissions { salaryUnmask }
  context People {
    aggregate Person is optimisticallyConcurrent {
      name: string
      salary: money mask unless currentUser.permissions.contains(permissions.salaryUnmask)
    }
  }
}
```

```ts
// generated (node) — people/person.wire.ts
export function personWire(person: Person, currentUser: User | null) {
  return wire({ id: person.id as string, name: person.name, salary: currentUser !== null && ((currentUser.permissions).includes("hr.salaryUnmask")) ? person.salary.toFixed(4, Decimal.ROUND_HALF_EVEN) : null, rowVersion: person.rowVersion });
}

/** Every field in full, for the audit trail: `answer()` does not take it. */
export function personSnapshot(person: Person) {
  return snapshot({ id: person.id as string, name: person.name, salary: person.salary.toFixed(4, Decimal.ROUND_HALF_EVEN), rowVersion: person.rowVersion });
}
```

**The exit.** A route answers a success through the kit's
`answer(c, body, status)`, or `answerEmpty(c, status)` when there is none, and a
declared error through `answerProblem(c, status, body)`. `answer` takes a
`Wire<T>` or a scalar; a list, a page or a union arm is built with `wireList`,
`wirePage` or `wireArm`, which keep the mark. A route that answers a domain
object, a snapshot or a hand-built object does not compile in the generated
project.

This holds whoever wrote the body. A hand-written (`extern`) handler returns
domain values, and its generated route serializes them.

```ts
// generated (node) — routes.ts; `viewer` is the signed-in user, or null
return answer(c, wirePage(result, (item) => personWire(item, viewer)), 200);
```

A value object's `secret` field is in the schema that requests and responses
share, and never in a response. `answers(schema)` (`platform/write-only.ts`) is
that schema as a response has it.

**What the door promises.** It promises that a serializer ran. It does not check
the fields inside a serializer: those come from the generator, one expression
per field.

**Why.** With the domain object and the response the same type, a route that
answers `person`, or its unmasked wire form, compiles and sends `salary` to a
caller the mask refuses. The serializer is the one place a mask is applied to an
aggregate. As a pure function with one expression per field, the `null` is
visible in its type, and a full copy cannot be mistaken for a response.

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
