# 0. Introduction & notation

Loom is a declarative DSL for Domain-Driven Design. A `.ddd` source
describes a **system** of bounded contexts — aggregates, value objects,
events, repositories, projections, workflows, APIs, storage, and UI — and
the toolchain compiles it into a runnable multi-project tree wired together
as one `docker compose` stack. Five backends (TypeScript/Hono,
.NET/ASP.NET, Phoenix LiveView on plain Ecto, Python/FastAPI, Java/Spring
Boot) and six frontends (React, Vue, Svelte, Angular, Feliz F#/Fable,
Flutter) consume the same source.

This reference documents **the language surface**, feature by feature.
It is the one reference for the language ([`../language.md`](../language.md)
is its short entry page). It is not a tutorial and not a generator internals
guide — for the pipeline internals see [`../technical.md`](../technical.md).

## How to read it

The reference is **non-sequential**. Each chapter stands alone and
cross-links the others. Two ways in:

- **Answer a question** — jump straight to the chapter for the construct
  (the [README](README.md) lists the chapters).
- **Learn a surface** — read a chapter end to end; features within it are
  ordered from foundational to advanced.

## The example convention

Every feature carries **two examples**: the Loom source you write and the
target output it generates. The generated output appears in a **tabbed
picker** — choose the platform you care about; your choice follows you
across the page and across the reference.

Here is the convention itself, shown on a trivial aggregate. The same
`.ddd` declaration, lowered on three of the five backends (pick any tab — the choice sticks):

```ddd
context Catalog {
  aggregate Product is optimisticallyConcurrent {
    name: string
    price: money
  }
}
```

::: tabs backend
== node
```ts
// <context>/schema.ts — the emitted Drizzle table (excerpt)
export const product = catalogSchema.table("product", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  price: numeric("price", { precision: 19, scale: 4 }).notNull(),
  rowVersion: integer("row_version").notNull(),
});
```
== dotnet
```csharp
// <Context>/Domain/Product/Product.cs — the aggregate entity (excerpt)
public sealed class Product
{
    public ProductId Id { get; private set; }
    public string Name { get; private set; } = default!;
    public decimal Price { get; private set; } = default!;
    public int RowVersion { get; private set; } = default!;
    // …
}
```
== python
```python
# app/<context>/models.py — the SQLAlchemy row (excerpt)
class ProductRow(Base):
    __tablename__ = "product"
    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    price: Mapped[Decimal] = mapped_column(Numeric(19, 4))
    row_version: Mapped[int] = mapped_column(Integer)
```
::: end

> Every example in the reference — this one included — is sourced by
> actually running the generator, never hand-waved; see
> [`AUTHORING.md`](AUTHORING.md). (The `row_version` column is the optimistic-
> concurrency token every state-based aggregate carries.)

When a feature is backend-only (a repository query) or frontend-only (a
page primitive), only the relevant tabs appear. When backends diverge —
say TPH vs TPC table mapping — that divergence is the point, and the tabs
sit side by side so you can compare.

## Notation

- `code font` marks Loom keywords, rule names, and generated identifiers.
- A `.ddd` fence is **input** you write; a tabbed fence is **output** the
  compiler emits.
- Grammar rule names (`Aggregate`, `Operation`, `MatchExpr`) refer to
  productions in [`src/language/ddd.langium`](../../src/language/ddd.langium).
- Validator codes (`loom.bare-aggregate-in-type`) refer to diagnostics
  raised by the validators under `src/language/validators/` and
  `src/ir/validate/`.
- Each chapter opens with a front-matter callout naming the **grammar
  rules**, **validators**, and **deep-dive docs** relevant to it.

## A complete example

One context with a value, an event, entity parts, invariants, operations, a test and a criterion. A file of your own starts with the line `version 1`; the examples in this reference leave it out:

