// Timer scheduler emission (scheduling.md) — the Hono backend (durable).
//
// A `timerSource` fires a plain domain event on a wall-clock cadence.  This
// builder renders `scheduler.ts`, splitting the owned timers by cadence:
//
//   • `cron:` timers run on **pg-boss** — a Postgres-backed durable job queue.
//     pg-boss owns single-fire across replicas (native, no advisory lock),
//     persists each run, and retries a failed body with backoff.  pg-boss does
//     NOT back-fill a cron window missed while every replica was down (its
//     `shouldSendIt` gate only sends when the last boundary is < 60s old), so a
//     tiny `_timer_runs` watermark drives a **coalesce-once catch-up** on
//     boot: if the previous boundary is > 60s old and later than the last
//     recorded fire, we replay it exactly once.
//
//   • `every:` (sub-minute) timers stay **in-process**: a `setInterval` poll at
//     half the period, each poll claiming the current period's row in
//     `_timer` (`timerClaimSql`, decision D-TIMER-SINGLE-FIRE).  One
//     replica — or one deployable on a shared storage — wins each period.
//     Durability is meaningless for a high-frequency poll — resume-at-next-
//     period is the correct behaviour — and pg-boss cron is minute-granular.
//
// Every tick constructs its event struct and dispatches it through the SAME
// in-process dispatcher the sagas route through, so an `on(t)` / `create(t) by`
// reactor fires with no new machinery.  Emitted ONLY when the deployable owns at
// least one timerSource; a timer-free deployable is byte-identical to before.

import { tsImportSlot } from "../../../generator/_imports/ts.js";
import { tsTodayCalendarDate } from "../../../generator/typescript/codec-spelling.js";
import { barrel, obsModule } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import type { EventIR, FieldIR, TimerSourceIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { timerClaimSql, timerPollMs } from "../../../util/timer.js";

/** The value expression a scheduler tick uses to fill one tick-event field.  A
 *  tick is infrastructure-emitted, so every field is synthesised: `at`-style
 *  datetimes get the fire time, id fields get a fresh id (a new saga instance
 *  per tick — the `create(t) by t.<id>` semantics), and any other scalar gets a
 *  type-safe zero. */
function tickFieldValue(field: FieldIR): string {
  const t = field.type;
  if (t.kind === "id") return `${T.Ids}.new${t.targetName}Id()`;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "datetime":
        return "new Date()";
      case "date":
        // The fire time's UTC calendar date — `datetime.toDate()`'s rule.
        return tsTodayCalendarDate();
      case "int":
      case "long":
      case "decimal":
        return "0";
      case "bool":
        return "false";
      case "string":
      case "guid":
        return '""';
      default:
        // money / json / duration: not a meaningful tick field — a type-safe
        // placeholder keeps the emitted struct tsc-clean (ticks carry at/id).
        return "undefined as never";
    }
  }
  return "undefined as never";
}

/** The object literal that constructs one tick event: the `type` discriminator
 *  plus every declared field, synthesised. */
function tickStruct(event: EventIR): string {
  const parts = [
    `type: "${event.name}"`,
    ...event.fields.map((f) => `${f.name}: ${tickFieldValue(f)}`),
  ];
  return `{ ${parts.join(", ")} }`;
}

/** Split a deployable's owned timers by cadence — cron (→ pg-boss, durable) vs
 *  interval (→ in-process). */
function partitionByCadence(timers: readonly TimerSourceIR[]): {
  cron: TimerSourceIR[];
  interval: TimerSourceIR[];
} {
  const cron: TimerSourceIR[] = [];
  const interval: TimerSourceIR[] = [];
  for (const ts of timers) {
    (ts.cadence.kind === "cron" ? cron : interval).push(ts);
  }
  return { cron, interval };
}

/** Whether any owned timer uses a real cron expression.  Gates the durable
 *  `pg-boss` + `cron-parser` dependencies (a deployable with only `every:`
 *  timers needs neither). */
export function anyTimerUsesCron(timers: readonly TimerSourceIR[]): boolean {
  return timers.some((ts) => ts.cadence.kind === "cron");
}

/** The raw-SQL seam between the two node persistence adapters.
 *
 *  `scheduler.ts` is the one emitted module whose database access is NOT domain
 *  persistence: a self-owned `_timer_runs` watermark table and the
 *  `_timer` period claim, both plain SQL.  Drizzle spells that
 *  `db.execute(sql`…`)` returning `{ rows }`; MikroORM spells it
 *  `em.getConnection().execute(sql, params)` returning the rows directly (the
 *  same idiom `emitMikroSeeds` uses).  Only these call sites diverge, so they
 *  are a leaf table rather than a duplicated builder. */
/** Where each poll writes this process's clock reading into the claim: period
 *  maths reads the runtime's clock, which the test clock moves, not the
 *  database's. */
