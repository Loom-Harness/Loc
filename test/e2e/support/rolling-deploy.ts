// The rolling-deploy witness of the node broker legs: the replicas of an old version
// share their queue (or consumer group) with a new one that hears an event the old one
// does not carry.  Whichever of them takes such an envelope, it is applied once; one that
// neither has a listener for leaves nothing behind.
//
// Fixture contract: the redelivery witness's (`Shipping` hears `Orders.OrderPlaced` in
// `workflow Fulfil` and serves `/api/shipments`).

import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withPlurals } from "../../_helpers/plurals.js";
import { asRoot } from "../../_helpers/versioned.js";
import { psql, publishAll } from "./redelivery-witness.js";

export interface RollingDeployOptions {
  broker: "rabbitmq" | "kafka";
  /** The broker sidecar, or undefined under a broker override (the case skips). */
  container: () => string | undefined;
  address: string;
  /** The leg's model, which is what the running replicas were generated from. */
  fixture: string;
  /** The leg's work folder: `out/<app>` is a generated app. */
  dir: () => string;
  /** Boots `out/<app>` on the consumer's database and resolves once it is ready. */
  boot: (app: string) => Promise<void>;
  /** Base URL of one replica. */
  consumer: () => string;
  postgres: () => string;
  outbox: string;
}

/** Envelopes sent while only the old version runs, and as many beside the new one. */
const EACH = 12;

function edit(text: string, ...edits: (readonly [RegExp, string])[]): string {
  return edits.reduce((t, [from, to]) => {
    if (!from.test(t)) throw new Error(`the fixture has no ${from}`);
    return t.replace(from, to);
  }, text);
}

/** The next version of the leg's model: two more events on the channel, one of them heard.
 *  Its tables are the same, so it needs no migration. */
const nextVersion = (fixture: string): string =>
  edit(
    fixture,
    [
      /published event OrderPlaced/,
      "published event OrderCancelled { order: Order id, at: datetime }\n      published event OrderNoted { order: Order id }\n      published event OrderPlaced",
    ],
    [/carries: \[?([^\]\n]+)\]?/, "carries: [$1, OrderCancelled, OrderNoted]"],
    [
      /workflow Fulfil \{\n\s*orderId: Orders\.Order id/,
      '$&\n        create cancelled(c: Orders.OrderCancelled) by c.order {\n          send CreateShipment { orderRef: c.order, status: "Cancelled" }\n        }',
    ],
  );

export function rollingDeployWitness(o: RollingDeployOptions): void {
  it("a new version applies the events that an old one beside it does not know", async () => {
    const container = o.container();
    if (container === undefined) return;
    const publish = (type: string): string[] => {
      const orders = Array.from({ length: EACH }, () => randomUUID());
      publishAll[o.broker](
        container,
        o.address,
        orders.map((order) => ({
          key: order,
          body: JSON.stringify({
            specversion: "1.0",
            id: randomUUID(),
            type,
            source: "/app/Orders",
            time: new Date().toISOString(),
            datacontenttype: "application/json",
            channel: o.address,
            data: { order, at: new Date().toISOString() },
          }),
        })),
      );
      return orders;
    };
    const rows = (where: string): number =>
      Number(psql(o.postgres(), `select count(*) from ${o.outbox} where ${where}`));
    const until = async (label: string, reached: () => boolean | Promise<boolean>) => {
      const end = Date.now() + 60_000;
      while (!(await reached())) {
        if (Date.now() > end) throw new Error(`timed out: ${label}`);
        await new Promise((r) => setTimeout(r, 500));
      }
    };
    const unknown = "type in ('Orders.OrderCancelled', 'Orders.OrderNoted')";

    const cancelled = publish("Orders.OrderCancelled");
    publish("Orders.OrderNoted");
    await until("the old version keeps what it does not know", () => rows(unknown) === 2 * EACH);
    expect(rows(`${unknown} and (dispatched_at is not null or attempts > 0)`)).toBe(0);

    const next = join(o.dir(), "next.ddd");
    writeFileSync(next, asRoot(withPlurals(nextVersion(o.fixture))));
    const cli = join(process.cwd(), "bin/cli.js");
    execSync(`node ${cli} generate system next.ddd -o out-next`, { cwd: o.dir(), stdio: "pipe" });
    cpSync(join(o.dir(), "out-next/ship_api"), join(o.dir(), "out/ship_api_next"), {
      recursive: true,
    });
    symlinkSync(
      join(o.dir(), "out/ship_api/node_modules"),
      join(o.dir(), "out/ship_api_next/node_modules"),
    );
    await o.boot("ship_api_next");
    cancelled.push(...publish("Orders.OrderCancelled"));
    publish("Orders.OrderNoted");

    const applied = async (): Promise<string[]> => {
      const res = await fetch(`${o.consumer()}/api/shipments?pageSize=200`);
      const { items } = (await res.json()) as { items: { orderRef: string; status: string }[] };
      return items.filter((s) => s.status === "Cancelled").map((s) => s.orderRef);
    };
    await until("every event is applied", async () => (await applied()).length >= 2 * EACH);
    await until("nothing waits", () => rows(`${unknown} and dispatched_at is null`) === 0);
    expect((await applied()).sort()).toEqual([...cancelled].sort());
    expect(rows(`${unknown} and dead_at is not null`)).toBe(0);
  }, 240_000);
}
