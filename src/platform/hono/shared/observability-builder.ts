// ---------------------------------------------------------------------------
// Per-deployable observability scaffolding emitted alongside the rest
// of the Hono backend.  Three files:
//
//   obs/log.ts        — base pino logger.  Level from `LOG_LEVEL` env
//                       (default `info`); structured JSON to stdout.
//   obs/als.ts        — AsyncLocalStorage carrying the ambient
//                       `RequestContext` (correlation id, actor id,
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
import { obsFile } from "../../../generator/typescript/layout.js";

export function emitObservabilityFiles(
  out: Map<string, string>,
  serviceName: string,
  /** The project uses MikroORM and has no drizzle. */
  usingMikro = false,
  /** A request may call another system (`callsOtherSystems`). */
  otherSystems = false,
  /** Some context has `rowSecurity: on`: the caller's claims its policies ask for. */
  rowClaims?: readonly string[],
): void {
  // The model-independent runtime ships as kit source (`kit/node/platform/obs`);
  // this wiring file carries its inputs: the deployable's service name, and
  // whether a request may have an effect outside the database.
  out.set(
    obsFile("service"),
    `export const SERVICE_NAME = ${JSON.stringify(serviceName)};\nexport const CALLS_OTHER_SYSTEMS: boolean = ${otherSystems};\n${rowClaims ? `export const ROWS_SECURED: boolean = true;\n/** What the row policies ask of a caller, beside the tenant. */\nexport const ROW_CLAIMS: readonly string[] = ${JSON.stringify(rowClaims)};\n` : ""}`,
  );
  for (const name of ["log", "als", "database", "request-id", "metrics", "tracing"]) {
    out.set(obsFile(name), kitFile("node", obsFile(name)));
  }
  for (const name of ["database-text", "quiet", "stated"]) {
    out.set(obsFile(name), kitFile("node", obsFile(name)));
  }
  const queryError = obsFile("query-error");
  out.set(queryError, usingMikro ? MIKRO_QUERY_ERROR : kitFile("node", queryError));
  const driverValues = obsFile("driver-values");
  out.set(driverValues, usingMikro ? MIKRO_DRIVER_VALUES : kitFile("node", driverValues));
}

/** The `persistence: mikroorm` half of `platform/obs/query-error`: both adapters
 *  print the database's own message and no value of the row. */
const MIKRO_QUERY_ERROR = [
  "// Auto-generated.",
  "// MikroORM adds Postgres's detail to a failed query's message, and the detail",
  "// quotes the values of the row.  It is left out of the error, and so is a value the",
  "// message itself quotes, so a log line and a stored error name the constraint and no",
  "// value.",
  'import { PostgreSqlPlatform } from "@mikro-orm/postgresql";',
  'import { standsFor, withoutValue } from "./database-text";',
  "",
  "type Convert = (this: unknown, exception: Error) => Error;",
  "const converter = Object.getPrototypeOf(new PostgreSqlPlatform().getExceptionConverter()) as {",
  "  convertException: Convert;",
  "};",
  "const convert = converter.convertException;",
  "converter.convertException = function (exception) {",
  "  const failed = exception as { detail?: unknown; code?: unknown };",
  "  delete failed.detail;",
  "  withoutValue(exception);",
  '  if (typeof failed.code === "string") exception.message += ` [${failed.code}]`;',
  "  const converted = convert.call(this, exception);",
  "  standsFor(converted, exception);",
  "  return converted;",
  "};",
  "",
].join("\n");

/** The `persistence: mikroorm` half of `platform/obs/driver-values` (the kit
 *  holds drizzle's), written here because the kit depends on no MikroORM. */
const MIKRO_DRIVER_VALUES = [
  "// Auto-generated.",
  "// MikroORM writes a list as an unquoted array literal, so Postgres trims an",
  '// element\'s edge whitespace, reads "NULL" as a null and cannot parse a date;',
  "// and pg reads numeric[] as floats.  Every element is quoted, and the numbers",
  "// are read as the text they are stored as.",
  'import { ArrayType } from "@mikro-orm/core";',
  'import pg from "pg";',
  "",
  "const element = (v: unknown): string => {",
  '  if (v === null || v === undefined) return "NULL";',
  "  const text = v instanceof Date ? v.toISOString() : String(v);",
  '  return `"${text.replace(/["\\\\]/g, "\\\\$&")}"`;',
  "};",
  "",
  "const write = ArrayType.prototype.convertToDatabaseValue;",
  "ArrayType.prototype.convertToDatabaseValue = function (this: ArrayType, value, platform, context) {",
  "  if (!Array.isArray(value)) return write.call(this, value, platform, context);",
  '  return `{${value.map((v) => element(v)).join(",")}}`;',
  "};",
  "",
  "// numeric[] (oid 1231) reads through the text[] (oid 1009) parser.",
  "const types = pg.types as unknown as {",
  "  getTypeParser(oid: number): (text: string) => unknown;",
  "  setTypeParser(oid: number, parse: (text: string) => unknown): void;",
  "};",
  "types.setTypeParser(1231, types.getTypeParser(1009));",
  "",
].join("\n");
