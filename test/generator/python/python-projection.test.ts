import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { pyFile, pyHas } from "../../_helpers/python-layout.js";

// ---------------------------------------------------------------------------
// Python backend — projection read models (projection.md, v1).  A projection
// folds foreign events into a read-model table (`<Proj>Row`, non-key columns
// nullable), dispatched in-process via `app/dispatch.py`, and read through
// GET /projections/<snake> + /{key}.  Parity with the Hono runtime.
// ---------------------------------------------------------------------------

const SRC = `system Shop { subdomain Sales { context Orders {
  enum OrderStatus { Placed Shipped }
  event OrderPlaced  { order: Order id, customer: Customer id }
  event OrderShipped { order: Order id }
  aggregate Customer { name: string }
  aggregate Order {
    status: OrderStatus
    create() {}
    operation ship() { emit OrderShipped { order: id } }
  }
  channel Lifecycle { carries: [OrderPlaced, OrderShipped]  retention: log  key: order }
  projection OrderBook keyed by order {
    order: Order id
    customer: Customer id?
    status: OrderStatus?
    on(e: OrderPlaced)  { customer := e.customer  status := Placed }
    on(e: OrderShipped) { status := Shipped }
  }
} } storage pg { type: postgres }
  resource oState { for: Orders, kind: state, use: pg }
  deployable salesApi { platform: python contexts: [Orders] dataSources: [oState] port: 8000 } }`;

async function build(): Promise<Map<string, string>> {
  return await generateSystemFiles(SRC);
}

function file(files: Map<string, string>, suffix: string): string {
  const key = pyHas(files, suffix) ? suffix : undefined;
  if (!key) throw new Error(`no generated file ending in ${suffix}`);
  return pyFile(files, key!)!;
}

describe("python projection runtime", () => {
  it("emits a nullable-non-key SQLAlchemy read-model row", async () => {
    const schema = file(await build(), "app/db/schema.py");
    expect(schema).toContain("class OrderBookRow(Base):");
    expect(schema).toContain('__tablename__ = "order_books"');
    expect(schema).toContain(
      "order: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)",
    );
    // non-key columns nullable
    expect(schema).toMatch(
      /customer: Mapped\[str \| None\] = mapped_column\(Uuid\(as_uuid=False\)\)/,
    );
  });
});
