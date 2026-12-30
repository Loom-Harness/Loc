// The delivery plan (`src/ir/plan/delivery.ts`): the rows one raised event
// writes, a listener's per-key order, the per-key claim and the additive
// `_outbox` columns.

import { describe, expect, it } from "vitest";
import {
  brokerStartPosition,
  consumerDestinations,
  DELIVERY_COLUMNS,
  DELIVERY_KEY_INDEX,
  type Deliverable,
  type DeliveryRow,
  deliverables,
  deliveryClaimByIdSql,
  deliveryPickSql,
  deliveryRows,
  listenerOrderKey,
  oneAtATimeDestinations,
  parkUndeliverableSql,
} from "../../../src/ir/plan/delivery.js";
import { channelPlan } from "../../../src/ir/plan/index.js";
import { systemTablesOf } from "../../../src/ir/plan/system-tables.js";
import type { SystemIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { theSystem } from "../../_helpers/system-view.js";

const TABLES = systemTablesOf({ name: "api", platform: "node" });
const KNOWN: Deliverable[] = [["Sales.Paid", "Sales/on/Track.Sales.Paid"]];

const MODEL = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { status: string }
      event OrderPlaced { order: Order id }
      event Noted { order: Order id }
      channel Lifecycle { carries: OrderPlaced delivery: queue retention: work }
      projection Book key: order {
        order: Order id
        n: int
        on(e: OrderPlaced) { n += 1 }
      }
      projection Totals {
        n: int
        on(e: OrderPlaced) { n += 1 }
      }
      workflow Ship {
        orderId: Order id
        create(p: OrderPlaced) by p.order { }
      }
    }
  }
  storage s { type: postgres }
  resource orders { for: Orders, kind: state, use: s }
  deployable d { platform: node contexts: [Orders] resources: [orders] port: 3000   serves: none
}
}
`;

async function setup(source = MODEL) {
  const model = await buildLoomModel(source);
  const sys = theSystem(model) as SystemIR;
  const contexts = sys.subdomains.flatMap((d) => d.contexts);
  const plan = channelPlan(contexts, {
    deployable: sys.deployables[0] as SystemIR["deployables"][number],
    sys,
  });
  return { sys, contexts, plan };
}

describe("deliveryRows", () => {
  it("writes one row per local listener of a durable event, keyed where the listener is", async () => {
    const { sys, contexts, plan } = await setup();
    const rows = deliveryRows(plan, contexts, sys, "OrderPlaced");
    expect(rows.map((r) => [r.kind, r.destination, r.orderKey?.kind ?? null])).toEqual(
      expect.arrayContaining([
        ["listener", "Orders/fold/Book.Orders.OrderPlaced", "field"],
        ["listener", "Orders/fold/Totals.Orders.OrderPlaced", null],
        ["listener", "Orders/create/Ship.Orders.OrderPlaced", "expr"],
      ]),
    );
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.destination)).size).toBe(rows.length);
    for (const r of rows) expect(r.tenant).toEqual({ from: "origin" });
  });

  it("a start and the reactor that continues it are one listener", async () => {
    const destinations = async (handlers: string, workflow = "Ship") => {
      const { sys, contexts, plan } = await setup(
        MODEL.replace(
          "event OrderPlaced { order: Order id }",
          "event OrderPlaced { order: Order id, next: Order id }",
        ).replace("create(p: OrderPlaced) by p.order { }", handlers),
      );
      return deliveryRows(plan, contexts, sys, "OrderPlaced")
        .map((r) => r.destination)
        .filter((d) => d.includes(workflow));
    };
    const create = "create(p: OrderPlaced) by p.order { }";
    expect(await destinations(create)).toEqual(["Orders/create/Ship.Orders.OrderPlaced"]);
    // The binding's name does not matter; the event field it reads does.
    expect(await destinations(`${create} on(q: OrderPlaced) by q.order { }`)).toEqual([
      "Orders/create/Ship.Orders.OrderPlaced",
    ]);
    expect((await destinations(`${create} on(q: OrderPlaced) by q.next { }`)).sort()).toEqual([
      "Orders/create/Ship.Orders.OrderPlaced",
      "Orders/on/Ship.Orders.OrderPlaced",
    ]);
  });

  it("writes nothing for an event no durable channel carries", async () => {
    const { sys, contexts, plan } = await setup();
    expect(deliveryRows(plan, contexts, sys, "Noted")).toEqual([]);
  });

  it("writes a channel row per listed channel, local rows unless a durable one carries it", async () => {
    const { sys, contexts, plan } = await setup();
    const binding = (channel: string, retention: "work" | "ephemeral") =>
      ({
        address: `acme.Orders.${channel}`,
        retention,
        events: ["OrderPlaced"],
      }) as unknown as (typeof plan.bindings)[number];
    const kinds = (bindings: typeof plan.bindings) =>
      deliveryRows({ ...plan, bindings }, contexts, sys, "OrderPlaced").map((r) =>
        r.kind === "channel" ? r.destination : "listener",
      );
    expect(kinds([binding("Lifecycle", "work"), binding("Pings", "ephemeral")])).toEqual([
      "acme.Orders.Lifecycle",
      "acme.Orders.Pings",
    ]);
    // The durable channel is not listed: the listeners are still durable.
    expect(kinds([binding("Pings", "ephemeral")])).toEqual([
      "listener",
      "listener",
      "listener",
      "acme.Orders.Pings",
    ]);
  });

  it("reads the order key the listener routes by", async () => {
    const { contexts, plan } = await setup();
    const book = plan.subscriptions.find(
      (s) => s.projection === "Book",
    ) as (typeof plan.subscriptions)[number];
    expect(listenerOrderKey(book, contexts)).toEqual({ kind: "field", param: "e", field: "order" });
    const ship = plan.subscriptions.find(
      (s) => s.workflow === "Ship",
    ) as (typeof plan.subscriptions)[number];
    expect(listenerOrderKey(ship, contexts)?.kind).toBe("expr");
  });
});

describe("the claim and the table", () => {
  it("the key index covers the per-key probe over the undelivered rows", () => {
    const cols = new Set(DELIVERY_COLUMNS.map((c) => c.name));
    for (const c of DELIVERY_KEY_INDEX.columns) expect(cols.has(c), c).toBe(true);
    expect(DELIVERY_KEY_INDEX.predicate).toBe("dispatched_at IS NULL");
  });

  it("every delivery column is nullable or defaulted (ruling 655)", () => {
    for (const c of DELIVERY_COLUMNS)
      expect(c.nullable || c.type === "bigserial", c.name).toBe(true);
  });

  it("the pick holds a keyed row back behind an older undelivered row of its key", () => {
    const sql = deliveryPickSql(TABLES, KNOWN);
    expect(sql).toContain("p.order_key = d.order_key");
    expect(sql).toContain("p.dispatched_at is null and p.position < d.position");
    expect(sql).toContain("skip locked");
    expect(sql).toContain("d.destination not in (select jsonb_array_elements_text($1::jsonb))");
  });

  it("the pick takes only what the app delivers, and the rest parks in the end", () => {
    const known = "(d.type, d.destination) in (('Sales.Paid', 'Sales/on/Track.Sales.Paid'))";
    expect(deliveryPickSql(TABLES, KNOWN)).toContain(`and ${known}`);
    expect(deliveryPickSql(TABLES, [])).toContain("d.dead_at is null and false");
    expect(parkUndeliverableSql(TABLES, KNOWN)).toContain(
      `(d.destination is null or (not (${known}) and d.occurred_at < `,
    );
  });

  it("what the app delivers is each event by its stored name with each destination, once", () => {
    const rows = new Map([...heard()].map(([event, of]) => [event, [...of, of[0]!]]));
    expect(deliverables(rows, (event) => `Sales.${event}`)).toEqual([
      ["Sales.Paid", "Sales/fold/Board.Paid"],
      ["Sales.Paid", "Sales/on/Track.Paid"],
      ["Sales.Paid", "bus"],
      ["Sales.Placed", "Sales/create/Mail.Placed"],
      ["Sales.Placed", "Sales/create/Track.Placed"],
      ["Sales.Placed", "Sales/fold/Board.Placed"],
    ]);
  });

  const heard = () => {
    const row = (kind: DeliveryRow["kind"], destination: string, sub?: object) =>
      ({ kind, destination, subscription: sub }) as unknown as DeliveryRow;
    return new Map([
      [
        "Placed",
        [
          row("listener", "Sales/fold/Board.Placed", { projection: "Board" }),
          row("listener", "Sales/create/Track.Placed", { workflow: "Track" }),
          row("listener", "Sales/create/Mail.Placed", { workflow: "Mail" }),
        ],
      ],
      [
        "Paid",
        [
          row("listener", "Sales/fold/Board.Paid", { projection: "Board" }),
          row("listener", "Sales/on/Track.Paid", { workflow: "Track" }),
          row("channel", "bus"),
        ],
      ],
    ]);
  };

  it("one consumer's destinations are ordered together, across its events", () => {
    const track = ["Sales/create/Track.Placed", "Sales/on/Track.Paid"];
    const board = ["Sales/fold/Board.Paid", "Sales/fold/Board.Placed"];
    const together = consumerDestinations(heard());
    expect(Object.fromEntries(together)).toEqual({
      [track[0]!]: track,
      [track[1]!]: track,
      [board[0]!]: board,
      [board[1]!]: board,
    });
    expect(deliveryPickSql(TABLES, KNOWN, together)).toContain(
      `then array[${track.map((name) => `'${name}'`).join(", ")}]`,
    );
  });

  it("a channel's rows and a projection's go out one at a time, a workflow's do not", () => {
    const board = ["Sales/fold/Board.Paid", "Sales/fold/Board.Placed"];
    expect(Object.fromEntries(oneAtATimeDestinations(heard()))).toEqual({
      [board[0]!]: board,
      [board[1]!]: board,
      bus: ["bus"],
    });
  });

  it("the claim by id leaves a row that was put off since the pick", () => {
    expect(deliveryClaimByIdSql(TABLES)).toContain("d.next_attempt_at <= now()");
  });

  it("a kafka work queue starts at the earliest offset, a log at the latest", () => {
    expect(brokerStartPosition({ transport: "kafka", delivery: "queue", retention: "work" })).toBe(
      "earliest",
    );
    expect(
      brokerStartPosition({ transport: "kafka", delivery: "broadcast", retention: "log" }),
    ).toBe("latest");
    expect(
      brokerStartPosition({ transport: "rabbitmq", delivery: "queue", retention: "work" }),
    ).toBe("latest");
  });
});
