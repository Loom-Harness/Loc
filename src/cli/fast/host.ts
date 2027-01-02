// The Node host of the fast test run: generate in memory, bundle, and run the
// model's emitted suites against the emitted node app on PGlite, in a process
// of its own.  What runs is decided by `planTestRun` (`src/api/run-tests.ts`).

import { type ChildProcess, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  type ApiPlan,
  buildRunReport,
  planTestRun,
  type RunTestsInput,
  type RunTestsReport,
  type TestRunner,
  type TestRunPlan,
  type TestRunResult,
} from "../../api/run-tests.js";
import { appLoginSql } from "../../generator/app-login-sql.js";
import { ROW_SECURITY_MANIFEST } from "../../generator/typescript/emit/row-security.js";
import { NODE_FILES } from "../../generator/typescript/layout.js";
import { generateSystemsFromLoom } from "../../system/index.js";
import { PLATFORM_ROLE_SQL } from "../../util/platform-role-sql.js";
import { TEST_RESET_ENV, TEST_RESET_TOKEN_ENV } from "../../util/test-reset.js";
import { bundleRun, bundleRunner } from "./bundle.js";
import { dependencySet, ensureModules, fastCacheDir } from "./modules.js";
import type { RunnerMessage, RunOrder } from "./runner.js";

export interface FastHostOptions {
  /** Where the npm packages are kept.  Default: the user's cache directory. */
  cacheDir?: string;
  /** How long the tests of one run may take.  Default 60 s. */
  timeoutMs?: number;
  /** Keep the next run's process started, for a host that runs repeatedly. */
  keepWarm?: boolean;
  /** One line when something slow starts. */
  onProgress?: (line: string) => void;
}

export interface FastHost extends TestRunner {
  /** End the waiting process and remove the bundles. */
  close(): Promise<void>;
}

/** The address the suites are given; the runner answers it in-process. */
const BASE = "http://localhost:41001";

/** What the runner process inherits.  Nothing else does: a DATABASE_URL or a
 *  broker address in the caller's shell must not reach the app. */
const INHERITED = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "TZ", "LANG", "SystemRoot"];

interface Waiting {
  child: ChildProcess;
  ready: Promise<void>;
  stderr(): string;
}

interface Workspace {
  modulesDir: string;
  /** This host's own directory, beside the packages. */
  dir: string;
  runner: string;
}

