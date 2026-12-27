import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// Context integration test emission on the node/Hono backend (test-placement.md,
// Phase 3a). A `context`-nested `test` (no `for`) emits an in-process,
// repository-backed `test/<ctx>.integration.test.ts` that reads a PG_URL, applies
// the drizzle migrations, wires the repos, and persists→reads.  What the emitted file
// does (creates and operations through the gated functions, finds read back) is run by
// `scripts/context-integration-e2e.sh`; here stand its wiring and its imports.
// ---------------------------------------------------------------------------

const SRC = `
system Shop {
  subdomain Sales { context Ordering has handlers {
    aggregate Order is optimisticallyConcurrent { code: string  qty: int }
    test "persists and reads back an order" {
      let o = Order.create(code: "abc", qty: 2)
      let found = Order.find(o.id)
      expect(found.qty).toBe(2)
    }
  } }
  api ShopApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: Ordering, kind: state, use: db }
  deployable api { platform: node contexts: [Ordering] serves: ShopApi dataSources: [st] port: 8080 }
}`;

const get = (files: Map<string, string>, suffix: string): string | undefined =>
  [...files.entries()].find(([p]) => p.endsWith(suffix))?.[1];

describe("Hono: context integration test emission (Phase 3a)", () => {
  it("emits test/<ctx>.integration.test.ts with the in-process boot + persist/read body", async () => {
    const files = await generateSystemFiles(SRC);
    const f = get(files, "test/ordering.integration.test.ts");
    expect(f, "ordering.integration.test.ts").toBeDefined();
    // Provisioning-agnostic boot: reads a PG_URL and migrates once; each test
    // wires its repositories inside a transaction rolled back at its end.
    expect(f).toContain("process.env.TEST_DATABASE_URL");
    // Its own database, never the shared `postgres` one.
    expect(f).toContain('?? "postgres://postgres:postgres@localhost:5432/api" });');
    expect(files.get("db-init/00-create-databases.sql")).toContain('CREATE DATABASE "api"');
    expect(f).toContain(
      'await migrate(drizzle(pool, { schema }), { migrationsFolder: "./migrations" });',
    );
    expect(f).toContain("repos = { order: new OrderRepository(work) };");
    expect(f).toContain('describe("Ordering (integration)"');
  });

  // What the MikroORM test does is run by `scripts/context-integration-e2e.sh`;
  // this holds that it names nothing a MikroORM project does not have.
  it("connects through the project's own adapter under `persistence: mikroorm`", async () => {
    const files = await generateSystemFiles(
      SRC.replace("platform: node ", "platform: node { persistence: mikroorm } "),
    );
    const f = get(files, "test/ordering.integration.test.ts")!;
    expect(f).not.toMatch(/drizzle|host\/schema|from "pg"/);
    const deps = JSON.parse(get(files, "api/package.json")!).dependencies;
    const packages = [...f.matchAll(/from "([^."][^"]*)"/g)].map((m) => m[1]!);
    expect(packages.filter((p) => p !== "vitest")).toEqual(["@mikro-orm/postgresql"]);
    expect(deps).toHaveProperty("@mikro-orm/postgresql");
    const local = [...f.matchAll(/(?:from |import\()"\.\.\/([^"]+)"/g)].map((m) => m[1]!);
    expect(local).toContain("mikro-orm.config");
    expect(local.filter((m) => !files.has(`api/${m}.ts`))).toEqual([]);
  });

  it("emits nothing for a context with no integration test", async () => {
    const files = await generateSystemFiles(SRC.replace(/test "persists[\s\S]*?\}\n/, ""));
    expect(get(files, "integration.test.ts")).toBeUndefined();
  });

  it("wires the SYNCHRONOUS in-process dispatcher when the context runs workflows", async () => {
    const withWorkflow = `
system Ship {
  subdomain F { context Fulfillment has handlers {
    aggregate Order is optimisticallyConcurrent {
      customerId: string  status: string
      operation place() { precondition status == "Draft"  status := "Placed"  emit OrderPlaced { order: id, at: now() } }
    }
    aggregate Shipment is optimisticallyConcurrent { orderRef: Order id  status: string }
    event OrderPlaced { order: Order id, at: datetime }
    channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: log }
    command CreateShipment { orderRef: Order id  status: string }
    commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
      let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
      return o.id
    }

    workflow OrderFulfillment {
      orderId: Order id
      create(p: OrderPlaced) by p.order { send CreateShipment { orderRef: p.order, status: "Pending" } }
    }
    test "placing transitions to Placed" {
      let o = Order.create(customerId: "c1", status: "Draft")
      o.place()
      let found = Order.find(o.id)
      expect(found.status).toBe("Placed")
    }
  } }
  api FApi has routes(of: F)
  storage pg { type: postgres }
  resource st { for: Fulfillment, kind: state, use: pg }
  deployable d { platform: node contexts: [Fulfillment] serves: FApi dataSources: [st] port: 4000 }
}`;
    const files = await generateSystemFiles(withWorkflow);
    const f = get(files, "test/fulfillment.integration.test.ts");
    expect(f, "fulfillment.integration.test.ts").toBeDefined();
    expect(f).toContain('import { createInProcessDispatcher } from "../host/workflows";');
    expect(f).toContain("const events = createInProcessDispatcher(scoped);");
  });

  // `host/workflows.ts` exports `createInProcessDispatcher` only for a
  // deployable with event subscriptions or durable events; a workflow alone
  // (a command-started one, nothing reacting) does not emit it.  The test must
  // not import a factory that is not there (TS2305 in the generated project).
  it("a workflow with no event subscription uses the no-op dispatcher (no factory is emitted)", async () => {
    const noReactor = `
system Shop {
  subdomain Sales { context Ordering has handlers {
    aggregate Order is optimisticallyConcurrent {
      code: string  qty: int
      operation bump() { qty := qty + 1  emit OrderBumped { order: id } }
    }
    event OrderBumped { order: Order id }
    command CreateOrder { code: string  qty: int }
    commandHandler CreateOrder(cmd: CreateOrder): Order id {
      let o = Order.create(code: cmd.code, qty: cmd.qty)
      return o.id
    }

    workflow placeOrder {
      create(code: string) { send CreateOrder { code: code, qty: 1 } }
    }
    test "persists and reads back an order" {
      let o = Order.create(code: "abc", qty: 2)
      let found = Order.find(o.id)
      expect(found.qty).toBe(2)
    }
  } }
  api ShopApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: Ordering, kind: state, use: db }
  deployable api { platform: node contexts: [Ordering] serves: ShopApi dataSources: [st] port: 8080 }
}`;
    const files = await generateSystemFiles(noReactor);
    const wf = get(files, "host/workflows.ts");
    expect(wf, "host/workflows.ts").toBeDefined();
    expect(wf).not.toContain("createInProcessDispatcher");
    const f = get(files, "test/ordering.integration.test.ts") ?? "";
    expect(f).not.toContain("createInProcessDispatcher");
    expect(f).toContain('import { NoopDomainEventDispatcher } from "../host/events";');
    expect(f).toContain("const events = NoopDomainEventDispatcher;");
  });
});

// A context-level test body may construct a value object and name an enum; the
// emitted file must import them (it imported only the repo'd aggregates + Ids:
// TS2304).  Derived from the names the rendered body spells — a body naming
// neither imports neither, so the header stays unused-import clean.
const DOCKING = (body: string) => `
system Ports {
  subdomain Harbour { context Docking has handlers {
    enum Size { Small, Large }
    aggregate Ship is optimisticallyConcurrent, has crud { name: string  size: Size }
    valueObject Berth { ship: Ship id  position: int }
    aggregate Dock is optimisticallyConcurrent, has crud { name: string  berth: Berth }
    aggregate Crew is optimisticallyConcurrent, has crud { name: string }
    test "a dock holds a berth naming a ship" {
${body}
    }
  } }
  api DockingApi has routes(of: Harbour)
  storage primary { type: postgres }
  resource dState { for: Docking, kind: state, use: primary }
  deployable d { platform: node contexts: [Docking] dataSources: [dState] serves: DockingApi port: 4000 }
}`;

describe("Hono: context integration test imports the value objects / enums its body uses", () => {
  it("imports a constructed value object and a named enum from host/value-objects", async () => {
    const f =
      get(
        await generateSystemFiles(
          DOCKING(`      let s = Ship.create(name: "Aurora", size: Size.Large)
      let d = Dock.create(name: "North", berth: Berth { ship: s.id, position: 3 })
      let found = Dock.find(d.id)
      expect(found.berth.position).toBe(3)`),
        ),
        "test/docking.integration.test.ts",
      ) ?? "";
    expect(f).toContain("new Berth(s.id, 3)");
    expect(f).toContain("Size.Large");
    expect(f).toContain('import { Berth } from "../host/value-objects";');
    expect(f).toContain('import { Size } from "../host/value-objects";');
  });

  it("imports neither when the body names neither", async () => {
    const f =
      get(
        await generateSystemFiles(
          DOCKING(`      let c = Crew.create(name: "Aurora")
      let found = Crew.find(c.id)
      expect(found.name).toBe("Aurora")`),
        ),
        "test/docking.integration.test.ts",
      ) ?? "";
    expect(f).not.toContain("value-objects");
  });
});
