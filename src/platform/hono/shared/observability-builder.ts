// ---------------------------------------------------------------------------
// Per-deployable observability scaffolding emitted alongside the rest
// of the Hono backend.  Three files:
//
//   obs/log.ts        — base pino logger.  Level from `LOG_LEVEL` env
//                       (default `info`); structured JSON to stdout.
//   obs/als.ts        — AsyncLocalStorage carrying the ambient
//                       `RequestContext` (correlation id, principal,
//                       locale, start time, scope id, the per-request
//                       child logger) into every async frame downstream
//                       of the middleware, so non-HTTP code (repository,
//                       dispatcher, domain when `--trace` is on) can
//                       resolve it via `requestContext()` / `requestLog()`
//                       — no Hono context needed at the call site.
//   obs/request-id.ts — tiny middleware that:
//     1. honours an inbound `X-Correlation-Id` / `X-Request-Id` header
//        (or mints a fresh UUID when absent),
//     2. echoes the value back on the response as both headers,
//     3. binds a per-request child logger (`pino.child({ request_id })`)
//        onto the Hono context as `log` (HTTP-layer reads via
//        `c.get("log")`) and opens the ambient RequestContext (non-HTTP
//        code reads via `requestContext()` / `requestLog()`),
//     4. emits a structured `request_start` log line at entry and a
//        matching `request_end` line at exit (status + duration_ms),
//     5. also stashes the bare `requestId` string on the context so the
//        per-router `app.onError` envelopes can include it in errors.
//
// Logger choice: pino — levels match our taxonomy (trace/debug/info/
// warn/error), child loggers are the standard request-context binding
// mechanism, JSON output keeps the existing playground line-streaming
// working unchanged, and the level check happens before any field-object
// construction so suppressed levels cost ~nothing.  See
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/observability.md.
// ---------------------------------------------------------------------------

import { kitFile } from "../../../generator/_kit/kit.js";
import { renderHonoMetricsFile } from "../../../generator/_obs/render-hono-metrics.js";
import { renderHonoTracingFile } from "../../../generator/_obs/render-hono-tracing.js";
import { HttpSpanAttr, SpanAttr } from "../../../generator/_obs/tracing.js";
import { obsFile, obsModule } from "../../../generator/typescript/layout.js";

