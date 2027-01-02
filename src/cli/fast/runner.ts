// The process one fast run executes in.
//
// Bundled by the host with only the emulated identity provider, and forked: the
// generated app reads `process.env` when it loads, starts timers, and may loop
// or crash, so every run gets a process of its own.  The host keeps the next
// one waiting with its packages imported and its database started, which is
// what makes a repeat run fast.
//
// Protocol, over IPC: `{ ready }` once warm; the host sends one `RunOrder`;
// `{ started }` and `{ result }` per test; `{ done }`, or `{ error }` when the
// app could not start.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createOidcProvider } from "../../emulation/oidc.js";
import { onAppLogin } from "../../util/app-login.js";
import { OIDC_ENV_DEFAULTS } from "../../util/auth-providers.js";
import { type SignInPlan, signInEnv } from "../../util/sign-in-plan.js";

export interface RunOrder {
  /** Bundled unit suites, by file URL. */
  units: string[];
  /** The bundled context integration suites of each project, run on a database with
   *  that project's migrations applied. */
  integration: { root: string; suites: string[]; migrations: string[] }[];
  api?: {
    root: string;
    /** Bundled app, by file URL. */
    app: string;
    suites: string[];
    /** The base URL the suites are pointed at. */
    base: string;
    /** The one deployable slug whose tests run. */
    slug: string;
    /** The callers to sign in, for an app that checks them. */
    signIn?: SignInPlan;
    /** Every migration statement, in order. */
    migrations: string[];
    /** Makes the login the app goes on as, where row-level security needs one. */
    appLogin?: string;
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

/** What a suite file registers. */
interface Taken {
  before: (() => unknown)[];
  tests: Registered[];
}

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
    opts: { infra: "in-process" },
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
async function installSuiteApi(): Promise<{ take(): Taken }> {
  const chai = await load<Chai>("chai");
  const v = await load<VitestExpect>("@vitest/expect");
  chai.use(v.JestExtend);
  chai.use(v.JestChaiExpect);
  chai.use(v.JestAsymmetricMatchers);
  const expect = Object.assign(
    (value: unknown, message?: string) => chai.expect(value, message),
    chai.expect,
  );
  Object.assign(globalThis, { [v.GLOBAL_EXPECT]: expect });
  let taken: Taken = { before: [], tests: [] };
  let suite = "";
  const it = (name: string, fn: () => unknown): void => {
    taken.tests.push({ suite, name, fn });
  };
  // Of the whole file: an emitted suite registers it outside every `describe`.
  const beforeAll = (fn: () => unknown): void => {
    taken.before.push(fn);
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
    beforeAll,
  };
  return {
    take() {
      const out = taken;
      taken = { before: [], tests: [] };
      return out;
    },
  };
}

async function runAll({ before, tests }: Taken, kind: "unit" | "api"): Promise<void> {
  const setUp = (async () => {
    for (const fn of before) await fn();
  })();
  // Each test reports it, by awaiting it below.
  setUp.catch(() => {});
  for (const t of tests) {
    await send({ started: { suite: t.suite, name: t.name, kind } });
    const start = performance.now();
    let error: string | undefined;
    try {
      await setUp;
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

/** Start the identity provider the app checks tokens with, on a loopback port of
 *  this process, and sign every caller of the run in: the suite finds the tokens
 *  in its environment.  The variables override what the model declares. */
async function signIn(plan: SignInPlan): Promise<string> {
  const provider = createOidcProvider();
  let issuer = "";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const { status, headers, body } = await provider.serve({
      method: req.method ?? "GET",
      url: `${issuer}${req.url ?? "/"}`,
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
      body: new Uint8Array(Buffer.concat(chunks)),
    });
    res.writeHead(status, headers).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = "ddd-test";
  provider.configure({
    realms: [{ issuer, clientId: client, audience: client, ...plan.token }],
    personas: [{ username: "caller", claims: {} }],
  });
  Object.assign(process.env, {
    [OIDC_ENV_DEFAULTS.issuer]: issuer,
    [OIDC_ENV_DEFAULTS.clientId]: client,
    [OIDC_ENV_DEFAULTS.audience]: client,
    ...(await signInEnv(
      plan,
      async (claims) => (await provider.mint({ persona: "caller", claims })).access_token,
    )),
  });
  return issuer;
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
  const { units, integration, api, env } = await order;
  Object.assign(process.env, env);

  for (const unit of units) {
    await import(unit);
    await runAll(suites.take(), "unit");
  }
  // The app reads its settings when it loads, and an integration suite loads its modules.
  const issuer = api?.signIn ? await signIn(api.signIn) : undefined;
  if (snapshot && database) {
    // One database per project, each with its own migrations.  The api's own goes on
    // with the one its project's integration suites used: each of their tests rolls back.
    let spare: Database | undefined = database;
    const opened = new Map<string, Database>();
    const databaseOf = async (root: string, migrations: string[]): Promise<Database> => {
      const known = opened.get(root);
      if (known) return known;
      const db = spare ?? (await openDatabase(snapshot));
      spare = undefined;
      for (const statement of migrations) await db.exec(statement);
      opened.set(root, db);
      return db;
    };
    for (const { root, suites: files, migrations } of integration) {
      (globalThis as { __loomDatabase?: unknown }).__loomDatabase = await databaseOf(
        root,
        migrations,
      );
      for (const file of files) {
        await import(file);
        await runAll(suites.take(), "unit");
      }
    }
    if (api) await runApi(api, await databaseOf(api.root, api.migrations), issuer, suites.take);
  }
  await send({ done: true });
}

/** Boot the app on `database` and run its `test e2e` suites against it. */
async function runApi(
  api: NonNullable<RunOrder["api"]>,
  database: Database,
  issuer: string | undefined,
  take: () => Taken,
): Promise<void> {
  const mod = (await import(api.app)) as AppModule;
  const db = mod.drizzle(database, { schema: mod.schema });
  const booted = await mod.bootApp(db, { infra: "in-process" });
  const app = api.appLogin ? await onAppLogin(database, api.appLogin, booted.app) : booted.app;
  // The suites speak HTTP; the app is in this process, and so is the identity
  // provider.  Nothing else is reachable, so a test never depends on the
  // network.
  const loopback = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { origin } = new URL(request.url);
    if (origin === issuer) return loopback(request);
    if (origin !== api.base) {
      throw new TypeError(`the fast run has no network: ${request.method} ${request.url}`);
    }
    return app.fetch(request);
  };
  // An emitted title ends with the backend it is replayed against.
  const here = ` against ${api.slug}`;
  for (const suite of api.suites) {
    await import(suite);
    const { before, tests } = take();
    await runAll({ before, tests: tests.filter((t) => t.name.endsWith(here)) }, "api");
  }
  await booted.stop();
}

main()
  .catch((err) => send({ error: errorText(err) }))
  .finally(() => process.exit(0));
