# Worked example

One model with the core idioms. It parses with no errors or warnings, generates,
and the generated node deployable typechecks. Re-verify after editing:

```bash
bash .claude/skills/loom-model-author/references/check-example.sh             # parse
bash .claude/skills/loom-model-author/references/check-example.sh --generate  # + generate + tsc
```

What it shows:

- Default-deny auth with an OIDC block, subdomain `permissions`, named `policy` functions.
- `has crud(requires: NamedPolicy)`, `unique`, `invariant`.
- An aggregate with parts, `derived` values, a field-named `create` gated by `requires`.
- Operations with header `requires` and `when`, a `precondition`, an `emit` with backtick
  interpolation, and a whole-list replacement with `map` (on `Basket`).
- A value the caller must not choose: `AddProduct` reads the price from the catalog, and
  the api lists its routes by hand because `addLine` takes a price.
- A read through the aggregate's name, a criterion over the caller's rows, and a query handler.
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

    context Catalog has handlers {
      policy CatalogAdmin(): bool = currentUser.permissions.contains(permissions.catalogAdmin)

      aggregate Product is optimisticallyConcurrent, has crud(requires: CatalogAdmin) {
        sku: string
        name: string
        price: money
        stock: int
        unique (sku)
        invariant stockNotNegative: stock >= 0
      }

      policy {
        read Product requires true
      }

      published query PriceOf { product: Product id }
      queryHandler PriceOfHandler(q: PriceOf): money requires true {
        return Product.get(q.product).price
      }
    }

    context Ordering has handlers {
      enum OrderStatus { Draft, Submitted, Cancelled }

      policy IsAdmin(): bool = currentUser.permissions.contains(permissions.ordersAdmin)

      aggregate Order is optimisticallyConcurrent {
        buyer: string immutable
        status: OrderStatus = Draft
        placedOn: date
        contains lines: OrderLine[]

        entity OrderLine { product: Catalog.Product id, units: int, unitPrice: money }

        derived total: money = lines.sum(l => l.units * l.unitPrice)
        derived renewalDate: date = placedOn.addMonths(1)

        create(buyer: string, placedOn: date) requires buyer == currentUser.id {
        }

        // No route: the caller must not choose the price. `AddProduct` calls it.
        operation addLine(product: Catalog.Product id, units: int, unitPrice: money)
            requires buyer == currentUser.id when status == Draft {
          precondition someUnits: units > 0
          lines += OrderLine { product: product, units: units, unitPrice: unitPrice }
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

      command AddProduct { order: Order id, product: Catalog.Product id, units: int }
      commandHandler AddProduct(cmd: AddProduct) requires currentUser.id != "" {
        let price = send Catalog.PriceOf { product: cmd.product }
        let o = Order.get(cmd.order)
        o.addLine(cmd.product, cmd.units, price)
      }

      criterion Mine() of Order = this.buyer == currentUser.id
      query MyOrders { }
      queryHandler MyOrders(q: MyOrders): Order[] requires currentUser.id != "" {
        return Order.all(Mine())
      }

      valueObject ItemInput { sku: string, units: int }
      aggregate Basket is optimisticallyConcurrent {
        owner: string immutable
        contains items: BasketItem[]
        entity BasketItem { sku: string, units: int }
        create(owner: string) requires owner == currentUser.id { }
        operation setItems(items: ItemInput[]) requires owner == currentUser.id {
          this.items := items.map(i => BasketItem { sku: i.sku, units: i.units })
        }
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
  api ShopApi {
    route GET "/products" send Catalog.ListProducts
    route POST "/products" send Catalog.CreateProduct
    route GET "/orders/mine" send Ordering.MyOrders
    route GET "/orders/{id}" send Ordering.GetOrderById
    route POST "/orders" send Ordering.CreateOrder
    route POST "/orders/{order}/products" send Ordering.AddProduct
    route POST "/orders/{id}/submit" send Ordering.SubmitOrder
    route POST "/orders/{id}/cancel" send Ordering.CancelOrder
    route POST "/baskets" send Ordering.CreateBasket
    route GET "/baskets/{id}" send Ordering.GetBasketById
    route POST "/baskets/{id}/items" send Ordering.SetItems
    route POST "/baskets/{id}/clear" send Ordering.ClearBasket
  }
  deployable api {
    platform: node
    contexts: [Catalog, Ordering]
    dataSources: [catalogState, orderingState]
    serves: ShopApi
    auth: required
    port: 4000
  }
}

language ShopWords {
  term Product { plural: Products }
  term Order { plural: Orders }
  term OrderLine { plural: OrderLines }
  term Basket { plural: Baskets }
  term BasketItem { plural: BasketItems }
}
```
