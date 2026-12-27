// node MikroORM adapter — query-time projection reads (M-T6.23 slice 4).
//
// A QUERY-TIME projection (`from <Agg> … select …`, no `on(e)` folds) is the
// always-current read model: `host/query-projections.ts` mounts `GET
// /projections/<name>` per projection.  On the MikroORM adapter the file was
// never emitted (`emit.ts` gated it on `!usingMikro`), so every one of those
// routes 404'd — the R1 case from `integrity-audit-2026-07-residue.md`, and a
// `loom.mikroorm-unsupported` error until this slice.
//
// Four shapes, and each needs a different thing on this adapter:
//
//   whole-table aggregation   pushed down: `createQueryBuilder` + `raw()` SQL
//   grouped aggregation       same, plus GROUP BY / ORDER BY
//   raw-table source          `em.find(<Row>, <FilterQuery>)` — a WORKFLOW source
//                             reads its saga-state Row, a PROJECTION source the
//                             folded read-model Row
//   repository-sourced        NOTHING: `synthProjectionFinds` already synthesises
//                             the same `repo.<projName>()` find drizzle uses
//
// The raw-table arm was MISSING in the first version of this slice while the
// gate for it was already deleted — an owner review caught it: the shape fell
// through to the drizzle branch and emitted `db.select().from(schema.…)` into an
// EntityManager file with no `schema` import, i.e. generate-then-`tsc`-fail, the
// exact silent class M-T6.23 exists to kill.  No corpus fixture carries a
// workflow-/projection-sourced query projection, which is why the runtime leg
// stayed green.  It is ported and pinned below.
//
// Runtime proof: `node run-mikroorm.mjs projection-aggregation
// projection-groupby` (both booted against real Postgres); compile proof:
// `tsc --noEmit` on the generated trees.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseHelper } from "../_helpers/versioned.js";