const NOW_SLOT = "__NOW_MS__";

interface TimerStore {
  /** The `db` parameter's TypeScript type. */
  readonly dbType: string;
  /** Imports the store needs (adapter-specific). */
  readonly imports: readonly string[];
  /** `CREATE TABLE IF NOT EXISTS _timer_runs …`, at `  ` indent. */
  readonly createWatermark: readonly string[];
  /** Upsert the watermark to `now()` for `queue`. */
  upsertWatermark(indent: string, conflict: "update" | "nothing"): readonly string[];
  /** Read the watermark into `const last: Date | undefined` for `queue`. */
  readWatermark(indent: string): readonly string[];
  /** Run the period claim held in `claimSql` (one autocommitted statement),
   *  binding `const claimed: boolean` — true only for the caller whose upsert
   *  advanced the row. */
  claim(indent: string): readonly string[];
}

const drizzleTimerStore = (tables: SystemTables): TimerStore => ({
  dbType: "NodePgDatabase<typeof schema>",
  imports: [
    `import { sql } from "drizzle-orm";`,
    `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
    `import type * as schema from "${barrel("schema")}";`,
  ],
  // The table is DDL: it is created as the migrator, which the runtime role is not.
  createWatermark: [
    `  await ${T.asMigrator}(db, async (db) => {`,
    ...(tables.schemaRef() === undefined
      ? []
      : [
          "    await db.execute(",
          `      sql\`CREATE SCHEMA IF NOT EXISTS ${tables.schemaRef()}\`,`,
          "    );",
        ]),
    "    await db.execute(",
    `      sql\`CREATE TABLE IF NOT EXISTS ${tables.ref("timerRuns")} (timer text PRIMARY KEY,` +
      " last_fired_at timestamptz NOT NULL DEFAULT now())`,",
    "    );",
    "  });",
  ],
  upsertWatermark: (indent, conflict) => [
    `${indent}await db.execute(`,
    `${indent}  sql\`INSERT INTO ${tables.ref("timerRuns")} (timer, last_fired_at) VALUES (\${queue}, now())` +
      (conflict === "update"
        ? " ON CONFLICT (timer) DO UPDATE SET last_fired_at = now()`,"
        : " ON CONFLICT (timer) DO NOTHING`,"),
    `${indent});`,
  ],
  readWatermark: (indent) => [
    `${indent}const seen = await db.execute(sql\`SELECT last_fired_at FROM ${tables.ref("timerRuns")} WHERE timer = \${queue}\`);`,
    `${indent}// node-postgres returns timestamptz as a string — coerce before compare.`,
    `${indent}const raw = (seen.rows[0] as { last_fired_at: string | Date } | undefined)?.last_fired_at;`,
    `${indent}const last = raw != null ? new Date(raw) : undefined;`,
  ],
  claim: (indent) => [
    `${indent}const claimed = (await db.execute(sql.raw(claimSql.replace("${NOW_SLOT}", String(Date.now()))))).rows.length > 0;`,
  ],
});

const mikroTimerStore = (tables: SystemTables): TimerStore => ({
  dbType: TT.EntityManager,
  imports: [],
  createWatermark: [
    ...(tables.schemaRef() === undefined
      ? []
      : [
          "  await db.getConnection().execute(",
          `    'CREATE SCHEMA IF NOT EXISTS ${tables.schemaRef()}',`,
          "  );",
        ]),
    "  await db.getConnection().execute(",
    `    'CREATE TABLE IF NOT EXISTS ${tables.ref("timerRuns")} (timer text PRIMARY KEY,` +
      " last_fired_at timestamptz NOT NULL DEFAULT now())',",
    "  );",
  ],
  upsertWatermark: (indent, conflict) => [
    `${indent}await db.getConnection().execute(`,
    `${indent}  'INSERT INTO ${tables.ref("timerRuns")} (timer, last_fired_at) VALUES (?, now())` +
      (conflict === "update"
        ? " ON CONFLICT (timer) DO UPDATE SET last_fired_at = now()',"
        : " ON CONFLICT (timer) DO NOTHING',"),
    `${indent}  [queue],`,
    `${indent});`,
  ],
  readWatermark: (indent) => [
    `${indent}const seen = (await db.getConnection().execute(`,
    `${indent}  'SELECT last_fired_at FROM ${tables.ref("timerRuns")} WHERE timer = ?',`,
    `${indent}  [queue],`,
    `${indent})) as { last_fired_at: string | Date }[];`,
    `${indent}// the pg driver returns timestamptz as a string — coerce before compare.`,
    `${indent}const raw = seen[0]?.last_fired_at;`,
    `${indent}const last = raw != null ? new Date(raw) : undefined;`,
  ],
  claim: (indent) => [
    `${indent}const claimed = ((await db.getConnection().execute(claimSql.replace("${NOW_SLOT}", String(Date.now())))) as unknown[]).length > 0;`,
  ],
});

