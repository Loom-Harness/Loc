// The `every:` timer tick: each poll reads this process's clock once and claims
// the period of that reading through `claim`; only the poll whose claim
// advanced the period row fires, so a tick fires once per period across
// replicas and across deployables sharing the storage.  The event is built from
// the same reading: a claim that answers late still carries a time of the period
// it won, never of the next one.  A poll that overlaps a still-running one
// is skipped, and a failing claim or dispatch is logged, never thrown.
import { baseLogger } from "~/platform/obs/log";

export function createIntervalTick<E>(
  name: string,
  claim: (at: Date) => Promise<boolean>,
  build: (at: Date) => E,
  dispatch: (event: E) => Promise<unknown>,
): () => Promise<void> {
  let running = false;
  return async (): Promise<void> => {
    if (running) {
      baseLogger.info({ event: "timer_skipped_overlap", timer: name });
      return;
    }
    running = true;
    const at = new Date();
    try {
      if (!(await claim(at))) {
        baseLogger.debug({ event: "timer_lock_contended", timer: name });
        return;
      }
      await dispatch(build(at));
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
