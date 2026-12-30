# Product.create — POST /api/products

Creates one `Product` row (context `Products`) from the request body and answers `201 { id }` with its new id.

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.

1. The writes below are checked and stored; a rule that fails refuses the whole request.

## What it writes

### Product (insert)

- Invariant `sku.trim().length > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Products.Product.rule.skuIsRequired`.
- Invariant `sku check sku.matches("^[A-Z0-9][A-Z0-9-]*$") and sku.length <= 40` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Products.Product.rule.skuMustBeUpToFortyUppercaseLettersDigitsOrDashes`.

The row and its reference checks commit in one transaction.

## Statuses

| Status | Meaning |
| --- | --- |
| 201 | Created |
| 400 | Bad Request |
| 415 | Unsupported Media Type |
| 422 | a rule refused the request (`problem.field-invalid`) |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
