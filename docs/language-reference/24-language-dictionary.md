# The language dictionary

A `language` block is the model's ubiquitous-language dictionary. Each `term` names an aggregate (or part) and declares its plural.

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
