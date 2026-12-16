# Worked example

One model with the core idioms. It parses with no errors or warnings, generates,
and the generated node deployable typechecks. Re-verify after editing:

```bash
bash .claude/skills/loom-model-author/references/check-example.sh             # parse
bash .claude/skills/loom-model-author/references/check-example.sh --generate  # + generate + tsc
```

What it shows:

- Default-deny auth with an OIDC block, subdomain `permissions`, named `policy` functions.
- `with crudish(requires: NamedPolicy)`, `unique`, `invariant`.
- An aggregate with parts, `derived` values, a field-named `create` gated by `requires`.
- Operations with header `requires` and `when`, a `precondition`, a whole-list
  replacement with `map`, an `emit` with backtick interpolation.
- A repository, a criterion over the caller's rows, and a query handler.
- A `shape: document` aggregate (it holds a SKU, not a cross-context `Product id`, until #5565).
- `policy { read … }` lines answering default-deny, and the storage/resource/api/deployable wiring
  with an `index:` the parser suggested.

```ddd
system Shop {
  user { id: string  role: string  permissions: string[] }

  auth {
    enforcement: denyByDefault
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
      audience: env("OIDC_AUDIENCE")
    }
  }

  subdomain Sales {
    permissions { ordersAdmin, catalogAdmin }

    context Catalog with scaffoldHandlers {
      policy CatalogAdmin(): bool = currentUser.permissions.contains(permissions.catalogAdmin)

      aggregate Product with crudish(requires: CatalogAdmin) {
        sku: string
        name: string
        price: money
        stock: int
        unique (sku)
        invariant stockNotNegative: stock >= 0
      }
      repository Products for Product { }

      policy {
        read Product requires true
      }
    }

    context Ordering with scaffoldHandlers {
      enum OrderStatus { Draft, Submitted, Cancelled }

      valueObject LineInput { product: Catalog.Product id, units: int, unitPrice: money }

      policy IsAdmin(): bool = currentUser.permissions.contains(permissions.ordersAdmin)

      aggregate Order {
        buyer: string immutable
        status: OrderStatus = Draft
        placedOn: date
        contains lines: OrderLine[]

        entity OrderLine { product: Catalog.Product id, units: int, unitPrice: money }

        derived total: money = lines.sum(l => l.units * l.unitPrice)
        derived renewalDate: date = placedOn.addMonths(1)

        create(buyer: string, placedOn: date) {
          requires buyer == currentUser.id
        }

        operation setLines(items: LineInput[]) requires buyer == currentUser.id when status == Draft {
          precondition someItems: items.count > 0
          lines := items.map(i => OrderLine { product: i.product, units: i.units, unitPrice: i.unitPrice })
        }

        operation submit() requires buyer == currentUser.id when status == Draft {
          precondition hasLines: lines.count > 0
          status := Submitted
          emit OrderSubmitted { order: id, summary: `{lines.count} lines for {buyer}` }
        }

        operation cancel() requires buyer == currentUser.id || IsAdmin() when status != Cancelled {
          status := Cancelled
        }
      }

      event OrderSubmitted { order: Order id, summary: string }

      repository Orders for Order { }
      repository Baskets for Basket { }

      criterion Mine() of Order = this.buyer == currentUser.id
      queryHandler MyOrders(): Order[] {
        requires currentUser.id != ""
        return Orders.all(Mine())
      }

      aggregate Basket {
        owner: string immutable
        contains items: BasketItem[]
        entity BasketItem { sku: string, units: int }
        create(owner: string) { requires owner == currentUser.id }
        operation clear() requires owner == currentUser.id { items := [] }
      }

      policy {
        read Order requires currentUser.id != ""
        read Basket requires currentUser.id != ""
      }
    }
  }

  storage pg { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: pg }
  resource orderingState { for: Ordering, kind: state, use: pg, index: [Order.buyer], shape: { Basket: document } }
  api ShopApi with scaffoldApi(of: Sales)
  deployable api {
    platform: node
    contexts: [Catalog, Ordering]
    dataSources: [catalogState, orderingState]
    serves: ShopApi
    auth: required
    port: 4000
  }
}
```
