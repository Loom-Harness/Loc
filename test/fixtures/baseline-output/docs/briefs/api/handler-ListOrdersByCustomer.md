# handler ListOrdersByCustomer — GET /api/orders/by_customer/{customerId}

Runs the handler `ListOrdersByCustomer` (context `Orders`) that api `SalesApi` routes here.

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.


## Statuses

| Status | Meaning |
| --- | --- |
| 200 | OK |
| 400 | Bad Request |
| 404 | Not Found |
| 422 | Unprocessable Entity |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
