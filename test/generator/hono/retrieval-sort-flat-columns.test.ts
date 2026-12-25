// String tier — the defect is a column the schema never declares, which no
// booted tier observes without the `tsc` leg: a retrieval `sort` path into a
// value object renders the flattened column, and a whole `Money` its amount.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system S {
  subdomain B { context Billing has handlers {
    valueObject Addr { city: string  zip: string }
    aggregate Invoice is optimisticallyConcurrent, has crud { total: Money  addr: Addr }
    criterion Any() of Invoice = true
    retrieval Biggest() of Invoice { where Any()  sort: [total desc, addr.city asc] }
    retrieval ByCurrency() of Invoice { where Any()  sort: [total.currency asc, total.amount desc] }
  } }
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: node, contexts: [Billing], dataSources: [st], port: 4000, serves: none
}
}`;

describe("retrieval sort over flattened columns", () => {
  it("renders total_amount / addr_city / total_currency, never the unflattened head", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    const repo = [...files.entries()].find(([p]) => /invoice\.repository\.ts$/.test(p))![1];
    expect(repo).toContain(
      "orderBy(desc(schema.invoices.total_amount), asc(schema.invoices.addr_city), asc(schema.invoices.id))",
    );
    expect(repo).toContain(
      "orderBy(asc(schema.invoices.total_currency), desc(schema.invoices.total_amount), asc(schema.invoices.id))",
    );
    expect(repo).not.toMatch(/schema\.invoices\.(total|addr)\)/);
  });
});
