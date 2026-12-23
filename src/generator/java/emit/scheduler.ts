// Timer scheduler emission (scheduling.md) — the Java/Spring backend.
//
// A `timerSource` fires a plain domain event on a wall-clock cadence.  The two
// cadences split by where durability matters:
//
//   • `cron:` timers run on **JobRunr** (Postgres-backed durable jobs).  JobRunr
//     coordinates single-fire across replicas through its store, retries a failed
//     job with backoff, and replays an overdue recurring job on server start
//     (native missed-run).  It takes a standard 5-field Unix cron verbatim (only
//     `@nickname`s are expanded).  JobRunr has no Spring-Boot-4 starter yet, so we
//     wire its **core** ourselves (`JobRunrConfig`): the SQL storage provider
//     (schema auto-created), the background server, and a Spring job activator —
//     the documented "without-starter" path, version-independent.
//
//   • `every:` (sub-minute) timers stay **in-process**: an `@Scheduled(fixedRate)`
//     poll at half the period in `TimerScheduler.java`, each poll claiming the
//     current period's `_timer` row (`timerClaimSql`, decision
//     D-TIMER-SINGLE-FIRE), so one replica fires per period.  Durability is
//     meaningless for a high-frequency poll and JobRunr cron is minute-granular.
//
// Every tick builds its event struct and publishes it through Spring's
// `ApplicationEventPublisher` — the SAME in-process channel the `<Ctx>EventListener`
// saga `@EventListener`s subscribe to, so an `on(t)` / `create(t) by …` reactor
// fires with no new dispatch machinery.  Emitted ONLY when the deployable owns a
// timerSource of the matching cadence; unused paths are byte-identical.

import { FROZEN_SYSTEM_TABLES } from "../../../ir/plan/system-tables.js";
import type { EventIR, FieldIR, TimerSourceIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, upperFirst } from "../../../util/naming.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { timerClaimSql, timerPollMs } from "../../../util/timer.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { J, javaEventRef, javaIdRef } from "../java-symbols.js";
import { configPkg, hostPkg, projectTypesImport } from "../layout.js";
import { mainSourcePath } from "../naming.js";

/** The `cron:` timers of a set — run on JobRunr. */
export function cronTimers(timers: readonly TimerSourceIR[]): TimerSourceIR[] {
  return timers.filter((ts) => ts.cadence.kind === "cron");
}

/** The `every:` timers of a set — run in-process (@Scheduled + period claim). */
export function everyTimers(timers: readonly TimerSourceIR[]): TimerSourceIR[] {
  return timers.filter((ts) => ts.cadence.kind === "every");
}

/** Whether any owned timer uses a real cron expression.  Gates the JobRunr
 *  dependency + the `JobRunrConfig` / `<Pascal>TimerJob` emission. */
export function anyTimerUsesCron(timers: readonly TimerSourceIR[]): boolean {
  return timers.some((ts) => ts.cadence.kind === "cron");
}

/** JobRunr's Cron parser takes a standard 5-field Unix expression verbatim.  It
 *  does not understand the `@nickname` macros Loom allows, so expand those; a
 *  plain 5-field expression passes through unchanged. */
function toJobRunrCron(cron: string): string {
  const t = cron.trim();
  const NICK: Record<string, string> = {
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@hourly": "0 * * * *",
  };
  return t.startsWith("@") ? (NICK[t] ?? "0 * * * *") : t;
}

/** The value expression a scheduler tick uses to fill one tick-event field. */
function tickFieldValue(field: FieldIR): string {
  const t = field.type;
  if (t.kind === "id") return `${javaIdRef(t.targetName)}.newId()`;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "datetime":
        return `${J.Instant}.now()`;
      case "date":
        return `${J.LocalDate}.now(${J.ZoneOffset}.UTC)`;
      case "int":
        return "0";
      case "long":
        return "0L";
      case "decimal":
      case "money":
        return `${J.BigDecimal}.ZERO`;
      case "bool":
        return "false";
      case "string":
        return '""';
      case "guid":
        return `${J.UUID}.randomUUID()`;
      case "duration":
        return `${J.Duration}.ZERO`;
      default:
        return "null";
    }
  }
  return "null";
}

