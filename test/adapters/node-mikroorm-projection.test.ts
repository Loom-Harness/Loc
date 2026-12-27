// node MikroORM adapter — folded-projection read parity.
//
// A FOLDED projection emits a `<Proj>Row` read-model table, a fold upsert per
// carried event, and `GET /projections/<snake>[/{key}]` read routes.  Under
// MikroORM the row is an `EntitySchema` entity and the projection store reads
// and upserts it through the EntityManager.  The runtime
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
    expect(entities).toContain(
      'orderRef: { type: "string", primary: true, fieldName: "order_ref_id" },',
    );
    expect(entities).toContain('status: { type: "string", nullable: true },');
    expect(entities).toContain('at: { type: "datetime", nullable: true },');
    // registered in the entities array so `schema.update()` materialises the table.
    expect(entities).toMatch(/export const entities = \[[^\]]*OrderBoardRowSchema[^\]]*\];/);
  });

  it("mounts /projections + composes the fold tee on the mikro dispatcher", async () => {
    const app = (await emit(sys("mikroorm"))).get("api/host/app.ts")!;
    expect(app).toContain(
      'import {\n  projectionsRoutes,\n  projectionTee,\n} from "./projections";',
    );
    expect(app).toContain("projectionTee(db, NoopDomainEventDispatcher)");
    expect(app).toContain('app.route("/api/projections", projectionsRoutes());');
  });

  // Absence, which no booted leg can see: the store is the only reader of the
  // rows, and it holds only its own adapter's client.
  it("keeps each adapter's client out of the other's store, and both out of the folds", async () => {
    for (const [persistence, other] of [
      ["mikroorm", "drizzle-orm"],
      ["drizzle", "@mikro-orm"],
    ] as const) {
      const files = await emit(sys(persistence));
      expect(files.get("api/host/projections.store.ts")!).not.toContain(other);
      const folds = files.get("api/host/projections.ts")!;
      expect(folds).not.toContain("drizzle-orm");
      expect(folds).not.toContain("@mikro-orm");
      expect(folds).not.toMatch(/from "\.\/(schema|entities)"/);
    }
  });
});
