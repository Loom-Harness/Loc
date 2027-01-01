// Gate for D-INDEX-SUGGEST (docs/decisions).
// Index-suggestion advisory lint (uniqueness-and-indexes.md §11, D-INDEX-SUGGEST).
// A query-filtered column with no covering leading-column index earns a
// warning-severity `loom.index-suggestion` naming the fix — never an
// auto-derived index. Covered columns (FK / tenant_id / unique-leading /
// manual-index-leading) and boolean columns are excluded.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { type LoomDiagnostic, validateLoomModel } from "../../src/ir/validate/validate.js";
import { criterionReadOfFind } from "../_helpers/criterion-read.js";
import { parseString } from "../_helpers/parse.js";

// The lint rides the normal `validateLoomModel` gate now (uniqueness-and-
// indexes.md §11); filter the advisory `loom.index-suggestion` code out of it.
function indexSuggestions(loom: Parameters<typeof validateLoomModel>[0]): LoomDiagnostic[] {
  return validateLoomModel(loom).filter((d) => d.code === "loom.index-suggestion");
}

async function suggestions(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(source, { validate: false });
  return indexSuggestions(enrichLoomModel(lowerModel(model)));
}

/** The read a row spells as a find, as the criterion + handler that run it. */
const read = (find: string) =>
  find ? criterionReadOfFind(find, "Customer", "Customers").members : "";

const sys = (agg: string, repo: string, extra = "") => `
  system Shop {
    ${extra}
    subdomain Sales {
      context Ordering has handlers {
        ${agg}
        ${read(repo)}
      }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    resource ordState { for: Ordering, kind: state, use: primarySql }
    deployable api { platform: node  contexts: [Ordering]  resources: [ordState]  serves: SalesApi  port: 3001 }
  }
`;

