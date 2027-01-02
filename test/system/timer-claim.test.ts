// The claim of an `every:` timer on a database (`timerClaimSql`, D-TIMER-SINGLE-FIRE).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import { timerClaimSql } from "../../src/util/timer.js";
import { type Pglite, pglite } from "../_helpers/pglite.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.UTC(2027, 0, 1, 12);

describe("the claim of an `every:` timer", () => {
  let db: Pglite;
  const tables = systemTablesOf({ name: "api", platform: "node" });
  const fires = async (everyMs: number, at: number): Promise<boolean> =>
    (await db.query(timerClaimSql("Sweep", everyMs, tables, String(at)))).rows.length > 0;

  beforeAll(async () => {
    db = await pglite();
    await db.query("create schema api");
    await db.query(
      `create table ${tables.ref("timer")} (timer text primary key, last_period bigint not null, fired_at timestamptz not null)`,
    );
  }, 120_000);
  afterAll(() => db?.close());

  it("goes on when the model gives the timer another interval", async () => {
    expect(await fires(MINUTE, NOON)).toBe(true);
    expect(await fires(MINUTE, NOON + 30_000)).toBe(false);
    // Every minute becomes every hour: it fires at the next full hour.
    expect(await fires(HOUR, NOON + 2 * MINUTE)).toBe(false);
    expect(await fires(HOUR, NOON + HOUR)).toBe(true);
    expect(await fires(HOUR, NOON + HOUR + MINUTE)).toBe(false);
    // And back.
    expect(await fires(MINUTE, NOON + HOUR + MINUTE)).toBe(true);
  });
});
