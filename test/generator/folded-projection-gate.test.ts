// The `requires` gate on a FOLDED (materialized) projection, on all five
// backends — the read-model half of the projection gate.
//
// A folded projection is a physical table of rows served at
// `GET /projections/<p>` and `GET /projections/<p>/{key}`.  Those are ordinary
// client-reachable read endpoints, so they take the same 403-before-read gate a
// query-time projection takes.
//
// Until this landed they could not: the gate lived inside the query-clause
// fragment of the grammar, so a folded projection (no `from`, hence no
// query-clause tail) had nowhere to put the keyword, and a validator
// (`loom.projection-gate-without-source`) rejected the combination with a
// message asserting that a folded projection "has nothing to protect".  It
// protects a table.  The gate moved to the declaration header, the five read
// emitters learned to emit it, and that validator is gone.
//
// Both routes are pinned, and the ORDER matters on the by-key one: the gate has
// to run before the lookup, or a caller who fails it still learns whether the
// key exists.
//
// The ungated control is pinned too — without it, emitting the gate
// unconditionally would satisfy every positive assertion.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string, gate: string) => `system Shop {
  roles { admin }
  user { id: string role: string }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order { code: string }
      event OrderPlaced { order: Order id  code: string }
      projection OrderBook keyed by order ${gate}{
        order: Order id
        code: string
        on(e: OrderPlaced) { code := e.code }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 auth: required }
}`;

const GATE = "requires currentUser.role == admin ";

async function fileEndingWith(platform: string, gate: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(system(platform, gate)));
  {
    const text = dotnetFile(files, suffix);
    if (text !== undefined) return text;
  }
  throw new Error(`no generated file ending with ${suffix} (platform ${platform})`);
}

/** Per backend: the read-model routes file, the emitted 403 guard, and — per
 *  route — where that route's handler starts and the call it makes to the shared
 *  reader (the read itself).  Each assertion is scoped to the slice starting at
 *  `at`, so an anchor can't be satisfied by an identical-looking string in a
 *  sibling helper.  `reader` names the file holding the shared reader and the
 *  query text each reader carries, so the call is known to be the read. */
const BACKENDS = [
  {
    name: "dotnet",
    file: "OrdersProjectionsController.cs",
    guard:
      'if (!(currentUser.Role == "admin")) throw new ForbiddenException("Forbidden: projection OrderBook");',
    list: {
      at: "public async Task<IActionResult> ListOrderBook()",
      read: "OrdersProjectionReads.ListOrderBookRowsAsync(",
    },
    byKey: {
      at: "public async Task<IActionResult> GetOrderBook(",
      read: "OrdersProjectionReads.GetOrderBookRowAsync(",
    },
    reader: {
      file: "Infrastructure/Persistence/OrdersProjectionReads.cs",
      list: "AsNoTracking().ToListAsync()",
      byKey: "FirstOrDefaultAsync(",
    },
  },
  {
    name: "java",
    file: "OrdersProjectionsController.java",
    guard:
      'if (!(Objects.equals(currentUser.role(), "admin"))) throw new ForbiddenException("Forbidden: projection OrderBook");',
    list: {
      at: "public List<OrderBookResponse> listOrderBook()",
      read: "projectionReads.listOrderBookRows()",
    },
    byKey: {
      at: "public ResponseEntity<OrderBookResponse> getOrderBook(",
      read: "projectionReads.findOrderBookRow(",
    },
    reader: {
      file: "OrdersProjectionReads.java",
      list: ".findAll()",
      byKey: ".findById(",
    },
  },
  {
    name: "python",
    file: "http/projections_routes.py",
    guard: 'raise ForbiddenError("Forbidden: projection OrderBook")',
    list: { at: "async def order_book_list(", read: "await read_order_book_rows(" },
    byKey: { at: "async def order_book_get(", read: "await read_order_book_row(" },
    reader: {
      file: "http/projections_routes.py",
      list: "session.execute(select(OrderBookRow))",
      byKey: "session.get(OrderBookRow, key)",
    },
  },
  {
    name: "elixir",
    file: "/projections_controller.ex",
    guard: '"Forbidden: projection OrderBook"',
    list: { at: "def order_book_index(", read: "ProjectionReads.order_book_rows(" },
    byKey: { at: "def order_book_show(", read: "ProjectionReads.order_book_row(" },
    reader: {
      file: "orders/projection_reads.ex",
      list: "RepoRecords.all(",
      byKey: "RepoRecords.get(",
    },
  },
] as const;

// Node routes the reads through the api unit: the list route carries its own
// gate and calls the reader, the by-key read is a scaffolded query handler whose
// dispatch function gates before the reader.
const NODE_GUARD =
  'if (!((!currentUser.isSystem) && (currentUser.role === "admin"))) throw new ForbiddenError("Forbidden: projection OrderBook");';

describe("folded projection `requires` gate", () => {
  it("node: gates BOTH read-model routes, each before its read", async () => {
    const routes = await fileEndingWith("node", GATE, "sales-api/routes.ts");
    const dispatch = await fileEndingWith("node", GATE, "orders/dispatch.ts");
    const list = routes.slice(routes.indexOf('operationId: "listOrderBook"'));
    expect(list.indexOf(NODE_GUARD)).toBeGreaterThan(-1);
    expect(list.indexOf("await readOrderBookRows(db)")).toBeGreaterThan(list.indexOf(NODE_GUARD));
    // On the by-key route a gate that ran after the lookup would let a denied
    // caller distinguish "forbidden" from "no such key".
    const byKey = dispatch.slice(
      dispatch.indexOf("export async function dispatchGetOrderBookQuery("),
    );
    expect(byKey.indexOf(NODE_GUARD)).toBeGreaterThan(-1);
    expect(byKey.indexOf("await readOrderBookRow(db, query.key)")).toBeGreaterThan(
      byKey.indexOf(NODE_GUARD),
    );
    const reader = await fileEndingWith("node", GATE, "host/projections.ts");
    expect(reader).toContain("db.select().from(schema.orderBooks)");
    expect(reader).toContain("db.select().from(schema.orderBooks).where(");
  });

  it("node: an UNGATED folded projection emits no gate", async () => {
    const routes = await fileEndingWith("node", "", "sales-api/routes.ts");
    const dispatch = await fileEndingWith("node", "", "orders/dispatch.ts");
    for (const out of [routes, dispatch]) {
      expect(out).not.toContain("Forbidden: projection OrderBook");
      expect(out).not.toContain('"admin"');
    }
  });

  for (const b of BACKENDS) {
    it(`${b.name}: gates BOTH read-model routes, each before its read`, async () => {
      const out = await fileEndingWith(b.name, GATE, b.file);
      // Two guards — one per route.  A single occurrence would mean one route
      // is open, which is the same hole with half the surface.
      const occurrences = out.split(b.guard).length - 1;
      expect(occurrences, `expected 2 gates on ${b.name}, got ${occurrences}`).toBe(2);
      for (const route of [b.list, b.byKey]) {
        const start = out.indexOf(route.at);
        expect(start, `handler '${route.at}' not found on ${b.name}`).toBeGreaterThan(-1);
        const body = out.slice(start);
        const gateAt = body.indexOf(b.guard);
        const readAt = body.indexOf(route.read);
        expect(gateAt, `no gate in '${route.at}' on ${b.name}`).toBeGreaterThan(-1);
        expect(readAt, `no read in '${route.at}' on ${b.name}`).toBeGreaterThan(-1);
        // The whole point: on the by-key route a gate that ran after the lookup
        // would let a denied caller distinguish "forbidden" from "no such key".
        expect(readAt).toBeGreaterThan(gateAt);
      }
      // The reader the routes call is where the query lives.
      const reader = await fileEndingWith(b.name, GATE, b.reader.file);
      expect(reader, `reader list query on ${b.name}`).toContain(b.reader.list);
      expect(reader, `reader by-key query on ${b.name}`).toContain(b.reader.byKey);
    });
  }

  for (const b of BACKENDS) {
    it(`${b.name}: an UNGATED folded projection emits no gate`, async () => {
      const out = await fileEndingWith(b.name, "", b.file);
      expect(out).not.toContain("Forbidden: projection OrderBook");
      expect(out).not.toContain('"admin"');
    });
  }

  it("the gate is declared in the response set, not just enforced", async () => {
    // The three backends that publish per-route response schemas from this
    // emitter declare the 403 alongside the guard, so a generated client does
    // not have to treat its own callee's authorization denial as an unexpected
    // throw.  (java/elixir publish their contract elsewhere.)
    expect(await fileEndingWith("node", GATE, "sales-api/routes.ts")).toContain(
      '403: { description: "Forbidden", content: { "application/problem+json": { schema: ProblemDetails } } },',
    );
    expect(await fileEndingWith("dotnet", GATE, "OrdersProjectionsController.cs")).toContain(
      '[ProducesResponseType(typeof(ProblemResponse), 403, "application/problem+json")]',
    );
    expect(await fileEndingWith("python", GATE, "http/projections_routes.py")).toContain(
      '403: {"model": ProblemDetails, "description": "Forbidden", "content": PROBLEM_JSON}',
    );
  });
});

describe("the folded-projection router answers a missing key as 404", () => {
  // Regression, found while adding the 403 arm.  `projectionsRoutes` was the
  // one emitted hono sub-router with NO `app.onError`, and `app.route()` runs a
  // mounted handler under the SUB-app's error handler — so the
  // `AggregateNotFoundError` this route throws escaped into hono's default
  // handler and came back as a text/plain 500.  Every other backend answered
  // 404 (`NotFound()` / `ResponseEntity.notFound()` / `not_found_response` /
  // an explicit raise), so node alone reported a missing projection key as a
  // server fault.
  it("node maps AggregateNotFoundError to 404 in the router's own onError", async () => {
    const out = await fileEndingWith("node", "", "host/projections.ts");
    expect(out).toContain("app.onError((err, c) => {");
    expect(out).toContain(
      'if (err instanceof AggregateNotFoundError) return problem(404, "Not Found", err.message, "problem.not-found");',
    );
    // …and the handler is registered INSIDE projectionsRoutes, not on the
    // parent app (where it would never see this router's throws).
    const routerAt = out.indexOf("export function projectionsRoutes(");
    expect(out.indexOf("app.onError")).toBeGreaterThan(routerAt);
  });
});
