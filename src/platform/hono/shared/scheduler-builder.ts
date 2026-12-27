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

import { ref } from "../../../generator/_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { tsTodayCalendarDate } from "../../../generator/typescript/codec-spelling.js";
import { authModule, barrel, obsModule } from "../../../generator/typescript/layout.js";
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
      case "decimal":
        return "0";
      case "long":
        return "0n";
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

/** Where each poll writes this process's clock reading into the claim: period
 *  maths reads the runtime's clock, which the test clock moves, not the
 *  database's. */
const NOW_SLOT = "__NOW_MS__";

/** `platform/timers.store.ts`: the timers' own rows — the `cron:` catch-up
 *  watermark and the `every:` period claim.  Both are platform rows, plain SQL
 *  on either adapter: drizzle spells a statement `execute(sql`…`)` answering
 *  `{ rows }`, MikroORM `execute(sql, params)` answering the
 *  rows.  The scheduler names a timer; it never hands the store a statement. */
export function renderTimerStore(
  timers: readonly TimerSourceIR[],
  usingMikro: boolean,
  tables: SystemTables,
): string {
  const { cron, interval } = partitionByCadence(timers);
  const runs = tables.ref("timerRuns");
  // One statement over the timer named `queue`, or over none.
  const rows = (text: string, conn = "conn"): string =>
    usingMikro
      ? `(await ${conn}.execute(${JSON.stringify(text.replace("${queue}", "?"))}${text.includes("${queue}") ? ", [queue]" : ""})) as unknown[]`
      : `(await ${conn}.execute(${T.sql}\`${text}\`)).rows as unknown[]`;
  const run = (text: string, conn?: string): string =>
    rows(text, conn).replace(/^\((await .*)\)(?:\.rows)? as unknown\[\]$/s, "$1");
  const schema = tables.schemaRef();
  const ddl = [
    ...(schema === undefined ? [] : [`CREATE SCHEMA IF NOT EXISTS ${schema}`]),
    `CREATE TABLE IF NOT EXISTS ${runs} (timer text PRIMARY KEY, last_fired_at timestamptz NOT NULL DEFAULT now())`,
  ];
  const mark = `INSERT INTO ${runs} (timer, last_fired_at) VALUES (\${queue}, now()) ON CONFLICT (timer)`;
  const claims = interval.flatMap((ts) =>
    ts.cadence.kind === "every"
      ? [
          `  ${JSON.stringify(ts.name)}: ${JSON.stringify(timerClaimSql(ts.name, ts.cadence.everyMs, tables, NOW_SLOT))},`,
        ]
      : [],
  );
  const claimSql = `CLAIMS[timer].replace("${NOW_SLOT}", String(Date.now()))`;
  return lines(
    "// Auto-generated — the timers' own rows.",
    "",
    ...(claims.length > 0
      ? [
          "/** One upsert per `every:` timer; it answers a row only to the poll that",
          " *  advanced the period. */",
          "const CLAIMS = {",
          ...claims,
          "} as const;",
          "",
        ]
      : []),
    `export function openTimers(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
    "  return {",
    ...(cron.length > 0
      ? [
          "    /** Create the watermark table.  Self-owned, as pg-boss owns its schema, so",
          "     *  it never enters a migration. */",
          "    async prepare(): Promise<void> {",
          // The table is DDL: it is created as the migrator, which the runtime role is not.
          ...(usingMikro
            ? ddl.map((d) => `      ${run(d)};`)
            : [
                `      await ${T.asMigrator}(conn, async (migrator) => {`,
                ...ddl.map((d) => `        ${run(d, "migrator")};`),
                "      });",
              ]),
          "    },",
          ...(usingMikro
            ? []
            : [
                "    /** Let the app's own role work in the schema pg-boss made as the owner. */",
                "    async grantQueues(): Promise<void> {",
                `      await ${T.asMigrator}(conn, (migrator) => ${T.grantRuntimeSchema}(migrator, "pgboss", conn));`,
                "    },",
              ]),
          "    /** Record that `queue` fired now. */",
          "    async fired(queue: string): Promise<void> {",
          `      ${run(`${mark} DO UPDATE SET last_fired_at = now()`)};`,
          "    },",
          "    /** Record now as `queue`'s first watermark, unless it has one. */",
          "    async baseline(queue: string): Promise<void> {",
          `      ${run(`${mark} DO NOTHING`)};`,
          "    },",
          "    async lastFired(queue: string): Promise<Date | undefined> {",
          `      const seen = ${rows(`SELECT last_fired_at FROM ${runs} WHERE timer = \${queue}`)};`,
          "      // The driver returns timestamptz as a string — coerce before compare.",
          "      const raw = (seen[0] as { last_fired_at: string | Date } | undefined)?.last_fired_at;",
          "      return raw != null ? new Date(raw) : undefined;",
          "    },",
        ]
      : []),
    ...(claims.length > 0
      ? [
          "    /** Claim the current period of `timer`; true for one caller per period. */",
          "    async claim(timer: keyof typeof CLAIMS): Promise<boolean> {",
          usingMikro
            ? `      const won = (await conn.execute(${claimSql})) as unknown[];`
            : `      const won = (await conn.execute(${T.sql}.raw(${claimSql}))).rows as unknown[];`,
          "      return won.length > 0;",
          "    },",
        ]
      : []),
    "  };",
    "}",
    "",
  );
}

/** The pg-boss durable block for the `cron:` timers (one queue + worker +
 *  schedule + coalesce-once catch-up per timer). */
function cronBlock(
  timers: readonly TimerSourceIR[],
  eventByName: Map<string, EventIR>,
  testClock: boolean,
  usingMikro: boolean,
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
        `      await rows.fired(queue);`,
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
        `      const last = await rows.lastFired(queue);`,
        `      if (!last) {`,
        `        await rows.baseline(queue);`,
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
              `        await rows.fired(queue);`,
              `        baseLogger.info({ event: "timer_fired", timer: ${nameLit} });`,
              `      }),`,
              `    );`,
            ]
          : []),
        `  }`,
      ),
    ];
  });

  const connection = usingMikro
    ? "{ connectionString: process.env.DATABASE_URL }"
    : "{ connectionString: process.env.DATABASE_URL, ...(owner ? { createSchema: false, migrate: false } : {}) }";
  const logError = (boss: string): string[] => [
    `  ${boss}.on("error", (err) =>`,
    '    baseLogger.error({ event: "timer_emit_failed", timer: "(pg-boss)",',
    "      error: err instanceof Error ? err.message : String(err) }),",
    "  );",
  ];
  // The owner is on the connection only while it makes the tables.
  const ownerSetup = usingMikro
    ? []
    : [
        "  // pg-boss's tables belong to the owner, like every other: it makes them and",
        "  // signs out, and the timers run as the app's own role.",
        '  const owner = opts.infra === "in-process" ? undefined : process.env.MIGRATOR_DATABASE_URL;',
        "  if (owner) {",
        `    const setup = new ${T.PgBoss}({ connectionString: owner, supervise: false, schedule: false });`,
        ...logError("setup").map((l) => `  ${l}`),
        "    await setup.start();",
        "    await setup.stop();",
        "    await rows.grantQueues();",
        "  }",
      ];
  return [
    "  // ── cron timers: pg-boss (durable, retried, single-fire across replicas) ──",
    ...ownerSetup,
    '  // `infra: "in-process"` swaps in the in-memory stand-in: pg-boss',
    "  // opens its own Postgres connection, which not every host has.",
    `  const boss: ${TT.CronBoss} =`,
    '    opts.infra === "in-process"',
    `      ? ${T.createInProcessCronBoss}()`,
    `      : new ${T.PgBoss}(${connection});`,
    ...logError("boss"),
    "  await boss.start();",
    "  // Watermark for the coalesce-once catch-up (pg-boss has no missed-window",
    "  // back-fill).  Self-owned — created here like pg-boss creates its own",
    "  // schema, so it never enters the domain MigrationsIR.",
    "  await rows.prepare();",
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
  tables: SystemTables,
  testClock: boolean,
): string[] {
  const jobs = timers.flatMap((ts) => {
    if (ts.cadence.kind !== "every") return [];
    const event = eventByName.get(ts.event);
    const struct = event ? tickStruct(event) : `{ type: "${ts.event}" }`;
    return [
      lines(
        `  // timerSource ${ts.name} { for: ${ts.event}, every: ${ts.cadence.everyMs}ms } — in-process`,
        `  {`,
        `    const tick = makeIntervalTick(`,
        `      ${JSON.stringify(ts.name)},`,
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
    "    name: Parameters<typeof rows.claim>[0],",
    "    build: () => Events.DomainEvent,",
    "  ) =>",
    `    ${T.createIntervalTick}(`,
    "      name,",
    "      () => rows.claim(name),",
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
  /** Where the deployable keeps its system tables. */
  tables: SystemTables,
  /** The model's tests move time: each timer also answers an advance. */
  testClock: boolean,
  /** The deployable carries auth: a tick has no request, so the dispatch runs as
   *  the system principal with no tenant (D-REACTOR-SYSTEM-PRINCIPAL). */
  systemFrame: boolean,
  usingMikro: boolean,
): string {
  const { cron, interval } = partitionByCadence(timers);

  return lines(
    "// Auto-generated — durable timer scheduler.",
    "// cron: → pg-boss (durable, retried, single-fire); every: → in-process.",
    tsImportSlot("pg-boss"),
    tsImportSlot("cron-parser"),
    tsImportSlot(barrel("ids")),
    `import type * as Events from "${barrel("events")}";`,
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    tsImportSlot(authModule("middleware")),
    `import { baseLogger } from "${obsModule("log")}";`,
    "",
    "// Starts every owned timer.  Async: pg-boss boot is async, and the returned",
    "// disposer awaits a clean pg-boss shutdown.",
    "export async function startTimerScheduler(",
    `  db: ${TT.Db},`,
    `  ${systemFrame ? "dispatcher" : "events"}: ${TT.DomainEventDispatcher},`,
    '  opts: { infra?: "external" | "in-process" } = {},',
    "): Promise<() => Promise<void>> {",
    "  const disposers: Array<() => void | Promise<void>> = [];",
    `  const rows = ${T.openTimers}(db, ${T.systemScope}("timers"));`,
    ...(systemFrame
      ? [
          "  // A tick is raised by no request: its listeners' reads and gates get the",
          "  // system principal, with no tenant.",
          `  const events: ${TT.DomainEventDispatcher} = {`,
          `    dispatch: (event) => ${ref(tsNamed(authModule("middleware"), "runAsEventOrigin"))}({ tenant: null, causedBy: null }, () => dispatcher.dispatch(event)),`,
          "  };",
        ]
      : []),
    "",
    ...(cron.length > 0 ? cronBlock(cron, eventByName, testClock, usingMikro) : []),
    cron.length > 0 && interval.length > 0 ? "" : false,
    ...(interval.length > 0 ? intervalBlock(interval, eventByName, tables, testClock) : []),
    "",
    "  return async () => {",
    "    for (const dispose of disposers) await dispose();",
    "  };",
    "}",
  );
}
