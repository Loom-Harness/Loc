# Customer.create — POST /api/customers

Creates one `Customer` row (context `Customers`) from the request body and answers `201 { id }` with its new id.

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.

1. The writes below are checked and stored; a rule that fails refuses the whole request.

## What it writes

### Customer (insert)

- Invariant `username != email` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.usernameMustDifferFromEmail`.
- Invariant `username.matches("^[a-z][a-z0-9_]*$")` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.usernameMustBeLowercaseStartingWithLetter`.
- Invariant `username check username.length >= 3 and username.length <= 32` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.usernameMustBeThreeToThirtyTwoCharacters`.
- Invariant `email check email.matches("^[^@]+@[^@]+\\.[^@]+$") and email.length <= 120` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.emailMustBeValid`.
- Invariant `age check age >= 18 and age <= 150` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Customers.Customer.rule.customerMustBeAnAdultOfRealisticAge`.

The row and its reference checks commit in one transaction.

## Statuses

| Status | Meaning |
| --- | --- |
| 201 | Created |
| 400 | Bad Request |
| 415 | Unsupported Media Type |
| 422 | a rule refused the request (`problem.field-invalid`) |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
