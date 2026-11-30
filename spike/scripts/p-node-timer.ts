// S17 probe: execute the generated node timer reactor against Postgres.
// Run from spike/out/base-node/d:  DATABASE_URL=… npx tsx ../../../scripts/p-node-timer.ts
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { sql } from "drizzle-orm";
import * as schema from "./db/schema";
import { migrate } from "./db/migrate";
import { runAsUser, currentEventOrigin } from "./auth/middleware";
import { InvoiceRepository } from "./db/repositories/invoice-repository";
import { PlanRepository } from "./db/repositories/plan-repository";
import { Invoice } from "./domain/invoice";
import { Plan } from "./domain/plan";
import * as Ids from "./domain/ids";
import { nightlyStartNightTick } from "./http/workflows";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle(pool, { schema });
const seen: unknown[] = [];
const dispatcher: any = {
  async dispatch(ev: any) {
    seen.push({ type: ev.type, origin: currentEventOrigin() });
    if (ev.type === "NightTick") await nightlyStartNightTick(db as any, dispatcher, ev);
  },
};
async function main() {
  await migrate(db as any, { migrationsFolder: "./db/migrations" });
  await db.execute(sql`TRUNCATE billing.invoices, billing.plans, billing.nightlies`);
  for (const [org, user] of [["11111111-1111-1111-1111-111111111111", "aaaaaaaa-0000-0000-0000-000000000001"], ["22222222-2222-2222-2222-222222222222", "bbbbbbbb-0000-0000-0000-000000000002"]]) {
    await runAsUser({ id: user, tenantId: org, role: "boss" } as any, async () => {
      await new InvoiceRepository(db as any, dispatcher).save(Invoice.create({ number: `I-${org.slice(0, 1)}`, amountDue: 5 }));
    });
  }
  await runAsUser({ id: "aaaaaaaa-0000-0000-0000-000000000001", tenantId: "11111111-1111-1111-1111-111111111111", role: "boss" } as any, async () => {
    await new PlanRepository(db as any, dispatcher).save(Plan.create({ code: "PRO" }));
  });
  seen.length = 0;
  let err: unknown = null;
  try {
    // exactly what scheduler.ts does: dispatch with NO ambient frame
    await dispatcher.dispatch({ type: "NightTick", run: Ids.newNightRunId(), at: new Date() });
  } catch (e: any) { err = (e?.cause?.message ?? "") + " | " + String(e?.message).slice(0, 120); }
  const rows = await db.execute(sql`SELECT number, amount_due, tenant_id, created_by FROM billing.invoices ORDER BY number`);
  console.log(JSON.stringify({ tickError: err, events: seen, invoices: rows.rows }, null, 2));
  await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