export function createFastHost(options: FastHostOptions = {}): FastHost {
  const cacheDir = options.cacheDir ?? fastCacheDir();
  const progress = options.onProgress ?? (() => {});
  const workspaces = new Map<string, Promise<Workspace>>();
  const waiting = new Map<string, Waiting>();
  let runs = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const workspaceFor = async (plan: TestRunPlan, roots: string[]): Promise<Workspace> => {
    const modulesDir = await ensureModules(dependencySet(plan.files, roots), cacheDir, progress);
    let ws = workspaces.get(modulesDir);
    if (!ws) {
      ws = (async () => {
        const work = path.join(modulesDir, ".work");
        fs.mkdirSync(work, { recursive: true });
        removeAbandoned(work);
        const dir = fs.mkdtempSync(path.join(work, `${process.pid}-`));
        return { modulesDir, dir, runner: await bundleRunner(modulesDir, dir) };
      })();
      workspaces.set(modulesDir, ws);
    }
    return ws;
  };

  const start = (ws: Workspace, withDatabase: boolean): Waiting => {
    const env: NodeJS.ProcessEnv = {};
    for (const k of INHERITED) if (process.env[k] !== undefined) env[k] = process.env[k];
    const child = fork(ws.runner, withDatabase ? [path.join(ws.modulesDir, "pglite.tar")] : [], {
      env,
      execArgv: [],
      // The app logs to stdout, which may carry the caller's own document.
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr!.on("data", (d) => {
      stderr = (stderr + String(d)).slice(-4000);
    });
    const ready = new Promise<void>((resolve, reject) => {
      child.once("message", () => resolve());
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(new Error(`the test process ended before it was ready (exit ${code}): ${stderr}`)),
      );
    });
    // Awaited when the process is used; one that is never used may still fail.
    ready.catch(() => {});
    return { child, ready, stderr: () => stderr.trim() };
  };

  const execute = async (
    model: Parameters<TestRunner["run"]>[0],
    input: RunTestsInput,
  ): Promise<RunTestsReport> => {
    const began = performance.now();
    const { loom, diagnostics } = model;
    const report = (plan: TestRunPlan | undefined, ran: TestRunResult[], error?: string) =>
      buildRunReport(loom, plan, ran, {
        durationMs: Math.round(performance.now() - began),
        ...(error !== undefined ? { error } : {}),
        ...(diagnostics ? { diagnostics } : {}),
      });

    const emission =
      model.emission ?? generateSystemsFromLoom(loom, { unrecordedChanges: "render-chain" });
    const plan = planTestRun(loom, emission, input);
    const { api } = plan;
    const withDatabase = api !== undefined || plan.integration.length > 0;
    const roots = [
      ...new Set([
        ...plan.units.map((u) => u.root),
        ...plan.integration.map((u) => u.root),
        ...(api ? [api.root] : []),
      ]),
    ];
    if (roots.length === 0 || plan.missing.length > 0) return report(plan, []);

    const ran: TestRunResult[] = [];
    let runDir: string | undefined;
    let used: Waiting | undefined;
    try {
      const ws = await workspaceFor(plan, roots);
      const key = `${ws.modulesDir}|${withDatabase}`;
      used = waiting.get(key) ?? start(ws, withDatabase);
      waiting.delete(key);
      runDir = path.join(ws.dir, String(++runs));
      const bundle = await bundleRun(plan, ws.modulesDir, runDir);
      await used.ready;
      const error = await drive(
        used,
        {
          units: bundle.units,
          integration: bundle.integration.map((s) => ({
            ...s,
            migrations: migrationStatements(plan.files, s),
          })),
          ...(api
            ? {
                api: {
                  root: api.root,
                  app: bundle.app!,
                  suites: bundle.suites,
                  base: BASE,
                  slug: api.slug,
                  ...(api.signIn ? { signIn: api.signIn } : {}),
                  migrations: migrationStatements(plan.files, api),
                  ...appLogin(plan.files, api),
                },
              }
            : {}),
          env: runEnv(api),
        },
        ran,
        options.timeoutMs ?? 60_000,
      );
      if (options.keepWarm) waiting.set(key, start(ws, withDatabase));
      return report(plan, ran, error);
    } catch (err) {
      return report(plan, ran, err instanceof Error ? err.message : String(err));
    } finally {
      used?.child.kill("SIGKILL");
      if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
    }
  };

  return {
    run(model, input = {}) {
      // One at a time: a run takes the waiting process.
      const next = queue.then(() => execute(model, input));
      queue = next.catch(() => {});
      return next;
    },
    async close() {
      await queue;
      for (const w of waiting.values()) w.child.kill("SIGKILL");
      waiting.clear();
      for (const ws of workspaces.values()) {
        const made = await ws.catch(() => undefined);
        if (made) fs.rmSync(made.dir, { recursive: true, force: true });
      }
      workspaces.clear();
    },
  };
}

/** Remove the directories of hosts that ended without closing.  Each is named
 *  after its host's process id. */
function removeAbandoned(work: string): void {
  for (const name of fs.readdirSync(work)) {
    try {
      process.kill(Number.parseInt(name, 10), 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") continue;
      fs.rmSync(path.join(work, name), { recursive: true, force: true });
    }
  }
}

/** Send the order and collect results until the process is done; answers what
 *  stopped it early, if anything did.  The test that was running then fails. */
function drive(
  used: Waiting,
  order: RunOrder,
  ran: TestRunResult[],
  timeoutMs: number,
): Promise<string | undefined> {
  const { child } = used;
  return new Promise((resolve) => {
    let current: { suite: string; name: string; kind: "unit" | "api" } | undefined;
    const stop = (error?: string): void => {
      clearTimeout(timer);
      child.removeAllListeners();
      if (error !== undefined && current) ran.push({ ...current, status: "fail", error });
      resolve(error);
    };
    const timer = setTimeout(
      () => stop(`the tests took longer than ${timeoutMs / 1000} s`),
      timeoutMs,
    );
    child.removeAllListeners();
    child.on("message", (message) => {
      const m = message as RunnerMessage;
      if ("started" in m) current = m.started;
      else if ("result" in m) {
        current = undefined;
        ran.push(m.result);
      } else if ("error" in m) stop(m.error);
      else if ("done" in m) stop();
    });
    child.on("error", (err) => stop(err.message));
    child.on("exit", (code, signal) =>
      stop(`the test process ended (${signal ?? `exit ${code}`}): ${used.stderr()}`),
    );
    child.send(order);
  });
}

/** Every statement of the deployable's migrations, in the order its own
 *  migrator applies them: the chains in manifest order, each by its journal.  Under
 *  row-level security also the role that platform work takes. */
export function migrationStatements(
  files: ReadonlyMap<string, string>,
  { root }: { root: string },
): string[] {
  const dir = `${root}/migrations`;
  const manifest = files.get(`${dir}/chains.json`);
  if (manifest === undefined) return [];
  const { chains } = JSON.parse(manifest) as { chains: { folder: string; through?: string }[] };
  // A chain listed in several passes goes on where its last pass stopped.
  const applied = new Set<string>();
  const statements = chains.flatMap(({ folder, through }) => {
    const journal = JSON.parse(files.get(`${dir}/${folder}/meta/_journal.json`)!) as {
      entries: { tag: string }[];
    };
    const end = through === undefined ? -1 : journal.entries.findIndex((e) => e.tag === through);
    const pass = (end < 0 ? journal.entries : journal.entries.slice(0, end + 1)).filter(
      ({ tag }) => !applied.has(tag),
    );
    for (const { tag } of pass) applied.add(tag);
    return pass.flatMap(({ tag }) =>
      files
        .get(`${dir}/${folder}/${tag}.sql`)!
        .split("--> statement-breakpoint")
        .filter((q) => q.trim() !== ""),
    );
  });
  return files.has(`${root}/${NODE_FILES.rowSeat}`)
    ? [...statements, PLATFORM_ROLE_SQL]
    : statements;
}

/** The login the app goes on as under row-level security, as a part of the order. */
function appLogin(files: ReadonlyMap<string, string>, api: ApiPlan): { appLogin?: string } {
  const sql = appLoginSql(files.get(`${api.root}/migrations/${ROW_SECURITY_MANIFEST}`));
  return sql === undefined ? {} : { appLogin: sql };
}

function runEnv(api: ApiPlan | undefined): Record<string, string> {
  if (!api) return {};
  return {
    [api.baseEnv]: BASE,
    // The database is this run's own, so the suite may empty it between tests.
    [TEST_RESET_ENV]: "1",
    [TEST_RESET_TOKEN_ENV]: randomBytes(16).toString("hex"),
    // The runner mints the suite's tokens; it asks no other provider for one.
    E2E_DEV_IDP: "off",
  };
}
