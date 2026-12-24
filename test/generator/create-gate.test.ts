// Create-gate regression — non-constructible aggregates emit no create.
//
// After Stage 4 the implicit hard-coded create is gone: a backend emits a
// create surface (route + request DTO + factory/command) only when the
// aggregate declares one — explicit `create(...)` or via `crud`, which
// lowering records as `canonicalCreate` (`hasCreate`).  An aggregate with
// neither is not constructible over HTTP and emits no create; it is reached
// only through its own operations.  Gated on every backend (Hono + .NET here;
// Phoenix/Ash and the frontend scaffold now join via DEBT-09 — see
// create-gate-frontend.test.ts).

import { describe, expect, it } from "vitest";
import { generateSystemFilesOnBackends } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

// `Product` is crud (constructible).  `Ledger` is non-constructible
// under the Stage-4 invariant gate: its invariant (`balance >= 0`)
// references a `managed` field that isn't in the create input, so it can't
// be satisfied by a plain create — Ledger is built only via its `adjust`
// operation.  (A required, undefaulted field alone no longer blocks a
// create; that field would just become a required create param.)
const FIXTURE = `
system Demo {
  subdomain Shop {
    context Catalog has handlers {
      aggregate Product is optimisticallyConcurrent, has crud {
        sku: string
        price: decimal
      }

      aggregate Ledger is optimisticallyConcurrent {
        balance: decimal managed
        invariant balance >= 0
        operation adjust(delta: decimal) { balance := balance + delta }
      }
    }
  }
  api ShopApi has routes(of: Shop)
  storage primarySql { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primarySql }
  deployable honoApi   { platform: node   contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 3000 }
}
`;

function findFile(files: Map<string, string>, pattern: RegExp): string | undefined {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  return undefined;
}

/** The fixture's one backend, generated on node and dotnet. */
const generated = generateSystemFilesOnBackends(withPlurals(FIXTURE), "honoApi", {
  node: "honoApi",
  dotnet: "dotnetApi",
});

describe("create gate — non-constructible aggregates emit no create", () => {
  it("Hono: Product has a POST create route; Ledger has none", async () => {
    const files = await generated;
    const wire = findFile(files, /shop-api\/routes\.ts$/)!;
    const dispatch = findFile(files, /catalog\/dispatch\.ts$/)!;
    const product = wire + dispatch + findFile(files, /product\.routes\.ts$/i)!;
    const ledger = wire + dispatch + (findFile(files, /ledger\.routes\.ts$/i) ?? "");
    // Product (crud) carries the create surface.
    expect(product).toMatch(/CreateProductRequest/);
    expect(product).toMatch(/Product\.create\(/);
    // Ledger has no create route, DTO, response or factory call — only its
    // mutating `adjust` op surface remains.
    expect(ledger).not.toMatch(/CreateLedgerRequest/);
    expect(ledger).not.toMatch(/CreateLedgerResponse/);
    expect(ledger).not.toMatch(/Ledger\.create\(/);
    expect(ledger).toMatch(/adjust/i);
  });

  it(".NET: Product emits Create command/DTO/factory; Ledger emits none", async () => {
    const files = await generated;
    // Product's create CQRS artifacts exist.
    expect(findFile(files, /Commands\/CreateProductCommand\.cs$/)).toBeDefined();
    const productDomain = findFile(files, /Domain\/Products\/Product\.cs$/)!;
    expect(productDomain).toMatch(/public static Product Create\(/);

    // Ledger: no create command/handler, and no public factory.
    expect(findFile(files, /CreateLedgerCommand\.cs$/)).toBeUndefined();
    expect(findFile(files, /CreateLedgerHandler\.cs$/)).toBeUndefined();
    const ledgerDomain = findFile(files, /Domain\/Ledgers\/Ledger\.cs$/)!;
    expect(ledgerDomain).not.toMatch(/public static Ledger Create\(/);

    // Ledger controller has the adjust action but no bare [HttpPost] create.
    const ledgerCtrl = findFile(files, /LedgersController\.cs$/)!;
    expect(ledgerCtrl).not.toMatch(
      /\[HttpPost\]\s*\n\s*\[ProducesResponseType\(typeof\(CreateLedgerResponse\)/,
    );
    expect(ledgerCtrl).not.toMatch(/CreateLedgerResponse/);
    expect(ledgerCtrl).toMatch(/Adjust/);

    // Ledger request DTOs exist (for adjust) but carry no CreateLedgerRequest.
    const ledgerReqs = findFile(files, /Ledgers\/Requests\/LedgerRequests\.cs$/);
    if (ledgerReqs) expect(ledgerReqs).not.toMatch(/CreateLedgerRequest/);
  });
});
