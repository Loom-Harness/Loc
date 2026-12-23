// node MikroORM adapter — timerSource scheduling parity (M-T6.23 slice 3).
//
// A `timerSource` fires a plain domain event on a wall-clock cadence: `cron:`
// timers run on pg-boss (durable, retried), `every:` timers in-process
// (a setInterval poll + the `_timer` period claim).  The deployable that OWNS
// the timer (its subdomain's `migrationsOwner`) emits `scheduler.ts`.
//
// On the MikroORM adapter it emitted NOTHING — `hasTimers` was `&& !usingMikro`
// — so the cadence never fired and the timer's event was never emitted.  That
// was a `loom.mikroorm-unsupported` error (the honest interim); this suite is
// the emitter that replaced it.
//
// Unlike the broker slice, this one is a REAL port: `scheduler.ts` is the one
// emitted module whose database access is not domain persistence — a self-owned
// `_timer_runs` watermark and the `_timer` period claim, both raw SQL.
// The diverging call sites live behind the `TimerStore` seam in
// `scheduler-builder.ts`.  Runtime proof: booted against a real Postgres (see
// the PR body); compile proof: `tsc --noEmit` on the generated tree.

import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";

async function emit(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

/** One owned timer, cadence supplied by the caller (`cron:` → pg-boss +
 *  watermark; `every:` → setInterval poll + period claim). */
const sys = (persistence: string, cadence: string) => `
system M {
  api A has routes(of: Ops)
  subdomain Ops {
    context Orders has handlers {
      aggregate Sweep { runId: string firedAt: datetime }
      event SweepTick { sweep: Sweep id, at: datetime }
      channel Ticks { carries: SweepTick  retention: ephemeral }
      workflow SweepRun {
        sweep: Sweep id
        firedAt: datetime
        create(t: SweepTick) by t.sweep { firedAt := t.at }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node { persistence: ${persistence} }
    contexts: [Orders]
    dataSources: [s]
    serves: A
    port: 8080
  }
  timerSource sweep { for: SweepTick, ${cadence} }
}`;

describe("MikroORM timerSource scheduling", () => {
  it("emits scheduler.ts against the EntityManager, with no drizzle imports", async () => {
    const sched = (await emit(sys("mikroorm", 'cron: "*/5 * * * *"'))).get("d/host/scheduler.ts");
    expect(sched, "scheduler.ts was not emitted on the mikroorm adapter").toBeDefined();
    const src = sched as string;
    expect(src).toContain('import type { EntityManager } from "@mikro-orm/postgresql";');
    expect(src).toContain("export async function startTimerScheduler(\n  db: EntityManager,");
    expect(src).not.toContain('from "drizzle-orm"');
    expect(src).not.toContain('from "./schema"');
    // pg-boss is adapter-independent (it takes DATABASE_URL directly).
    expect(src).toContain('import { PgBoss } from "pg-boss";');
    expect(src).toContain(
      ": new PgBoss({ connectionString: process.env.MIGRATOR_DATABASE_URL ?? process.env.DATABASE_URL });",
    );
  });

  it("runs the _timer_runs watermark through the mikro connection", async () => {
    const src = (await emit(sys("mikroorm", 'cron: "*/5 * * * *"'))).get(
      "d/host/scheduler.ts",
    ) as string;
    // create — self-owned, never in the domain MigrationsIR.
    expect(src).toContain("await db.getConnection().execute(");
    expect(src).toContain(
      `'CREATE TABLE IF NOT EXISTS "d".__timer_runs (timer text PRIMARY KEY, last_fired_at timestamptz NOT NULL DEFAULT now())',`,
    );
    // fire upsert (positional `?` params, the emitMikroSeeds idiom).
    expect(src).toContain(
      `'INSERT INTO "d".__timer_runs (timer, last_fired_at) VALUES (?, now()) ON CONFLICT (timer) DO UPDATE SET last_fired_at = now()',`,
    );
    // catch-up read — rows come back as a plain array here, not `{ rows }`.
    expect(src).toContain("'SELECT last_fired_at FROM \"d\".__timer_runs WHERE timer = ?',");
    expect(src).toContain("const raw = seen[0]?.last_fired_at;");
    expect(src).not.toContain("seen.rows[0]");
    // first-boot baseline insert.
    expect(src).toContain(
      `'INSERT INTO "d".__timer_runs (timer, last_fired_at) VALUES (?, now()) ON CONFLICT (timer) DO NOTHING',`,
    );
  });

  it("claims the period on the EntityManager connection and maps the claim table", async () => {
    // Spelling: the claim is the mikro raw-SQL idiom (no drizzle import on this
    // adapter), over the `_timer` table the entity maps.  Behaviour (one
    // fire per period) is the booted leg's.
    const files = await emit(sys("mikroorm", "every: 30s"));
    const src = files.get("d/host/scheduler.ts") as string;
    expect(src).toContain(
      'const claimed = ((await db.getConnection().execute(claimSql.replace("__NOW_MS__", String(Date.now())))) as unknown[]).length > 0;',
    );
    expect(nodeFile(files, "d/db/entities.ts") as string).toContain('tableName: "__timer",');
  });

  it("wires the scheduler at boot on the mikro connection", async () => {
    const files = await emit(sys("mikroorm", "every: 30s"));
    const index = files.get("d/host/index.ts") as string;
    const boot = files.get("d/host/boot.ts") as string;
    expect(boot).toContain('import { startTimerScheduler } from "./scheduler";');
    expect(index).toContain("const db = orm.em;");
    expect(boot).toContain(
      "const stopTimers = await startTimerScheduler(db, inProcessEvents, { infra: opts.infra });",
    );
    expect(boot).toContain("await stopTimers();");
  });

  it("declares the cron dependencies only for a cron timer", async () => {
    const cronPkg = (await emit(sys("mikroorm", 'cron: "*/5 * * * *"'))).get(
      "d/package.json",
    ) as string;
    expect(cronPkg).toContain('"pg-boss"');
    expect(cronPkg).toContain('"cron-parser"');
    const everyPkg = (await emit(sys("mikroorm", "every: 30s"))).get("d/package.json") as string;
    expect(everyPkg).not.toContain('"pg-boss"');
  });

  it("keeps the watermark alive across boots: boot never diffs the schema", async () => {
    // `_timer_runs` is created by raw SQL (self-owned infrastructure,
    // outside the domain MigrationsIR), and its rows are the only reason it
    // exists (the cron coalesce-once catch-up).  Boot applies the shared
    // migration chain and never runs `orm.schema.update()`, which would diff
    // away every table the entity metadata does not describe.  Absence claim:
    // no booted tier boots twice against one database.
    const files = await emit(sys("mikroorm", 'cron: "*/5 * * * *"'));
    const index = files.get("d/host/index.ts") as string;
    expect(index).not.toContain("schema.update(");
    expect(index).toContain('await migrate(db, { migrationsFolder: "./migrations" });');
    expect(nodeFile(files, "d/db/entities.ts") as string).toContain('tableName: "__timer_runs",');
  });

  it("emits the watermark entity ONLY for a deployable that owns a timer", async () => {
    // Same condition as `scheduler.ts` (the subdomain's `migrationsOwner`, one
    // shared filter in `emit.ts`), so a timer-free deployable pays nothing.
    const noTimers = await emit(
      sys("mikroorm", 'cron: "*/5 * * * *"').replace(/\n {2}timerSource[^\n]*\n/, "\n"),
    );
    const entities = nodeFile(noTimers, "d/db/entities.ts") as string;
    expect(entities).not.toContain("LoomTimerRunsRow");
    expect(noTimers.get("d/host/scheduler.ts")).toBeUndefined();
  });

  it("leaves the drizzle scheduler byte-identical", async () => {
    for (const cadence of ['cron: "*/5 * * * *"', "every: 30s"]) {
      const src = (await emit(sys("drizzle", cadence))).get("d/host/scheduler.ts") as string;
      expect(src).toContain("  db: NodePgDatabase<typeof schema>,");
      expect(src).toContain('import { sql } from "drizzle-orm";');
      expect(src).toContain('import type * as schema from "./schema";');
      expect(src).not.toContain("EntityManager");
      expect(src).not.toContain("getConnection()");
    }
    const drz = (await emit(sys("drizzle", "every: 30s"))).get("d/host/scheduler.ts") as string;
    expect(drz).toContain(
      'const claimed = (await db.execute(sql.raw(claimSql.replace("__NOW_MS__", String(Date.now()))))).rows.length > 0;',
    );
  });

  it("no longer refuses to generate (the honest gate it replaced)", async () => {
    const services = createDddServices(NodeFileSystem);
    for (const cadence of ['cron: "*/5 * * * *"', "every: 30s"]) {
      const doc = await parseHelper(services.Ddd)(sys("mikroorm", cadence), { validation: true });
      const diags = validateLoomModel(enrichLoomModel(lowerModel(doc.parseResult.value as Model)));
      // ERRORS only: the fixture's default-`broadcast` channel still draws the
      // realtime SSE WARNING (slice 5, not this one), and that must survive —
      // asserting "no mikroorm diagnostic at all" here would silently absorb it.
      expect(
        diags
          .filter((d) => d.severity === "error" && d.code === "loom.mikroorm-unsupported")
          .map((d) => d.message),
      ).toEqual([]);
    }
  });
});

describe("MikroORM event-log stream row (found by slice 3's compile proof)", () => {
  it("declares `seq` OPTIONAL so an append type-checks", async () => {
    // `seq` is a DB-generated bigserial, so every append omits it — but MikroORM
    // derives `RequiredEntityData` from the CLASS, so declaring it required made
    // `em.insert(<Ctx>EventRow, {…})` fail tsc with "Property 'seq' is missing"
    // on EVERY event-sourced aggregate/workflow under `persistence: mikroorm`.
    // No validator gate hid this: the corpus tsc gates run drizzle only, and the
    // mikro behavioural leg builds with esbuild (no typecheck).
    const src = `
system M {
  api A has routes(of: Ops)
  subdomain Ops {
    context Orders has handlers {
      aggregate Sweep is optimisticallyConcurrent { runId: string firedAt: datetime }
      event SweepTick { sweep: Sweep id, at: datetime }
      event SweepRan  { sweep: Sweep id, at: datetime }
      channel Ticks { carries: SweepTick  retention: ephemeral }
      workflow SweepRun persistedAs: eventLog {
        sweep: Sweep id
        firedAt: datetime
        create(t: SweepTick) by t.sweep { emit SweepRan { sweep: t.sweep, at: t.at } }
        apply(r: SweepRan) { firedAt := r.at }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node { persistence: mikroorm }
    contexts: [Orders]
    dataSources: [s]
    serves: A
    port: 8080
  }
}`;
    const entities = nodeFile(await emit(src), "d/db/entities.ts") as string;
    expect(entities).toContain("export class OrdersEventRow {");
    expect(entities).toContain("  seq?: number;");
    expect(entities).not.toContain("  seq!: number;");
    // …still the sequence-backed column MikroORM leaves out of the insert list.
    expect(entities).toContain(
      'seq: { type: "number", columnType: "bigserial", autoincrement: true },',
    );
  });
});
