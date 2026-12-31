// Lowering + validation coverage for the generalised `projection` query-time
// comprehension (read-path-architecture.md rev.13): the surface + IR +
// validation gates.  Every backend emits the query-time read, so a query-time /
// `join` projection lowers fully and validates clean on every backend.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import {
  allContexts,
  type ExprIR,
  isMaterializedProjection,
  isQueryTimeProjection,
  isSingletonProjection,
} from "../../src/ir/types/loom-ir.js";
import { loweredProjection } from "../../src/ir/types/lowered.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { dotnetFile, dotnetHas } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const wrap = (body: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum OrderStatus { Draft Confirmed Closed }
      event OrderPlaced { order: Order id }
      aggregate Customer { name: string  region: string }
      aggregate Order {
        status: OrderStatus  placedAt: datetime  customerId: Customer id  lineCount: int  total: money
        create() {}
      }
      criterion InRegion(region: string) of Order as o = o.region == region
      ${body}
    }
  }
}
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`;

async function lowerProjection(name: string, body: string) {
  const { model } = await parseString(wrap(body), { validate: false });
  const loom = lowerModel(model);
  const ctx = allContexts(loom).find((c) => c.name === "Orders")!;
  return ctx.projections.find((p) => p.name === name)!;
}

async function projectionErrors(body: string) {
  const { model } = await parseString(wrap(body), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.severity === "error",
  );
}

async function projectionErrorCodes(body: string): Promise<string[]> {
  return (await projectionErrors(body)).map((d) => d.code ?? "");
}

const QUERY_TIME = `
  projection OrdersInRegion(region: string) key: orderId {
    orderId: Order id  lineCount: int  customerName: string
    from Order as o
    where InRegion(region) and o.status == Confirmed
    join Customer as c on o.customerId
    select orderId = o.id, lineCount = o.lineCount, customerName = c.name
  }
