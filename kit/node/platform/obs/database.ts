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
import { baseLogger } from "~/platform/obs/log";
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
  on(event: "error" | "drain" | "end", listener: (err?: unknown) => void): unknown;
  connect(): Promise<unknown>;
  end(): Promise<void>;
  /** The server process behind the connection, as the server named it. */
  processID?: number | null;
  /** Gives it back to the pool.  Set for as long as somebody holds it. */
  release?: (err?: unknown) => void;
}

interface PoolOptions {
  max?: number;
  keepAlive?: boolean;
  keepAliveInitialDelayMillis?: number;
  password?: unknown;
}

interface Pool {
  options: PoolOptions;
  Client: new (options: PoolOptions & { query_timeout: number }) => Client;
  on(event: "connect", listener: (client: Client) => void): unknown;
  connect(taken?: Taken): Promise<unknown> | undefined;
}

/** How long a connection is silent before the system asks the other end whether it
 *  is still there. */
const KEEP_ALIVE_MS = 10_000;
/** How long a statement goes unanswered before the server is asked about it. */
export const UNANSWERED_MS = 30_000;

/** Which of `pids` the server is not working for: the process is gone, or it waits
 *  for a statement.  None when a pooler stands between: its names are not the
 *  server's. */
async function abandoned(pool: Pool, pids: number[]): Promise<Set<number>> {
  // `pg-pool` hides the password from a copy of its options.
  const { password } = pool.options;
  const asking = new pool.Client({ ...pool.options, password, query_timeout: 5000 });
  asking.on("error", () => undefined);
  try {
    await asking.connect();
    const { rows } = (await asking.query(
      "select pg_backend_pid() as self, array(select pid from pg_stat_activity where pid = any($1::int[]) and coalesce(state, '') not like 'idle%') as busy",
      [pids],
    )) as { rows: { self: number; busy: number[] }[] };
    const { self, busy } = rows[0]!;
    if (self !== asking.processID) return new Set();
    return new Set(pids.filter((pid) => !busy.includes(pid)));
  } finally {
    void asking.end().catch(() => undefined);
  }
}

/** End each connection whose statement the server no longer works on.  A database
 *  host that vanishes (a failover) closes nothing, and the system gives a sent
 *  statement up after a quarter of an hour at best; the relay and the timers, which
 *  run one pass at a time, would stand still that long.  A statement that is only
 *  slow, or waits for a lock, is left alone.  The server has to say no at two looks
 *  running: at one, the answer may still be on its way. */
function watchUnanswered(pool: Pool): (client: Client) => void {
  const sentAt = new Map<Client, number>();
  /** What the last look heard "no" about, with when it was sent. */
  let doubted = new Map<Client, number>();
  let asking = false;
  const look = async (): Promise<void> => {
    const late = [...sentAt].filter(([c, at]) => c.processID && Date.now() - at >= UNANSWERED_MS);
    if (asking || late.length === 0) return;
    asking = true;
    try {
      const gone = await abandoned(
        pool,
        late.map(([client]) => client.processID!),
      );
      const before = doubted;
      doubted = new Map(late.filter(([client]) => gone.has(client.processID!)));
      for (const [client, at] of doubted) {
        if (before.get(client) !== at || sentAt.get(client) !== at) continue;
        sentAt.delete(client);
        baseLogger.warn({ event: "db_disconnected", reason: "the server never answered" });
        void client.end().catch(() => undefined);
      }
    } catch {
      // No connection to ask on: the database is away.  Asked again at the next look.
    } finally {
      asking = false;
    }
  };
  setInterval(() => void look(), UNANSWERED_MS / 2).unref();
  return (client) => {
    const query = client.query.bind(client);
    client.query = (...args) => {
      // A cursor holds its connection between two reads, with nothing asked.
      if (typeof (args[0] as { submit?: unknown } | null)?.submit !== "function")
        sentAt.set(client, Date.now());
      return query(...args);
    };
    const settled = (): void => void sentAt.delete(client);
    client.on("drain", settled);
    client.on("end", settled);
  };
}

/** Give each connection that ends back to the pool, whether or not its holder does.
 *  MikroORM's transaction (kysely's) gives one back only once its COMMIT or ROLLBACK has
 *  succeeded, and on a connection that is gone neither does: the pool would count it for
 *  good, and hand out none once it had lost as many as it holds. */
function givesBackLost(): { held(client: Client | undefined): void; ended(client: Client): void } {
  const holders = new WeakMap<Client, () => void>();
  return {
    held(client) {
      const release = client?.release;
      if (client === undefined || release === undefined) return;
      let gone = false;
      client.release = (err) => {
        holders.delete(client);
        if (!gone) release(err);
      };
      holders.set(client, () => {
        client.release!(true);
        gone = true;
      });
    },
    ended: (client) => holders.get(client)?.(),
  };
}

let smallest: number | undefined;

/** The connections of the app's pool, of its smallest one when it has several; undefined
 *  on a database without a pool. */
export const poolSize = (): number | undefined => smallest;

/** Watch a `pg` pool: a connection it cannot give out fails as
 *  `DatabaseUnavailable`, each changing statement is noted on its request, and a
 *  connection that is lost fails the work on it, and only that. */
export function watchDatabase<P extends object>(watched: P): P {
  const pool = watched as unknown as Pool;
  const { max } = pool.options;
  if (max !== undefined) smallest = Math.min(smallest ?? max, max);
  pool.options.keepAlive = true;
  pool.options.keepAliveInitialDelayMillis = KEEP_ALIVE_MS;
  const unanswered = watchUnanswered(pool);
  const lost = givesBackLost();
  pool.on("connect", (client) => {
    // `pg-pool` listens on idle connections only.  One that drops while its
    // transaction waits for something else would end the process; the
    // transaction's next statement fails instead.  The statement it was running
    // fails with this same error.
    client.on("error", (err) => {
      if (err instanceof Error) Object.assign(err, { connectionLost: true });
    });
    client.on("end", () => lost.ended(client));
    unanswered(client);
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
      return connect()?.then(
        (client) => {
          lost.held(client as Client | undefined);
          return client;
        },
        (err: unknown) => {
          throw new DatabaseUnavailable(err);
        },
      );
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

/** The SQLSTATEs of a connection the server ended: class 08, and a server that shuts
 *  down, crashed or starts up. */
const ENDED = /^(?:08...|57P0[123])$/;
/** `pg`'s words for a connection that ended, which carry no code. */
const TERMINATED = /Connection terminated|connection error and is not queryable/;

/** Whether `err` comes of a database that is away: `away` got no connection, so
 *  nothing was run on it; `lost` had one that ended under its work. */
export function databaseTrouble(err: unknown): "away" | "lost" | undefined {
  if (unavailableIn(err)) return "away";
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    const { code, connectionLost } = e as { code?: unknown; connectionLost?: unknown };
    if (connectionLost === true || (typeof code === "string" && ENDED.test(code))) return "lost";
    if (TERMINATED.test(e.message)) return "lost";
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
