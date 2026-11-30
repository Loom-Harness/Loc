// S17 probe: a request principal limited to `own` (clerk) reading under `ignoring tenantOwned`.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./db/schema";
import { runAsUser } from "./auth/middleware";
import { InvoiceRepository } from "./db/repositories/invoice-repository";
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle(pool, { schema });
const ev: any = { async dispatch() {} };
async function main() {
  const clerk = { id: "cccccccc-0000-0000-0000-000000000003", tenantId: "11111111-1111-1111-1111-111111111111", role: "clerk" } as any;
  const out = await runAsUser(clerk, async () => {
    const r = new InvoiceRepository(db as any, ev);
    const normal = await r.all(1, 50, "id", "asc");
    const ign = await r.runFindAllByOwingIgnoringTenantOwned({ offset: 0, limit: 10 });
    return { normalVisible: (normal as any).items?.length ?? (normal as any).length, ignoringVisible: ign.map((i: any) => ({ n: i.number, t: i.tenantId, by: i.createdBy })) };
  });
  console.log(JSON.stringify(out, null, 2));
  await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
