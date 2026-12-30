// Timer scheduler emission (scheduling.md) — the Hono backend (durable).
//
// A `timerSource` fires a plain domain event on a wall-clock cadence.  This
// builder renders `scheduler.ts`, splitting the owned timers by cadence:
//
//   • `cron:` timers fire once per scheduled time, in UTC.  A poll reads the
//     latest scheduled time and claims it by moving the timer's mark in
//     `_timer_runs` forward, in the transaction that writes the tick's delivery
//     rows.  Only the replica that moved the mark raises the tick.  After
//     downtime the latest scheduled time is newer than the mark, so there is
//     one catch-up tick (`kit/node/platform/scheduler/cron-tick.ts`).
//
//   • `every:` (sub-minute) timers stay **in-process**: a `setInterval` poll at
//     half the period, each poll claiming the current period's row in
//     `_timer` (`timerClaimSql`, decision D-TIMER-SINGLE-FIRE).  One
//     replica — or one deployable on a shared storage — wins each period.
//     Durability is meaningless for a high-frequency poll — resume-at-next-
//     period is the correct behaviour.
//
// Every tick constructs its event struct and dispatches it the way a command's
// events go out, so an `on(t)` / `create(t) by`
// reactor fires with no new machinery.  Emitted ONLY when the deployable owns at
// least one timerSource; a timer-free deployable is byte-identical to before.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { tsTodayCalendarDate } from "../../../generator/typescript/codec-spelling.js";
import { authModule, barrel, obsModule } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import type { EventIR, FieldIR, TimerSourceIR } from "../../../ir/types/loom-ir.js";
import { idTypeName } from "../../../ir/util/view-names.js";
import { lines } from "../../../util/code-builder.js";
import { timerClaimSql, timerPollMs } from "../../../util/timer.js";

/** The value expression a scheduler tick uses to fill one tick-event field.  A
 *  tick is infrastructure-emitted, so every field is synthesised: `at`-style
 *  datetimes get the fire time, id fields get a fresh id (a new saga instance
 *  per tick — the `create(t) by t.<id>` semantics), and any other scalar gets a
 *  type-safe zero. */
