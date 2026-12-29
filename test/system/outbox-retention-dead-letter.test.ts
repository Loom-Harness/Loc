import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// Every outbox relay — each backend, each persistence adapter, the standalone
// and the broker-publishing shape — must agree on three behaviours:
//   - the poll reads only PENDING rows (`dispatched_at IS NULL AND dead_at IS
//     NULL`, the partial index's predicate), never the old `attempts < max`;
//   - a row whose attempts run out is stamped `dead_at` and logs
//     `event_dead_lettered` once, with the row id;
//   - dispatched rows older than `OUTBOX_RETENTION_DAYS` (default 7) are
//     purged periodically.
// See docs/channels.md § "Outbox retention and dead letters".

const standalone = (deployable: string) => `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        customerId: string
        status: string
        operation place() { precondition status == "Draft"  status := "Placed"  emit OrderPlaced { order: id } }
      }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: log }
      workflow Fulfil {
        orderId: Orders.Order id
        status: string
        create(p: Orders.OrderPlaced) by p.order { status := "Pending" }
      }
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api { platform: ${platformSource(deployable)} contexts: [Orders] dataSources: [ordersState] port: 3000  serves: none }
}
`;

// A durable `work` channel bound to rabbitmq: the producer's relay publishes
// drained rows to the broker instead of redelivering locally.
const broker = (platform: string) => `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        customerId: string
        status: string
        operation place() { precondition status == "Draft"  status := "Placed"  emit OrderPlaced { order: id } }
      }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: work }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment has crud {
        orderRef: Orders.Order id${platform === "node" ? " unchecked" : ""}
        status: string
      }
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000  serves: none }
  deployable shipApi  { platform: ${platformSource(platform)} contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001  serves: none }
}
`;

interface RelayShape {
  /** The poll's pending-row filter. */
  poll: string;
  /** Any fragment that would mean the poll still filters on attempts. */
  stalePoll: string;
  /** The retention purge's DELETE. */
  purge: string;
  /** Stamping `dead_at` on the exhausted row. */
  dead: string;
  /** The dead-letter warning, carrying the row id. */
  deadLog: string;
}

const SHAPES: Record<string, RelayShape> = {
  node: {
    poll: "where d.dispatched_at is null and d.dead_at is null",
    stalePoll: "lt(schema.outbox.attempts",
    purge: ".delete(schema.outbox).where(lt(schema.outbox.dispatchedAt, cutoff))",
    dead: "deadAt: failure.retryAt === null ? new Date() : null",
    deadLog: 'event: "event_dead_lettered", id: message.id',
  },
  mikroorm: {
    poll: "where d.dispatched_at is null and d.dead_at is null",
    stalePoll: "attempts: { $lt",
    purge: ".nativeDelete(LoomOutboxRow, { dispatchedAt: { $lt: cutoff } })",
    dead: "deadAt: failure.retryAt === null ? new Date() : null",
    deadLog: 'event: "event_dead_lettered", id: message.id',
  },
  python: {
    poll: ".where(LoomOutboxRow.dead_at.is_(None))",
    stalePoll: "LoomOutboxRow.attempts < max_attempts",
    purge: "delete(LoomOutboxRow).where(LoomOutboxRow.id.in_(expired))",
    dead: "row.dead_at = datetime.now(UTC)",
    deadLog: '"event_dead_lettered", id=event_id',
  },
  java: {
    poll: "findTop50ByDispatchedAtIsNullAndDeadAtIsNullOrderByOccurredAtAsc()",
    stalePoll: "AttemptsLessThan",
    purge:
      "DELETE FROM _outbox WHERE id IN (SELECT id FROM _outbox WHERE dispatched_at < :cutoff LIMIT 1000)",
    dead: "row.setDeadAt(Instant.now());",
    deadLog: '"event_dead_lettered", "warn", "id", row.getId().toString()',
  },
  elixir: {
    poll: "where: is_nil(o.dispatched_at) and is_nil(o.dead_at)",
    stalePoll: "o.attempts < @max_attempts",
    purge: "where: o.dispatched_at < ^cutoff",
    dead: "set: [attempts: attempts, dead_at: dead_at]",
    deadLog: 'event: "event_dead_lettered", id: row.id',
  },
  dotnet: {
    poll: "WHERE dispatched_at IS NULL AND dead_at IS NULL ORDER BY occurred_at LIMIT {0} FOR UPDATE SKIP LOCKED",
    stalePoll: "m.Attempts < MaxAttempts",
    purge: ".Where(m => m.DispatchedAt < cutoff).ExecuteDeleteAsync(cancellationToken)",
    dead: "row.DeadAt = DateTime.UtcNow;",
    deadLog:
      '"{Event} id={Id} type={Type} attempts={Attempts} error={Error}", "event_dead_lettered", row.Id',
  },
  dapper: {
    poll: "WHERE dispatched_at IS NULL AND dead_at IS NULL ORDER BY occurred_at",
    stalePoll: "attempts < @max",
    purge:
      "DELETE FROM _outbox WHERE id IN (SELECT id FROM _outbox WHERE dispatched_at < @cutoff LIMIT 1000)",
    dead: "dead_at = CASE WHEN @dead THEN now() END",
    deadLog:
      '"{Event} id={Id} type={Type} attempts={Attempts} error={Error}", "event_dead_lettered", row.id',
  },
};

