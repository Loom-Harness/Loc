// A generated node image build behind a TLS-intercepting proxy with no CA in
// `certs/` must fail at once and say why: npm retries a certificate error like a
// network fault, so without the check the build waits silently for many minutes.
//
// The check step is EXECUTED here, as `docker build` would run it (`sh -c`),
// against a local registry with an untrusted certificate.

import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOCKERFILE_TS } from "../../src/platform/hono/shared/emit.js";

const DOCKERFILES = {
  "node/hono": DOCKERFILE_TS,
  "react/vite host": fs.readFileSync("docker/dockerfile.hbs", "utf8"),
};

/** The `RUN` steps of the build stage up to and including `npm install`. */
function stepsToInstall(dockerfile: string): string[] {
  const runs = dockerfile
    .split("\n")
    .filter((l) => l.startsWith("RUN "))
    .map((l) => l.slice(4));
  return runs.slice(0, runs.findIndex((r) => r.startsWith("npm install")) + 1);
}

it("both Dockerfiles run the same check", () => {
  const [node, react] = Object.values(DOCKERFILES).map((d) => stepsToInstall(d).at(-2));
  expect(react).toBe(node);
});

describe.each(Object.entries(DOCKERFILES))("the %s image build", (_name, dockerfile) => {
  const check = stepsToInstall(dockerfile).at(-2)!;
  let dir: string;
  let ca: string;
  const servers: (http.Server | https.Server)[] = [];

  const listen = (server: http.Server | https.Server): Promise<number> => {
    servers.push(server);
    return new Promise((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
    );
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-npm-tls-"));
    ca = path.join(dir, "cert.pem");
    execFileSync(
      "openssl",
      // biome-ignore format: one flag and its value per pair
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
        "-keyout", path.join(dir, "key.pem"), "-out", ca],
      { stdio: "ignore" },
    );
  });
  afterAll(() => {
    for (const s of servers) s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Run the check against `registry`, trusting `extraCa` when given. */
  function run(registry: string, extraCa?: string): Promise<{ code: number; stderr: string }> {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: dir,
      npm_config_registry: registry,
      ...(extraCa ? { NODE_EXTRA_CA_CERTS: extraCa } : {}),
    };
    return new Promise((resolve) => {
      const child = spawn("sh", ["-c", check], { env, cwd: dir });
      let stderr = "";
      child.stderr.on("data", (d) => {
        stderr += d;
      });
      child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
    });
  }

  it("refuses an unverifiable registry certificate and names certs/", async () => {
    const port = await listen(
      https.createServer(
        { key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(ca) },
        (_req, res) => res.end("{}"),
      ),
    );
    const registry = `https://localhost:${port}/`;
    const refused = await run(registry);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`cannot verify the TLS certificate of ${registry}`);
    expect(refused.stderr).toContain("certs/");
    // The same registry with the CA trusted, as a filled certs/ makes it.
    expect(await run(registry, ca)).toMatchObject({ code: 0 });
  });

  it("leaves every other failure to npm's own retries", async () => {
    const port = await listen(
      http.createServer((_req, res) => {
        res.statusCode = 503;
        res.end();
      }),
    );
    expect(await run(`http://localhost:${port}/`)).toMatchObject({ code: 0 });
    // Nothing listens there.
    expect(await run("https://localhost:1/")).toMatchObject({ code: 0 });
  });
});