```ddd
context Sales {

    enum OrderStatus { Draft, Confirmed, Shipped, Cancelled }

    event OrderConfirmed { order: Order id, at: datetime }

    aggregate Customer is optimisticallyConcurrent, has crud {
        name: string
        email: string
        derived display: string = name
    }
    aggregate Product is optimisticallyConcurrent, has crud {
        sku: string
        price: money
        derived display: string = sku
    }

    aggregate Order is optimisticallyConcurrent {
        number: string
        customerId: Customer id
        status: OrderStatus
        placedAt: datetime
        contains lines: OrderLine[]

        derived total: money =
            lines.sum(l => l.subtotal)

        invariant lines.count > 0 when status == Confirmed

        create(number: string, customerId: Customer id, status: OrderStatus, placedAt: datetime) { }

        function isMutable(): bool = status == Draft

        operation addLine(productId: Product id, qty: int, price: money) {
            precondition isMutable()
            precondition qty > 0
            lines += OrderLine {
                productId: productId, quantity: qty, unitPrice: price
            }
        }

        operation confirm() {
            precondition isMutable()
            precondition lines.count > 0
            status := Confirmed
            emit OrderConfirmed { order: id, at: now() }
        }

        entity OrderLine {
            productId: Product id
            quantity: int
            unitPrice: money
            derived subtotal: money = unitPrice * quantity
            invariant quantity > 0
        }

        test "an empty order cannot be confirmed" {
            let o = Order.create(number: "A-1", customerId: "00000000-0000-0000-0000-000000000001", placedAt: now(), status: Draft)
            expect(o.confirm()).toThrow(precondition)
        }
    }

    criterion OrdersByNumber(number: string) of Order = this.number == number
}
```

It generates, for the order's computed total (node):

```ts
// <context>/order.ts
get total(): Decimal { return (this._lines).reduce((acc, x) => acc.plus(((l) => l.subtotal)(x)), new Decimal(0)); }
```

## Validation rules

The validator runs after parsing. Each diagnostic has a stable `loom.*` code whose prefix names its family; the wording of every message lives in [`src/diagnostics/messages/`](../../src/diagnostics/messages.ts).

