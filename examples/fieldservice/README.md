# Field service

An app for heating companies: customers, sites with equipment, contracts, planned
visits, visit reports with photos and a signature, van stock, invoices.

```bash
node bin/cli.js scaffold examples/fieldservice/main.ddd -o out
cp -r examples/fieldservice/extern/. out/        # the two hand-written files
node bin/cli.js generate system examples/fieldservice/main.ddd -o out
cd out && docker compose up --build
```

Sign in at http://localhost:3001 as `demo-role-office`, `demo-role-mechanic` or
`demo-role-customer` (the password is the user name). `demo-other` belongs to a
second company.