async function emit(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

/** A whole-table (singleton) aggregation with a filter, a grouped aggregation
 *  with a computed `startOfDay` key, and a plain row-projection — the three
 *  shapes in one system, so one emit covers the whole surface. */
const sys = (persistence: string) => `
system M {
  api A has routes(of: Sales)
  subdomain Sales {
    context Orders has handlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        total: money
        lineCount: int
        placedAt: datetime
        status: OrderStatus
      }

      projection SalesTotals {
        orders: int
        revenue: money
        avgLines: decimal
        from Order as o
        where o.status == OrderStatus.Confirmed
        select orders = count, revenue = sum(o.total), avgLines = avg(o.lineCount)
      }

      projection SalesByDay {
        day: datetime
        orders: int
        revenue: money
        from Order as o
        group by o.placedAt.startOfDay()
        select day = o.placedAt.startOfDay(), orders = count, revenue = sum(o.total)
      }

      projection OpenOrders {
        code: string
        status: OrderStatus
        from Order as o
        where o.status == OrderStatus.Draft
        select code = o.code, status = o.status
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node { persistence: ${persistence} }
    contexts: [Orders]
    dataSources: [s]
    serves: A
    port: 8080
  }
}
language Domain { term Order { plural: Orders } term SalesTotals { plural: SalesTotalses } term SalesByDay { plural: SalesByDays } term OpenOrders { plural: OpenOrderses } }
`;

/** A WORKFLOW-sourced query-time projection with a plain `select` — the
 *  raw-table arm (a PROJECTION source takes the identical path, reading the
 *  folded read-model Row instead of the saga-state one). */
const wfSourced = (persistence: string, filtered = true) => `
system M {
  api A has routes(of: Sales)
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { orderRef: id, at: now() }
        }
      }
      event OrderPlaced { orderRef: Order id, at: datetime }
      channel Live { carries: OrderPlaced  delivery: queue  retention: ephemeral }
      workflow Fulfillment {
        orderRef: Order id
        stage: string
        create(p: OrderPlaced) by p.orderRef {
          orderRef := p.orderRef
          stage := "Open"
        }
      }
      projection OpenFulfillments {
        ref: Order id
        stage: string
        from Fulfillment as f
${filtered ? '        where f.stage == "Open"' : ""}
        select ref = f.orderRef, stage = f.stage
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node { persistence: ${persistence} }
    contexts: [Orders]
    dataSources: [s]
    serves: A
    port: 8080
  }
}
language Domain { term Order { plural: Orders } term Fulfillment { plural: Fulfillments } term OpenFulfillments { plural: OpenFulfillmentses } }
`;

describe("MikroORM query-time projections", () => {
  it("emits host/query-projections.store.ts over the EntityManager", async () => {
    const files = await emit(sys("mikroorm"));
    const qp = files.get("d/host/query-projections.store.ts");
    expect(
      qp,
      "host/query-projections.store.ts was not emitted on the mikroorm adapter",
    ).toBeDefined();
    const src = qp as string;
    expect(src).toContain('import type { EntityManager } from "@mikro-orm/postgresql";');
    expect(src).toContain('import { raw } from "@mikro-orm/core";');
    expect(src).toContain('import { OrderRow } from "./entities";');
    // A read answers its caller's rows: the row filters ask the manager for them.
    expect(src).toContain("const db = managerFor(sqlOf<EntityManager>(handle), work.caller);");
    // No drizzle anywhere: no schema module, no drizzle operators.
    expect(src).not.toContain("drizzle");
    expect(src).not.toContain("./schema");
    // …and the router is mounted, so the routes are reachable.
    const app = files.get("d/host/app.ts") as string;
    expect(app).toContain('import { queryProjectionsRoutes } from "./query-projections";');
    expect(app).toContain('app.route("/api/projections", queryProjectionsRoutes());');
  });

  it("pushes a whole-table aggregation down to SQL, with the filter in the query", async () => {
    const files = await emit(sys("mikroorm"));
    const src = files.get("d/host/query-projections.store.ts") as string;
    const wire = files.get("d/host/query-projections.wire.ts") as string;
    expect(src).toContain('const qb = db.createQueryBuilder(OrderRow, "src");');
    expect(src).toContain('raw("count(*) as \\"orders\\"")');
    expect(src).toContain('raw("sum(src.\\"total\\") as \\"revenue\\"")');
    // snake_cased column, matching MikroORM's underscored naming.
    expect(src).toContain('raw("avg(src.\\"line_count\\") as \\"avg_lines\\"")');
    // The `where` rides the SAME FilterQuery lowering every mikro find uses.
    expect(src).toContain('qb.where({ status: "Confirmed" });');
    // `mapResults: false` — the alias must come back verbatim.
    expect(src).toContain(
      'await qb.execute<{ orders: string | number | null; revenue: string | number | null; avg_lines: string | number | null }[]>("all", false);',
    );
    // One row out, coerced per declared wire type (numeric → string).  money
    // is additionally pinned to the FIXED wire scale (RS-12 / #2549) — the
    // mikro arm shares `coerceAggregate` with the drizzle one, so it gets the
    // same formatting rather than shipping the scale SQL happened to return.
    expect(wire).toContain('orders: intWire(row?.orders ?? 0, -2147483648, 2147483647, "orders"),');
    expect(wire).toContain(
      "revenue: new Decimal(row?.revenue ?? 0).toFixed(4, Decimal.ROUND_HALF_EVEN),",
    );
    expect(wire).toContain("avgLines: Number(row?.avg_lines ?? 0),");
  });

  it("groups in SQL and repeats the computed key across SELECT/GROUP BY/ORDER BY", async () => {
    const files = await emit(sys("mikroorm"));
    const src = files.get("d/host/query-projections.store.ts") as string;
    const wire = files.get("d/host/query-projections.wire.ts") as string;
    const trunc = "date_trunc('day', src.\\\"placed_at\\\")";
    // The SAME expression in all three positions — Postgres only accepts the
    // grouped select when they match — but as THREE separate `raw()` calls,
    // because a raw fragment is single-use per query.
    expect(src).toContain(`raw("${trunc} as \\"day\\"")`);
    expect(src).toContain(`qb.groupBy([raw("${trunc}")]);`);
    expect(src).toContain(`qb.orderBy([{ [raw("${trunc}")]: "asc" }]);`);
    // The key comes back as the wire STRING (no per-column decoder on a raw
    // QueryBuilder select), so it is DECODED, not cast.
    expect(wire).toContain(
      'day: new Date(r.day as string).toISOString().replace(/\\.000Z$/, "Z"),',
    );
    expect(wire).not.toContain("(r.day as Date)");
  });

  it("leaves the repository-sourced shape adapter-neutral", async () => {
    // A row projection reads through the synthesised `repo.<projName>()` find,
    // which the mikro repository emits too — so this route body is identical on
    // both adapters, and the mikro repo really does declare the method.
    const mikro = await emit(sys("mikroorm"));
    const qp = mikro.get("d/host/query-projections.store.ts") as string;
    expect(qp).toContain("const repo = new OrderRepository(work);");
    expect(qp).toContain("const rows = await repo.openOrders();");
    const repo = mikro.get("d/orders/order.repository.ts") as string;
    expect(repo).toContain("async openOrders(");
    expect(repo).toContain("EntityManager");
  });

  it("reads a WORKFLOW-sourced projection off its saga-state Row (the raw-table arm)", async () => {
    // The shape the review named, verbatim: a correlated (non-event-sourced)
    // workflow as the source, a plain `select`, no aggregate.  Neither mikro
    // aggregation branch matches it, so before the fix it fell through to
    // drizzle's `db.select().from(schema.…)`.
    const files = await emit(wfSourced("mikroorm"));
    const src = files.get("d/host/query-projections.store.ts") as string;
    // The Row entity, imported and read through the EntityManager.
    expect(src).toContain('import { FulfillmentRow } from "./entities";');
    expect(src).toContain('const rows = await db.find(FulfillmentRow, { stage: "Open" });');
    // The `where` rides the same FilterQuery lowering every mikro find uses.
    expect(src).not.toContain("db.select(");
    // The regression itself: no `schema` value/type import, and no reference to
    // one — that combination is what failed `tsc` with TS2304.
    expect(src).not.toContain("./schema");
    expect(src).not.toMatch(/\bschema\./);
    // The row's serializer reads what the drizzle arm's does: the entity's
    // property names are exactly the columns `select` names.
    const wire = files.get("d/host/query-projections.wire.ts") as string;
    expect(wire).toContain("r: FulfillmentRow,");
    expect(wire).toContain("ref: r.orderRef,");
    expect(wire).toContain("stage: r.stage,");
  });

  it("passes an empty FilterQuery when the raw-table projection has no `where`", async () => {
    const src = (await emit(wfSourced("mikroorm", false))).get(
      "d/host/query-projections.store.ts",
    ) as string;
    expect(src).toContain("const rows = await db.find(FulfillmentRow, {});");
  });

  it("keeps the drizzle raw-table arm byte-identical", async () => {
    const src = (await emit(wfSourced("drizzle"))).get(
      "d/host/query-projections.store.ts",
    ) as string;
    expect(src).toContain("await db.select().from(schema.fulfillments)");
    expect(src).toContain('import * as schema from "./schema";');
    expect(src).not.toContain("db.find(");
  });

  it("keeps the drizzle projection routes on drizzle", async () => {
    const files = await emit(sys("drizzle"));
    const src = files.get("d/host/query-projections.store.ts") as string;
    expect(src).toContain("const db = sqlOf<NodePgDatabase<typeof schema>>(handle);");
    expect(src).toContain('import * as schema from "./schema";');
    expect(src).toContain("await db.select({");
    expect(src).not.toContain("EntityManager");
    expect(src).not.toContain("createQueryBuilder");
    // The drizzle key path keeps its `.mapWith(...)` decoder + the plain cast.
    expect(src).toContain(".mapWith(");
    expect(files.get("d/host/query-projections.wire.ts")).toContain("(r.day as Date)");
  });

  it("no longer refuses to generate (the honest gate it replaced)", async () => {
    const services = createDddServices(NodeFileSystem);
    const doc = await parseHelper(services.Ddd)(sys("mikroorm"), { validation: true });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(doc.parseResult.value as Model)));
    expect(
      diags.filter((d) => d.code === "loom.mikroorm-unsupported").map((d) => d.message),
    ).toEqual([]);
  });
});

