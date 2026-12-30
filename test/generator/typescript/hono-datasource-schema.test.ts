// dataSource.schema → Drizzle pgSchema /
// table factory routing.
//
// Mirrors test/generator/dotnet/dotnet-datasource-schema.test.ts on
// the Hono backend: `resource X { for: <ctx>, kind: state, use:
// <pg>, schema: "sales" }` declares `const salesSchema =
// pgSchema("sales");` at the top of `db/schema.ts` and routes
// the aggregate's table through `salesSchema.table("orders", { … })`.
//
// `schema` is the Postgres-schema namespace (i.e. `SET search_path TO
// <name>`).  Default when DSL omits `schema:`: `snake(context.name)`
// — every bounded context lands in its own Postgres schema out of the
// box.  Explicit `schema: "..."` overrides for legacy-database
// mapping.  Compile-time per-aggregate routing only; runtime tenant
// resolution is a separate feature outside this slice.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const baseSystem = (dataSourceClauses: string, dataSourceNames: string) => `
system Sys {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order {
        name: string
        contains lines: Line[]
        entity Line {
          sku: string
        }
      }
    }
  }
  storage primary { type: postgres }
  ${dataSourceClauses}
  deployable api {
    platform: node
    contexts: [Orders]
    dataSources: [${dataSourceNames}]
    port: 3000
  serves: none
  }
}
`;

async function generate(src: string): Promise<Map<string, string>> {
  return await generateSystemFiles(withPlurals(src));
}

function schemaFile(files: Map<string, string>, context = "orders"): string {
  const path = [...files.keys()].find((k) => k.endsWith(`/${context}/schema.ts`));
  expect(path, `${context}/schema.ts not emitted`).toBeDefined();
  return files.get(path!)!;
}

describe("resource → Drizzle pgSchema (Hono)", () => {
  it("defaults schema to snake(context.name) when DSL omits `schema:`", async () => {
    const files = await generate(
      baseSystem(`resource ordersState { for: Orders, kind: state, use: primary }`, "ordersState"),
    );
    const s = schemaFile(files);
    // Implicit default — context Orders → schema "orders".
    expect(s).toContain(`export const ordersSchema = pgSchema("orders");`);
    expect(s).toContain(`export const orders = ordersSchema.table("orders", {`);
    expect(s).toContain(`export const lines = ordersSchema.table("lines", {`);
  });

  it("declares pgSchema and routes tables through <schema>.table when `schema:` is set", async () => {
    const files = await generate(
      baseSystem(
        `resource ordersState { for: Orders, kind: state, use: primary, schema: "sales" }`,
        "ordersState",
      ),
    );
    const s = schemaFile(files);
    expect(s).toContain(`export const salesSchema = pgSchema("sales");`);
    expect(s).toContain(`export const orders = salesSchema.table("orders", {`);
    // Containment part inherits the same schema.
    expect(s).toContain(`export const lines = salesSchema.table("lines", {`);
    // No plain pgTable for the aggregate (audit / provenance tables
    // don't fire in this fixture).
    expect(s).not.toContain(`export const orders = pgTable`);
  });

  // The migration derives where a context's tables are and the app's schema module
  // says it again: an event log, a run and a row must be named alike in both.
  const eventSourced = (extra: string) => `
system Shop {
  subdomain S { context Shop has handlers {
    ${extra}
    aggregate Led persistedAs: eventLog {
      n: int
      create(n: int) { emit Opened { led: id, n: n } }
      apply(e: Opened) { n := e.n }
    }
    event Opened { led: Led id  n: int }
  } }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg, schema: "zz" }
  resource ev { for: Shop, kind: eventLog, use: pg }
  deployable api { platform: node, contexts: [Shop], dataSources: [st, ev], port: 3000, serves: none }
}
language Domain { term Order { plural: Orders } term Led { plural: Leds } }`;
  const CASES: [string, string, string[]][] = [
    [
      "beside a stored aggregate",
      "aggregate Order has crud { code: string }",
      ["zz.orders", "zz.shop_events"],
    ],
    ["in a context with nothing but event-sourced aggregates", "", ["zz.shop_events"]],
  ];
  it.each(CASES)("the event log follows the state resource %s", async (_, extra, tables) => {
    const files = await generate(eventSourced(extra));
    const created = [...files]
      .filter(([p]) => p.endsWith(".sql") && p.includes("/contexts/"))
      .flatMap(([, sql]) => [...sql.matchAll(/CREATE TABLE "(\w+)"\."(\w+)"/g)])
      .map((m) => `${m[1]}.${m[2]}`)
      .sort();
    const s = schemaFile(files, "shop");
    const consts = new Map(
      [...s.matchAll(/const (\w+) = pgSchema\("(\w+)"\)/g)].map((m) => [m[1], m[2]]),
    );
    const mapped = [...s.matchAll(/(\w+)\.table\("(\w+)"/g)]
      .filter((m) => consts.has(m[1]!))
      .map((m) => `${consts.get(m[1]!)}.${m[2]}`)
      .filter((t) => t.startsWith("zz."))
      .sort();
    expect(created).toEqual(tables);
    expect(mapped).toEqual(created);
  });
});
