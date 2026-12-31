# D-FORM-BINDS-ACTION — a form's fields are its route's record, minus the values the call gives

**Reference:** [ch 16 § The form family — `CreateForm`, `OperationForm`, `WorkflowForm`, `DestroyForm`](../language-reference/16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform)

**Status:** design ruling behind the shipped form family (`CreateForm` /
`OperationForm` / `DestroyForm` / `WorkflowForm`; behaviour in
[`language-reference/16-ui-walker-primitives.md`](../language-reference/16-ui-walker-primitives.md)).

**Decision.**
- A form binds a write of an api, and the write's input is the record its route
  sends. **The form shows the fields of that record, and a value given in the
  call is sent and not asked.**

  ```ddd
  command AddOrderLine { id: Order id, product: Product id, qty: int }
  route POST "/orders/{id}/add_line" send Orders.AddOrderLine

  OperationForm { SalesApi.addOrderLine(id: id) }                    // asks for product and qty
  OperationForm { SalesApi.addOrderLine(id: id, product: row.id) }   // asks for qty
  OperationForm { SalesApi.shipOrder(id: id) }                       // a generated operation: the same
  ```

- `OperationForm` and `DestroyForm` take nothing from the page by itself: the
  record they write to is a value the call gives. A generated operation or
  destroy is sent to its record's address, so its `id` is always given.
- The fields never depend on what the handler's body does. A hand-written
  command has the form a generated operation has.
- There is no fallback that walks the aggregate's fields, and no per-form
  `hide:` / `reorder:` / `fields:` override. A different shape is a different
  record.
- What an aggregate adds (the prefill, a hidden masked field, `If-Match`) comes
  from the record the write names, by field name and type.
- Forms are kind-specific primitives, not one generic `Form`; they differ in what
  happens after the write. There is no `CommandForm`.
- Forms submit through the generated API client, never a raw fetch, and server
  422 errors land in the same form error bag as client errors.

**Why.** The form and the route read the same record, so they cannot drift, and
one more statement in a handler cannot break a page. A silent `id` made the same
line mean another record on another page. A kind-specific primitive lets the
validator reject a mis-bound kind. One client means auth, base URL, `urlStyle`
and error parsing live in one place; one error bag means one render path.

**Enforced by:** `test/generator/react/form-of-routed-write.test.ts`
