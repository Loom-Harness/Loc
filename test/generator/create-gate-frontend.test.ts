// Create-gate — Phoenix/vanilla + frontend scaffold (DEBT-09).
//
// A non-constructible aggregate (`!isConstructible`: no `create` /`crud`,
// and an invariant the create input can't satisfy) used to keep its create
// surface on Phoenix and on the frontends (the scaffold always emitted a
// `<Agg>New` page + a list "New" button).  Both now suppress it, matching the
// Hono/.NET backends (create-gate.test.ts): on vanilla Phoenix only a
// constructible aggregate's changeset carries a `change_create/1`.
//
// `Product` (crud) is constructible and keeps its create surface;
// `Ledger` (managed `balance` + `invariant balance >= 0`, built only via its
// `adjust` op) is non-constructible.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

const DOMAIN = `
    aggregate Product has crud { sku: string  price: decimal }
    aggregate Ledger {
      balance: decimal managed
      invariant balance >= 0
      operation adjust(delta: decimal) { balance := balance + delta }
    }
   `;

const reactSys = `
system Demo {
  subdomain Shop { context Catalog has handlers {${DOMAIN}
  } }
  api ShopApi has routes(of: Shop)
  ui Admin has scaffold(subdomains: [Shop], api: [ShopApi]) { }
  storage loomDb { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: loomDb }
  deployable api { platform: node, contexts: [Catalog], dataSources: [catalogState], serves: ShopApi, port: 3000 }
  deployable web { platform: web design: mantine, targets: api, ui: Admin { ShopApi: api }, port: 3001 }
}`;

const phoenixSys = `
system Demo {
  subdomain Shop { context Catalog has handlers {${DOMAIN}
  } }
  api ShopApi has routes(of: Shop)
  ui Admin has scaffold(subdomains: [Shop], api: [ShopApi]) { }
  storage loomDb { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: loomDb }
  deployable app { platform: elixir design: coreComponents, contexts: [Catalog], dataSources: [catalogState], serves: ShopApi, ui: Admin { ShopApi: app }, port: 4000 }
}`;

const has = (files: Map<string, string>, re: RegExp): boolean =>
  [...files.keys()].some((k) => re.test(k));
const file = (files: Map<string, string>, re: RegExp): string =>
  [...files.entries()].find(([p]) => re.test(p))?.[1] ?? "";

describe("create gate — frontend scaffold (DEBT-09)", () => {
  it("React: the constructible aggregate keeps its New page + list button", async () => {
    const files = await generateSystemFiles(withPlurals(reactSys));
    expect(has(files, /products\/new\.tsx$/)).toBe(true);
    expect(file(files, /products\/list\.tsx$/)).toContain("products-list-create");
  });

  it("React: the non-constructible aggregate drops its New page + list button", async () => {
    const files = await generateSystemFiles(withPlurals(reactSys));
    expect(has(files, /ledgers\/new\.tsx$/)).toBe(false);
    const list = file(files, /ledgers\/list\.tsx$/);
    expect(list).not.toContain("ledgers-list-create");
    // The list page itself still exists (read surface is unaffected).
    expect(list).not.toBe("");
  });
});

describe("create gate — Phoenix/vanilla (DEBT-09)", () => {
  it("emits a change_create changeset for the constructible aggregate only", async () => {
    const files = await generateSystemFiles(withPlurals(phoenixSys));
    // The constructible aggregate's changeset carries the create builder …
    expect(file(files, /product_changeset\.ex$/)).toContain("def change_create");
    // … the non-constructible one does not.
    expect(file(files, /ledger_changeset\.ex$/)).not.toContain("def change_create");
    // Ledger's own mutating operation survives as a context handler.
    expect(file(files, /catalog\.ex$/)).toMatch(/def adjust_ledger\(/);
  });
});
