# Customer.update — POST /api/customers/{id}/update

Runs the operation `update` on one `Customer` row (context `Customers`), loaded by the path's id, and saves the row.

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.

1. Load the row by id through the read scope — 404 `problem.not-found` when it is missing or outside the caller's scope.
2. `If-Match`, when sent, names the stored version — 409 `problem.version-conflict` when stale, 400 `problem.malformed-if-match` when malformed.
3. The writes below are checked and stored; a rule that fails refuses the whole request.

## Request

`update` is a **merge patch**: every body field is optional.

- A field the body leaves out keeps its stored value.
- A field present in the body replaces the stored value.
- The merged row is what the rules below are checked against.

## What it writes

### Customer (update)

- Invariant `username != email` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.usernameMustDifferFromEmail`.
- Invariant `username.matches("^[a-z][a-z0-9_]*$")` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.usernameMustBeLowercaseStartingWithLetter`.
- Invariant `username check username.length >= 3 and username.length <= 32` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.usernameMustBeThreeToThirtyTwoCharacters`.
- Invariant `email check email.matches("^[^@]+@[^@]+\\.[^@]+$") and email.length <= 120` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.emailMustBeValid`.
- Invariant `age check age >= 18 and age <= 150` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.customerMustBeAnAdultOfRealisticAge`.

The row and its reference checks commit in one transaction.

## Concurrency

- `If-Match` is optional.  Absent or `*`: no client check, but the save is still guarded on the version the row was loaded at, so a write that loses a race answers 409.
- Accepted forms: `"3"`, `W/"3"`, `3`.  Anything else: 400 `problem.malformed-if-match`.
- A version other than the stored one: 409 `problem.version-conflict`.

## Statuses

| Status | Meaning |
| --- | --- |
| 204 | No Content |
| 400 | `If-Match` is malformed (`problem.malformed-if-match`) |
| 404 | no such row in the caller's scope (`problem.not-found`) |
| 409 | the row changed since the client read it (`problem.version-conflict`) |
| 415 | Unsupported Media Type |
| 422 | a rule refused the request (`problem.field-invalid`) |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
