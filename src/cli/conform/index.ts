// `ddd conform <file.ddd> --config <harness.json>` — the conformance gate as a
// standalone runner: the model, a server's base URL and a harness config in,
// a verdict per probe and per tier out (docs/conformance.md → "The
// conformance gate").  The server can be in any stack; what it must provide
// beyond HTTP is the harness contract (docs/harness-contract.md).
//
// Exit codes: 0 every binding tier passed; 1 a binding failure (or a stale
// expected failure); 2 the gate could not run (an invalid model or config, a
// server that never came up).

import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import type { Command } from "commander";
import {
  type ExpectedFailure,
  type GateReport,
  renderGateReport,
  runGate,
  withSuite,
  withSweep,
} from "../../conformance/gate.js";
import { type HarnessConfig, parseHarnessConfig } from "../../conformance/harness-contract.js";
import { backendProbeSets } from "../../conformance/model.js";
import type { OpenApiDoc } from "../../conformance/probes.js";
import { toClaimPaths } from "../../conformance/run.js";
import { runSweep } from "../../conformance/sweep.js";
import { sweepFacts } from "../../conformance/sweep-facts.js";
import { httpSweepHost, mergedDocument, notSweepable } from "../../conformance/sweep-http.js";
import type { EnrichedLoomModel } from "../../ir/types/loom-ir.js";
import { viewForEmission } from "../../system/deployable-view.js";
import { AUDIENCE_CLAIM, accessTokenShape } from "../../util/auth-providers.js";
import { RUNTIME_ENV, RUNTIME_HEADERS, RUNTIME_ROUTES } from "../../util/runtime-wire-names.js";
import { loadValidProject } from "../project.js";
import { type GateIssuer, startIssuer } from "./issuer.js";
import { runSuite } from "./suite.js";

/** The `azp` of the gate's tokens when the config names no client id. */
const DEFAULT_CLIENT_ID = "loom-conformance";

export interface ConformOptions {
  readonly config: HarnessConfig;
  readonly expected?: readonly ExpectedFailure[];
  /** A directory holding the model's `test e2e` suite (a skeleton bundle's
   *  `tests/e2e`), run against the server with tokens minted per principal. */
  readonly suite?: string;
  /** Progress lines (server start, readiness). */
  readonly log?: (line: string) => void;
}

/** `fetch`, once the event loop has seen which connections the server closed.  It closes
 *  an idle one after a few seconds; a gate that was busy meanwhile has not noticed, and
 *  would send its next request on it, which fails.  One turn may be the rest of the
 *  current one, so it takes two. */
export const gateFetch = async (url: string, init: RequestInit): Promise<Response> => {
  for (let turn = 0; turn < 2; turn++) await new Promise((done) => setImmediate(done));
  return fetch(url, init);
};

/** Run the gate for `loom` against the server `opts.config` names. */
export async function conform(loom: EnrichedLoomModel, opts: ConformOptions): Promise<GateReport> {
  const { config } = opts;
  const log = opts.log ?? (() => {});
  const sys = loom.systems[0];
  if (!sys) throw new GateSetupError("the model declares no system");
  const backends = backendProbeSets(sys);
  const names = backends.map((b) => b.deployable).join(", ");
  const target = config.deployable
    ? backends.find((x) => x.deployable === config.deployable)
    : backends.length === 1
      ? backends[0]
      : undefined;
  if (!target) {
    throw new GateSetupError(
      config.deployable
        ? `no backend deployable named ${config.deployable} (backends: ${names})`
        : `name the deployable the server implements in \`deployable\` (backends: ${names})`,
    );
  }
  const { set, openapi } = target;
  // Before the first `await`: names are spelled with the plurals of the model
  // read last, which is this one until another is read.
  const deployable = sys.deployables.find((d) => d.name === target.deployable)!;
  const view = viewForEmission(sys, deployable);
  const contexts = view.subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => deployable.contextNames.includes(c.name));
  const facts = sweepFacts(view, deployable, contexts);
  const issuer = await startIssuer({
    ...(config.issuer?.host ? { host: config.issuer.host } : {}),
    ...(config.issuer?.port ? { port: config.issuer.port } : {}),
    clientId: config.issuer?.clientId ?? DEFAULT_CLIENT_ID,
    ...(config.issuer?.audience ? { audience: config.issuer.audience } : {}),
    token: accessTokenShape(sys.auth?.oidc ?? { audienceClaim: AUDIENCE_CLAIM }),
  });
  log(`issuer: ${issuer.url}`);
  let server: ChildProcess | undefined;
  try {
    if (config.server) server = await startServer(config, issuer, log);
    if (config.reset) {
      const res = await fetch(
        config.baseUrl.replace(/\/$/, "") + (config.reset.path ?? RUNTIME_ROUTES.testReset),
        {
          method: "POST",
          headers: { [RUNTIME_HEADERS.testResetToken]: config.reset.token },
        },
      );
      if (!res.ok) throw new GateSetupError(`the reset entry answered ${res.status}`);
    }
    const served = await servedDocument(config);
    const probed = await runGate({
      set,
      openapi,
      ...(served ? { served } : {}),
      expected: opts.expected ?? [],
      env: {
        baseUrl: config.baseUrl,
        fetch: gateFetch,
        tokens: issuer,
        uuid: randomUUID,
        runId: randomUUID().slice(0, 6),
      },
    });
    log("attack sweep");
    const skipped = notSweepable(facts);
    const merged = mergedDocument(openapi, served);
    const host = httpSweepHost({
      baseUrl: config.baseUrl,
      openapi: merged.openapi,
      facts,
      fetch: gateFetch,
      tokens: issuer,
      toClaims: (claims) => toClaimPaths(set, claims),
    });
    const gate = withSweep(
      probed,
      skipped
        ? { skipped }
        : {
            report: await runSweep(facts, host),
            unwatched: host.unwatched,
            documents: merged.documents,
          },
      opts.expected ?? [],
    );
    if (!opts.suite) return gate;
    log(`suite: ${opts.suite}`);
    return withSuite(
      gate,
      await runSuite({
        dir: opts.suite,
        sys: view,
        deployable,
        set,
        baseUrl: config.baseUrl,
        issuer,
        ...(config.reset ? { resetToken: config.reset.token } : {}),
      }),
    );
  } finally {
    if (server) await stopServer(server);
    await issuer.stop();
  }
}

