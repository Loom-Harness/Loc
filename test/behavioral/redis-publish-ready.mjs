// A publish made the moment a producer has booted, on the generated redis
// driver: the publisher is still connecting, so the publish waits for the
// connection and reaches the server.  The server is a minimal stand-in that
// answers the client's handshake late.
//
//   node redis-publish-ready.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");

/** A server that speaks enough RESP for ioredis to connect and publish, and
 *  answers each connection only after `delayMs`. */
function lateRedis(delayMs) {
  const published = [];
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.pause();
    setTimeout(() => socket.resume(), delayMs);
    socket.on("data", (chunk) => {
      // One reply per command: a RESP array header starts each.
      for (const command of String(chunk).split(/(?=^\*\d+\r\n)/m)) {
        const words = command.split("\r\n").filter((_, i) => i > 0 && i % 2 === 0);
        const name = (words[0] ?? "").toLowerCase();
        if (name === "info") socket.write("$11\r\nloading:0\r\n\r\n");
        else if (name === "publish") {
          published.push(words[1]);
          socket.write(":1\r\n");
        } else if (name !== "") socket.write("+OK\r\n");
      }
    });
    socket.on("error", () => {});
  });
  return {
    published,
    listen: () => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port))),
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

/** Generate the model, bundle its driver, run the checks; returns the checks. */
export async function runRedisPublishReadyChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-redis-ready-"));
  const workDir = join(HERE, ".work", "redis-publish-ready");
  mkdirSync(workDir, { recursive: true });
  const checks = [];
  const server = lateRedis(300);
  try {
    const fixture = join(REPO, "test/fixtures/corpus/channels-broker-redis.ddd");
    const model = join(workDir, "model.ddd");
    const { readFileSync } = await import("node:fs");
    writeFileSync(model, readFileSync(fixture, "utf8").replaceAll("__PLATFORM__", "node"));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", model, "-o", genDir], { stdio: "pipe" });
    const channels = join(genDir, "d", "host", "channels.ts");
    const bundle = join(workDir, `driver-${Date.now()}.mjs`);
    process.env.LOG_LEVEL ??= "silent";
    await build({ entryPoints: [channels], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { createRedisTransport } = await import(pathToFileURL(bundle).href);
    const transport = createRedisTransport(`redis://127.0.0.1:${await server.listen()}`);
    let failure;
    await transport.publish("loom.test", { type: "T" }).catch((e) => {
      failure = e.message;
    });
    checks.push({
      name: "a publish ahead of the connection reaches the server",
      ok: failure === undefined && server.published.length === 1,
      detail: { failure, published: server.published },
    });
    await Promise.race([transport.close(), new Promise((r) => setTimeout(r, 1000))]);
  } finally {
    server.close();
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runRedisPublishReadyChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} redis-publish-ready checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
