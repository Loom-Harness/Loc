// The API client.  Model-dependent switches (session cookie, locale header,
// hard-delete) come from `client.params.ts`.
import { API_BASE_URL, MAX_UPLOAD_BYTES } from "./config";
import { getLogger } from "../logger";
import { HAS_AUTH_UI, localeHeader } from "./client.params";

const log = getLogger("api");

/** One id per page load, sent as `X-Correlation-Id` on every request: the
 *  backend's log lines for this load carry it, and the crash panel shows it, so
 *  a reported crash leads to its requests. */
export const CORRELATION_ID: string =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class ApiError extends Error {
  status: number;
  // `body` retains the parsed error response (an RFC 7807 ProblemDetails on a
  // 422, carrying the per-field `errors[]`) so the form decoder
  // (`applyServerErrors`) can map field errors back onto inputs.
  body?: unknown;
  // Explicit field declarations + constructor assignments, not
  // parameter properties — the latter is non-erasable sugar Node's
  // type stripping rejects; see src/generator/typescript/emit/value-objects.ts.
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = "ApiError";
  }
}

// The wire's error contract is RFC 7807 `application/problem+json`:
// `{ type, title, status, detail, instance, errors[] }` — the API
// emits exactly that and never an `error` key, so the message a user reads
// is `detail` (the domain sentence: "Order is still referenced and cannot be
// deleted.") falling back to `title` (the reason phrase) and only then to the
// bare status text.  Reading a non-existent key instead is what made every
// failure render as "Conflict" / "Unprocessable Entity".
function problemMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const problem = body as { detail?: unknown; title?: unknown };
    // A find that matched nothing answers the token `not_found`, which is for
    // programs, not for the reader.
    if (problem.detail === "not_found") return "No matching record was found.";
    if (typeof problem.detail === "string" && problem.detail.length > 0) return problem.detail;
    if (typeof problem.title === "string" && problem.title.length > 0) return problem.title;
  }
  return fallback;
}

// An error response is not guaranteed to be JSON: a gateway 502/504 answers
// HTML, a proxy 413 answers plain text.  Parsing before the `response.ok` check threw
// a `SyntaxError` from inside the client, so the status was lost and nothing
// downstream (`applyServerErrors`, every `instanceof ApiError` branch) could
// classify the failure.  Parse leniently and let the caller decide.
function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function rawFetch(path: string, init?: RequestInit): Promise<unknown> {
  const method = init?.method ?? "GET";
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  log.debug(`-> ${method} ${path}`);
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    // Send the session cookie with every request (auth: ui).
    ...(HAS_AUTH_UI ? { credentials: "include" as const } : {}),
    headers: {
      "content-type": "application/json",
      "x-correlation-id": CORRELATION_ID,
      // The backend negotiates its own locale from this header, so it answers
      // in the language the UI is showing.
      ...(localeHeader ? { "accept-language": localeHeader() } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  const body: unknown = parseBody(text);
  const durationMs = Math.round(
    (typeof performance !== "undefined" ? performance.now() : Date.now()) -
      startedAt,
  );
  if (!response.ok) {
    const message = problemMessage(body, response.statusText);
    log.warn(`<- ${response.status} ${method} ${path} (${durationMs}ms): ${message}`);
    throw new ApiError(response.status, message, body);
  }
  log.debug(`<- ${response.status} ${method} ${path} (${durationMs}ms)`);
  return body;
}
// Silent renewal (auth: ui): a 401 usually means the access-token cookie
// expired, so POST /auth/refresh once to rotate it (the backend swaps the
// HttpOnly session + refresh cookies) and retry the original request.  A single
// shared in-flight promise coalesces concurrent 401s into ONE refresh; the
// refresh POST goes through rawFetch directly so it can never recurse, and the
// retry runs at most once — a still-401 (no/spent refresh token) surfaces the
// original error, so the guard falls back to the login handshake.
let refreshInFlight: Promise<boolean> | null = null;

// Tabs share the cookies, and a refresh token is good for one exchange: a tab
// waits for another's renewal, then renews with the token that one left.  A
// browser offers locks on https and localhost only.
function oneTabAtATime(renew: () => Promise<unknown>): Promise<unknown> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? locks.request("session-refresh", renew) : renew();
}

function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = oneTabAtATime(() => rawFetch("/auth/refresh", { method: "POST" }))
      .then(() => true)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

async function requestWithRefresh(path: string, init?: RequestInit): Promise<unknown> {
  try {
    return await rawFetch(path, init);
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 401 &&
      path !== "/auth/refresh" &&
      (await refreshSession())
    ) {
      return rawFetch(path, init);
    }
    throw err;
  }
}
const request = HAS_AUTH_UI ? requestWithRefresh : rawFetch;

const fileTooLarge = (detail: string): ApiError =>
  new ApiError(413, detail, { status: 413, code: "problem.content-too-large", detail });