`;

describe("projection comprehension — lowering", () => {
  it("lowers params, source + alias, joins, and selects", async () => {
    const p = await lowerProjection("OrdersInRegion", QUERY_TIME);
    expect(loweredProjection(p).params.map((x) => x.name)).toEqual(["region"]);
    expect(p.correlationField).toBe("orderId");
    expect(p.query?.source).toBe("Order");
    expect(p.query?.sourceAlias).toBe("o");
    expect(p.query?.joins.map((j) => ({ agg: j.aggregate, alias: j.alias }))).toEqual([
      { agg: "Customer", alias: "c" },
    ]);
    expect(p.query?.selects?.map((s) => s.field)).toEqual(["orderId", "lineCount", "customerName"]);
  });

  it("derives a by-id auxiliary (path + mapVar) from the `join` clause", async () => {
    const p = await lowerProjection("OrdersInRegion", QUERY_TIME);
    expect(p.query?.auxiliaries).toEqual([
      { path: ["customerId"], aggName: "Customer", mapVar: "customerById" },
    ]);
  });

  it("resolves a join-alias read (`c.name`) to a member on an entity-typed local (no unknown ref)", async () => {
    const p = await lowerProjection("OrdersInRegion", QUERY_TIME);
    const sel = p.query!.selects!.find((s) => s.field === "customerName")!.expr as ExprIR;
    expect(sel).toMatchObject({
      kind: "member",
      member: "name",
      receiver: { kind: "ref", name: "c", refKind: "let" },
      receiverType: { kind: "entity", name: "Customer", declKind: "aggregate" },
    });
  });

  it("reifies a named-criterion `where` (criterionRef), like a retrieval", async () => {
    const p = await lowerProjection(
      "ByRegion",
      `projection ByRegion(region: string) key: orderId {
        orderId: Order id
        from Order as o where InRegion(region)
        select orderId = o.id
      }`,
    );
    expect(p.query?.criterionRef?.name).toBe("InRegion");
  });

  it("derives materialized/singleton/query-time from clause presence (not stamped)", async () => {
    const qt = await lowerProjection("OrdersInRegion", QUERY_TIME);
    expect(isQueryTimeProjection(qt)).toBe(true);
    expect(isMaterializedProjection(qt)).toBe(false);
    expect(isSingletonProjection(qt)).toBe(false);

    const singleton = await lowerProjection(
      "Dash",
      `projection Dash {
        openOrders: int
        from Order as o where o.status == Confirmed
        select openOrders = o.lineCount.count
      }`,
    );
    expect(isSingletonProjection(singleton)).toBe(true);

    const folded = await lowerProjection(
      "OrderBook",
      `projection OrderBook key: order {
        order: Order id  status: OrderStatus
        on(e: OrderPlaced) { status := Confirmed }
      }`,
    );
    expect(isMaterializedProjection(folded)).toBe(true);
    expect(isQueryTimeProjection(folded)).toBe(false);
    expect(folded.query).toBeUndefined();
  });
});

// A full system (with a deployable) so the backend-conditional gate + the Hono
// emit are exercised — the query-time projection reads aggregate `Order`.
const SYS = (platform = "node"): string => `
system S {
  subdomain Sales {
    context Orders has handlers {
      enum OrderStatus { Draft Confirmed Closed }
      aggregate Customer { name: string }
      aggregate Order { status: OrderStatus  customerId: Customer id  lineCount: int
        create() {} }
      criterion IsConfirmed of Order = status == Confirmed
      projection OrdersView key: orderId {
        orderId: Order id  lineCount: int  customerName: string
        from Order as o
        where IsConfirmed
        join Customer as c on o.customerId
        select orderId = o.id, lineCount = o.lineCount, customerName = c.name
      }
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}  contexts: [Orders]  resources: [s]  serves: A  port: 3000 }
}
language Domain { term Customer { plural: Customers } term Order { plural: Orders } term OrdersView { plural: OrdersViews } }
`;

async function sysErrorCodes(platform: string): Promise<string[]> {
  const { model } = await parseString(SYS(platform), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

describe("projection comprehension — validation gates", () => {
  it("emits a query-time projection on every backend (all five have ported it)", async () => {
    // node (PR-C), python (PR-D), elixir (PR-E), java (PR-F), dotnet (PR-G).
    for (const platform of ["node", "python", "elixir", "java", "dotnet"]) {
      expect(await sysErrorCodes(platform)).toEqual([]);
    }
  });

  it("rejects a `from` source AND `on(e)` folds together (reserved combo)", async () => {
    const codes = await projectionErrorCodes(`
      projection Hybrid key: orderId {
        orderId: Order id  status: OrderStatus
        on(e: OrderPlaced) { }
        from Order as o where o.status == Confirmed
        select orderId = o.id
      }
    `);
    expect(codes).toContain("loom.projection-query-and-fold-invalid");
  });

  // With no `from`, a clause reads the projection's own stored row.
  it.each([
    ["join", "join Customer as c on who  select size = c.name"],
    ["select", "select size = who"],
    ["where", "where n > 1"],
  ])("rejects a `%s` beside `on(e)` folds, with no `from`", async (clause, clauses) => {
    const { model } = await parseString(
      `system S { subdomain M { context C has handlers {
        aggregate Customer { name: string  create() {} }
        event Hired { who: Customer id  n: int }
        projection R key: who {
          who: Customer id  n: int  size: string?
          on(h: Hired) { n := h.n }
          ${clauses}
        }
      } } }`,
      { validate: false },
    );
    const found = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.severity === "error",
    );
    expect(found.map((d) => d.code)).toEqual(["loom.projection-query-and-fold-invalid"]);
    expect(found[0]?.message).toContain(`'${clause}'`);
  });

  it("rejects an aggregation argument whose alias stands in parentheses", async () => {
    const codes = await projectionErrorCodes(`
      projection Lines { n: int  from Order as o  select n = sum((o).lineCount) }
    `);
    expect(codes).toContain("loom.projection-aggregate-arg-not-columnar");
  });

  // A projection's `where` is a SELECTION position — pushed down to SQL by
  // every backend — so it carries the same queryable-subset contract as a
  // repository `find … where` and a `retrieval` `where`.  Nothing checked it
  // until now, and the two exits were both bad on a model that parsed with ZERO
  // errors: node/drizzle threw `internal: where-clause for find '…' could not
  // lower to Drizzle` at generate time, while the DIRECT-TABLE paths (a
  // workflow-/projection-sourced read, an aggregation) dropped the filter
  // SILENTLY on node and python — an endpoint that returns every row.
  it("rejects a non-queryable `where` (arithmetic) on a query-time projection", async () => {
    const diags = await projectionErrors(`
      projection BigOrders {
        code: string
        from Order as o
        where o.lineCount + 1 > 5
        select code = o.status
      }
    `);
    const hit = diags.find((d) => d.code === "loom.projection-where-not-queryable");
    expect(hit, "the non-queryable where is rejected").toBeDefined();
    expect(hit?.message).toContain("BigOrders");
    expect(hit?.message).toContain("arithmetic '+'");
  });

  it("rejects a non-queryable `where` on an AGGREGATION (the silently-dropped-filter shape)", async () => {
    // The repro from the audit: node's and python's aggregation route lower the
    // `where` separately from the repository find, and used to emit no
    // `.where(…)` at all when it failed to lower — a total over the WHOLE table.
    const codes = await projectionErrorCodes(`
      projection SalesTotals {
        orders: int
        from Order as o
        where o.lineCount + 1 > 5
        select orders = count
      }
    `);
    expect(codes).toContain("loom.projection-where-not-queryable");
  });

  it("accepts a queryable `where` (comparisons, &&, params, enum values)", async () => {
    const codes = await projectionErrorCodes(`
      projection ConfirmedBig(min: int) {
        code: string
        from Order as o
        where o.status == Confirmed and o.lineCount > min
        select code = o.status
      }
    `);
    expect(codes).not.toContain("loom.projection-where-not-queryable");
  });

  it.each([
    ["a field that is not an id", "Customer", "o.lineCount"],
    ["the id of another aggregate", "Customer", "o.id"],
    ["an id read off an earlier join's row", "Order", "c.id"],
    ["a computed value", "Customer", "(o.lineCount > 1 ? o.customerId : o.customerId)"],
  ])("refuses a join key that is %s", async (_, aggregate, key) => {
    const codes = await projectionErrorCodes(`
      projection Joined {
        orderId: Order id
        from Order as o
        join Customer as c on o.customerId
        join ${aggregate} as x on ${key}
        select orderId = o.id
      }
    `);
    expect(codes).toContain("loom.projection-join-key-mismatch");
  });

  it("admits one aggregate joined under two aliases", async () => {
    const codes = await projectionErrorCodes(`
      projection Joined {
        orderId: Order id
        from Order as o
        join Customer as c on o.customerId
        join Customer as x on c.id
        select orderId = o.id
      }
    `);
    expect(codes).not.toContain("loom.projection-join-key-mismatch");
  });

  // A tenant row's `tenant` is its registry row's id.
  it.each([
    ["admits the registry joined on a row's tenant", "Org", "n.tenant", false],
    ["refuses another aggregate joined on it", "Tag", "n.tenant", true],
    ["refuses the registry joined on another string", "Org", "n.text", true],
  ])("%s", async (_, aggregate, key, refused) => {
    const { model } = await parseString(
      `system S {
        user { id: guid  tenantId: Org id }
        subdomain M {
          tenancy using Org
          context C has handlers {
            aggregate Org has crud { name: string }
            aggregate Tag has crud { name: string }
            aggregate Note is tenantOwned has crud { text: string }
            projection Notes { text: string  org: string
              from Note as n
              join ${aggregate} as x on ${key}
              select text = n.text, org = x.name
            }
          }
        }
      }`,
      { validate: false },
    );
    const codes = validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
    expect(codes.includes("loom.projection-join-key-mismatch")).toBe(refused);
  });

  it("leaves today's folded projection untouched (no comprehension diagnostics)", async () => {
    const codes = await projectionErrorCodes(`
      projection OrderBook key: order {
        order: Order id  status: OrderStatus
        on(e: OrderPlaced) { status := Confirmed }
      }
    `);
    expect(codes).not.toContain("loom.projection-query-and-fold-invalid");
  });
});

