// A store that hand-written code used after its work had ended, in a call nobody
// awaits: a timer, or a forgotten `await`.  The work refused it, so nothing was
// written.  Its rejection has nobody to handle it, and node ends the process for one of
// those, with every other request in it.  The server logs and counts this one mistake
// instead.  Every other unhandled rejection ends the process as it always does.
import { baseLogger } from "~/platform/obs/log";
import { recordDomainFault } from "~/platform/obs/metrics";
import { LateStoreCall } from "~/platform/work";

/** Called once, by the server's own entry: an app inside another process leaves that
 *  process's rejections alone. */
export function surviveLateStoreCalls(): void {
  const heard = (error: unknown): void => {
    if (error instanceof LateStoreCall) {
      // The stack names the store and the code that called it.
      baseLogger.error({ event: "late_store_call", error: error.stack ?? error.message });
      recordDomainFault("late_store_call");
      return;
    }
    // Rejected again with nobody listening, it takes node's own way out.
    process.off("unhandledRejection", heard);
    void Promise.reject(error);
  };
  process.on("unhandledRejection", heard);
}