/** The server's own OpenAPI document, when it serves one: a generated app asks
 *  for the scrape token, which the config names if the gate starts the server.
 *  A server that serves none is swept from the reference alone. */
async function servedDocument(config: HarnessConfig): Promise<OpenApiDoc | undefined> {
  const token = config.server?.env?.[RUNTIME_ENV.scrapeToken];
  try {
    const res = await fetch(`${config.baseUrl.replace(/\/$/, "")}/openapi.json`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    const doc = res.ok ? ((await res.json()) as Partial<OpenApiDoc> | null) : undefined;
    return doc && typeof doc.paths === "object" ? (doc as OpenApiDoc) : undefined;
  } catch {
    return undefined;
  }
}

class GateSetupError extends Error {}

function template(s: string, issuer: GateIssuer): string {
  return s
    .replaceAll("{issuer}", issuer.url)
    .replaceAll("{clientId}", issuer.clientId)
    .replaceAll("{audience}", issuer.audience)
    .replaceAll("{port}", String(issuer.port));
}

async function startServer(
  config: HarnessConfig,
  issuer: GateIssuer,
  log: (line: string) => void,
): Promise<ChildProcess> {
  const s = config.server!;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.env ?? {})) env[k] = template(v, issuer);
  const command = template(s.command, issuer);
  log(`server: ${command}`);
  const child = spawn(command, {
    shell: true,
    cwd: s.cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const tail: string[] = [];
  const keep = (b: Buffer) => {
    tail.push(...b.toString().split("\n"));
    tail.splice(0, Math.max(0, tail.length - 40));
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  const ready = config.baseUrl.replace(/\/$/, "") + (s.readyPath ?? "/ready");
  const deadline = Date.now() + (s.readyTimeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new GateSetupError(
        `the server exited with ${child.exitCode} before it was ready:\n${tail.join("\n")}`,
      );
    }
    try {
      if ((await fetch(ready)).ok) return child;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  await stopServer(child);
  throw new GateSetupError(`the server was not ready at ${ready} in time:\n${tail.join("\n")}`);
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const done = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    if (child.pid !== undefined && process.platform !== "win32")
      process.kill(-child.pid, "SIGTERM");
    else child.kill("SIGTERM");
  } catch {
    // already gone
  }
  await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
}

export function registerConformCommand(program: Command): void {
  program
    .command("conform")
    .description(
      "Run the conformance gate: judge a server (any stack) against the model — tenant, authorization and rule probes, the wire contract — through the gate's own OIDC issuer",
    )
    .argument("<file>", ".ddd source file")
    .requiredOption("--config <harness.json>", "harness config (docs/harness-contract.md)")
    .option("--json <out>", "also write the report as JSON")
    .option(
      "--suite <dir>",
      "also run the model's `test e2e` suite in <dir> (a skeleton bundle's tests/e2e), one minted token per test principal",
    )
    .option("--expect-fail <file>", "JSON list of known failures, each with its issue")
    .action(
      async (
        file: string,
        o: { config: string; json?: string; expectFail?: string; suite?: string },
      ) => {
        process.exitCode = await conformCommand(file, o);
      },
    );
}

async function conformCommand(
  file: string,
  o: { config: string; json?: string; expectFail?: string; suite?: string },
): Promise<number> {
  let config: HarnessConfig;
  let expected: ExpectedFailure[] = [];
  try {
    const parsed = parseHarnessConfig(JSON.parse(fs.readFileSync(o.config, "utf8")));
    if ("problems" in parsed) {
      for (const p of parsed.problems)
        console.error(`${o.config}: ${p.key || "(root)"}: ${p.message}`);
      return 2;
    }
    config = parsed.config;
    if (o.expectFail)
      expected = JSON.parse(fs.readFileSync(o.expectFail, "utf8")) as ExpectedFailure[];
  } catch (err) {
    console.error(`${o.config}: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const loom = await loadValidProject(file, false);
  if (!loom) return 2;
  let report: GateReport;
  try {
    report = await conform(loom, {
      config,
      expected,
      ...(o.suite ? { suite: o.suite } : {}),
      log: (l) => console.error(l),
    });
  } catch (err) {
    console.error(`conform: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  process.stdout.write(renderGateReport(report));
  if (o.json) fs.writeFileSync(o.json, `${JSON.stringify(report, null, 2)}\n`);
  return report.verdict === "pass" ? 0 : 1;
}