// Multipart upload variant of `rawFetch`.  Sends a `FormData` body and,
// crucially, does NOT set `content-type` — the browser adds it with the
// generated multipart boundary.  Returns the parsed JSON (a `FileRef`).  A file
// over the server's limit is refused before it is sent.
async function rawUpload(path: string, form: FormData): Promise<unknown> {
  for (const file of form.values()) {
    if (MAX_UPLOAD_BYTES !== undefined && file instanceof File && file.size > MAX_UPLOAD_BYTES) {
      const limit = Number((MAX_UPLOAD_BYTES / 1048576).toFixed(1));
      throw fileTooLarge(`This file is larger than ${limit} MB, the most you can upload.`);
    }
  }
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  log.debug(`-> POST ${path} (multipart)`);
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    body: form,
    headers: {
      "x-correlation-id": CORRELATION_ID,
      ...(localeHeader ? { "accept-language": localeHeader() } : {}),
    },
    ...(HAS_AUTH_UI ? { credentials: "include" as const } : {}),
  });
  const text = await response.text();
  const body: unknown = parseBody(text);
  const durationMs = Math.round(
    (typeof performance !== "undefined" ? performance.now() : Date.now()) -
      startedAt,
  );
  if (!response.ok) {
    // A proxy in front answers its own 413, with no sentence for the reader.
    const fallback =
      response.status === 413 ? "This file is too large to upload." : response.statusText;
    const message = problemMessage(body, fallback);
    log.warn(`<- ${response.status} POST ${path} (${durationMs}ms): ${message}`);
    throw new ApiError(response.status, message, body);
  }
  log.debug(`<- ${response.status} POST ${path} (${durationMs}ms)`);
  return body;
}

/**
 * One URL PATH SEGMENT, percent-encoded.
 *
 * Every generated call interpolates a caller-supplied value straight into the
 * path -- `/customers/${pathSegment(id)}`, `/orders/${pathSegment(id)}/history` -- and the
 * value is not always a UUID: an id type can be a `string` the user chose, and
 * a find argument can be arbitrary text.  Unencoded, a `/` in it silently
 * re-routes the request to a different endpoint, a `?` truncates the path into
 * a query string, and a `#` drops everything after it before the request is
 * even sent.  `encodeURIComponent` is the correct escape for a path segment
 * (it encodes `/ ? # % & +` and spaces); a UUID passes through unchanged, so
 * the common case is byte-identical on the wire.
 *
 * Deliberately NOT applied inside `request()`: by then the segments have
 * already been concatenated into one string and are indistinguishable from the
 * separators.  Encoding has to happen at the interpolation site, which is why
 * this is exported.
 *
 * `undefined` is in the parameter type because it is in the CALL SITES' type:
 * a by-id read hook takes `id: string | undefined` (it is `enabled: !!id`
 * guarded, so the URL is built but never fetched on the undefined pass).  The
 * interpolation this replaced was a bare `${id}`, and a template literal
 * accepts anything -- so narrowing the parameter to `string | number` did not
 * make those call sites safer, it just failed to compile them.  `String(...)`
 * reproduces the old spelling exactly, `"undefined"` included.
 */
export const pathSegment = (value: string | number | undefined): string =>
  encodeURIComponent(String(value));

// The wire shape a `File` field / FileUpload primitive round-trips (the
// object-store reference the upload endpoint returns).
export type FileRef = {
  url: string;
  key: string;
  contentType: string;
  size: number;
};

/**
 * The `If-Match` optimistic-concurrency precondition for a record the client
 * has already read (RFC 9110 §13.1.1).
 *
 * A `versioned` aggregate's update is guarded server-side on the version the
 * CLIENT expected -- think-time CAS, which is what catches the lost update
 * where two people open the same record and both save.  With no header the
 * server falls back to the version it just loaded itself, so the guard still
 * runs but can only catch an interleave INSIDE the request: the user's stale
 * read passes silently and overwrites.  That is the failure this header
 * exists to prevent, so the generated hooks send it.
 *
 * The value is a strong entity-tag -- QUOTED, per RFC 9110 §8.8.3, and byte
 * -identical to the `ETag` the read answered with.  `undefined` (the record
 * was never read into the cache) yields no header, which is exactly the
 * previous behaviour.
 */
export const ifMatch = (
  version: number | undefined,
): Record<string, string> | undefined =>
  version === undefined ? undefined : { "If-Match": `"${version}"` };

export const api = {
  get: (path: string) => request(path, { method: "GET" }),
  post: (path: string, body: unknown, headers?: Record<string, string>) =>
    request(path, { method: "POST", body: JSON.stringify(body ?? {}), headers }),
  upload: (path: string, form: FormData) => rawUpload(path, form),
  // Convenience for the FileUpload primitive: wraps a single File in a
  // FormData (the browser sets the multipart boundary) and POSTs it to the
  // object-store endpoint, returning the FileRef.  Building the FormData here
  // keeps it out of framework template scopes (Vue templates can't reference
  // the FormData global).
  uploadFile: (file: File): Promise<FileRef> => {
    const form = new FormData();
    form.append("file", file);
    return rawUpload("/files", form) as Promise<FileRef>;
  },
  delete: (path: string) => request(path, { method: "DELETE" }),
};
