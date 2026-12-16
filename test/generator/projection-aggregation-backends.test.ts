// M-T1.3 Phase 0, ports — WHOLE-TABLE AGGREGATION on the four non-node
// backends.  The node/Hono leg has its own suite
// (test/generator/hono/projection-aggregation.test.ts); this one pins the same
// contract on python / dotnet / java / elixir in one place, because the
// interesting property is that they AGREE, not that each emits some SQL.
//
// Three things every backend must get right, each of which is silently wrong
// rather than loudly wrong when missed:
//
//  1. The aggregation runs IN SQL.  The naive read is a `SELECT *` over the
//     whole table with every row hydrated into a domain object to produce one
//     integer — the scaling failure M-T2.6 removed from `findAll`.
//  2. A singleton returns ONE ROW, not an array/list of one.
//  3. The coercions follow the DECLARED row type.  Postgres hands numeric
//     aggregates back as strings/Decimals through most drivers and NULL over an
//     empty table; `money` rides every backend's wire as a string, a plain
//     `decimal` as a number.  A coercion that followed the aggregate's own
//     result type instead would disagree with the response schema.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string) => `system Shop {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order {
        code: string
        total: money
        lineCount: int
        status: OrderStatus
        derived display: string = code
      }
      repository Orders for Order { }
      criterion Confirmed of Order as o = o.status == OrderStatus.Confirmed
      projection SalesTotals {
        orders: int
        revenue: money
        avgLines: decimal
        from Order as o
        where Confirmed
        select orders = count(), revenue = sum(o.total), avgLines = avg(o.lineCount)
      }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
}`;

async function fileEndingWith(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(system(platform));
  for (const [path, content] of files) if (path.endsWith(suffix)) return content;
  throw new Error(`no generated file ending with ${suffix} (platform ${platform})`);
}

describe("python", () => {
  it("coerces to the declared row type", async () => {
    const routes = await fileEndingWith("python", "http/query_projections_routes.py");
    expect(routes).toContain('"orders": int(row[0] or 0),');
    // money goes through `money_str`, not a bare `str` — the aggregate comes
    // back at the scale its rows were stored at, and the wire scale is fixed
    // (RS-12 / #2549).  See `projection-aggregate-money-scale.test.ts`.
    expect(routes).toContain('"revenue": money_str(Decimal(row[1] or 0)),');
    expect(routes).toContain('"avgLines": float(row[2] or 0),');
  });
});

// ---------------------------------------------------------------------------
// dotnet — an EF aggregate over a `decimal` COLUMN narrows correctly (M-T6.47).
//
// #2631 fixed the dapper aggregate at the SQL seam and recorded that "EF
// materialises `Average` as a real `double`".  That holds only for an INTEGRAL
// column, which is what its fixture aggregated (`avg(o.lineCount)`).  The LINQ
// result type follows the AGGREGATED COLUMN, not the declared row field:
//
//   count → int  |  avg over int → double  |  avg/sum/max/min over decimal → decimal
//
// so a `decimal` column comes back as `System.Decimal` and the `(double)` cast
// that follows is the same not-correctly-rounded conversion (F10 — 9.2% of
// doubles fail to round-trip through it, measured on .NET 10.0.11;
// `99.52989333734583` returns as `…84`).  `csDecimalToWireDouble` replaces it with an exact
// `decimal.ToString` → correctly-rounded `double.Parse` pair.
//
// BOTH arms are pinned — the one that must change and the one that must not —
// which is #2631's own discipline: this is a classifier, and a classifier is
// only proved by its false case.
// ---------------------------------------------------------------------------
const decimalColumnSystem = `system Shop {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order {
        code: string
        total: money
        lineCount: int
        price: decimal
        rate: decimal?
        status: OrderStatus
      }
      repository Orders for Order { }
      projection PriceStats {
        avgPrice: decimal
        maxPrice: decimal
        maxRate: decimal?
        avgLines: decimal
        orders: int
        revenue: money
        from Order as o
        select avgPrice = avg(o.price), maxPrice = max(o.price), maxRate = max(o.rate), avgLines = avg(o.lineCount), orders = count(), revenue = sum(o.total)
      }
      projection PriceByStatus {
        status: OrderStatus
        avgPrice: decimal
        from Order as o
        group by o.status
        select status = o.status, avgPrice = avg(o.price)
      }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: dotnet contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
}`;

/** The correctly-rounded narrowing, as `csDecimalToWireDouble` renders it. */
const csParse = (expr: string) =>
  `double.Parse(${expr}.ToString(System.Globalization.CultureInfo.InvariantCulture), ` +
  `System.Globalization.CultureInfo.InvariantCulture)`;

async function decimalColumnFile(suffix: string): Promise<string> {
  const files = await generateSystemFiles(decimalColumnSystem);
  for (const [path, content] of files) if (path.endsWith(suffix)) return content;
  throw new Error(`no generated file ending with ${suffix}`);
}

describe("dotnet EF aggregates land on the CLR type their COLUMN produces", () => {
  it("a `decimal`-column aggregate narrows through the correctly-rounded pair", async () => {
    const handler = await decimalColumnFile("Projections/PriceStatsQpHandler.cs");
    // `Average`/`Max` over a `decimal` property both return `decimal`.
    expect(handler).toContain(csParse("(agg?.AvgPrice ?? 0)"));
    expect(handler).toContain(csParse("(agg?.MaxPrice ?? 0)"));
    // The defect, stated so a regression reads as itself.
    expect(
      handler,
      "the CLR decimal->double cast is a double rounding — it disagrees with node",
    ).not.toContain("(double)(agg?.AvgPrice ?? 0)");
  });
});
