import { execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LANGUAGE_VERSION, TOOLCHAIN_VERSION } from "../../src/util/toolchain-version.js";
import { generateBackendProject } from "./support/backend-project.js";
import { requireDocker } from "./support/docker-probe.js";
import { driveHandlerRoutes, expectHandlerObservability } from "./support/handler-obs.js";
import { installGeneratedProject } from "./support/npm-install.js";

// ---------------------------------------------------------------------------
// Observability events — end-to-end regression guard.  Generates the
// emitted Hono backend from examples/sales.ddd, installs deps, boots
// the server against a throwaway postgres container (boot applies the
// schema migrations before it listens), then asserts the structured pino lines we
// expect appear in stdout with the catalog envelope.  Sister suite to
// generated-build.test.ts — same shape, same heavy install cost, same
// opt-in gate.  See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/observability.md.
//
// Slow (~60–90s with cached node_modules) and requires docker, a free
// local port + outbound npm registry, so it stays opt-in via
// LOOM_OBS_E2E=1 — keeps `npm test` fast.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

const ENABLED = process.env.LOOM_OBS_E2E === "1";

/** The token the booted app's `/metrics` and `/openapi.json` answer to. */
const SCRAPE_TOKEN = "obs-scrape-token";
const SCRAPE_AUTH = { authorization: `Bearer ${SCRAPE_TOKEN}` };

/** Pick a port the OS just confirmed is free.  Race-window remains
 *  (port could be claimed between our close and the server's listen)
 *  but is small enough for this opt-in suite. */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (typeof addr === "object" && addr) {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close();
        reject(new Error("could not pick a free port"));
      }
    });
  });
}

interface LogLine {
  level: string;
  ts: string;
  event: string;
  request_id?: string;
  scope_id?: string;
  trace_id?: string;
  span_id?: string;
  [k: string]: unknown;
}

/** Parse pino's JSON-per-line stdout into structured catalog entries.
 *  Drops non-JSON lines (e.g. tsx warm-up / Node deprecation notices). */
function parseLines(raw: string): LogLine[] {
  const out: LogLine[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as LogLine;
      if (parsed.event && parsed.level) out.push(parsed);
    } catch {
      /* skip — not a catalog line */
    }
  }
  return out;
}

/** A throwaway postgres sidecar; boot applies the schema migrations. */
async function startPostgres(): Promise<{ port: number; container: string }> {
  const port = await freePort();
  const container = `loom-obs-hono-pg-${Date.now()}`;
  execSync(
    `docker run -d --rm --name ${container} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=app ` +
      `-p ${port}:5432 postgres:18-alpine`,
    { stdio: "pipe", timeout: 60_000 },
  );
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      execSync(`docker exec ${container} pg_isready -U postgres`, {
        stdio: "pipe",
        timeout: 5_000,
      });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return { port, container };
}

