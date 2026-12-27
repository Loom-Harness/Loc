# Loom — the language

Loom is a language for **Domain-Driven Design**. A `.ddd` file describes a system: its
bounded contexts, what each one stores and does, the APIs and pages that serve it, and the
deployables that run it. The compiler generates the backends, frontends and database
migrations from it. A file of your own starts with the line `version 1`; the examples on
these pages leave it out.

```ddd
context Sales {
    aggregate Customer has crud {
        name: string
        email: string
        derived display: string = name
    }
}
```

The node backend generates, among the rest, the routes for it:

```ts
// GET  /api/customer        list
// GET  /api/customer/{id}   read
// POST /api/customer        create
```

**The reference is [`language-reference/`](language-reference/README.md).** It is the one
place each construct is described, with the model you write and the code it generates.

| To look up | Read |
|---|---|
| Notation, a complete example, what each diagnostic family gates | [0. Introduction](language-reference/00-introduction.md) |
| Comments, identifiers, keywords, literals, `import` | [1. Lexical structure](language-reference/01-lexical-structure.md) |
| `system`, `subdomain`, `context`, `deployable`, tenancy | [2. Systems and topology](language-reference/02-systems-and-topology.md) |
| Aggregates, value objects, entity parts, events, fields, access, sensitivity | [3. Domain modeling](language-reference/03-domain-modeling.md) |
| Types, `money`, `Money`, `X id`, collections, absence | [4. The type system](language-reference/04-type-system.md) |
| Operators, null narrowing, collection operators, interpolation | [5. Expressions](language-reference/05-expressions.md) |
| Operations, `create`, `destroy`, statements, guards | [6. Behavior and statements](language-reference/06-behavior-and-statements.md) |
| `invariant`, `derived`, `function`, the prelude | [7. Invariants, derived fields, functions](language-reference/07-invariants-derived-functions.md) |
| `abstract`, `extends`, table layout | [8. Inheritance](language-reference/08-inheritance-and-polymorphism.md) |
| `payload`, `command`, `query`, unions | [9. Payloads and unions](language-reference/09-payloads-and-unions.md) |
| Reads, criteria, retrievals, projections | [10. Repositories and queries](language-reference/10-repositories-and-queries.md) |
| `capability`, `filter`, `stamp` | [11. Capabilities](language-reference/11-capabilities-filters-stamps.md) |
| Workflows and reactors | [13. Workflows](language-reference/13-workflows.md) |
| `api`, `storage`, `resource`, `channel` | [14. APIs, storage, resources, channels](language-reference/14-apis-storage-resources-channels.md) |
| `ui`, `page`, `component`, state, actions | [15. UI structure](language-reference/15-ui-pages-structure.md) |
| Page primitives and forms | [16. UI primitives](language-reference/16-ui-walker-primitives.md) |
| Login, permissions, policies, row rules, masks | [17. Authentication and authorization](language-reference/17-auth.md) |
| `test` and `test e2e` | [18. Testing](language-reference/18-testing.md) |
| Requirements and traceability | [19. Requirements](language-reference/19-requirements-traceability.md) |
| Observability and provenance | [20. Observability and provenance](language-reference/20-observability-provenance.md) |
| Hand-written code | [21. Externs](language-reference/21-externs.md) |
| Macros and `scaffold` | [22. Macros](language-reference/22-macros.md) |
| Domain services and seed data | [23. Domain services and seeds](language-reference/23-domain-services-and-seeds.md) |

See also: [`how-do-i.md`](how-do-i.md) for what to use for a task,
[`target-language.md`](target-language.md) for where the language is heading,
[`technical.md`](technical.md) for the compiler and [`tools.md`](tools.md) for the CLI.
