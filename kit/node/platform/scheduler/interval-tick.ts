// The `every:` timer tick: each poll claims the current period (database
// clock) through `claim`; only the poll whose claim advanced the period row
// fires, so a tick fires once per period across replicas and across
// deployables sharing the storage.  A poll that overlaps a still-running one
// is skipped, and a failing claim or dispatch is logged, never thrown.
import { baseLogger } from "~/platform/obs/log";

export function createIntervalTick<E>(
  name: string,
  claim: () => Promise<boolean>,
  build: () => E,
  dispatch: (event: E) => Promise<unknown>,
): () => Promise<void> {
  let running = false;
  return async (): Promise<void> => {
    if (running) {
      baseLogger.info({ event: "timer_skipped_overlap", timer: name });
      return;
    }
    running = true;
    try {
      if (!(await claim())) {
        baseLogger.debug({ event: "timer_lock_contended", timer: name });
        return;
      }
      await dispatch(build());
      baseLogger.info({ event: "timer_fired", timer: name });
    } catch (err) {
      baseLogger.error({
        event: "timer_emit_failed",
        timer: name,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      running = false;
    }
  };
}
