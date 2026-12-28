// Serve the app a model generates, from this checkout, in one process.
//
//   npx tsc -b
//   node test/walk/host.mjs <model.ddd> <port> [people.json] [web project dir]
//
// The api runs on PGlite and the emulated services, the ui is the built bundle,
// both on http://127.0.0.1:<port>.  With a people file the emulated provider signs
// those people in; any password works.  Stop it with Ctrl-C.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const [, , model, port = "5900", people, web] = process.argv;
const BEHAVIORAL = join(ROOT, "test/behavioral");

// `ui-stack.mjs` boots only some apps through `bootApp`; a walked app always
// needs it, with its services in this process.
const source = readFileSync(join(BEHAVIORAL, "ui-stack.mjs"), "utf8");
const booted = source
  .replace(/existsSync\(bootPath\) && [^;]+;/, "existsSync(bootPath);")
  .replace("bootApp(db)", "bootApp(db, { infra: 'in-process' })");
if (booted === source) throw new Error("ui-stack.mjs changed: adjust the two replacements above");
const stackFile = join(BEHAVIORAL, `.walk-stack-${process.pid}.mjs`);
writeFileSync(stackFile, booted);
const stack = await import(stackFile).finally(() => rmSync(stackFile));

const out = mkdtempSync(join(tmpdir(), "walk-"));
const work = mkdtempSync(join(BEHAVIORAL, ".work-walk-"));
const stop = () => {
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const ddd = (...args) =>
  execFileSync("node", [join(ROOT, "bin/cli.js"), ...args], { stdio: ["ignore", "ignore", "inherit"] });
ddd("scaffold", model, "-o", out);
ddd("generate", "system", model, "-o", out);

process.env.LOG_LEVEL ??= "warn";
process.env.DEV_AUTH ??= "1";
if (people) {
  const { startTestIssuer } = await import(join(ROOT, "test/support/bearer.mjs"));
  const issuer = await startTestIssuer({ personas: JSON.parse(readFileSync(people, "utf8")) });
  Object.assign(process.env, issuer.env, {
    OIDC_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/callback`,
    OIDC_POST_LOGIN_REDIRECT: `http://127.0.0.1:${port}/`,
    SECURE_TRANSPORT: "off",
  });
}
const frontend = web ? join(out, web) : stack.findFrontendDeployable(out);
const dist = stack.buildFrontend(frontend, { log: () => {} });
const { startServer } = await stack.buildServerModule(stack.findNodeDeployable(out), work);
await startServer({ distDir: dist, port: Number(port) });
console.log(`READY http://127.0.0.1:${port}  (generated in ${out})`);