const REQUEST_ID_TS = `// Auto-generated.
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { createMiddleware } from "hono/factory";
import { randomUUID } from "node:crypto";
import { type RequestContext, requestContextStore } from "${obsModule("als")}";
import { baseLogger, type RequestLogger } from "${obsModule("log")}";
import { recordHttpRequest } from "${obsModule("metrics")}";
import { tracer } from "${obsModule("tracing")}";

export const CORRELATION_ID_HEADER = "X-Correlation-Id";
export const REQUEST_ID_HEADER = "X-Request-Id";

/** Per-request middleware.  Mounts before any business route in
 *  http/index.ts so every downstream handler + onError sees the
 *  ambient RequestContext (correlation id, locale, start time, scope id,
 *  the bound child logger; the principal is attached later by auth). */
export const requestIdMiddleware = createMiddleware<{
  Variables: { requestId: string; log: RequestLogger };
}>(async (c, next) => {
  // Correlation id — prefer the cross-backend X-Correlation-Id, fall back
  // to X-Request-Id, else mint.  Never derived from a sampled trace id.
  const inbound = c.req.header(CORRELATION_ID_HEADER) ?? c.req.header(REQUEST_ID_HEADER);
  const correlationId = inbound && inbound.length > 0 ? inbound : randomUUID();
  c.set("requestId", correlationId);

  // Per-request child logger — every line emitted via \`c.get("log")\` or
  // \`requestLog()\` downstream auto-includes \`request_id\` (pino child
  // binding).
  const log = baseLogger.child({ request_id: correlationId });
  c.set("log", log);

  const url = new URL(c.req.url);

  const acceptLanguage = c.req.header("Accept-Language");
  const startedAt = Date.now();
  const scopeId = randomUUID();
  // Open the request's OTel SERVER span.  Created on EVERY request so its
  // trace_id / span_id ride the logs (obs/tracing.ts's provider is always
  // present); exported only when a collector endpoint is configured.  The
  // route TEMPLATE isn't resolved until after routing, so the span opens on
  // the raw path and is renamed to the low-cardinality template on exit.
  const span = tracer.startSpan(\`\${c.req.method} \${url.pathname}\`, {
    kind: SpanKind.SERVER,
    attributes: {
      "${HttpSpanAttr.method}": c.req.method,
      "${HttpSpanAttr.path}": url.pathname,
      "${SpanAttr.correlationId}": correlationId,
      "${SpanAttr.scopeId}": scopeId,
    },
  });
  const spanContext = span.spanContext();
  // The ambient RequestContext for the whole request.  The principal slot
  // starts null; auth middleware attaches it one step later.
  const ctx: RequestContext = {
    correlationId,
    currentUser: null,
    actorId: null,
    locale: acceptLanguage && acceptLanguage.length > 0 ? acceptLanguage : "en",
    startedAt,
    scopeId,
    parentId: null,
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
    log,
  };
  // Wrap \`next()\` (and the request_end emission) in the AsyncLocalStorage
  // run so every async frame downstream — including code with no Hono
  // context (repositories, dispatcher, domain on --trace) — resolves the
  // same context via \`requestContext()\` / \`requestLog()\`.
  await requestContextStore.run(ctx, async () => {
    // Emitted inside the frame so request_start carries the same scope_id as
    // request_end and every line between (the mixin reads the ambient frame).
    log.info({ event: "request_start", method: c.req.method, path: url.pathname });
    try {
      await next();
    } finally {
      // Echo the correlation id on the (now-finalised) response, on both
      // the cross-backend X-Correlation-Id and the legacy X-Request-Id.
      // Calling \`c.header(...)\` BEFORE next() queues the header and sends
      // Hono down a Response-construction path that breaks on null-body
      // statuses (204 / 304) in browser-bundled fetch runtimes ("Response
      // with null body status cannot have body").  Mutating c.res.headers
      // directly after the handler returned sidesteps the rebuild — the
      // Headers object is mutable on a Response that hasn't been consumed.
      try {
        c.res.headers.set(CORRELATION_ID_HEADER, correlationId);
        c.res.headers.set(REQUEST_ID_HEADER, correlationId);
      } catch {
        /* best-effort: headers are read-only on some runtimes */
      }
      const durationMs = Date.now() - startedAt;
      log.info({
        event: "request_end",
        method: c.req.method,
        path: url.pathname,
        status: c.res.status,
        duration_ms: durationMs,
      });
      // Record the same finished request against the Prometheus HTTP
      // metrics — same seam as request_end.  \`routePath\` is the matched
      // route TEMPLATE (\`/api/carts/*\`), keeping label cardinality bounded
      // (raw \`url.pathname\` carries per-request ids).
      recordHttpRequest(c.req.method, c.req.routePath, c.res.status, durationMs);
      // Close the SERVER span at the same seam: rename to the resolved route
      // template (now available post-routing), stamp status + the actor id
      // (attached by auth mid-request), and mark 5xx as span errors.
      const route = c.req.routePath;
      span.updateName(\`\${c.req.method} \${route}\`);
      span.setAttribute("${HttpSpanAttr.route}", route);
      span.setAttribute("${HttpSpanAttr.statusCode}", c.res.status);
      const actorId = requestContextStore.getStore()?.actorId;
      if (actorId != null) span.setAttribute("${SpanAttr.actorId}", actorId);
      span.setStatus({
        code: c.res.status >= 500 ? SpanStatusCode.ERROR : SpanStatusCode.OK,
      });
      span.end();
    }
  });
});
`;

export function emitObservabilityFiles(out: Map<string, string>, serviceName: string): void {
  out.set(obsFile("log"), kitFile("node", obsFile("log")));
  out.set(obsFile("als"), kitFile("node", obsFile("als")));
  out.set(obsFile("request-id"), REQUEST_ID_TS);
  // obs/metrics.ts — Prometheus registry + default runtime metrics + the
  // catalog's HTTP counter/histogram, served at GET /metrics (mounted in
  // http/index.ts).  Recorded from the request-id middleware above.
  out.set(obsFile("metrics"), renderHonoMetricsFile());
  // obs/tracing.ts — OTel tracer provider (conditional OTLP export); the
  // request-id middleware opens a SERVER span per request from its `tracer`,
  // threading trace_id/span_id onto the frame (M-T7.1).
  out.set(obsFile("tracing"), renderHonoTracingFile(serviceName));
}
