// What a generated page offers the caller in front of it, in a browser: the
// buttons and pages their gates admit, the masked fields they read, a list of
// files, and an enum and a date the page holds itself.  Fixture
// `form-access-ui.ddd`, stack `ui-stack.mjs`; each caller is a signed token the
// real backend verifies.
//
// Usage:  npm ci  (in this dir, once) ; node form-access-ui.mjs
// Exit non-zero on any failed assertion or a boot error.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bearer } from "../support/bearer.mjs";
import { chromiumLaunchOptions } from "./browser-fallback.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import {
  buildFrontend,
  buildServerModule,
  findFrontendDeployable,
  findNodeDeployable,
  REPO,
} from "./ui-stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DDD = join(HERE, "form-access-ui.ddd");
const WORK = join(HERE, ".work-form-access-ui");
process.env.LOG_LEVEL ??= "warn";

const OFFICE = { id: "u-office", role: "office" };
const MECHANIC = { id: "u-mechanic", role: "mechanic" };
const NOTE = (name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });

/** The checks: each opens its own pages through `as(caller)`. */
const CHECKS = {
  "a gate that also admits the system principal hides its button": async ({ as, job }) => {
    const mechanic = await as(MECHANIC);
    await mechanic.goto(`/jobs/${job}`);
    await mechanic.getByTestId("jobs-op-update").waitFor();
    assert.equal(await mechanic.getByTestId("jobs-op-finish").count(), 0);
    const office = await as(OFFICE);
    await office.goto(`/jobs/${job}`);
    await office.getByTestId("jobs-op-finish").waitFor();
    assert.equal(await office.getByTestId("jobs-op-sweep").count(), 0);
  },

  "a New page and a workflow's page follow the gate of what they send": async ({ as }) => {
    const mechanic = await as(MECHANIC);
    await mechanic.goto("/parts");
    await mechanic.getByTestId("parts-list").waitFor();
    assert.equal(await mechanic.getByTestId("parts-list-create").count(), 0);
    assert.equal(await mechanic.getByTestId("nav-workflow-recount").count(), 0);
    for (const path of ["/parts/new", "/workflows/recount"]) {
      await mechanic.goto(path);
      await mechanic.getByText("You do not have access to this page.").waitFor();
    }
    const office = await as(OFFICE);
    await office.goto("/parts");
    await office.getByTestId("parts-list-create").click();
    await office.getByTestId("parts-new-input-name").fill("Valve");
    await office.getByTestId("parts-new-submit").click();
    await office.getByTestId("parts-detail").waitFor();
    await office.goto("/workflows/recount");
    await office.getByTestId("workflow-recount-submit").waitFor();
  },

  "what only the system principal creates has no New page": async ({ as }) => {
    const office = await as(OFFICE);
    await office.goto("/receipts");
    await office.getByTestId("receipts-list").waitFor();
    assert.equal(await office.getByTestId("receipts-list-create").count(), 0);
  },

  "the update form shows a masked field to who reads it": async ({ as, job, read }) => {
    const office = await as(OFFICE);
    await office.goto(`/jobs/${job}`);
    await office.getByTestId("jobs-op-update").click();
    const email = office.getByTestId("jobs-op-update-input-email");
    assert.equal(await email.inputValue(), "a@x.test");
    await email.fill("b@x.test");
    await office.getByTestId("jobs-op-update-input-phone").fill("040 2");
    await office.getByTestId("jobs-op-update-submit").click();
    await office.getByTestId("jobs-detail-email").getByText("b@x.test").waitFor();
    assert.equal((await read(job)).phone, "040 2");
  },

  "a caller who may not read it saves without changing it": async ({ as, job, read }) => {
    const before = await read(job);
    const mechanic = await as(MECHANIC);
    await mechanic.goto(`/jobs/${job}`);
    await mechanic.getByTestId("jobs-op-update").click();
    const title = mechanic.getByTestId("jobs-op-update-input-title");
    await title.fill("Renamed");
    for (const hidden of ["email", "phone", "hours"])
      assert.equal(await mechanic.getByTestId(`jobs-op-update-input-${hidden}`).count(), 0, hidden);
    await mechanic.getByTestId("jobs-op-update-submit").click();
    await mechanic.getByTestId("jobs-op-update-form").waitFor({ state: "detached" });
    const after = await read(job);
    assert.equal(after.title, "Renamed");
    for (const kept of ["email", "phone", "hours"]) assert.equal(after[kept], before[kept], kept);
  },

  "a list of files is uploaded, shortened and saved": async ({ as, read }) => {
    const office = await as(OFFICE);
    await office.goto("/jobs/new");
    await office.getByTestId("jobs-new-input-title").fill("Photos");
    await office.getByTestId("jobs-new-input-email").fill("c@x.test");
    await office.getByTestId("jobs-new-input-hours").fill("2");
    const photos = office.getByTestId("jobs-new-input-photos");
    await photos.setInputFiles([NOTE("one, two.txt"), NOTE("three.txt")]);
    await office.getByText("three.txt", { exact: true }).waitFor();
    await office.getByRole("button", { name: "Remove three.txt" }).click();
    // Submitted while this one still uploads: the form waits for it.
    await photos.setInputFiles(NOTE("four.txt"));
    await office.getByTestId("jobs-new-submit").click();
    await office.getByTestId("jobs-detail").waitFor();
    const id = new URL(office.url()).pathname.split("/").pop();
    assert.deepEqual(
      (await read(id)).photos.map((f) => f.name),
      ["one, two.txt", "four.txt"],
    );
    await office.getByTestId("jobs-op-update").click();
    await office.getByRole("button", { name: "Remove one, two.txt" }).click();
    await office.getByTestId("jobs-op-update-submit").click();
    await office.getByTestId("jobs-op-update-form").waitFor({ state: "detached" });
    assert.deepEqual((await read(id)).photos.map((f) => f.name), ["four.txt"]);
  },

  "a refused upload holds the submit and keeps its message beside a later file": async ({ as }) => {
    const office = await as(OFFICE);
    await office.goto("/jobs/new");
    await office.getByTestId("jobs-new-input-title").fill("Refused");
    await office.getByTestId("jobs-new-input-email").fill("d@x.test");
    await office.getByTestId("jobs-new-input-hours").fill("2");
    const answers = { first: Promise.withResolvers(), second: Promise.withResolvers() };
    let uploads = 0;
    await office.route("**/api/files", async (route) => {
      if (uploads++ === 0) {
        await answers.first.promise;
        const body = JSON.stringify({ title: "Too big", status: 413, detail: "too big" });
        return route.fulfill({ status: 413, contentType: "application/problem+json", body });
      }
      await answers.second.promise;
      return route.continue();
    });
    const photos = office.getByTestId("jobs-new-input-photos");
    await photos.setInputFiles(NOTE("refused.txt"));
    await photos.setInputFiles(NOTE("stored.txt"));
    await office.getByTestId("jobs-new-submit").click();
    answers.first.resolve();
    await office.getByText("too big").waitFor();
    answers.second.resolve();
    await office.getByText("stored.txt", { exact: true }).waitFor();
    await office.locator("progress").waitFor({ state: "detached" });
    assert.equal(await office.getByText("too big").count(), 1);
    assert.equal(new URL(office.url()).pathname, "/jobs/new");
  },

  "a page's own enum shows its label, and the start of a day is one": async ({ as }) => {
    const office = await as(OFFICE);
    await office.goto("/day");
    const text = (id) => office.getByTestId(id).innerText();
    await office.getByTestId("day-started").waitFor();
    assert.equal(await text("own-stage"), "Closed Now");
    assert.equal(await text("row-stage"), "Closed Now");
    const start = Date.parse(`${(await text("day-start")).replace(" ", "T")}:00Z`);
    assert.equal(start % 86_400_000, 0);
    assert.ok(Date.now() - start < 86_400_000 + 60_000);
    assert.equal(Date.parse(`${(await text("day-next")).replace(" ", "T")}:00Z`) - start, 86_400_000);
  },
};

