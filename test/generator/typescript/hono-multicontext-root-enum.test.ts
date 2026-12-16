// Regression: a multi-context Hono deployable must not emit a root-level
// (ambient) enum / value object once per hosted context.
//
// Root-level enums and value objects are an ambient shared kernel:
// enrichment folds them into EVERY bounded context so per-context
// emitters see them as local (src/ir/enrich/enrichments.ts).  When a
// single Hono deployable hosts several contexts, `emit.ts` unions the
// contexts into one synthetic `merged` context to emit the shared domain
// files.  A naive `flatMap` then carried one copy of each ambient type
// per hosted context, producing duplicate top-level declarations —
// `export const currencyCodeValues = [...] as const` twice — which the Hono
// bundler rejects with "Multiple exports with the same name".
//
// This reproduces the Acme ERP playground failure (coreApi hosts five
// contexts that all reference the ambient `CurrencyCode` enum + `Cost` VO).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";

// Two contexts on two modules, both referencing the ambient `CurrencyCode`
// enum + `Cost` VO, hosted by one Hono deployable.
const SRC = `
enum CurrencyCode { USD, EUR, GBP }

valueObject Cost {
  amount: decimal
  currency: string
}

system Sys {
  subdomain Sales {
    context Orders {
      aggregate Order {
        total: Cost
        cur: CurrencyCode
      }
      repository Orders for Order {}
    }
  }
  subdomain Billing {
    context Invoices {
      aggregate Invoice {
        total: Cost
        cur: CurrencyCode
      }
      repository Invoices for Invoice {}
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource invoicesState { for: Invoices, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [Orders, Invoices]
    dataSources: [ordersState, invoicesState]
    port: 3000
  serves: none
  }
}
`;

async function generate(src: string): Promise<Map<string, string>> {
  return await generateSystemFiles(src);
}

function countExports(body: string, decl: string): number {
  return [...body.matchAll(new RegExp(`export ${decl}\\b`, "g"))].length;
}

describe("multi-context Hono deployable — ambient root types are emitted once", () => {
  it("emits the ambient enum exactly once across the drizzle schema modules", async () => {
    const schema = nodeFile(await generate(SRC), "api/db/schema.ts");
    expect(schema, "the drizzle schema").toBeDefined();
    // `<enum>Values`, not `<enum>Enum`: the schema declares an enum column as
    // `text(col, { enum: <Enum>Values })` — the TEXT the migration actually
    // creates — rather than `pgEnum(...)`, which claimed a `CREATE TYPE` no
    // migration emits.  The dedupe this test guards is unchanged.
    expect(countExports(schema!, "const currencyCodeValues")).toBe(1);
  });

  it("emits the ambient value object exactly once across the value-object modules", async () => {
    const vos = nodeFile(await generate(SRC), "api/domain/value-objects.ts");
    expect(vos, "the value-object modules").toBeDefined();
    expect(countExports(vos!, "class Cost")).toBe(1);
  });
});