describe("projection comprehension — Hono emission", () => {
  it("emits a `/projections/<name>` route reading through the synthesised repo find + join map", async () => {
    const files = await generateSystemFiles(SYS("node"));
    const qp = dotnetFile(files, "host/query-projections.store.ts");
    expect(qp, "query-projections file emitted").toBeDefined();
    // The route is the written one, over the projection's paged reader.
    const http = dotnetFile(files, "/a/routes.ts");
    expect(http).toContain(`path: "/projections/orders_view"`);
    expect(http).toMatch(/await page\w+\(work, /);
    expect(dotnetFile(files, "/dispatch.ts")).toContain("await readQueryOrdersViewPage(");
    const answer = dotnetFile(files, "host/query-projections.ts");
    expect(answer).toContain(`const OrdersViewResponse = z.array(OrdersViewRow)`);
    // Sources rows via the synthesised repo find (repository-builder.ts).
    expect(qp).toContain("const rows = await repo.ordersView();");
    // `join Customer as c on o.customerId` → batched by-id load…
    expect(qp).toContain(
      "const customerById = new Map((await customerRepo.findManyByIds(rows.map((r) => r.customerId)))",
    );
    // …and the `select customerName = c.name` reads through the loaded map —
    // LEFT-JOIN shape (wave 1, G2667-D3): the lookup is made once per row and
    // an absent join target fills the field with null instead of throwing.
    expect(qp).toContain("ordersViewWire(r, customerById.get(r.customerId as string))");
    const wire = dotnetFile(files, "host/query-projections.wire.ts");
    expect(wire).toContain("customer: ReadOnlyCustomer | undefined,");
    expect(wire).toContain("customerName: customer === undefined ? null : customer.name");
    // The synthesised find lands on the Order repository.
    const repo = dotnetFile(files, "/order.repository.ts");
    expect(repo).toContain("async ordersView(): Promise<LoadedOrder[]>");
  });

  it("emits the Python twin — synthesised find + join map + alias select", async () => {
    const files = await generateSystemFiles(SYS("python"));
    const qp = [...files.entries()].find(([p]) =>
      p.endsWith("host/query_projection_routes.py"),
    )?.[1];
    expect(qp, "python query-projections file emitted").toBeDefined();
    expect(qp).toContain('@router.get("/orders_view"');
    expect(qp).toContain("rows = await repo.orders_view()");
    expect(qp).toContain(
      "customer_by_id = {str(customer.id): customer for customer in await customer_repo.find_many_by_ids([order.customer_id for order in rows])}",
    );
    // LEFT-JOIN shape (wave 1, G2667-D3): a guarded walrus lookup, None when absent.
    expect(qp).toContain(
      '"customerName": (joined.name if (joined := customer_by_id.get(str(order.customer_id))) is not None else None),',
    );
    const repo = [...files.entries()].find(([, t]) =>
      t.includes("async def orders_view(self)"),
    )?.[1];
    expect(repo).toContain("async def orders_view(self) -> list[Order]:");
  });

  it("emits the Elixir twin — live source find + join bulk-load map + alias select", async () => {
    const files = await generateSystemFiles(SYS("elixir"));
    const mod = dotnetFile(files, "query_projections/orders_view.ex");
    expect(mod, "elixir query-projection module emitted").toBeDefined();
    // Source find over the aggregate, with the `where IsConfirmed` predicate
    // inlined (enum → dumped declared string under the Ecto query context).
    // Both reads start from their aggregate's scoped `base_query/0`.
    expect(mod).toContain(
      'from(order in D.Orders.Order.base_query(), where: order.status == ^"Confirmed")',
    );
    expect(mod).toContain("|> RepoRecords.all(current_user: current_user)");
    // `join Customer as c on o.customerId` → a batched id→struct map…
    expect(mod).toContain("customer_by_id =");
    expect(mod).toContain(
      "from(row in D.Orders.Customer.base_query(), where: row.id in ^Enum.map(rows, fn order -> order.customer_id end))",
    );
    expect(mod).toContain("|> Map.new(&{&1.id, &1})");
    // …and the `select customerName = c.name` reads through the loaded map —
    // LEFT-JOIN shape (wave 1, G2667-D3): the total `joined/2` reader, nil when absent.
    expect(mod).toContain(
      "customerName: joined(Map.get(customer_by_id, order.customer_id), :name)",
    );
    // `select orderId = o.id` / `lineCount = o.lineCount` render off `record`.
    expect(mod).toContain("orderId: order.id");
    expect(mod).toContain("lineCount: order.line_count");
    // A project-wide controller exposes `GET /api/projections/orders_view`.
    const ctrl = [...files.entries()].find(([p]) =>
      p.endsWith("/query_projections_controller.ex"),
    )?.[1];
    expect(ctrl).toContain("def orders_view(conn, _params) do");
    expect(ctrl).toContain("D.Orders.QueryProjections.OrdersView.run(current_user)");
  });

  it("emits the Java twin — synthesised repo find + join bulk-load map + alias select", async () => {
    const files = await generateSystemFiles(SYS("java"));
    const svc = dotnetFile(files, "OrdersQueryProjections.java");
    expect(svc, "java query-projection service emitted").toBeDefined();
    // Source rows via the synthesised repo find (queryProjectionFindsFor).
    expect(svc).toContain("orderRepository.ordersView().stream()");
    // `join Customer as c on o.customerId` → a bulk-load-by-id Map…
    expect(svc).toContain("var customerById = customerRepository.findAll().stream()");
    expect(svc).toContain(
      ".collect(Collectors.toMap(loaded -> loaded.id().value(), loaded -> loaded));",
    );
    // …and `select customerName = c.name` reads through the loaded map —
    // LEFT-JOIN shape (wave 1/2, G2667-D3): a null-guarded lookup, wire `null`
    // when the join target is absent (soft-deleted / out-of-tenant / dangling).
    expect(svc).toContain(
      "customerById.get(a.customerId().value()) == null ? null : customerById.get(a.customerId().value()).name()",
    );
    // The synthesised find lands on the Order repository with the inlined `where`.
    const repo = dotnetFile(files, "OrderJpaRepository.java");
    expect(repo).toContain("List<Order> ordersView();");
    // Route under /projections; a query-time <Proj>Row record is emitted.
    const ctrl = dotnetFile(files, "OrdersQueryProjectionsController.java");
    expect(ctrl).toContain('@GetMapping("/orders_view")');
    expect(dotnetHas(files, "OrdersViewRow.java")).toBe(true);
  });

  it("emits the .NET twin — synthesised repo find + join dictionary + alias select", async () => {
    const files = await generateSystemFiles(SYS("dotnet"));
    const handler = dotnetFile(files, "Application/Projections/OrdersViewQpHandler.cs");
    expect(handler, "dotnet query-projection handler emitted").toBeDefined();
    // Source rows via the synthesised repo find (mergeViewsAsFinds).
    expect(handler).toContain("var rows = await _orders.OrdersViewAsync(cancellationToken);");
    // `join Customer as c on o.customerId` → a bulk-load-by-id Dictionary…
    expect(handler).toContain(
      "var customerById = (await _customers.FindManyByIdsAsync(rows.Select(d => d.CustomerId).ToList(), cancellationToken)).ToDictionary(item => item.Id);",
    );
    // …and `select customerName = c.name` reads through the loaded dictionary,
    // via the TOTAL lookup (G2667-D3): a join target the joined aggregate's own
    // capability filters exclude is absent from that dictionary, and indexing it
    // directly was a `KeyNotFoundException` 500 on data the model permits.
    expect(handler).toContain(
      // … and the absent branch is wire `null`, the present one cast to the
      // row's nullable member type (RS-34 — `default!` read `0` for a value type).
      "(customerById.TryGetValue(d.CustomerId, out var joined) ? (string?)(joined.Name) : null)",
    );
    // The synthesised find lands on the Order repository impl with the inlined `where`.
    const repo = dotnetFile(files, "Repositories/OrderRepository.cs");
    expect(repo).toContain("public async Task<List<Order>> OrdersViewAsync(");
    expect(repo).toContain("x.Status == OrderStatus.Confirmed");
    // Route under /projections; no phantom folded <Proj>Row EF DbSet.
    const ctrlCs = dotnetFile(files, "Api/OrdersQueryProjectionsController.cs");
    expect(ctrlCs).toContain('[HttpGet("orders_view")]');
    const db = dotnetFile(files, "AppDbContext.cs");
    expect(db).not.toContain("OrdersViewRow");
  });
});
