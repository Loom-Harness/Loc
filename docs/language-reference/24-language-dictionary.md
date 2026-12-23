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

## Renaming and changing a plural

A table is named after its declaration's plural, so changing a term is a schema change. `ddd migrate add` reads the old table name from the [recorded chain](../migrations.md), which notes the declaration each table holds:

- **A changed, added or removed plural** (`Persons` to `People`) records an `ALTER TABLE … RENAME`.
- **A rename step** (`migration "…" { Order -> PurchaseOrder }`) needs no term for the old name.
- **A chain that does not note its declarations** cannot tell a changed plural from a new table. The destructive gate refuses the drop and create, and names the term that keeps the table, such as `term Order { plural: Orders }`.

Routes and generated identifiers follow the term as well, so clients see a changed plural even when the data is kept.