const DEPLOYABLE: Record<string, string> = {
  node: "node",
  mikroorm: "node { persistence: mikroorm }",
  python: "python",
  java: "java",
  elixir: "elixir",
  dotnet: "dotnet",
  dapper: "dotnet { persistence: dapper }",
};

/** The emitted source of one deployable (migrations and the `.loom/` bundle
 *  excluded — this checks the relay, not the DDL). */
function relaySource(files: Map<string, string>, deployable: string): string {
  return [...files.entries()]
    .filter(([p]) => p.startsWith(`${deployable}/`) && !/migrat|\.loom\//i.test(p))
    .map(([, c]) => c)
    .join("\n");
}

function expectRelay(src: string, shape: RelayShape): void {
  expect(src, "poll filters on the pending predicate").toContain(shape.poll);
  expect(src, "poll no longer filters on attempts").not.toContain(shape.stalePoll);
  expect(src, "retention purge DELETE").toContain(shape.purge);
  expect(src, "retention reads the env var").toContain("OUTBOX_RETENTION_DAYS");
  expect(src, "retention defaults to 7 days").toMatch(/\b7\b/);
  expect(src, "exhausted row is stamped dead_at").toContain(shape.dead);
  expect(src, "dead-letter warning with the row id").toContain(shape.deadLog);
}

describe("outbox relay retention + dead letters", () => {
  for (const [key, shape] of Object.entries(SHAPES)) {
    it(`${key}: standalone relay polls pending rows, dead-letters, purges`, async () => {
      const files = await generateSystemFiles(standalone(DEPLOYABLE[key] as string));
      expectRelay(relaySource(files, "api"), shape);
    });
  }

  for (const key of ["node", "python", "java", "elixir", "dotnet"]) {
    it(`${key}: broker-publishing relay polls pending rows, dead-letters, purges`, async () => {
      const files = await generateSystemFiles(broker(key));
      const dep = [...files.keys()]
        .map((p) => p.split("/")[0] as string)
        .find((d) => /^sales/i.test(d));
      expect(dep, "sales deployable emitted").toBeDefined();
      expectRelay(relaySource(files, dep as string), SHAPES[key] as RelayShape);
    });
  }

  for (const platform of ["node", "python", "java", "elixir", "dotnet"]) {
    it(`${platform} migrations add the nullable dead_at column`, async () => {
      const files = await generateSystemFiles(standalone(platform));
      const ddl = [...files.entries()]
        .filter(([p, c]) => /migrat/i.test(p) && c.includes("_outbox"))
        .map(([, c]) => c)
        .join("\n");
      expect(ddl).toMatch(/"dead_at"|:dead_at/);
    });
  }

  // The node workflow file derives its imports by scanning the body with the
  // string literals stripped; a quote inside emitted relay text (a comment's
  // apostrophe) would open a phantom literal and hide later references.
  it("node: every runtime helper the outbox workflow file calls is imported", async () => {
    const src = readFileSync("test/fixtures/corpus/outbox.ddd", "utf8").replaceAll(
      "__PLATFORM__",
      platformSource("node"),
    );
    const files = await generateSystemFiles(src);
    const workflows = [...files.entries()].filter(([p]) =>
      /host\/(?:workflows|outbox)\.ts$|outbox\.store\.ts$/.test(p),
    );
    expect(workflows.length).toBeGreaterThan(0);
    for (const [path, content] of workflows) {
      if (/(?<!\.)\brandomUUID\(/.test(content)) {
        expect(content, `${path} calls randomUUID()`).toContain(
          'import { randomUUID } from "node:crypto";',
        );
      }
    }
  });
});
