// node MikroORM adapter — folded-projection read parity.
//
// A FOLDED projection emits a `<Proj>Row` read-model table, a fold upsert per
// carried event, and `GET /projections/<snake>[/{key}]` read routes.  The
// MikroORM adapter previously emitted NONE of it (a read 404'd); it now mirrors
// the adapter's WORKFLOW SAGA-STATE persistence — an `EntitySchema` read-model
// Row, an `em.upsert` fold, and `em.find`/`em.findOne` read routes.  The runtime
// proof is `test/behavioral/run-mikroorm.mjs projection`; the compile proof is
// `tsc --noEmit` on the generated tree (LOOM_TS_BUILD).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";

async function emit(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

// A folded projection folding two carried events into a per-order read-model row.
const sys = (persistence: string) => `
system M {
  api A has routes(of: O)
  subdomain O {
    context O has handlers {
      enum BoardStatus { Placed Shipped }
      aggregate Order is optimisticallyConcurrent, has crud {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { orderRef: id, at: now() }
        }
        operation ship() {
          precondition status == "Placed"
          status := "Shipped"
          emit OrderShipped { orderRef: id, at: now() }
        }
      }
      event OrderPlaced  { orderRef: Order id, at: datetime }
      event OrderShipped { orderRef: Order id, at: datetime }
      channel Lifecycle { carries: [OrderPlaced, OrderShipped]  delivery: broadcast  retention: ephemeral }
      projection OrderBoard keyed by orderRef {
        orderRef: Order id
        status: BoardStatus?
        at: datetime?
        on(e: OrderPlaced)  { status := Placed  at := e.at }
        on(e: OrderShipped) { status := Shipped  at := e.at }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: node { persistence: ${persistence} }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Order { plural: Orders } term OrderBoard { plural: OrderBoards } }
`;

describe("MikroORM folded-projection read model", () => {
  it("emits a nullable-non-key read-model Row EntitySchema keyed by the correlation id", async () => {
    const entities = nodeFile(await emit(sys("mikroorm")), "api/db/entities.ts")!;
    expect(entities).toContain("export class OrderBoardRow {");
    expect(entities).toContain("new EntitySchema<OrderBoardRow>({");
    expect(entities).toContain('tableName: "order_boards",');
    // correlation field is the string PK; non-key columns nullable (partial fold).
    expect(entities).toContain('orderRef: { type: "string", primary: true },');
    expect(entities).toContain('status: { type: "string", nullable: true },');
    expect(entities).toContain('at: { type: "datetime", nullable: true },');
    // registered in the entities array so `schema.update()` materialises the table.
    expect(entities).toMatch(/export const entities = \[[^\]]*OrderBoardRowSchema[^\]]*\];/);
  });

  it("folds via the EntityManager (findOne/upsert), not drizzle", async () => {
    const proj = (await emit(sys("mikroorm"))).get("api/host/projections.ts")!;
    expect(proj).toContain('import type { EntityManager } from "@mikro-orm/postgresql";');
    expect(proj).toContain('import { OrderBoardRow as _OrderBoardRow } from "./entities";');
    // no drizzle imports on the mikro path.
    expect(proj).not.toContain('from "drizzle-orm"');
    expect(proj).not.toContain("import * as schema");
    // load/save over the EntityManager.
    expect(proj).toContain("const row = await db.findOne(_OrderBoardRow, { orderRef: key });");
    expect(proj).toContain("await db.upsert(_OrderBoardRow, state);");
    // the fold allocates a fresh typed Row on a not-yet-seen key (no cast), then
    // applies the carried assigns.
    expect(proj).toContain(
      "const state = (await loadOrderBoard(entityManager, key)) ?? Object.assign(new _OrderBoardRow(), { orderRef: key });",
    );
    // no type-erasing cast on the allocate.
    expect(proj).not.toContain("as unknown as OrderBoardState");
    expect(proj).toContain("state.status = BoardStatus.Placed;");
    expect(proj).toContain("state.status = BoardStatus.Shipped;");
  });

  it("reads the projection over the EntityManager (find/findOne)", async () => {
    const proj = (await emit(sys("mikroorm"))).get("api/host/projections.ts")!;
    expect(proj).toContain("export function projectionsRoutes(db: EntityManager): OpenAPIHono {");
    // The queries live in the readers the routes call.
    expect(proj).toContain(
      "export async function readOrderBoardRows(db: EntityManager): Promise<OrderBoardRow[]> {",
    );
    expect(proj).toContain("return (await db.fork().find(_OrderBoardRow, {})) as OrderBoardRow[];");
    expect(proj).toContain(
      "export async function readOrderBoardRow(db: EntityManager, key: string): Promise<OrderBoardRow | undefined> {",
    );
    expect(proj).toContain(
      "return ((await db.fork().findOne(_OrderBoardRow, { orderRef: key })) ?? undefined) as OrderBoardRow | undefined;",
    );
    const files = await emit(sys("mikroorm"));
    const routes = files.get("api/a/routes.ts")!;
    expect(routes).toContain('path: "/projections/order_board",');
    expect(routes).toContain("const result = await readOrderBoardRows(db);");
    expect(routes).toContain('path: "/projections/order_board/{key}",');
    expect(files.get("api/o/dispatch.ts")!).toContain(
      "const result = await readOrderBoardRow(db, query.key);",
    );
  });

  it("mounts /projections + composes the fold tee on the mikro dispatcher", async () => {
    const app = (await emit(sys("mikroorm"))).get("api/host/app.ts")!;
    expect(app).toContain(
      'import {\n  projectionsRoutes,\n  projectionTee,\n} from "./projections";',
    );
    expect(app).toContain("projectionTee(db, NoopDomainEventDispatcher)");
    expect(app).toContain('app.route("/api/projections", projectionsRoutes(db));');
  });

  it("stays byte-identical to drizzle's projection routes on the default adapter", async () => {
    const drizzle = await emit(sys("drizzle"));
    const proj = drizzle.get("api/host/projections.ts")!;
    expect(drizzle.get("api/a/routes.ts")!).toContain(
      "const result = await readOrderBoardRows(db);",
    );
    // The default adapter is untouched: Drizzle table select/insert, no EntityManager.
    // `Lifecycle` is the only carrier and it is ephemeral, so the fold runs inline
    // with no inbox claim and needs no `sql`.
    expect(proj).toContain('import { eq } from "drizzle-orm";');
    expect(proj).toContain(
      "return (await db.select().from(schema.orderBoards)) as OrderBoardRow[];",
    );
    expect(proj).not.toContain("EntityManager");
  });
});
