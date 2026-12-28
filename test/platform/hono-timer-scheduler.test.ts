import { readFileSync } from "node:fs";
import { join } from "node:path";
// timerSource → Hono scheduler emission (scheduling.md, M-T4.1 + Phase 2 durable).
//
// Wiring a booted tier cannot observe: which dependencies ship, which kit
// files, and which dispatcher boot hands the scheduler.  What a tick does is
// proved by `test/behavioral/cron-tick.mjs`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

const WITH_TIMERS = `
system Reaping {
  subdomain Ops {
    context Orders has handlers {
      aggregate Sweep is optimisticallyConcurrent { runId: string }
      event SweepTick { at: datetime }
      event SweepRan  { at: datetime }
      event HealthTick { at: datetime }
      channel Ticks { carries: SweepTick  retention: ephemeral }
      workflow SweepRun {
        on(t: SweepTick) { emit SweepRan { at: t.at } }
      }
    }
  }
  storage pg { type: postgres }
  resource opsState { for: Orders, kind: state, use: pg }
  api A has routes(of: Ops)
  deployable d { platform: node, contexts: [Orders], dataSources: [opsState], serves: A, port: 4000 }
  timerSource sweep   { for: SweepTick, cron: "*/5 * * * *" }
  timerSource healthz { for: HealthTick, every: 15s }
}
`;

const NO_TIMERS = `
system Plain {
  subdomain Ops { context Orders has handlers { aggregate Order is optimisticallyConcurrent { status: string } } }
  storage pg { type: postgres }
  resource opsState { for: Orders, kind: state, use: pg }
  api A has routes(of: Ops)
  deployable d { platform: node, contexts: [Orders], dataSources: [opsState], serves: A, port: 4000 }
}
`;

/** A scheduler kit file as generation spells it: the `~/platform/…` alias
 *  resolved to a relative import. */
const kit = (name: string): string =>
  readFileSync(join(__dirname, `../../kit/node/platform/scheduler/${name}.ts`), "utf8").replaceAll(
    '"~/platform/',
    '"../',
  );

describe("timerSource → Hono durable scheduler", () => {
  it("claims a cron: time in the store and polls every: in process", async () => {
    const files = await generateSystemFiles(WITH_TIMERS);
    const get = (suffix: string): string =>
      [...files.entries()].find(([k]) => k.endsWith(suffix))?.[1] ?? "";

    const scheduler = get("d/host/scheduler.ts");
    expect(scheduler).toContain('return rows.tick("timer_sweep", at,');
    expect(scheduler).toContain("at: at }");
    expect(scheduler).toContain("setInterval(() => void tick(), 7500)");
    // Absence: the scheduler writes no statement, and no job-queue library
    // schedules or retries a tick.
    expect(scheduler).not.toMatch(/INSERT INTO|SELECT |\.execute\(/);
    expect(scheduler).not.toMatch(/pg-boss|PgBoss|retryLimit/);
    expect(get("d/platform/timers.store.ts")).not.toContain("pg_try_advisory_xact_lock");
  });

  it("records a durable tick in the outbox, and ships only cron-parser", async () => {
    const files = await generateSystemFiles(
      WITH_TIMERS.replace("retention: ephemeral", "retention: log"),
    );
    const get = (suffix: string): string =>
      [...files.entries()].find(([k]) => k.endsWith(suffix))?.[1] ?? "";

    expect(get("d/host/boot.ts")).toContain(
      "const stopTimers = await startTimerScheduler(db, createOutboxDispatcher(db, inProcessEvents));",
    );
    expect(get("d/platform/scheduler/cron-tick.ts")).toBe(kit("cron-tick"));
    expect(get("d/platform/scheduler/interval-tick.ts")).toBe(kit("interval-tick"));
    const pkg = get("d/package.json");
    expect(pkg).toContain("cron-parser");
    expect(pkg).not.toContain("pg-boss");
  });

  it("is byte-identical for a timer-free deployable (no scheduler artifacts)", async () => {
    const files = await generateSystemFiles(NO_TIMERS);
    const keys = [...files.keys()];
    expect(keys.some((k) => k.endsWith("d/host/scheduler.ts"))).toBe(false);

    const get = (suffix: string): string =>
      [...files.entries()].find(([k]) => k.endsWith(suffix))?.[1] ?? "";
    expect(get("d/package.json")).not.toContain("pg-boss");
    const boot = get("d/host/boot.ts");
    expect(boot).not.toContain("startTimerScheduler");
    expect(boot).not.toContain("scheduler");
    // The plain boot path — no shared dispatcher construction.
    expect(boot).toContain("const app = createApp(db);");
  });

  // A tick whose channel the timer's deployable binds to a broker must ride
  // the publish tee: its only consumer lives on another deployable, behind the
  // broker, and an in-process dispatch never reaches it.
  it("publishes a broker-bound tick through the channel tee", async () => {
    const src = `
system T {
  subdomain Up { context Clock has handlers {
    aggregate Run is optimisticallyConcurrent, has crud { label: string }
    published event Tick { at: datetime }
    channel Ticks { carries: Tick  retention: ephemeral } } }
  subdomain Down { context Billing {
    aggregate Cut is optimisticallyConcurrent, has crud { at: datetime }
    command CreateCut { at: datetime }
    commandHandler CreateCut(cmd: CreateCut): Cut id {
      let o = Cut.create(at: cmd.at)
      return o.id
    }

    workflow OnTick { on(t: Clock.Tick) { send CreateCut { at: t.at } } } response CutResponse { at: datetime, rowVersion: int } } }
  storage pg { type: postgres }
  storage bus { type: redis }
  resource clockState { for: Clock, kind: state, use: pg }
  resource billState { for: Billing, kind: state, use: pg }
  timerSource t { for: Tick, every: 30s }
  channelSource tb { for: Ticks, use: bus }
  deployable up { platform: node contexts: [Clock] dataSources: [clockState] channels: [tb] port: 3000   serves: none
}
  deployable down { platform: node contexts: [Billing] dataSources: [billState] channels: [tb] port: 3001   serves: none
}
}`;
    const files = await generateSystemFiles(src);
    const boot = files.get("up/host/boot.ts") ?? "";
    expect(boot).toContain(
      "const stopTimers = await startTimerScheduler(db, channelPublishTee(channelTransports, inProcessEvents));",
    );
    // `up` hosts no reactor, so `host/workflows.ts` exports no in-process
    // dispatcher: boot must not import one, it takes the Noop.
    expect(boot).not.toContain("createInProcessDispatcher");
    expect(boot).toContain("const inProcessEvents = realtimeTee(NoopDomainEventDispatcher);");
  });
});
