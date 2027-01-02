# Bike shop

A public second-hand bike shop, written while learning Loom from `docs/` only:
two node backends (`shop`, `workshop`), a public web app with a generated back
office (`web`) and an app for the mechanics (`workshopWeb`).

```bash
D="node ../../bin/cli.js"; OUT=/tmp/bikeshop
$D generate system main.ddd -o $OUT                 # names the missing hand-written file
mkdir -p $OUT/shop/sales
cp hand-written/shop/sales/*.ts $OUT/shop/sales/    # the call to the card provider
$D generate system main.ddd -o $OUT
cp -r payfake docker-compose.override.yml $OUT/     # a stand-in for the card provider
cd $OUT && docker compose up -d --build
```

Shop on :3001, workshop on :3003. Dev users: `demo-role-staff`,
`demo-role-mechanic`, `demo-role-customer` (password = name). Card tokens for the
stand-in: `declined`, `slow`, `lost`, `never`; anything else is paid.

Tests: `$D test main.ddd -o $OUT` (unit), `npx vitest run` in `$OUT/e2e`,
`npx playwright test` in `$OUT/web/e2e`.
