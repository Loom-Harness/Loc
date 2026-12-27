# workflow placeOrder — POST /api/workflows/place_order

Starts the workflow `placeOrder` (context `Orders`).

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.

1. The writes below are checked and stored; a rule that fails refuses the whole request.

## What it writes

### Order (insert, update)

- Invariant `lines.count > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Orders.Order.rule.confirmedOrderMustHaveLines` when the request's own values break it — a body that breaks it is a bug: 500, and the response does not name the rule.
- Invariant `customerId check customerId.trim().length > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Orders.Order.rule.customerIdIsRequired` when the request's own values break it — a body that breaks it is a bug: 500, and the response does not name the rule.
- `OrderLine.productId` must name an existing `Product` row — 422 `problem.dangling-reference` otherwise.

The whole body commits in one transaction: a refusal part-way leaves none of its writes.

## Statuses

| Status | Meaning |
| --- | --- |
| 204 | No Content |
| 400 | Bad Request |
| 404 | Not Found |
| 415 | Unsupported Media Type |
| 422 | a rule refused the request (`problem.field-invalid`); a reference names no row in its scope (`problem.dangling-reference`) |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
