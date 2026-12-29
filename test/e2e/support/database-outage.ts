// The outage witness the node broker legs (`channels-e2e.test.ts`, `-rabbit`, `-kafka`)
// run: events raised while the consumer's own database is away are applied once it is
// back, each once, and none is parked in the broker's dead-letter place.
//
// Fixture contract: `redelivery-witness.ts`'s, with the producer's `/api/orders` and
// its `place` operation.  Only the consumer's database goes: it accepts no connection
// and its open ones are ended, while the producer and the broker stay.

import { execSync } from "node:child_process";
import { expect, it } from "vitest";

/** Raised during the outage: more than one, so that messages wait behind others. */
const EVENTS = 5;
const OUTAGE_MS = 8_000;

export function databaseOutageWitness(o: {
  /** Base URLs of the producer and of one consumer replica. */
  producer: string;
  consumer: string;
  /** The sidecar container that holds the consumer's `ship_api` database; under
   *  `LOOM_CHANNELS_PG_URL` that server is reached with the host's `psql`. */
  postgres: string;
  /** What every consumer replica has logged so far. */
  logs: () => string;
}): void {
  const psql = (sql: string): void => {
    const override = process.env.LOOM_CHANNELS_PG_URL;
    const target = override
      ? `psql "${new URL("/postgres", override).toString()}"`
      : `docker exec -i ${o.postgres} psql -U postgres -d postgres`;
    execSync(`${target} -v ON_ERROR_STOP=1`, { stdio: "pipe", input: sql });
  };
  const parked = (): number => (o.logs().match(/channel_dead_lettered/g) ?? []).length;
  const post = async (path: string, body: object): Promise<{ id: string }> => {
    const res = await fetch(`${o.producer}/api/orders${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.ok, `POST /api/orders${path} -> ${res.status}`).toBe(true);
    return path === "" ? ((await res.json()) as { id: string }) : { id: "" };
  };
  const shipped = async (): Promise<string[]> => {
    const res = await fetch(`${o.consumer}/api/shipments?pageSize=100`);
    if (!res.ok) return [];
    return ((await res.json()) as { items: { orderRef: string }[] }).items.map((s) => s.orderRef);
  };

  it("keeps the events that arrive while the consumer's database is away", async () => {
    const before = parked();
    const logged = o.logs().length;
    const ids: string[] = [];
    psql(
      "alter database ship_api with allow_connections false;\n" +
        "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'ship_api';",
    );
    try {
      for (let i = 0; i < EVENTS; i++) {
        const { id } = await post("", { customerId: `away${i}`, status: "Draft" });
        await post(`/${id}/place`, {});
        ids.push(id);
      }
      await new Promise((r) => setTimeout(r, OUTAGE_MS));
      // The events did reach a consumer that could not apply them.
      expect(o.logs().slice(logged)).toContain("no database connection");
    } finally {
      psql("alter database ship_api with allow_connections true;");
    }
    // A delivery that waits runs again within 15 s.
    await expect
      .poll(async () => (await shipped()).filter((ref) => ids.includes(ref)).sort(), {
        timeout: 60_000,
        interval: 500,
      })
      .toEqual([...ids].sort());
    expect(parked()).toBe(before);
  }, 120_000);
}
