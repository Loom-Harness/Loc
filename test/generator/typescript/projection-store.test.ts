// The folded-projection row store (`projection-store-builder.ts`): its rows are
// read and written in `host/projection-store.ts` and nowhere else.
//
// These are absence and import checks, which no compile or booted tier can
// observe: an app whose route module queries a table itself still compiles and
// answers the same bytes.  What the store does is proved by the fold corpus
// cases and their wire goldens.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const FIXTURE = fs.readFileSync(
  path.resolve(__dirname, "../../e2e/fixtures/ts-build/fold-tenant-scoped.ddd"),
  "utf8",
);

const files = await generateSystemFiles(FIXTURE);
const file = (suffix: string): string => {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no generated ${suffix}`);
  return hit[1];
};

describe("folded-projection store", () => {
  it("the projections module holds no table and no query", () => {
    const module = file("host/projections.ts");
    expect(module).toContain("openTotals(");
    expect(module).not.toMatch(/from "[^"]*schema"/);
    expect(module).not.toMatch(/\.(select|insert|update|delete|execute|transaction)\(/);
    expect(module).not.toContain("NodePgDatabase");
  });

  it("only a store module opens the queryable handle", () => {
    const importers = [...files]
      .filter(([p, text]) => p.endsWith(".ts") && /\bsqlOf\b/.test(text))
      .map(([p]) => p.replace(/^.*?\/(?=host|platform)/, ""))
      .sort();
    expect(importers).toEqual(["host/projection-store.ts", "platform/store.ts"]);
  });

  it("a store takes a scope exactly when its rows carry a tenant", () => {
    const store = file("host/projection-store.ts");
    expect(store).toContain("export function openTotals(db: Db, within: PrincipalScope)");
    expect(store).toContain("export function openBookings(db: Db)");
  });
});