| Family | What it gates | Chapter |
| --- | --- | --- |
| `loom.projection-*` | projection sources, `select`, `group by`, folds, paging | [10](10-repositories-and-queries.md#projection--the-read-model) |
| `loom.workflow-*`, `loom.applier-*`, `loom.lifecycle-*` | workflow bodies, reactors, appliers, lifecycle actions | [13](13-workflows.md), [6](06-behavior-and-statements.md) |
| `loom.policy-*`, `loom.permission-*`, `loom.field-mask-*`, `loom.auth-*`, `loom.*-gate-not-current-user`, `loom.guard-principal-without-auth` | authorization rules and gates, masking, OIDC config | [17](17-auth.md) |
| `loom.tenancy-*`, `loom.tenant-*`, `loom.removed-cross-tenant` | tenant and shared data, registry and claim wiring | [2](02-systems-and-topology.md#tenancy-using-registry) |
| `loom.migration-*`, `loom.rename-*`, `loom.backfill-*`, `loom.unique-*` | `migration` steps, destructive changes, `unique (…)` | [2](02-systems-and-topology.md#migration--recording-data-changes), [3](03-domain-modeling.md#unique---the-set-level-invariant) |
| `loom.handler-*`, `loom.command-handler-*`, `loom.query-handler-*`, `loom.route-send-record`, `loom.extern-*` | handler contracts, `api` routes, extern pairing | [14](14-apis-storage-resources-channels.md#api), [21](21-externs.md) |
| `loom.criterion-*`, `loom.retrieval-*`, `loom.find-*`, `loom.findall-*` | criteria, retrievals, the queryable subset | [10](10-repositories-and-queries.md) |
| `loom.union-*`, `loom.payload-*`, `loom.generic-*`, `loom.match-*` | unions, payload records, `paged`, `match` | [9](09-payloads-and-unions.md), [5](05-expressions.md#ternary--match) |
| `loom.channel*`, `loom.reactor-*`, `loom.relay-*`, `loom.timer-*` | channels, reactors, timers | [14](14-apis-storage-resources-channels.md#channel--channelsource), [13](13-workflows.md) |
| `loom.resource-*`, `loom.datasource-*`, `loom.file-*`, `loom.config-*`, `loom.index-suggestion` | resources, storage, `File` fields, index advice | [14](14-apis-storage-resources-channels.md) |
| `loom.seed-*` | seed rows | [23](23-domain-services-and-seeds.md) |
| `loom.macro-*`, `loom.unknown-macro`, `loom.scaffold-*`, `loom.softdelete-*`, `loom.capability-*`, `loom.stamp-*`, `loom.filter-*`, `loom.ignoring-clause-placement` | macros, capabilities, filters, stamps, `ignoring` | [11](11-capabilities-filters-stamps.md), [22](22-macros.md) |
| `loom.abstract-*`, `loom.extends-*`, `loom.tph-*`, `loom.polymorphic-*` | inheritance and table layout | [8](08-inheritance-and-polymorphism.md) |
| `loom.intrinsic-*`, `loom.duration-*`, `loom.interp-*`, `loom.ternary-*`, `loom.call-arg-*`, `loom.construction-*`, `loom.unknown-*`, `loom.bare-collection-accessor`, `loom.user-visible-concat` | expression typing, calls, construction, names and members | [5](05-expressions.md), [7](07-invariants-derived-functions.md) |
| `loom.function-*`, `loom.entity-field-*`, `loom.duplicate-*` | functions, entity-typed fields, duplicate names | [7](07-invariants-derived-functions.md#function--a-pure-helper), [3](03-domain-modeling.md) |
| `loom.ui-*`, `loom.page-primitive*`, `loom.store-*`, `loom.datagrid-*`, `loom.chart-*`, `loom.table-*`, `loom.a11y-*`, `loom.slot-*`, `loom.component-*`, `loom.action-*`, `loom.missing-effect-marker`, `loom.match-await*`, `loom.feliz-*`, `loom.flutter-*`, `loom.heex-*`, `loom.frontend-*` | pages, primitives, stores, components, per-frontend limits | [15](15-ui-pages-structure.md), [16](16-ui-walker-primitives.md) |
| `loom.e2e-*`, `loom.test-*`, `loom.context-test-unsupported` | test placement and e2e bodies | [18](18-testing.md) |
| `loom.domain-service-*` | domain-service purity and reads | [23](23-domain-services-and-seeds.md#domainservice--a-stateless-calculator) |
| `loom.provenanced-*`, `loom.audit-*`, `loom.correlation-*` | provenance, audit trails, correlation keys | [20](20-observability-provenance.md), [13](13-workflows.md) |
| `loom.platform-*`, `loom.vanilla-*`, `loom.*-unsupported` | the model parses but the selected target cannot emit it | [`../generators.md`](../generators.md), [`../platforms.md`](../platforms.md) |

## The pipeline, in one breath

Every feature in this reference is a slice through the same ten-phase,
strictly one-directional compiler. Knowing the shape helps you predict
*where* a feature shows up in the output:

```
.ddd → ① parse → ② macro expand → ③ scope/link → ④ AST validate → ⑤ lower
     → ⑥ enrich → ⑦ IR validate → ⑧ per-platform codegen → ⑨ system compose → ⑩ write
```

- **Phases ①–④** are the *language* surface — syntax, names, AST-level
  rules. Chapters 1–9 mostly live here. Macros (`with …`, `scaffold`)
  expand in phase ② — they emit final AST, so `unfold` ejects real source.
- **Phase ⑤–⑦** lower the AST to the platform-neutral, fully-resolved
  **Loom IR** (`src/ir/types/loom-ir.ts`). Every name carries a kind,
  every expression a type. Backends never re-resolve.
- **Phase ⑧** is where the tabs diverge: each backend/frontend turns the
  *same* IR into its own source. This is what the per-platform examples
  capture.
- **Phase ⑨–⑩** compose the deployables into a stack and write the tree.

The full walk-through is in [`../technical.md`](../technical.md). You do
not need it to use the language — but it explains why the same `.ddd`
produces structurally compatible output across five backends and six
frontends.