async function main() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-form-access-ui-"));
  mkdirSync(WORK, { recursive: true });
  let server;
  let browser;
  let failures = 0;
  try {
    process.stdout.write(`▶ generating ${DDD}\n`);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", DDD, "-o", genDir], {
      stdio: "pipe",
    });
    process.stdout.write("▶ building the generated frontend\n");
    const distDir = buildFrontend(findFrontendDeployable(genDir), {
      log: (m) => process.stdout.write(`    ${m}`),
    });
    await startMockIssuer();
    process.env.FILES_DIR = join(genDir, "uploads");
    const { startServer } = await buildServerModule(findNodeDeployable(genDir), WORK);
    server = await startServer({ distDir });
    const base = `http://127.0.0.1:${server.port}`;

    const { chromium } = createRequire(import.meta.url)("playwright");
    browser = await chromium.launch(chromiumLaunchOptions(chromium.executablePath()));
    const headers = (caller) => ({ authorization: bearer(caller) });
    const call = async (path, init = {}) => {
      const res = await fetch(`${base}/api${path}`, {
        ...init,
        headers: { ...headers(OFFICE), "content-type": "application/json" },
      });
      assert.ok(res.ok, `${path}: ${res.status} ${await res.clone().text()}`);
      return res.json();
    };
    const created = await call("/jobs", {
      method: "POST",
      body: JSON.stringify({ title: "Boiler", email: "a@x.test", phone: "040 1", hours: 3, photos: [] }),
    });
    const read = (id) => call(`/jobs/${id}`);

    for (const [name, check] of Object.entries(CHECKS)) {
      const opened = [];
      const errors = [];
      const as = async (caller) => {
        const context = await browser.newContext({
          baseURL: base,
          extraHTTPHeaders: headers(caller),
        });
        context.setDefaultTimeout(10_000);
        opened.push(context);
        const page = await context.newPage();
        page.on("pageerror", (e) => errors.push(e.message));
        return page;
      };
      try {
        await check({ as, job: created.id, read });
        assert.deepEqual(errors, []);
        process.stdout.write(`  ✓ ${name}\n`);
      } catch (err) {
        failures++;
        const why = String(err?.message ?? err).split("\n").slice(0, 8).join("\n      ");
        process.stdout.write(`  ✗ ${name}\n      ${why}\n`);
      } finally {
        await Promise.all(opened.map((c) => c.close()));
      }
    }
  } finally {
    await browser?.close();
    if (server) await server.close().catch(() => {});
    rmSync(genDir, { recursive: true, force: true });
  }
  process.stdout.write(`\n${failures === 0 ? "PASS" : `FAIL (${failures} check(s))`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stdout.write(`ERROR: ${err?.stack ?? err}\n`);
  process.exit(1);
});