/** The pg-boss durable block for the `cron:` timers (one queue + worker +
 *  schedule + coalesce-once catch-up per timer). */
function cronBlock(
  timers: readonly TimerSourceIR[],
  eventByName: Map<string, EventIR>,
  store: TimerStore,
  testClock: boolean,
): string[] {
  const jobs = timers.flatMap((ts) => {
    if (ts.cadence.kind !== "cron") return [];
    const event = eventByName.get(ts.event);
    const struct = event ? tickStruct(event) : `{ type: "${ts.event}" }`;
    const queue = `timer_${ts.name}`;
    const cronLit = JSON.stringify(ts.cadence.cron);
    const nameLit = JSON.stringify(ts.name);
    return [
      lines(
        `  // timerSource ${ts.name} { for: ${ts.event}, cron: ${ts.cadence.cron} } — durable (pg-boss)`,
        `  {`,
        `    const queue = ${JSON.stringify(queue)};`,
        `    await boss.createQueue(queue);`,
        `    await boss.work(queue, async () => {`,
        `      await events.dispatch(${struct});`,
        ...store.upsertWatermark("      ", "update"),
        `      baseLogger.info({ event: "timer_fired", timer: ${nameLit} });`,
        `    });`,
        `    // Durable schedule: single-fire across replicas + retry with backoff.`,
        `    await boss.schedule(queue, ${cronLit}, {}, { retryLimit: 3, retryBackoff: true });`,
        `    // Coalesce-once catch-up: pg-boss does not back-fill a boundary missed`,
        `    // while every replica was down.  On the FIRST boot (no watermark) we`,
        `    // establish a baseline WITHOUT retro-firing — a fresh deploy must not`,
        `    // replay historical boundaries.  On a later boot, if the previous`,
        `    // boundary is > 60s old (outside pg-boss's own send window, so no`,
        `    // double-fire) and later than the last recorded run, replay it once.`,
        `    {`,
        `      const prev = ${T.CronExpressionParser}.parse(${cronLit}, { currentDate: new Date() }).prev().toDate();`,
        `      const ageSec = (Date.now() - prev.getTime()) / 1000;`,
        ...store.readWatermark("      "),
        `      if (!last) {`,
        ...store.upsertWatermark("        ", "nothing"),
        `      } else if (ageSec >= 60 && last.getTime() < prev.getTime()) {`,
        `        await boss.send(queue, {}, { singletonKey: prev.toISOString() });`,
        `        baseLogger.info({ event: "timer_catchup", timer: ${nameLit}, boundary: prev.toISOString() });`,
        `      }`,
        `    }`,
        ...(testClock
          ? [
              `    // An advance of the test clock is downtime the timer slept through:`,
              `    // one catch-up tick when a boundary fell inside it.`,
              `    disposers.push(`,
              `      ${T.onClockAdvance}(async (from, to) => {`,
              `        const boundary = ${T.CronExpressionParser}.parse(${cronLit}, { currentDate: new Date(to), tz: "UTC" }).prev().toDate();`,
              `        if (boundary.getTime() <= from) return;`,
              `        await events.dispatch(${struct});`,
              ...store.upsertWatermark("        ", "update"),
              `        baseLogger.info({ event: "timer_fired", timer: ${nameLit} });`,
              `      }),`,
              `    );`,
            ]
          : []),
        `  }`,
      ),
    ];
  });

  return [
    "  // ── cron timers: pg-boss (durable, retried, single-fire across replicas) ──",
    '  // `infra: "in-process"` swaps in the in-memory stand-in: pg-boss',
    "  // opens its own Postgres connection, which a host without one (the browser",
    "  // playground's PGlite) cannot give it.",
    `  const boss: ${TT.CronBoss} =`,
    '    opts.infra === "in-process"',
    `      ? ${T.createInProcessCronBoss}()`,
    `      : new ${T.PgBoss}({ connectionString: process.env.MIGRATOR_DATABASE_URL ?? process.env.DATABASE_URL });`,
    '  boss.on("error", (err) =>',
    '    baseLogger.error({ event: "timer_emit_failed", timer: "(pg-boss)",',
    "      error: err instanceof Error ? err.message : String(err) }),",
    "  );",
    "  await boss.start();",
    "  // Watermark for the coalesce-once catch-up (pg-boss has no missed-window",
    "  // back-fill).  Self-owned — created here like pg-boss creates its own",
    "  // schema, so it never enters the domain MigrationsIR.",
    ...store.createWatermark,
    "  disposers.push(async () => {",
    "    await boss.stop();",
    "  });",
    "",
    ...jobs,
  ];
}

/** The in-process block for the `every:` timers: a poll at half the period,
 *  each poll claiming the current period in `_timer`. */
