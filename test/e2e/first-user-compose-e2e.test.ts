// What a first user does, on the stack they get: `ddd new`, `ddd generate
// system`, `docker compose up`, use the app, change the model.
//
//   - `--template crud`: create a row, record the initial migration, add a
//     field, record that, regenerate, and read the same row back from the same
//     database volume.
//   - `--template tenant`: sign in through the bundled Keycloak in a browser,
//     create a record in the UI, then run the starter's own `test e2e` suite
//     the way its README says (one organization cannot read another's).
//
// The stacks run on the host ports the generated compose files publish: the
// bundled realm's redirect URIs and the backend's CORS origin name them.
//
//   npm run test:first-user-e2e
//
// Needs docker with compose and the pre-installed Chromium.  Behind a TLS
// proxy, point LOOM_E2E_CA_DIR at its `.crt` files.

import { execFileSync, execSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";
import { hasDocker } from "./support/docker-probe.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { declareRunPrecondition } from "./support/run-precondition.js";

const RUN = declareRunPrecondition({
  suite: "first user (compose)",
  gate: "LOOM_FIRST_USER_E2E=1",
  enabled: process.env.LOOM_FIRST_USER_E2E === "1",
  requirements: [{ name: "a reachable docker daemon", ok: hasDocker() }],
});

const CLI = resolve("bin/cli.js");
const API = "http://localhost:3000";
const WEB = "http://localhost:3001";

/** One scaffolded project in a temp directory, and its compose stack. */
function firstUserProject(template: "crud" | "tenant") {
  const root = mkdtempSync(join(tmpdir(), `loom-first-user-${template}-`));
  const dir = join(root, "app");
  const project = `loomfirstuser${template}`;

  const ddd = (args: string): string =>
    execSync(`node ${CLI} ${args}`, { cwd: dir, stdio: "pipe", encoding: "utf8" });

  const compose = (args: string): string =>
    execSync(`docker compose -p ${project} ${args}`, {
      cwd: dir,
      stdio: "pipe",
      encoding: "utf8",
      timeout: 900_000,
    });

  /** `docker build` per service rather than `compose build`: the build has to
   *  reach the package registry the way the host does, proxy included. */
  function build(): void {
    const proxy = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].flatMap((k) =>
      process.env[k] ? ["--build-arg", `${k}=${process.env[k]}`] : [],
    );
    const caDir = process.env.LOOM_E2E_CA_DIR;
    for (const service of ["api", "web_app"]) {
      if (caDir && existsSync(caDir)) {
        const certs = join(dir, service, "certs");
        mkdirSync(certs, { recursive: true });
        for (const crt of readdirSync(caDir).filter((f) => f.endsWith(".crt"))) {
          copyFileSync(join(caDir, crt), join(certs, crt));
        }
      }
      execFileSync(
        "docker",
        [
          "build",
          "--network",
          "host",
          ...proxy,
          ...(proxy.length > 0
            ? ["--build-arg", "NO_PROXY=localhost", "--build-arg", "no_proxy=localhost"]
            : []),
          "-t",
          `${project}-${service}`,
          join(dir, service),
        ],
        { stdio: "inherit", timeout: 1_200_000 },
      );
    }
  }

  return {
    dir,
    ddd,
    create(): void {
      execSync(`node ${CLI} new app --template ${template}`, { cwd: root, stdio: "pipe" });
    },
    up(): void {
      ddd("generate system main.ddd -o .");
      build();
      try {
        compose("up -d --no-build --wait --wait-timeout 600");
      } catch (e) {
        console.error(compose("ps -a"));
        console.error(compose("logs --tail=200"));
        throw e;
      }
    },
    destroy(): void {
      try {
        compose("down -v");
      } catch {
        /* nothing came up */
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function json(path: string, init?: { method: string; body: unknown }): Promise<unknown> {
  const res = await fetch(`${API}${path}`, {
    method: init?.method ?? "GET",
    // The API container is replaced mid-suite, so no socket is kept alive.
    headers: { "content-type": "application/json", connection: "close" },
    body: init ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`);
  return JSON.parse(text);
}

describe.skipIf(!RUN)("first user: a row survives a model change", () => {
  const app = firstUserProject("crud");
  let firstId = "";

  beforeAll(() => {
    app.create();
    app.up();
  }, 3_600_000);

  afterAll(() => app.destroy(), 300_000);

  it("serves the web app, and creates and reads a row", async () => {
    expect((await fetch(WEB)).status).toBe(200);
    const made = (await json("/api/projects", {
      method: "POST",
      body: { name: "First" },
    })) as { id: string };
    firstId = made.id;
    expect(await json(`/api/projects/${firstId}`)).toMatchObject({ name: "First" });
  });

  it("keeps the row across a recorded field addition", async () => {
    app.ddd("migrate add initial main.ddd");

    const model = join(app.dir, "main.ddd");
    const before = readFileSync(model, "utf8");
    const after = before.replace(
      /(aggregate Project\b[^{\n]*\{\n\s*name: string\n)/,
      "$1        note: string?\n",
    );
    expect(after).not.toBe(before);
    writeFileSync(model, asRoot(after));

    // An unrecorded change is refused, not folded into the initial migration.
    expect(() => app.ddd("generate system main.ddd -o .")).toThrow(/migrate add/);

    app.ddd("migrate add project-note main.ddd");
    app.up();

    expect(await json(`/api/projects/${firstId}`)).toMatchObject({ name: "First" });
    const second = (await json("/api/projects", {
      method: "POST",
      body: { name: "Second", note: "added later" },
    })) as { id: string };
    expect(await json(`/api/projects/${second.id}`)).toMatchObject({ note: "added later" });
  }, 3_600_000);
});

describe.skipIf(!RUN)("first user: sign-in and two tenants", () => {
  const app = firstUserProject("tenant");

  beforeAll(async () => {
    app.create();
    app.up();
    // The backend only waits for Keycloak to start; a sign-in before its realm
    // is served would fail discovery.
    const { realm } = JSON.parse(readFileSync(join(app.dir, "keycloak", "realm.json"), "utf8")) as {
      realm: string;
    };
    const discovery = `http://localhost:8081/realms/${realm}/.well-known/openid-configuration`;
    const deadline = Date.now() + 600_000;
    while (
      !(await fetch(discovery)
        .then((r) => r.ok)
        .catch(() => false))
    ) {
      if (Date.now() > deadline) throw new Error(`Keycloak never served ${discovery}`);
      await new Promise((r) => setTimeout(r, 3_000));
    }
  }, 3_600_000);

  afterAll(() => app.destroy(), 300_000);

  it("signs in through Keycloak and creates a project in the UI", async () => {
    const { chromium } = await import("playwright");
    // The image's browser, where the installed `playwright` expects a
    // revision it does not carry.
    const image = "/opt/pw-browsers/chromium";
    const browser = await chromium.launch({
      executablePath: existsSync(image) ? image : undefined,
      args: ["--host-resolver-rules=MAP host.docker.internal 127.0.0.1"],
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${WEB}/projects`);
      await page.getByRole("button", { name: "Sign in" }).click({ timeout: 60_000 });
      await page.fill("#username", "demo-admin", { timeout: 60_000 });
      await page.fill("#password", "demo-admin");
      await page.click("#kc-login");
      await page.waitForURL(`${WEB}/**`, { timeout: 60_000 });

      await page.goto(`${WEB}/projects/new`);
      await page.getByTestId("projects-new-input-name").fill("Made in the browser");
      await page.getByTestId("projects-new-submit").click();
      await page.waitForURL(/\/projects\/(?!new)[^/]+$/, { timeout: 30_000 });
      await page.goto(`${WEB}/projects`);
      const row = page.getByText("Made in the browser");
      await row.waitFor({ timeout: 30_000 });
      expect(await row.count()).toBe(1);
    } finally {
      await browser.close();
    }
  }, 300_000);

  it("passes the starter's own `test e2e`: one organization cannot read another's", () => {
    // The suite is its own project: it must not inherit this runner's state.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^(VITEST|E2E_)/.test(k)),
    );
    const cwd = join(app.dir, "e2e");
    installGeneratedProject(cwd, { timeout: 600_000 });
    const report = execSync("npx vitest run", {
      cwd,
      env: { ...env, NO_COLOR: "1" },
      encoding: "utf8",
      timeout: 600_000,
    });
    expect(report).toMatch(/Tests\s+1 passed/);
  }, 1_200_000);
});
