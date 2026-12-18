// The pg-boss surface the cron timers use, and its in-memory stand-in for a
// host with no Postgres connection to give pg-boss (the browser playground).
// The stand-in arms one timer per scheduled queue at the next cron boundary and
// runs its worker there; `send` runs the worker at once (the catch-up replay).
// It is announced at warn level, because what pg-boss adds — durability, retry,
// single-fire across replicas — is not emulated.
import { CronExpressionParser } from "cron-parser";
import { baseLogger } from "~/platform/obs/log";

/** The pg-boss surface the cron timers use. */
export interface CronBoss {
  on(event: "error", listener: (err: unknown) => void): unknown;
  start(): Promise<unknown>;
  stop(): Promise<void>;
  createQueue(name: string): Promise<unknown>;
  work(name: string, handler: () => Promise<void>): Promise<unknown>;
  schedule(name: string, cron: string, data: object, options: object): Promise<unknown>;
  send(name: string, data: object, options: object): Promise<unknown>;
}

/** In-memory stand-in for pg-boss: each scheduled queue fires its worker at
 * every cron boundary while the process runs.  Not durable, no retry, no
 * single-fire across replicas. */
export function createInProcessCronBoss(): CronBoss {
  const workers = new Map<string, () => Promise<void>>();
  const pending = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;
  const run = (name: string): void => {
    const work = workers.get(name);
    if (!work) return;
    void work().catch((err) =>
      baseLogger.error({
        event: "timer_emit_failed",
        timer: name,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  };
  const arm = (name: string, cron: string): void => {
    if (stopped) return;
    const next = CronExpressionParser.parse(cron, { currentDate: new Date() }).next().toDate();
    const handle = setTimeout(
      () => {
        pending.delete(handle);
        run(name);
        arm(name, cron);
      },
      Math.max(0, next.getTime() - Date.now()),
    );
    pending.add(handle);
  };
  return {
    on: () => undefined,
    async start() {
      baseLogger.warn({ event: "timer_cron_in_process" });
    },
    async stop() {
      stopped = true;
      for (const handle of pending) clearTimeout(handle);
      pending.clear();
    },
    async createQueue() {},
    async work(name, handler) {
      workers.set(name, handler);
    },
    async schedule(name, cron) {
      arm(name, cron);
    },
    async send(name) {
      run(name);
    },
  };
}
