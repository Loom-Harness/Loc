// Auto-generated.
import { pino, type Logger } from "pino";
// Loaded with the logger, so no error is printed before its values are dropped.
import "~/platform/obs/driver-values";
import "~/platform/obs/query-error";
import { requestContextStore } from "~/platform/obs/als";
import { quietLine } from "~/platform/obs/quiet";

/** Base process logger.  Level is read from `LOG_LEVEL` (env), default
 *  `info`.  In dev, pipe stdout through `pino-pretty` for readable
 *  output:  `tsx index.ts | pino-pretty`.
 *
 *  Configuration aligned with the project's log envelope
 *  (`{ ts, level, event, request_id, scope_id?, actor_id?, ...fields }`):
 *    - `base: undefined`     — drop pino's default `{ pid, hostname }`
 *                                fields (the container runtime records them).
 *    - `formatters.level`     — emit the level *label* (`"info"`) rather
 *                                than pino's default numeric severity.
 *    - `formatters.log`       — leave a failure's text out while an event with a
 *                                protected field is handled (`quietly`).
 *    - `timestamp`            — emit `"ts":"<ISO>"` rather than pino's
 *                                default epoch-ms `"time"`.
 *    - `mixin`                — read the ambient frame at log time so every
 *                                line carries the carrier's `scope_id` (and
 *                                `actor_id` once auth has run), joining logs to
 *                                the audit / provenance rows of the same frame.
 *                                Evaluated per call, so a workflow's child frame
 *                                surfaces its own scope; empty outside a request
 *                                (boot / outbox relay).
 *    - `browser`              — the same envelope when the app runs in a browser
 *                                worker.  Pino's browser build ignores the
 *                                options above and reads its own: `asObject`
 *                                merges bindings and payload into one object,
 *                                and the `log` formatter renames its epoch
 *                                `time` to `ts`. */
export const baseLogger: Logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: undefined,
  formatters: {
    level: (label) => ({ level: label }),
    log: quietLine,
  },
  timestamp: () => `,"ts":"${new Date().toISOString()}"`,
  browser: {
    asObject: true,
    formatters: {
      level: (label) => ({ level: label }),
      log: (line) => {
        const rest = { ...quietLine(line as Record<string, unknown>) };
        delete rest.time;
        return { ts: new Date().toISOString(), ...rest };
      },
    },
  },
  mixin() {
    const ctx = requestContextStore.getStore();
    if (ctx === undefined) return {};
    // trace_id / span_id join every request-scoped line to its OTel span —
    // the log↔trace correlation the tracing layer projects onto the frame
    // (see obs/tracing.ts).  Present alongside scope_id (the audit join key).
    const ids = { trace_id: ctx.traceId, span_id: ctx.spanId };
    return ctx.actorId == null
      ? { scope_id: ctx.scopeId, ...ids }
      : { scope_id: ctx.scopeId, actor_id: ctx.actorId, ...ids };
  },
});

/** Per-request child logger type — created by the request-id middleware
 *  with `baseLogger.child({ request_id })`, so every line carries the
 *  correlation id automatically; `scope_id` / `actor_id` ride via the
 *  base logger's `mixin` (read from the ambient frame per line). */
export type RequestLogger = Logger;

/** What the request-id middleware puts on the Hono context, declared once so
 *  that `c.get("log")` and `c.get("requestId")` are typed everywhere.  A
 *  sub-router's `OpenAPIHono` cannot carry a custom `Variables` type.
 *
 *  `workflow` is set by a workflow route at entry, so the router's `onError`
 *  can name the workflow that failed; it is absent on every other route. */
declare module "hono" {
  interface ContextVariableMap {
    log: RequestLogger;
    requestId?: string;
    workflow?: string;
  }
}