describe("a projection filter outside the adapter's subset is refused, not dropped", () => {
  // The gate that makes the emitter's `whereToMikroFilter` call safe: an
  // aggregation whose `where` cannot lower would otherwise run UNFILTERED and
  // answer a plausible wrong number.  The per-adapter gate (deleted in packet
  // 2n) used to walk them; the target-neutral projection gate now
  // walks query-time projection filters for every adapter — this pins the
  // mikroorm case.
  //
  // The WITNESS moved TWICE.  It was first a `currentUser` principal reference
  // ("which that adapter's find path cannot bind" — never true: `filterValue`
  // has always rendered `requireCurrentUser().<claim>`; the real defect was a
  // missing `currentUser: User` parameter on three repository variants, a
  // GENERATED-project TS2554 rather than a lowering limit).  Then it was
  // `this.<refColl>.contains(x)` membership in general ("needs a correlated
  // join the adapter emits nowhere" — a claim about the EXISTS spelling, not
  // the adapter: an uncorrelated `id in (select …)` raw fragment says the same
  // thing, which is what the drizzle twin emits, and C2 packet 2c drained it).
  //
  // What is left, and what this fixture now witnesses, is SMALLER: the
  // membership's ARGUMENT is `o.id`, a COLUMN.  The join-table subquery binds
  // its target as a parameter on every adapter, so a column there has nowhere
  // to bind — and a query-time projection `where` is the only site that can
  // produce one, since it has no parameters.  The property under test (a
  // projection `where` outside the subset is REFUSED, not silently dropped into
  // an unfiltered aggregation) is unchanged.
  //
  // …and the refusal is no longer THIS gate's.  The finding recorded here while
  // re-pointing the fixture (ledger
  // `drizzle-projection-membership-column-arg-crash`) was that the SAME shape on
  // the DEFAULT node adapter was not refused at all — it CRASHED codegen with
  // "internal: where-clause for projection 'MyTotals' could not lower to
  // Drizzle, but the validator should have caught this", because a bare
  // `platform: node` deployable carries no `persistence:` selector and this gate
  // keys on one.  Wave C2 packet 2f moved the rule to `firstNonQueryableNode`
  // (`ir/validate/checks/shared.ts`), which every site and every backend
  // consults: the column argument is refused as `loom.projection-where-not-
  // queryable` on EVERY adapter, and `loom.find-predicate-unsupported` no longer
  // fires for it.  The two cases below hold exactly that — the neutral code on
  // both adapters, and the adapter code on neither.
  const unlowerableFilter = (persistence: string) => `
system M {
  api A has routes(of: Sales)
  subdomain Sales {
    context Orders has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        owner: string
        total: money
        tags: Tag id[]
      }
      projection MyTotals {
        orders: int
        from Order as o
        where o.tags.contains(o.id)
        select orders = count
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node { persistence: ${persistence} }
    contexts: [Orders]
    dataSources: [s]
    serves: A
    port: 8080
  }
}
language Domain { term Tag { plural: Tags } term Order { plural: Orders } term MyTotals { plural: MyTotalses } }
`;

  async function projectionDiags(
    persistence: string,
  ): Promise<{ code?: string; message: string }[]> {
    const services = createDddServices(NodeFileSystem);
    const doc = await parseHelper(services.Ddd)(unlowerableFilter(persistence), {
      validation: true,
    });
    return validateLoomModel(enrichLoomModel(lowerModel(doc.parseResult.value as Model))).map(
      (d) => ({ code: d.code, message: d.message }),
    );
  }

  for (const persistence of ["mikroorm", "drizzle"]) {
    it(`${persistence}: the column-argument membership is refused by the NEUTRAL gate, naming the projection`, async () => {
      const diags = await projectionDiags(persistence);
      const neutral = diags
        .filter((d) => d.code === "loom.projection-where-not-queryable")
        .map((d) => d.message);
      expect(neutral.length).toBeGreaterThan(0);
      expect(neutral.some((m) => m.includes("MyTotals"))).toBe(true);
      // It must name the COLUMN ARGUMENT, not membership in general — otherwise
      // this case would keep passing on a rule that had silently widened to
      // refuse every `contains`, which is what the adapter descriptor used to do.
      expect(neutral.some((m) => m.includes("contains(<column>)"))).toBe(true);
      // …and the ADAPTER gate is silent, on both: a refusal that still keyed on
      // `persistence:` is the defect this moved away from, and drizzle — which
      // never carried a selector — is the half that used to crash instead.
      expect(diags.map((d) => d.code)).not.toContain("loom.find-predicate-unsupported");
    });
  }

  it("a PARAMETER-argument membership lowers on mikroorm — the drained half", async () => {
    // The repository find is the site that can bind, and it is the half that
    // used to be refused with the projection half.  Emitted, not just accepted:
    // a validator that stops refusing while the emitter still stubs would be a
    // silent 500 instead of an honest error.
    const files = await emit(`
system M2 {
  api A has routes(of: Sales)
  subdomain Sales {
    context Orders has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string }
      aggregate Order is optimisticallyConcurrent, has crud { owner: string  tags: Tag id[] }
      criterion OrdersTagged(t: Tag id) of Order = this.tags.contains(t)
      query ListOrdersTagged { t: Tag id }
      queryHandler ListOrdersTagged(q: ListOrdersTagged): Order[] {
        let r = Order.all(OrdersTagged(q.t))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node { persistence: mikroorm }
    contexts: [Orders]
    dataSources: [s]
    serves: A
    port: 8080
  }
}
language Domain { term Tag { plural: Tags } term Order { plural: Orders } }
`);
    const repo = [...files.entries()].find(([k]) => k.endsWith("/order.repository.ts"))?.[1];
    expect(repo, "no order-repository.ts emitted").toBeDefined();
    expect(repo).toContain(
      'raw("id in (select __j.order_id from order_tags __j where __j.tag_id = ?)", [t])',
    );
    expect(repo).not.toContain("this find's predicate is not yet supported");
  });
});