describe.skipIf(!ENABLED)(
  "generated Hono backend emits the observability catalog on stdout (LOOM_OBS_E2E=1)",
  () => {
    it("a route served by an explicit handler logs and counts its operations like a derived route", async () => {
      requireDocker("LOOM_OBS_E2E=1");
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-obs-handlers-"));
      const pg = await startPostgres();
      let child: ReturnType<typeof spawn> | undefined;
      try {
        const outDir = generateBackendProject(
          repoRoot,
          "test/e2e/fixtures/obs-handlers/shop.ddd",
          "node",
          tmpDir,
        );
        installGeneratedProject(outDir, { timeout: 180_000 });
        const port = await freePort();
        child = spawn("npx", ["tsx", "host/index.ts"], {
          cwd: outDir,
          env: {
            ...process.env,
            DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${pg.port}/app`,
            PORT: String(port),
            SCRAPE_TOKEN,
          },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
        let stdout = "";
        child.stdout?.on("data", (c: Buffer) => {
          stdout += c.toString("utf8");
        });
        child.stderr?.on("data", (c: Buffer) => {
          stdout += c.toString("utf8");
        });
        await new Promise<void>((resolve, reject) => {
          const deadline = Date.now() + 30_000;
          const tick = setInterval(() => {
            if (parseLines(stdout).some((l) => l.event === "server_listening")) {
              clearInterval(tick);
              resolve();
            } else if (Date.now() > deadline) {
              clearInterval(tick);
              reject(new Error(`server didn't announce server_listening; stdout:\n${stdout}`));
            }
          }, 100);
        });

        const base = `http://127.0.0.1:${port}`;
        const id = await driveHandlerRoutes(base);
        await new Promise<void>((resolve) => setTimeout(resolve, 200));

        const metrics = await (await fetch(`${base}/metrics`, { headers: SCRAPE_AUTH })).text();
        expectHandlerObservability(parseLines(stdout), metrics, id);
      } finally {
        try {
          if (child?.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          /* best-effort */
        }
        try {
          execSync(`docker rm -f ${pg.container}`, { stdio: "pipe", timeout: 30_000 });
        } catch {
          /* best-effort */
        }
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* best-effort */
        }
      }
    }, 240_000);

    it("boot + /health round-trip emits the expected catalog stream with correlated request_id", async () => {
      // Prerequisite check INSIDE the test (not in skipIf), so LOOM_OBS_E2E=1
      // without docker fails loudly instead of passing silently.
      requireDocker("LOOM_OBS_E2E=1");
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-obs-"));
      const pgPort = await freePort();
      const pgContainer = `loom-obs-hono-pg-${Date.now()}`;
      try {
        // Postgres sidecar — boot runs the schema migrations before it listens.
        execSync(
          `docker run -d --rm --name ${pgContainer} ` +
            `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=app ` +
            `-p ${pgPort}:5432 postgres:18-alpine`,
          { stdio: "pipe", timeout: 60_000 },
        );
        const pgDeadline = Date.now() + 60_000;
        while (Date.now() < pgDeadline) {
          try {
            execSync(`docker exec ${pgContainer} pg_isready -U postgres`, {
              stdio: "pipe",
              timeout: 5_000,
            });
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 500));
          }
        }
        const outDir = generateBackendProject(repoRoot, "examples/sales.ddd", "node", tmpDir);
        installGeneratedProject(outDir, { timeout: 180_000 });

        const port = await freePort();
        // `detached: true` puts the child + any descendants tsx may
        // spawn into their own process group, so a single
        // `process.kill(-pid, "SIGTERM")` reaches the whole tree.  npx /
        // tsx are wrappers that don't reliably forward SIGTERM to the
        // wrapped node process otherwise — without this the catalog's
        // server_shutdown / server_drained lines never get a chance to
        // fire because only the wrapper dies.
        const child = spawn("npx", ["tsx", "host/index.ts"], {
          cwd: outDir,
          env: {
            ...process.env,
            DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${pgPort}/app`,
            PORT: String(port),
            SCRAPE_TOKEN,
            LOG_LEVEL: "debug", // pull in the /health probe's debug line
          },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });

        let stdout = "";
        child.stdout.on("data", (c: Buffer) => {
          stdout += c.toString("utf8");
        });
        child.stderr.on("data", (c: Buffer) => {
          stdout += c.toString("utf8"); // capture errors too
        });

        // Wait until the server announces it's listening (the catalog
        // event we know fires before any request can land), then curl.
        await new Promise<void>((resolve, reject) => {
          const deadline = Date.now() + 30_000;
          const tick = setInterval(() => {
            if (parseLines(stdout).some((l) => l.event === "server_listening")) {
              clearInterval(tick);
              resolve();
            } else if (Date.now() > deadline) {
              clearInterval(tick);
              reject(new Error(`server didn't announce server_listening; stdout:\n${stdout}`));
            }
          }, 100);
        });

        const r = await fetch(`http://127.0.0.1:${port}/health`);
        expect(r.status).toBe(200);

        // The operations surfaces answer only the scrape token: no token, or a
        // wrong one, is a 401 with a Bearer challenge.
        const wrongTokens: Record<string, string>[] = [
          {},
          { authorization: "Bearer not-the-token" },
        ];
        for (const route of ["/metrics", "/openapi.json", "/info"]) {
          for (const headers of wrongTokens) {
            const refused = await fetch(`http://127.0.0.1:${port}${route}`, { headers });
            expect(refused.status, `${route} ${JSON.stringify(headers)}`).toBe(401);
            expect(refused.headers.get("www-authenticate")).toMatch(/^Bearer /);
          }
        }
        const spec = await fetch(`http://127.0.0.1:${port}/openapi.json`, { headers: SCRAPE_AUTH });
        expect(spec.status).toBe(200);
        // `/info` names what is running.  Run from source (no image), there is
        // no build hash; the schema is the migration this boot applied, read
        // back from the database's migration ledger (one chain: the
        // deployable's).
        const info = await fetch(`http://127.0.0.1:${port}/info`, { headers: SCRAPE_AUTH });
        expect(info.status).toBe(200);
        // Expected: each chain the manifest lists, at its journal's last entry
        // (this boot applied every one).
        const migrations = path.join(outDir, "migrations");
        const manifest = JSON.parse(
          fs.readFileSync(path.join(migrations, "chains.json"), "utf8"),
        ) as { chains: Array<{ folder: string }> };
        const expected = {
          deployable: null as string | null,
          contexts: {} as Record<string, string | null>,
        };
        for (const { folder } of manifest.chains) {
          const journal = JSON.parse(
            fs.readFileSync(path.join(migrations, folder, "meta/_journal.json"), "utf8"),
          ) as { entries: Array<{ tag: string }> };
          const tag = journal.entries.at(-1)?.tag ?? null;
          const [kind, name] = folder.split("/");
          if (kind === "contexts" && name) expected.contexts[name] = tag;
          else expected.deployable = tag;
        }
        expect(Object.keys(expected.contexts).length).toBeGreaterThan(0);
        expect(await info.json()).toEqual({
          build: null,
          schema: expected,
          toolchain: TOOLCHAIN_VERSION,
          language: LANGUAGE_VERSION,
        });

        // Prometheus scrape (M-T7.1): /metrics exposes the default runtime
        // metrics + the HTTP counter/histogram recorded for the /health
        // request above, labelled by the matched route TEMPLATE (not the
        // raw path) so cardinality stays bounded.
        const m = await fetch(`http://127.0.0.1:${port}/metrics`, { headers: SCRAPE_AUTH });
        expect(m.status).toBe(200);
        expect(m.headers.get("content-type")).toMatch(/text\/plain/);
        const metricsBody = await m.text();
        // A default process/runtime metric is present (collectDefaultMetrics).
        expect(metricsBody).toMatch(/process_cpu_seconds_total/);
        // The HTTP counter recorded the /health request with the route
        // template + status label.
        expect(metricsBody).toMatch(
          /http_requests_total\{method="GET",route="\/health",status="200"\}/,
        );
        // The duration histogram exists with its bucket + count series.
        expect(metricsBody).toMatch(/http_request_duration_seconds_bucket\{/);
        expect(metricsBody).toMatch(/http_request_duration_seconds_count\{/);

        // Give the request_end emission a moment to flush.
        await new Promise<void>((resolve) => setTimeout(resolve, 200));

        // Clean shutdown — signal the whole process group (negative PID)
        // so SIGTERM reaches the wrapped node process, not just the npx
        // wrapper.  Then wait briefly for the shutdown handler to flush
        // its server_shutdown / server_drained lines before reading stdout.
        try {
          process.kill(-child.pid!, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
        await new Promise<void>((resolve) => {
          if (child.exitCode != null) resolve();
          else child.on("exit", () => resolve());
        });
        // One more tick to let the pipe drain any post-exit buffer.
        await new Promise<void>((resolve) => setTimeout(resolve, 100));

        const lines = parseLines(stdout);
        // Provide a usable failure dump when the catalog stream isn't
        // what we expect — without this every assertion mismatch becomes
        // a guessing game (the suite is opt-in + slow, so re-running
        // with `--reporter=verbose` isn't free).
        const eventList = lines.map((l) => l.event).join(", ");
        const ctx = `events: [${eventList}] | stdout (first 4kB): ${stdout.slice(0, 4096)}`;
        const eventsByName = new Map<string, LogLine[]>();
        for (const l of lines) {
          const list = eventsByName.get(l.event) ?? [];
          list.push(l);
          eventsByName.set(l.event, list);
        }

        // Envelope check — every catalog line carries ts/level/event +
        // a request_id when emitted inside a request scope.
        for (const l of lines) {
          expect(l.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
          expect(["trace", "debug", "info", "warn", "error"]).toContain(l.level);
        }

        // Lifecycle: server_starting → server_listening (info), then
        // server_shutdown → server_drained on SIGTERM (info).
        expect(eventsByName.get("server_starting")?.[0]?.level, ctx).toBe("info");
        expect(eventsByName.get("server_listening")?.[0]?.level, ctx).toBe("info");
        expect(eventsByName.get("server_shutdown")?.[0]?.signal, ctx).toBe("SIGTERM");
        expect(eventsByName.has("server_drained"), ctx).toBe(true);

        // Request bracket + the health probe's debug line, all sharing a
        // request_id (the design's central correlation invariant).
        const start = eventsByName.get("request_start")?.[0];
        const ok = eventsByName.get("health_ok")?.[0];
        const end = eventsByName.get("request_end")?.[0];
        expect(start).toBeDefined();
        expect(ok).toBeDefined();
        expect(end).toBeDefined();
        expect(start!.request_id).toBeTruthy();
        expect(ok!.request_id).toBe(start!.request_id);
        expect(end!.request_id).toBe(start!.request_id);
        // scope_id rides every request-scoped line (the audit/provenance join
        // key) and is shared across the bracket — one root frame per request.
        expect(start!.scope_id).toBeTruthy();
        expect(ok!.scope_id).toBe(start!.scope_id);
        expect(end!.scope_id).toBe(start!.scope_id);
        // trace_id / span_id ride every request-scoped line (M-T7.1 — the
        // OTel SERVER span projected onto the frame): a canonical 32-hex
        // trace id, shared across the whole bracket (one span per request),
        // giving log<->trace correlation.  A span is created on every request
        // regardless of whether an OTLP collector is configured, so the id is
        // always present + valid (non-zero).
        expect(start!.trace_id, ctx).toMatch(/^[0-9a-f]{32}$/);
        expect(start!.trace_id).not.toBe("0".repeat(32));
        expect(ok!.trace_id).toBe(start!.trace_id);
        expect(end!.trace_id).toBe(start!.trace_id);
        expect(start!.span_id).toMatch(/^[0-9a-f]{16}$/);
        expect(start!.method).toBe("GET");
        expect(start!.path).toBe("/health");
        expect(end!.status).toBe(200);
        expect(typeof end!.duration_ms).toBe("number");
        expect(ok!.level).toBe("debug"); // health_ok is the prod-quiet level
      } finally {
        try {
          execSync(`docker rm -f ${pgContainer}`, { stdio: "pipe", timeout: 30_000 });
        } catch {
          /* best-effort */
        }
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* best-effort */
        }
      }
    }, 240_000);
  },
);