/** `new <Event>(<synth args…>)`, args in the record's declaration order. */
function tickConstruct(event: EventIR): string {
  return `new ${javaEventRef(event.name)}(${event.fields.map(tickFieldValue).join(", ")})`;
}

/**
 * Render `TimerScheduler.java` for the `every:` timers — one `@Scheduled(fixedRate)`
 * poll method each, single-fired per period by the `_timer` claim.  Returns "" when
 * there are no `every:` timers (the file is not emitted).
 */
export function renderJavaTimerScheduler(
  timers: readonly TimerSourceIR[],
  eventByName: Map<string, EventIR>,
  basePkg: string,
): string {
  const everys = everyTimers(timers);
  if (everys.length === 0) return "";

  const fields = everys.map(
    (ts) =>
      `    private final AtomicBoolean ${lowerFirst(ts.name)}Running = new AtomicBoolean(false);`,
  );
  const methods = everys.flatMap((ts) => {
    const event = eventByName.get(ts.event);
    const construct = event ? tickConstruct(event) : `new ${javaEventRef(ts.event)}()`;
    const everyMs = ts.cadence.kind === "every" ? ts.cadence.everyMs : 0;
    return [
      `    // timerSource ${ts.name} { for: ${ts.event}, every: ${everyMs}ms }`,
      `    @Scheduled(fixedRate = ${timerPollMs(everyMs)})`,
      `    public void ${lowerFirst(ts.name)}() {`,
      `        tick(`,
      `            ${JSON.stringify(ts.name)},`,
      `            ${JSON.stringify(timerClaimSql(ts.name, everyMs, FROZEN_SYSTEM_TABLES))},`,
      `            ${lowerFirst(ts.name)}Running,`,
      `            () -> ${construct});`,
      `    }`,
      ``,
    ];
  });

  return lines(
    `package ${hostPkg(basePkg)};`,
    ``,
    `import java.util.List;`,
    `import java.util.Map;`,
    `import java.util.concurrent.atomic.AtomicBoolean;`,
    `import java.util.function.Supplier;`,
    ``,
    `import org.springframework.context.ApplicationEventPublisher;`,
    `import org.springframework.jdbc.core.JdbcTemplate;`,
    `import org.springframework.scheduling.annotation.EnableScheduling;`,
    `import org.springframework.scheduling.annotation.Scheduled;`,
    `import org.springframework.stereotype.Component;`,
    `import org.springframework.transaction.PlatformTransactionManager;`,
    `import org.springframework.transaction.support.TransactionTemplate;`,
    ``,
    `import ${configPkg(basePkg)}.StructuredLog;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    `/** In-process wall-clock event sources (scheduling.md) — the sub-minute`,
    ` *  \`every:\` timers.  Each @Scheduled method fires a plain domain event on its`,
    ` *  cadence, fired once per period across replicas by the ${RUNTIME_TABLES.timer} claim,`,
    ` *  dispatched through the same ApplicationEventPublisher the`,
    ` *  saga @EventListeners subscribe to.  (\`cron:\` timers run on JobRunr — see`,
    ` *  JobRunrConfig.) */`,
    `@Component`,
    `@EnableScheduling`,
    `public class TimerScheduler {`,
    `    private final ApplicationEventPublisher events;`,
    `    private final TransactionTemplate tx;`,
    `    private final JdbcTemplate jdbc;`,
    ...fields,
    ``,
    `    public TimerScheduler(`,
    `        ApplicationEventPublisher events,`,
    `        PlatformTransactionManager txManager,`,
    `        JdbcTemplate jdbc`,
    `    ) {`,
    `        this.events = events;`,
    `        this.tx = new TransactionTemplate(txManager);`,
    `        this.jdbc = jdbc;`,
    `    }`,
    ``,
    `    // One poll: claim the current period (one autocommitted statement that`,
    `    // returns a row only to the poll that advanced it, on any replica), then`,
    `    // publish the tick inside a transaction the synchronous @EventListener`,
    `    // dispatch joins.  The in-process guard skips an overlapping poll on THIS`,
    `    // replica.`,
    `    private void tick(String name, String claimSql, AtomicBoolean running, Supplier<Object> build) {`,
    `        if (!running.compareAndSet(false, true)) {`,
    `            StructuredLog.event(${javaLogEvent("timerSkippedOverlap")}, "timer", name);`,
    `            return;`,
    `        }`,
    `        try {`,
    `            List<Map<String, Object>> claimed = jdbc.queryForList(claimSql);`,
    `            if (claimed.isEmpty()) {`,
    `                StructuredLog.event(${javaLogEvent("timerLockContended")}, "timer", name);`,
    `                return;`,
    `            }`,
    `            tx.executeWithoutResult(status -> events.publishEvent(build.get()));`,
    `            StructuredLog.event(${javaLogEvent("timerFired")}, "timer", name);`,
    `        } catch (Exception err) {`,
    `            StructuredLog.event(`,
    `                ${javaLogEvent("timerEmitFailed")}, "timer", name, "error", String.valueOf(err.getMessage()));`,
    `        } finally {`,
    `            running.set(false);`,
    `        }`,
    `    }`,
    ``,
    ...methods,
    `}`,
    ``,
  );
}

/** The JobRunr job-bean class name for a cron timer. */
function timerJobClass(ts: TimerSourceIR): string {
  return `${upperFirst(ts.name)}TimerJob`;
}

/**
 * Render one `<Pascal>TimerJob.java` — a JobRunr job bean for a `cron:` timer.
 * JobRunr owns single-fire (store-coordinated) + retry + missed-run replay, so
 * the body just builds the tick and publishes it; on failure it rethrows so
 * JobRunr's automatic retry engages.
 */
export function renderJavaTimerJob(
  ts: TimerSourceIR,
  eventByName: Map<string, EventIR>,
  basePkg: string,
): string {
  const cls = timerJobClass(ts);
  const event = eventByName.get(ts.event);
  const construct = event ? tickConstruct(event) : `new ${javaEventRef(ts.event)}()`;
  return lines(
    `package ${hostPkg(basePkg)};`,
    ``,
    `import org.springframework.context.ApplicationEventPublisher;`,
    `import org.springframework.stereotype.Component;`,
    ``,
    `import ${configPkg(basePkg)}.StructuredLog;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    // A `//` line comment (not a JavaDoc block) — the cron may contain `*/`,
    // which would close a block comment early.
    `// timerSource ${ts.name} { for: ${ts.event}, cron: ${
      ts.cadence.kind === "cron" ? ts.cadence.cron : ""
    } }`,
    `/** A durable JobRunr recurring job for the timerSource above.  Single-fire +`,
    ` *  retry + missed-run replay owned by JobRunr; publishes the tick through the`,
    ` *  same ApplicationEventPublisher the saga @EventListeners subscribe to. */`,
    `@Component`,
    `public class ${cls} {`,
    `    private final ApplicationEventPublisher events;`,
    ``,
    `    public ${cls}(ApplicationEventPublisher events) {`,
    `        this.events = events;`,
    `    }`,
    ``,
    `    public void execute() {`,
    `        try {`,
    `            events.publishEvent(${construct});`,
    `            StructuredLog.event(${javaLogEvent("timerFired")}, "timer", ${JSON.stringify(ts.name)});`,
    `        } catch (RuntimeException err) {`,
    `            StructuredLog.event(`,
    `                ${javaLogEvent("timerEmitFailed")}, "timer", ${JSON.stringify(ts.name)},`,
    `                "error", String.valueOf(err.getMessage()));`,
    `            throw err; // let JobRunr's automatic retry engage`,
    `        }`,
    `    }`,
    `}`,
    ``,
  );
}

/**
 * Render `JobRunrConfig.java` — JobRunr core wired manually (no Spring-Boot
 * starter, which lacks Spring-Boot-4 support): the SQL storage provider (schema
 * auto-created), the background server, a Spring job activator, and one recurring
 * job per `cron:` timer.  Emitted only when the deployable owns a cron timer.
 */
export function renderJobRunrConfig(timers: readonly TimerSourceIR[], basePkg: string): string {
  const crons = cronTimers(timers);
  const recurring = crons.map((ts) => {
    const cls = timerJobClass(ts);
    const cron = toJobRunrCron((ts.cadence as { cron: string }).cron);
    // JobRunr recurring-job ids must be alphanumeric (no `:` / punctuation).
    return `        scheduler.<${cls}>scheduleRecurrently(${JSON.stringify(
      `timer${upperFirst(ts.name)}`,
    )}, ${JSON.stringify(cron)}, ${cls}::execute);`;
  });

  return lines(
    `package ${hostPkg(basePkg)};`,
    ``,
    `import javax.sql.DataSource;`,
    ``,
    `import org.jobrunr.configuration.JobRunr;`,
    `import org.jobrunr.jobs.mappers.JobMapper;`,
    `import org.jobrunr.scheduling.JobScheduler;`,
    `import org.jobrunr.storage.StorageProvider;`,
    `import org.jobrunr.storage.sql.common.SqlStorageProviderFactory;`,
    `import org.jobrunr.utils.mapper.jackson.JacksonJsonMapper;`,
    `import org.springframework.context.ApplicationContext;`,
    `import org.springframework.context.annotation.Bean;`,
    `import org.springframework.context.annotation.Configuration;`,
    ``,
    projectTypesImport(basePkg),
    ``,
    `/** Durable cron timerSources (scheduling.md) on JobRunr core.`,
    ` *`,
    ` *  JobRunr has no Spring-Boot-4 starter yet, so we wire its core directly`,
    ` *  (the documented "without Spring Boot starter" path): a SQL StorageProvider`,
    ` *  over the app DataSource (JobRunr creates its own \`jobrunr_*\` tables on`,
    ` *  first use), the background job server, and a Spring job activator so the`,
    ` *  recurring jobs resolve as beans.  Version-independent — no reliance on the`,
    ` *  starter's autoconfiguration. */`,
    `@Configuration`,
    `public class JobRunrConfig {`,
    ``,
    `    @Bean(destroyMethod = "close")`,
    `    public StorageProvider storageProvider(DataSource dataSource) {`,
    `        StorageProvider provider = SqlStorageProviderFactory.using(dataSource);`,
    `        provider.setJobMapper(new JobMapper(new JacksonJsonMapper()));`,
    `        return provider;`,
    `    }`,
    ``,
    `    @Bean`,
    `    public JobScheduler jobScheduler(StorageProvider storageProvider, ApplicationContext ctx) {`,
    `        JobScheduler scheduler = JobRunr.configure()`,
    `            .useJobActivator(ctx::getBean)`,
    `            .useStorageProvider(storageProvider)`,
    `            .useBackgroundJobServer()`,
    `            .initialize()`,
    `            .getJobScheduler();`,
    ...recurring,
    `        return scheduler;`,
    `    }`,
    `}`,
    ``,
  );
}

/** The host source path for `TimerScheduler.java`. */
export function javaTimerSchedulerPath(basePkg: string): string {
  return mainSourcePath(hostPkg(basePkg), "TimerScheduler.java");
}

/** The host source path for a `<Pascal>TimerJob.java`. */
export function javaTimerJobPath(basePkg: string, ts: TimerSourceIR): string {
  return mainSourcePath(hostPkg(basePkg), `${timerJobClass(ts)}.java`);
}

/** The host source path for `JobRunrConfig.java`. */
export function jobRunrConfigPath(basePkg: string): string {
  return mainSourcePath(hostPkg(basePkg), "JobRunrConfig.java");
}
