// The process one fast run executes in.
//
// Bundled by the host together with nothing of the toolchain, and forked: the
// generated app reads `process.env` when it loads, starts timers, and may loop
// or crash, so every run gets a process of its own.  The host keeps the next
// one waiting with its packages imported and its database started, which is
// what makes a repeat run fast.
//
// Protocol, over IPC: `{ ready }` once warm; the host sends one `RunOrder`;
// `{ started }` and `{ result }` per test; `{ done }`, or `{ error }` when the
// app could not start.

import { readFileSync, renameSync, writeFileSync } from "node:fs";

export interface RunOrder {
  /** Bundled unit suites, by file URL. */
  units: string[];
  api?: {
    /** Bundled app, by file URL. */
    app: string;
    suites: string[];
    /** The base URL the suites are pointed at. */
    base: string;
    /** The one deployable slug whose tests run. */
    slug: string;
    /** Every migration statement, in order. */
    migrations: string[];
  };
  env: Record<string, string>;
}

export interface RunnerResult {
  suite: string;
  name: string;
  kind: "unit" | "api";
  status: "pass" | "fail";
  durationMs: number;
  error?: string;
}

export type RunnerMessage =
  | { ready: true }
  | { started: { suite: string; name: string; kind: "unit" | "api" } }
  | { result: RunnerResult }
  | { error: string }
  | { done: true };

/** What this process uses of the installed packages.  They are in the fast run's
 *  own package directory, not the toolchain's, hence the types and the load by
 *  name. */
interface Database {
  waitReady: Promise<void>;
  exec(sql: string): Promise<unknown>;
  dumpDataDir(compression: "none"): Promise<Blob>;
}
interface Pglite {
  PGlite: new (opts?: { loadDataDir: Blob }) => Database;
}
type ChaiPlugin = (chai: unknown, utils: unknown) => void;
interface Chai {
  use(plugin: ChaiPlugin): void;
  expect: ((value: unknown, message?: string) => unknown) & object;
}
interface VitestExpect {
  JestExtend: ChaiPlugin;
  JestChaiExpect: ChaiPlugin;
  JestAsymmetricMatchers: ChaiPlugin;
  GLOBAL_EXPECT: symbol;
}
const load = async <T>(name: string): Promise<T> => (await import(name)) as T;

interface Registered {
  suite: string;
  name: string;
  fn: () => unknown;
}

interface AppModule {
  schema: Record<string, unknown>;
  drizzle(client: unknown, opts: { schema: unknown }): unknown;
  bootApp(
    db: unknown,
    opts: { verifier: "dev-stub"; infra: "in-process" },
  ): Promise<{ app: { fetch(req: Request): Promise<Response> }; stop(): Promise<void> }>;
}

const send = (m: RunnerMessage): Promise<void> =>
  new Promise((resolve) => {
    process.send!(m, undefined, undefined, () => resolve());
  });

const errorText = (err: unknown): string => {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? ` (${err.cause.message})` : "";
  return `${err.name === "Error" ? "" : `${err.name}: `}${err.message}${cause}`;
};

/** A started PGlite.  Creating a database costs seconds and loading a dump of a
 *  fresh one does not, so the first run leaves the dump beside the packages. */
async function openDatabase(snapshot: string): Promise<Database> {
  const { PGlite } = await load<Pglite>("@electric-sql/pglite");
  let dump: Buffer | undefined;
  try {
    dump = readFileSync(snapshot);
  } catch {
    // no dump yet
  }
  if (dump) {
    const pg = new PGlite({ loadDataDir: new Blob([new Uint8Array(dump)]) });
    await pg.waitReady;
    return pg;
  }
  const pg = new PGlite();
  await pg.waitReady;
  const fresh = await pg.dumpDataDir("none");
  // Another process may be writing the same bytes: never expose half a file.
  const partial = `${snapshot}.${process.pid}`;
  writeFileSync(partial, Buffer.from(await fresh.arrayBuffer()));
  renameSync(partial, snapshot);
  return pg;
}

/** `describe` / `it` as the emitted suites use them, with vitest's `expect`. */
async function installSuiteApi(): Promise<{ take(): Registered[] }> {
  const chai = await load<Chai>("chai");
  const v = await load<VitestExpect>("@vitest/expect");
  chai.use(v.JestExtend);
  chai.use(v.JestChaiExpect);
  chai.use(v.JestAsymmetricMatchers);
  const expect = Object.assign(
    (value: unknown, message?: string) => chai.expect(value, message),
    chai.expect,
  );
  (globalThis as unknown as Record<symbol, unknown>)[v.GLOBAL_EXPECT] = expect;
  let tests: Registered[] = [];
  let suite = "";
  const it = (name: string, fn: () => unknown): void => {
    tests.push({ suite, name, fn });
  };
  (globalThis as { __loomSuite?: unknown }).__loomSuite = {
    describe(name: string, fn: () => void) {
      const outer = suite;
      suite = name;
      try {
        fn();
      } finally {
        suite = outer;
      }
    },
    it,
    test: it,
    expect,
  };
  return {
    take() {
      const taken = tests;
      tests = [];
      return taken;
    },
  };
}

async function runAll(tests: Registered[], kind: "unit" | "api"): Promise<void> {
  for (const t of tests) {
    await send({ started: { suite: t.suite, name: t.name, kind } });
    const start = performance.now();
    let error: string | undefined;
    try {
      await t.fn();
    } catch (err) {
      error = errorText(err);
    }
    await send({
      result: {
        suite: t.suite,
        name: t.name,
        kind,
        status: error === undefined ? "pass" : "fail",
        durationMs: Math.round(performance.now() - start),
        ...(error === undefined ? {} : { error }),
      },
    });
  }
}

async function main(): Promise<void> {
  // The host is gone: nobody is left to run for.
  process.once("disconnect", () => process.exit(0));
  const [snapshot] = process.argv.slice(2);
  const order = new Promise<RunOrder>((resolve) => {
    process.once("message", (m) => resolve(m as RunOrder));
  });
  const suites = await installSuiteApi();
  const database = snapshot ? await openDatabase(snapshot) : undefined;
  await send({ ready: true });
  const { units, api, env } = await order;
  Object.assign(process.env, env);

  for (const unit of units) {
    await import(unit);
    await runAll(suites.take(), "unit");
  }
  if (api && database) {
    for (const statement of api.migrations) await database.exec(statement);
    const mod = (await import(api.app)) as AppModule;
    const db = mod.drizzle(database, { schema: mod.schema });
    const booted = await mod.bootApp(db, { verifier: "dev-stub", infra: "in-process" });
    // The suites speak HTTP; the app is in this process.  Nothing else is
    // reachable, so a test never depends on the network.
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin !== api.base) {
        throw new TypeError(`the fast run has no network: ${request.method} ${request.url}`);
      }
      return booted.app.fetch(request);
    };
    // An emitted title ends with the backend it is replayed against.
    const here = ` against ${api.slug}`;
    for (const suite of api.suites) {
      await import(suite);
      await runAll(
        suites.take().filter((t) => t.name.endsWith(here)),
        "api",
      );
    }
    await booted.stop();
  }
  await send({ done: true });
}

main()
  .catch((err) => send({ error: errorText(err) }))
  .finally(() => process.exit(0));