function tickFieldValue(field: FieldIR, at: string): string {
  const t = field.type;
  if (t.kind === "id") return `${T.Ids}.new${idTypeName(t)}Id()`;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "datetime":
        return at;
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
function tickStruct(event: EventIR, at = "new Date()"): string {
  const parts = [
    `type: "${event.name}"`,
    ...event.fields.map((f) => `${f.name}: ${tickFieldValue(f, at)}`),
  ];
  return `{ ${parts.join(", ")} }`;
}

/** Split a deployable's owned timers by cadence — cron (claimed per scheduled time) vs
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

/** Whether any owned timer uses a real cron expression.  Gates the
 *  `cron-parser` dependency. */
export function anyTimerUsesCron(timers: readonly TimerSourceIR[]): boolean {
  return timers.some((ts) => ts.cadence.kind === "cron");
}

/** Where each poll writes this process's clock reading into the claim: period
 *  maths reads the runtime's clock, which the test clock moves, not the
 *  database's. */
const NOW_SLOT = "__NOW_MS__";

/** `platform/timers.store.ts`: the timers' own rows — the `cron:` "last fired"
 *  mark and the `every:` period claim.  Both are platform rows, plain SQL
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
  const run = (text: string, conn = "conn"): string =>
    usingMikro
      ? `await ${conn}.execute(${JSON.stringify(text)})`
      : `await ${conn}.execute(${T.sql}\`${text}\`)`;
  const schema = tables.schemaRef();
  const ddl = [
    ...(schema === undefined ? [] : [`CREATE SCHEMA IF NOT EXISTS ${schema}`]),
    `CREATE TABLE IF NOT EXISTS ${runs} (timer text PRIMARY KEY, last_fired_at timestamptz NOT NULL DEFAULT now())`,
  ];
  // The mark only moves forward, so one caller per scheduled time gets a row.
  const claimAt = (timer: string, at: string): string =>
    `INSERT INTO ${runs} AS t (timer, last_fired_at) VALUES (${timer}, ${at}) ON CONFLICT (timer)`;
  const onward =
    "DO UPDATE SET last_fired_at = EXCLUDED.last_fired_at WHERE t.last_fired_at < EXCLUDED.last_fired_at RETURNING t.timer";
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
          "    /** Create the watermark table.  Self-owned, so it never enters a",
          "     *  migration. */",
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
          "    /** Record `at` as `timer`'s first mark, unless it has one. */",
          "    async baseline(timer: string, at: Date): Promise<void> {",
          usingMikro
            ? `      await conn.execute(${JSON.stringify(`${claimAt("?", "?")} DO NOTHING`)}, [timer, at]);`
            : `      await conn.execute(${T.sql}\`${claimAt("${timer}", "${at}")} DO NOTHING\`);`,
          "    },",
          "    /** `timer`'s mark: the latest scheduled time a replica claimed. */",
          "    async lastFired(timer: string): Promise<Date | undefined> {",
          usingMikro
            ? `      const seen = (await conn.execute(${JSON.stringify(`SELECT last_fired_at FROM ${runs} WHERE timer = ?`)}, [timer])) as unknown[];`
            : `      const seen = (await conn.execute(${T.sql}\`SELECT last_fired_at FROM ${runs} WHERE timer = \${timer}\`)).rows as unknown[];`,
          "      // The driver returns timestamptz as a string — coerce.",
          "      const raw = (seen[0] as { last_fired_at: string | Date } | undefined)?.last_fired_at;",
          "      return raw != null ? new Date(raw) : undefined;",
          "    },",
          "    /** Claim the scheduled time `at` of `timer`, and run `record` in the same",
          "     *  transaction.  Answers undefined to every caller but the first. */",
          "    async tick<T>(timer: string, at: Date, record: (tx: unknown) => Promise<T>): Promise<T | undefined> {",
          usingMikro
            ? lines(
                "      return conn.transactional(async (tx) => {",
                `        const won = (await tx.execute(${JSON.stringify(`${claimAt("?", "?")} ${onward}`)}, [timer, at])) as unknown[];`,
              )
            : lines(
                "      return conn.transaction(async (tx) => {",
                `        const won = (await tx.execute(${T.sql}\`${claimAt("${timer}", "${at}")} ${onward}\`)).rows;`,
              ),
          "        return won.length > 0 ? record(tx) : undefined;",
          "      });",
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

/** How often a `cron:` timer asks whether a scheduled time has passed. */
const CRON_POLL_MS = 1000;

/** The `cron:` timers: a poll per timer over the kit's tick, which claims each
 *  scheduled time once (`platform/scheduler/cron-tick.ts`). */
function cronBlock(
  timers: readonly TimerSourceIR[],
  eventByName: Map<string, EventIR>,
  testClock: boolean,
): string[] {
  const jobs = timers.flatMap((ts) => {
    if (ts.cadence.kind !== "cron") return [];
    const event = eventByName.get(ts.event);
    const struct = event ? tickStruct(event, "at") : `{ type: "${ts.event}" }`;
    const queue = JSON.stringify(`timer_${ts.name}`);
    const cronLit = JSON.stringify(ts.cadence.cron);
    return [
      lines(
        `  // timerSource ${ts.name} { for: ${ts.event}, cron: ${ts.cadence.cron} } — UTC, one tick per scheduled time`,
        `  {`,
        // The first boot records a mark without firing: a new deployment does
        // not replay the times before it existed.
        `    await rows.baseline(${queue}, ${T.scheduledAtOrBefore}(${cronLit}, Date.now()));`,
        `    const tick = ${T.createCronTick}(`,
        `      ${JSON.stringify(ts.name)},`,
        `      ${cronLit},`,
        `      (at) => {`,
        `        const event: Events.DomainEvent = ${struct};`,
        `        return rows.tick(${queue}, at, async (tx) =>`,
        `          events.recordDurable ? events.recordDurable([event], tx) : [event],`,
        `        );`,
        `      },`,
        `      (event) => events.dispatch(event),`,
        `      () => rows.lastFired(${queue}),`,
        `    );`,
        // Not awaited: a listener must not hold up the start of the app.
        `    void tick();`,
        `    const handle = setInterval(() => void tick(), ${CRON_POLL_MS});`,
        `    disposers.push(async () => {`,
        `      clearInterval(handle);`,
        `      await tick.stop();`,
        `    });`,
        ...(testClock
          ? [
              `    // An advance of the test clock is time the timer slept through.`,
              `    disposers.push(${T.onClockAdvance}((_from, to) => tick.advance(to)));`,
            ]
          : []),
        `  }`,
      ),
    ];
  });

  return [
    "  // ── cron timers: each scheduled time is claimed by one replica ──",
    "  // The mark table is self-owned, so it never enters the domain MigrationsIR.",
    "  await rows.prepare();",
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
    "  const raise = async (event: Events.DomainEvent): Promise<void> => {",
    "    // A durable tick is recorded; the relay delivers it.",
    "    for (const rest of (await events.recordDurable?.([event], db)) ?? [event]) await events.dispatch(rest);",
    "  };",
    "  const makeIntervalTick = (",
    "    name: Parameters<typeof rows.claim>[0],",
    "    build: () => Events.DomainEvent,",
    "  ) =>",
    `    ${T.createIntervalTick}(`,
    "      name,",
    "      () => rows.claim(name),",
    "      build,",
    "      raise,",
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
  systemFrame = false,
): string {
  const { cron, interval } = partitionByCadence(timers);

  return lines(
    "// Auto-generated — durable timer scheduler.",
    "// cron: one tick per scheduled time, in UTC; every: one tick per period.",
    tsImportSlot(barrel("ids")),
    `import type * as Events from "${barrel("events")}";`,
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    tsImportSlot(authModule("middleware")),
    `import { baseLogger } from "${obsModule("log")}";`,
    "",
    "// Starts every owned timer; the returned disposer stops them.",
    "export async function startTimerScheduler(",
    `  db: ${TT.Db},`,
    `  ${systemFrame ? "dispatcher" : "events"}: ${TT.DomainEventDispatcher},`,
    "): Promise<() => Promise<void>> {",
    "  const disposers: Array<() => void | Promise<void>> = [];",
    `  const rows = ${T.openTimers}(db, ${T.systemScope}("timers"));`,
    ...(systemFrame
      ? [
          "  // A tick is raised by no request: its listeners' reads and gates get the",
          "  // system principal, with no tenant.",
          `  const events: ${TT.DomainEventDispatcher} = {`,
          `    dispatch: (event) => ${ref(tsNamed(authModule("middleware"), "runAsEventOrigin"))}({ tenant: null, causedBy: null }, () => dispatcher.dispatch(event)),`,
          `    recordDurable: dispatcher.recordDurable && ((raised, tx) => ${ref(tsNamed(authModule("middleware"), "runAsEventOrigin"))}({ tenant: null, causedBy: null }, () => dispatcher.recordDurable!(raised, tx))),`,
          "  };",
        ]
      : []),
    "",
    ...(cron.length > 0 ? cronBlock(cron, eventByName, testClock) : []),
    cron.length > 0 && interval.length > 0 ? "" : false,
    ...(interval.length > 0 ? intervalBlock(interval, eventByName, tables, testClock) : []),
    "",
    "  return async () => {",
    "    for (const dispose of disposers) await dispose();",
    "  };",
    "}",
  );
}