function intervalBlock(
  timers: readonly TimerSourceIR[],
  eventByName: Map<string, EventIR>,
  store: TimerStore,
  tables: SystemTables,
  testClock: boolean,
): string[] {
  const jobs = timers.flatMap((ts) => {
    if (ts.cadence.kind !== "every") return [];
    const event = eventByName.get(ts.event);
    const struct = event ? tickStruct(event) : `{ type: "${ts.event}" }`;
    const claimSql = timerClaimSql(ts.name, ts.cadence.everyMs, tables, NOW_SLOT);
    return [
      lines(
        `  // timerSource ${ts.name} { for: ${ts.event}, every: ${ts.cadence.everyMs}ms } — in-process`,
        `  {`,
        `    const tick = makeIntervalTick(`,
        `      ${JSON.stringify(ts.name)},`,
        `      ${JSON.stringify(claimSql)},`,
        `      () => (${struct}),`,
        `    );`,
        `    const handle = setInterval(() => void tick(), ${timerPollMs(ts.cadence.everyMs)});`,
        `    disposers.push(() => clearInterval(handle));`,
        ...(testClock
          ? [
              `    // One catch-up tick when the advance crossed a period.`,
              `    disposers.push(`,
              `      ${T.onClockAdvance}(async (from, to) => {`,
              `        if (Math.floor(to / ${ts.cadence.everyMs}) > Math.floor(from / ${ts.cadence.everyMs})) await tick();`,
              `      }),`,
              `    );`,
            ]
          : []),
        `  }`,
      ),
    ];
  });

  return [
    "  // ── every: timers — in-process poll + per-period claim row ──",
    `  // Each poll claims the current period (this process's clock) in ${tables.name.timer};`,
    "  // only the poll whose upsert advanced the row fires, so the tick fires once",
    "  // per period across replicas and across deployables sharing the storage.",
    "  const makeIntervalTick = (",
    "    name: string,",
    "    claimSql: string,",
    "    build: () => Events.DomainEvent,",
    "  ) =>",
    `    ${T.createIntervalTick}(`,
    "      name,",
    "      async () => {",
    ...store.claim("        "),
    "        return claimed;",
    "      },",
    "      build,",
    "      (event) => events.dispatch(event),",
    "    );",
    "",
    ...jobs,
  ];
}

/**
 * Render `scheduler.ts` for a deployable's owned timers.  `eventByName` resolves
 * each timer's `for:` event to its declared field shape (for the tick struct).
 */
export function renderTimerScheduler(
  timers: readonly TimerSourceIR[],
  eventByName: Map<string, EventIR>,
  /** `persistence: mikroorm` — run the watermark + period claim on the
   *  EntityManager instead of Drizzle. */
  usingMikro: boolean,
  /** Where the deployable keeps its system tables. */
  tables: SystemTables,
  /** The model's tests move time: each timer also answers an advance. */
  testClock: boolean,
): string {
  const { cron, interval } = partitionByCadence(timers);
  const store = usingMikro ? mikroTimerStore(tables) : drizzleTimerStore(tables);

  return lines(
    "// Auto-generated — durable timer scheduler (scheduling.md).",
    "// cron: → pg-boss (durable, retried, single-fire); every: → in-process.",
    "// Emitted only when this deployable owns timerSources.",
    tsImportSlot("pg-boss"),
    tsImportSlot("cron-parser"),
    // The persistence-adapter store's own imports.  Ordered as the drizzle path
    // emitted them (sql, NodePgDatabase, … then `schema` after the domain
    // imports) so the default output is byte-identical; the mikro store has a
    // single import and no `schema` module to reference.
    ...store.imports.filter((i) => !i.includes(barrel("schema"))),
    tsImportSlot(barrel("ids")),
    `import type * as Events from "${barrel("events")}";`,
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    ...store.imports.filter((i) => i.includes(barrel("schema"))),
    `import { baseLogger } from "${obsModule("log")}";`,
    "",
    "// Starts every owned timer.  Async: pg-boss boot is async, and the returned",
    "// disposer awaits a clean pg-boss shutdown.",
    "export async function startTimerScheduler(",
    `  db: ${store.dbType},`,
    `  events: ${TT.DomainEventDispatcher},`,
    '  opts: { infra?: "external" | "in-process" } = {},',
    "): Promise<() => Promise<void>> {",
    "  const disposers: Array<() => void | Promise<void>> = [];",
    "",
    ...(cron.length > 0 ? cronBlock(cron, eventByName, store, testClock) : []),
    cron.length > 0 && interval.length > 0 ? "" : false,
    ...(interval.length > 0 ? intervalBlock(interval, eventByName, store, tables, testClock) : []),
    "",
    "  return async () => {",
    "    for (const dispose of disposers) await dispose();",
    "  };",
    "}",
  );
}
