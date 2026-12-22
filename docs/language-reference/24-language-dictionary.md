# The language dictionary

A `language` block is the model's ubiquitous-language dictionary. Each `term` names a declaration and declares its plural.

Generated names never inflect by rule. A name is exposed under its declared plural when the dictionary has one, and otherwise exactly as written: `aggregate Box` with no term is `/box` and `listBox`.

A term can name an aggregate, a part, a workflow or a projection; an aggregate a capability declares (`CategoryShare`); and, under `urlStyle: resource`, an operation, whose route segment is its plural. An aggregate with no declared plural is read through `<Aggregate>Repository` in generated code.

```ddd
language Sales {
  term Person {
    plural: People
    description: "Someone who places or receives orders."
  }
  term Order { plural: Orders }
}
```

## term

Properties are `key: value` inside `{}`:

| key | value | meaning |
|---|---|---|
| `plural` | bare name | the plural every generated identifier and route path uses (`ListPeople`, `/people`) |
| `description` | string | the term's definition |

Unknown keys, repeated terms and mis-shaped values are errors (`loom.language-term-*`).

## Renaming

A rename step (`migration "…" { Order -> PurchaseOrder }`) reads the old table name from the old name's term. Keep `term Order { plural: Orders }` in the dictionary while `ddd migrate add` records the rename; without it the diff looks for a table named `order`, and the destructive gate refuses the resulting drop and create.
