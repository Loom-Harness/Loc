# Order.create — POST /api/orders

Creates one `Order` row (context `Orders`) from the request body and answers `201 { id }` with its new id.

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.

1. The writes below are checked and stored; a rule that fails refuses the whole request.

## What it writes

### Order (insert)

- Invariant `lines.count > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Orders.Order.rule.confirmedOrderMustHaveLines`.
- Invariant `customerId check customerId.trim().length > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Orders.Order.rule.customerIdIsRequired`.
- `OrderLine.productId` must name an existing `Product` row — 422 `problem.dangling-reference` otherwise.

The row and its reference checks commit in one transaction.

## Statuses

| Status | Meaning |
| --- | --- |
| 201 | Created |
| 400 | Bad Request |
| 415 | Unsupported Media Type |
| 422 | a rule refused the request (`problem.field-invalid`); a reference names no row in its scope (`problem.dangling-reference`) |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
