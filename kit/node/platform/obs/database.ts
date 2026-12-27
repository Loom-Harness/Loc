// Auto-generated.
// A request that got no database connection answers 503 with `Retry-After`: the
// database is away, restarting, or has no free connection, and the request may
// be sent again.  That holds only while nothing of the request can have
// happened, so a request that changes something gets the 503 only when it has
// sent no changing statement yet and the app calls no other system.  Otherwise
// it answers 500 like any other fault.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "hono";
import { requestLog } from "~/platform/obs/als";
import { CALLS_OTHER_SYSTEMS } from "~/platform/obs/service";
import { answerProblem } from "~/platform/wire";

/** The pool gave out no connection, so the statement was never sent. */
export class DatabaseUnavailable extends Error {
  readonly databaseUnavailable = true;
  constructor(cause: unknown) {
    const { code, message } = (cause ?? {}) as { code?: unknown; message?: unknown };
    super(`no database connection: ${[code, message].filter(Boolean).join(" ")}`, { cause });
    this.name = "DatabaseUnavailable";
  }
}

/** What the running request has sent to the database.  Its own store, because
 *  code inside a request may open a fresh ambient request context. */
const sent = new AsyncLocalStorage<{ change: boolean }>();

/** Run one request, noting whether it sends a changing statement. */
export function watchRequest<T>(fn: () => Promise<T>): Promise<T> {
  return sent.run({ change: false }, fn);
}

/** A statement that changes nothing by itself.  Anything else counts as a
 *  change, a `with` query included. */
const HARMLESS =
  /^\s*(?:select|values|show|begin|start|commit|rollback|savepoint|release|set|reset|declare|fetch|close)\b/i;
/** The claim of a request key is given up when the request answers 5xx. */
const REQUEST_KEY = /__idempotency_key\b/;

function changes(query: unknown): boolean {
  const text = typeof query === "string" ? query : (query as { text?: unknown } | null)?.text;
  return typeof text !== "string" || !(HARMLESS.test(text) || REQUEST_KEY.test(text));
}

type Taken = (err: unknown, client: unknown, release: unknown) => void;
interface Client {
  query(...args: unknown[]): unknown;
  on(event: "error", listener: () => void): unknown;
}
interface Pool {
  on(event: "connect", listener: (client: Client) => void): unknown;
  connect(taken?: Taken): Promise<unknown> | undefined;
}

/** Watch a `pg` pool: a connection it cannot give out fails as
 *  `DatabaseUnavailable`, and each changing statement is noted on its request. */
export function watchDatabase<P extends object>(watched: P): P {
  const pool = watched as unknown as Pool;
  pool.on("connect", (client) => {
    // `pg-pool` listens on idle connections only.  One that drops while its
    // transaction waits for something else would end the process; the
    // transaction's next statement fails instead.
    client.on("error", () => undefined);
    const query = client.query.bind(client);
    client.query = (...args) => {
      const request = sent.getStore();
      if (request && changes(args[0])) request.change = true;
      return query(...args);
    };
  });
  const connect = pool.connect.bind(pool);
  pool.connect = (taken) => {
    if (taken === undefined) {
      return connect()?.catch((err: unknown) => {
        throw new DatabaseUnavailable(err);
      });
    }
    // A caller that waited is called back from the request that gave its
    // connection back, so it is put into its own request again.
    const request = sent.getStore();
    const back: Taken = (err, client, release) =>
      taken(err ? new DatabaseUnavailable(err) : err, client, release);
    return connect(request ? (...args) => sent.run(request, () => back(...args)) : back);
  };
  return watched;
}

function unavailableIn(err: unknown): Error | undefined {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if ((e as Partial<DatabaseUnavailable>).databaseUnavailable) return e;
  }
  return undefined;
}

/** The 503 for a request that got no connection, or undefined when `err` is
 *  something else or part of the request may have happened. */
export function databaseUnavailable(err: unknown, c: Context): Response | undefined {
  const cause = unavailableIn(err);
  if (!cause) return undefined;
  const reads = c.req.method === "GET" || c.req.method === "HEAD";
  if (!reads && (CALLS_OTHER_SYSTEMS || sent.getStore()?.change !== false)) return undefined;
  requestLog().warn({ event: "database_unavailable", error: cause.message, status: 503 });
  return answerProblem(
    c,
    503,
    {
      title: "Service Unavailable",
      detail: "The service is temporarily unavailable. Try again in a moment.",
      code: "problem.unavailable",
    },
    { "retry-after": "2" },
  );
}
