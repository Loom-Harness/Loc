// Phase B — the payoff test: a top-level function call renders on the Hono
// backend as its INLINED body (no emitted function, no `this.<fn>` call),
// through existing expression paths.  The same inlining reaches every backend;
// TS is the representative pin.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { parseString } from "../../_helpers/parse.js";
import { uncheckedInt } from "../../_helpers/unchecked-int.js";

const SRC = `
  function isBlank(s: string): bool = s.trim().length == 0
  function taxed(amount: int, pct: int): decimal = amount + amount * pct / 100

  context Sales {
    aggregate Invoice {
      customerName: string
      net: int
      invariant !isBlank(customerName)
      derived gross: decimal = taxed(net, 20)
    }
    repository Invoices for Invoice { }
  }
`;

// The same fixture hosted the way `ddd generate system` needs it: the
// top-level functions stay at file scope, the context moves into a system
// with a node deployable bound to a postgres state resource.
const SYSTEM = `
  function isBlank(s: string): bool = s.trim().length == 0
  function taxed(amount: int, pct: int): decimal = amount + amount * pct / 100

  system Billing {
    subdomain S {
      context Sales with scaffoldHandlers {
        aggregate Invoice {
          customerName: string
          net: int
          invariant !isBlank(customerName)
          derived gross: decimal = taxed(net, 20)
        }
        repository Invoices for Invoice { }
      }
    }
    api A with scaffoldApi(of: S)
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable app { platform: node  contexts: [Sales]  dataSources: [st]  serves: A }
  }
`;

describe("typescript generator — Phase B top-level function", () => {
  it("parses + validates cleanly", async () => {
    const { errors } = await parseString(SRC);
    expect(errors).toEqual([]);
  });

  it("inlines the function body at the call site (no emitted function)", async () => {
    const domain = nodeFile(await generateSystemFiles(SYSTEM), "app/domain/invoice.ts")!;
    // `taxed(net, 20)` inlined, paren-wrapped, args substituted.
    // (`int / int` widens to `decimal`, and decimal arithmetic is exact —
    // RS-37 — so the chain from the division up rides decimal.js.)
    expect(uncheckedInt(domain)).toContain(
      "get gross(): number { return (new Decimal(this._net).plus(new Decimal(this._net * 20).div(100)).toNumber()); }",
    );
    // `!isBlank(customerName)` inlined into the invariant guard.
    // `.length` on a string is a CODE-POINT count (RS-31).
    expect(domain).toContain("[...this._customerName.trim()].length === 0");
    // No standalone helper method/function was emitted for the top-level
    // function (a param-signature would appear only if one were). The source
    // label `!isBlank(customerName)` does still echo in the invariant message.
    expect(domain).not.toContain("isBlank(s");
    expect(domain).not.toContain("taxed(amount");
    expect(domain).not.toContain("this.taxed");
  });
});