describe("loom.index-suggestion", () => {
  it("suggests an index for a criterion-filtered scalar column with no index", async () => {
    const d = await suggestions(
      sys(
        `aggregate Customer has crud { email: string  status: string }`,
        `find byStatus(status: string): Customer? where this.status == status`,
      ),
    );
    expect(d).toHaveLength(1);
    expect(d[0]!.severity).toBe("warning");
    expect(d[0]!.message).toContain("Customer.status");
    expect(d[0]!.message).toContain("`index: [Customer.status]`");
    expect(d[0]!.message).toContain("ordState"); // names the fix site
  });

  it("suggests nothing the validator would refuse (no column of that name)", async () => {
    const d = await suggestions(
      sys(
        `valueObject Price { amount: int }
        aggregate Tag has crud { name: string }
        aggregate Customer has crud { status: string  price: Price  tags: Tag id[] }`,
        `find priced(amount: int, tag: Tag id): Customer[] where this.price.amount == amount and this.tags.contains(tag) and this.status == "a"`,
      ),
    );
    expect(d.map((x) => x.message.match(/'([^']+)' is read/)![1])).toEqual(["Customer.status"]);
  });

  it("does NOT suggest a column covered by a `unique (...)` key", async () => {
    const d = await suggestions(
      sys(
        `aggregate Customer has crud { email: string  unique (email) }`,
        `find byEmail(email: string): Customer? where this.email == email`,
      ),
    );
    expect(d).toEqual([]);
  });

  it("does NOT suggest a column covered by a manual `resource index:`", async () => {
    const { model } = await parseString(
      `
      system Shop {
        subdomain Sales {
          context Ordering has handlers {
            aggregate Customer is optimisticallyConcurrent, has crud { email: string  status: string }
            criterion CustomersByStatus(status: string) of Customer = this.status == status
          }
        }
        api SalesApi has routes(of: Sales)
        storage primarySql { type: postgres }
        resource ordState { for: Ordering, kind: state, use: primarySql, index: [Customer.status] }
        deployable api { platform: node  contexts: [Ordering]  resources: [ordState]  serves: SalesApi  port: 3001 }
      }`,
      { validate: false },
    );
    const d = indexSuggestions(enrichLoomModel(lowerModel(model)));
    expect(d).toEqual([]);
  });

  it("does NOT suggest a boolean column (poor standalone-index candidate)", async () => {
    const d = await suggestions(
      sys(
        `aggregate Customer has crud { email: string  active: bool }`,
        `find byActive(active: bool): Customer? where this.active == active`,
      ),
    );
    expect(d).toEqual([]);
  });

  it("does NOT suggest an FK column (auto-indexed)", async () => {
    const d = await suggestions(
      sys(
        `aggregate Customer has crud { email: string  owner: Owner id }
         aggregate Owner has crud { name: string }`,
        `find byOwner(owner: Owner id): Customer? where this.owner == owner`,
      ),
    );
    expect(d.some((x) => x.message.includes("Customer.owner"))).toBe(false);
  });

  it("does NOT suggest tenant_id on a tenantOwned aggregate (derived index)", async () => {
    const d = await suggestions(`
      system Billder {
        user { id: guid  tenantId: Org id }
        subdomain Billing {
          tenancy using Org
          context Accounts has handlers {
            aggregate Org is optimisticallyConcurrent, has crud { name: string }
            aggregate Invoice is tenantOwned, optimisticallyConcurrent has crud { number: string }
            criterion ForTenant(t: string) of Invoice = this.tenant == t
            query ListForTenant { t: string }
            queryHandler ListForTenant(q: ListForTenant): Invoice[] {
              let r = Invoice.all(ForTenant(q.t))
              return r
            }
            policy { write Org requires currentUser.isSystem }
          }
        }
        api BillingApi has routes(of: Billing)
        storage primarySql { type: postgres }
        resource acctState { for: Accounts, kind: state, use: primarySql }
        deployable api { platform: node  contexts: [Accounts]  resources: [acctState]  serves: BillingApi  port: 3001 }
      }`);
    expect(d.some((x) => x.message.includes("tenantId") || x.message.includes("tenant_id"))).toBe(
      false,
    );
  });

  it("suggests nothing when no read filters an uncovered column", async () => {
    const d = await suggestions(sys(`aggregate Customer has crud { email: string }`, ``));
    expect(d).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// A criterion / retrieval filters columns as a find once did, so it must earn
// the same suggestion.  Before this, the collector ran over `repo.finds` +
// `agg.contextFilters` only, and the advice vanished on exactly the migration
// the tool told you to make (audit 2026-09-10 §D7).
// ---------------------------------------------------------------------------

const CATALOG = (members: string) => `
  system Shop {
    subdomain Sales {
      context Catalog has handlers {
        enum Stock { Active, Retired }
        aggregate Product has crud { sku: string  status: Stock  stockOnHand: int }
        ${members}
      }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    resource catState { for: Catalog, kind: state, use: primarySql }
    deployable api { platform: node  contexts: [Catalog]  resources: [catState]  serves: SalesApi  port: 3001 }
  }
`;

describe("loom.index-suggestion — over criteria and retrievals", () => {
  const columns = (d: LoomDiagnostic[]): (string | undefined)[] =>
    d.map((x) => x.message.match(/index: \[(Product\.\w+)/)?.[1]).sort();

  it("suggests both columns a criterion + retrieval filter", async () => {
    const d = await suggestions(
      CATALOG(`criterion Sellable of Product = status == Active and stockOnHand > 0
               retrieval SellableProducts of Product { where Sellable  sort: [sku asc] }`),
    );
    expect(columns(d)).toEqual(["Product.status", "Product.stockOnHand"]);
  });

  it("suggests a column filtered only by a retrieval's bare `where` predicate", async () => {
    const d = await suggestions(
      CATALOG(`retrieval InStock(min: int) of Product { where this.stockOnHand > min }`),
    );
    expect(columns(d)).toEqual(["Product.stockOnHand"]);
  });

  it("suggests nothing for a column read through a function no index serves", async () => {
    const d = await suggestions(
      CATALOG(`criterion Has(q: string) of Product = this.sku.contains(q)
               criterion Starts(q: string) of Product = this.sku.startsWith(q)
               criterion Trimmed(q: string) of Product = this.sku.trim() == q
               criterion Twice(n: int) of Product = this.stockOnHand + 1 > n
               criterion Listed(s: Stock[]) of Product = s.contains(this.status)`),
    );
    expect(columns(d)).toEqual(["Product.status"]);
  });

  it("still suggests a column that one of its reads compares as it is", async () => {
    const d = await suggestions(
      CATALOG(`criterion Has(q: string) of Product = this.sku.contains(q) or this.sku == q`),
    );
    expect(columns(d)).toEqual(["Product.sku"]);
  });

  it("still honours the coverage rules for a criterion-filtered column", async () => {
    const { model } = await parseString(
      `
      system Shop {
        subdomain Sales {
          context Catalog has handlers {
            aggregate Product is optimisticallyConcurrent, has crud { sku: string  live: bool  unique (sku) }
            criterion BySku(s: string) of Product = sku == s and live
          }
        }
        api SalesApi has routes(of: Sales)
        storage primarySql { type: postgres }
        resource catState { for: Catalog, kind: state, use: primarySql }
        deployable api { platform: node  contexts: [Catalog]  resources: [catState]  serves: SalesApi  port: 3001 }
      }`,
      { validate: false },
    );
    // `sku` is a unique-key leading column; `live` is boolean — neither is suggested.
    expect(indexSuggestions(enrichLoomModel(lowerModel(model)))).toEqual([]);
  });

  it("quotes valid grammar: pasting the suggested `index: [...]` parses and silences the lint", async () => {
    const source = sys(
      `aggregate Customer has crud { email: string  status: string }`,
      `find byStatus(status: string): Customer? where this.status == status`,
    );
    const [d] = await suggestions(source);
    const quoted = /`(index: \[[^\]`]+\])`/.exec(d!.message)?.[1];
    expect(quoted).toBe("index: [Customer.status]");
    const pasted = source.replace("use: primarySql }", `use: primarySql, ${quoted} }`);
    expect(pasted).not.toBe(source);
    // Parse WITH validation: a malformed suggestion is a parse error here.
    const { model } = await parseString(pasted);
    expect(indexSuggestions(enrichLoomModel(lowerModel(model)))).toHaveLength(0);
  });
});
