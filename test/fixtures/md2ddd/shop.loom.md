---
loom: 1
system: Shop
---

# Shop

A small shop. Customers build orders from the catalog; a clerk confirms them.
This file is the whole model: the prose is documentation, the code is Loom.

## Requirements

### `requirement US-001` A customer can place an order
- `type: UserStory`
- `status: InProgress`

### `requirement AC-001 parent US-001` An order is confirmed only with a line
- `type: AcceptanceCriteria`

## `subdomain Sales`

### `context Orders`

Orders owns the order lifecycle, from draft to confirmed.

#### `enum OrderStatus`
- `Draft` — still being edited by the customer
- `Confirmed` — accepted by a clerk
- `Cancelled`

#### `event OrderConfirmed`
- `order: Order id`
- `at: datetime`

#### `aggregate Order has crud`

An order collects lines and moves through its lifecycle.

| Access | Field | Type | Default | Description |
|---|---|---|---|---|
| | `customerId` | `string` | | Who placed it |
| `protected` | `status` | `OrderStatus` | `Draft` | Set only by operations |
| | `placedAt` | `datetime` | | |

- `contains lines: OrderLine[]` — the lines, saved with the order
- `invariant confirmedHasLines: lines.count > 0 when status == Confirmed`

Confirming moves a draft forward and tells the rest of the system:

```loom
operation confirm() {
    precondition onlyDrafts: status == Draft
    precondition hasLines: lines.count > 0
    status := Confirmed
    emit OrderConfirmed { order: id, at: now() }
}
operation cancel() when status == Draft { status := Cancelled }
```

##### `entity OrderLine`
- `productId: string`
- `quantity: int`
- `invariant positive: quantity > 0`

#### ``

The default repository; `findAll` is derived.
