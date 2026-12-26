# Wholesale

A multi-tenant app for wholesale companies on `platform: node` and React with
`shadcn`: customers, price lists, orders that need approval, stock in several
warehouses, invoices and monthly closing.

It shows tenancy with memberships and roles, row rules, `mask unless`, a value
object, contained parts, workflows with a timer and `send`, events between
contexts, projections and a dashboard, file upload, soft delete, change audit,
`pages(of: …)` beside three hand-written pages, one hand-written handler,
`test e2e` blocks and a recorded schema change.

```bash
ddd scaffold examples/wholesale/main.ddd -o out          # writes the handler stub
cp examples/wholesale/import-count-handler-impl.ts out/server/stock/
ddd generate system examples/wholesale/main.ddd -o out
cd out && docker compose up --build
```

Sign in as `demo-role-owner` (the password is the user name); there is one such
user per role.
