# Briefs — Acme / api

One page per unit of work this deployable serves: what it must check, in which
order, what it writes and how each refusal answers.  Generated from the model;
the statuses are the reference contract's (`contracts/*.openapi.json`).

The deployable serves that contract at `/openapi.json`, behind the same token as
`/metrics`.

- [Product.create](Product.create.md)
- [Product.destroy](Product.destroy.md)
- [Product.update](Product.update.md)
- [Order.create](Order.create.md)
- [Order.destroy](Order.destroy.md)
- [Order.addLine](Order.addLine.md)
- [Order.confirm](Order.confirm.md)
- [Order.update](Order.update.md)
- [workflow placeOrder](workflow-placeOrder.md)
- [Customer.create](Customer.create.md)
- [Customer.destroy](Customer.destroy.md)
- [Customer.update](Customer.update.md)
- [handler ListOrdersByCustomer](handler-ListOrdersByCustomer.md)
