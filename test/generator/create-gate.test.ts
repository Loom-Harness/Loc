// Create-gate regression — non-constructible aggregates emit no create.
//
// After Stage 4 the implicit hard-coded create is gone: a backend emits a
// create surface (route + request DTO + factory/command) only when the
// aggregate declares one — explicit `create(...)` or via `crudish`, which
// lowering records as `canonicalCreate` (`hasCreate`).  An aggregate with
// neither is not constructible over HTTP and emits no create; it is reached
// only through its own operations.  Gated on every backend (Hono + .NET here;
// Phoenix/Ash and the frontend scaffold now join via DEBT-09 — see
// create-gate-frontend.test.ts).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

// `Product` is crudish (constructible).  `Ledger` is non-constructible
// under the Stage-4 invariant gate: its invariant (`balance >= 0`)
// references a `managed` field that isn't in the create input, so it can't
// be satisfied by a plain create — Ledger is built only via its `adjust`
// operation.  (A required, undefaulted field alone no longer blocks a
// create; that field would just become a required create param.)
const FIXTURE = `
system Demo {
  subdomain Shop {
    context Catalog {
      aggregate Product with crudish {
        sku: string
        price: decimal
      }
      repository Products for Product { }

      aggregate Ledger {
        balance: decimal managed
        invariant balance >= 0
        operation adjust(delta: decimal) { balance := balance + delta }
      }
      repository Ledgers for Ledger { }
    }
  }
  api ShopApi from Shop
  storage primarySql { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primarySql }
  deployable honoApi   { platform: node   contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 3000 }
  deployable dotnetApi { platform: dotnet contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 8080 }
}
`;

function findFile(files: Map<string, string>, pattern: RegExp): string | undefined {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  return undefined;
}

describe("create gate — non-constructible aggregates emit no create", () => {
  it("Hono: Product has a POST create route; Ledger has none", async () => {
    const files = await generateSystemFiles(FIXTURE);
    // `api ShopApi from Shop` routes dispatch to the scaffolded handlers: the
    // request DTO lives beside the aggregate's wire records, the route in the
    // api router, the factory call in the context's dispatch module.
    const product = findFile(files, /hono_api\/http\/product\.routes\.ts$/)!;
    const api = findFile(files, /hono_api\/http\/shopApi-routes\.ts$/)!;
    const dispatch = findFile(files, /hono_api\/http\/catalog-dispatch\.ts$/)!;
    // Product (crudish) carries the create surface.
    expect(product).toMatch(/CreateProductRequest/);
    expect(api).toMatch(
      /method: "post",\s*\n\s*path: "\/products",[\s\S]*?schema: CreateProductRequest/,
    );
    expect(dispatch).toMatch(/Product\.create\(/);
    // Ledger has no create route, DTO, response or factory call anywhere on the
    // http surface — only its mutating `adjust` op surface remains.
    const http = [...files].filter(([p]) => p.startsWith("hono_api/http/"));
    expect(http.length).toBeGreaterThan(0);
    for (const [, body] of http) {
      expect(body).not.toMatch(/CreateLedgerRequest/);
      expect(body).not.toMatch(/CreateLedgerResponse/);
      expect(body).not.toMatch(/Ledger\.create\(/);
      expect(body).not.toMatch(/path: "\/ledgers",/);
    }
    expect(api).toMatch(/path: "\/ledgers\/\{id\}\/adjust"/);
    expect(dispatch).toMatch(/o\.adjust\(/);
  });

  it(".NET: Product emits Create command/DTO/factory; Ledger emits none", async () => {
    const files = await generateSystemFiles(FIXTURE);
    // Product's create CQRS artifacts exist.
    expect(findFile(files, /Commands\/CreateProductCommand\.cs$/)).toBeDefined();
    const productDomain = findFile(files, /Domain\/Products\/Product\.cs$/)!;
    expect(productDomain).toMatch(/public static Product Create\(/);

    // Ledger: no create command/handler, and no public factory.
    expect(findFile(files, /CreateLedgerCommand\.cs$/)).toBeUndefined();
    expect(findFile(files, /CreateLedgerHandler\.cs$/)).toBeUndefined();
    const ledgerDomain = findFile(files, /Domain\/Ledgers\/Ledger\.cs$/)!;
    expect(ledgerDomain).not.toMatch(/public static Ledger Create\(/);

    // Neither controller has a bare create for Ledger; the api controller
    // carries the adjust action.
    const ledgerCtrl = findFile(files, /LedgersController\.cs$/)!;
    const apiCtrl = findFile(files, /ShopApiRoutesController\.cs$/)!;
    for (const ctrl of [ledgerCtrl, apiCtrl]) {
      expect(ctrl).not.toMatch(/CreateLedgerResponse/);
      expect(ctrl).not.toMatch(/\[HttpPost\("\/api\/ledgers"\)\]/);
    }
    expect(ledgerCtrl).not.toMatch(
      /\[HttpPost\]\s*\n\s*\[ProducesResponseType\(typeof\(CreateLedgerResponse\)/,
    );
    expect(apiCtrl).toMatch(/\[HttpPost\("\/api\/ledgers\/\{id\}\/adjust"\)\]/);
    expect(apiCtrl).toMatch(/AdjustLedger/);

    // Ledger request DTOs exist (for adjust) but carry no CreateLedgerRequest.
    const ledgerReqs = findFile(files, /Ledgers\/Requests\/LedgerRequests\.cs$/);
    if (ledgerReqs) expect(ledgerReqs).not.toMatch(/CreateLedgerRequest/);
  });
});
