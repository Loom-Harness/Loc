// How generated pages read, in a browser: the tab title and the one `h1`, values
// in the reader's language, the History section, what a signed-out page and an
// empty chart say, and the words of a payload's inputs.
// Fixture `page-look-ui/main.ddd`, with a `de` locale beside it.
//
// Usage:  npm ci  (in this dir, once) ; node page-look-ui.mjs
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
const DDD = join(HERE, "page-look-ui", "main.ddd");
const WORK = join(HERE, ".work-page-look-ui");
process.env.LOG_LEVEL ??= "warn";

const ADA = { id: "u-ada", role: "office", name: "Ada Office" };
const MEL = { id: "u-mel", role: "mechanic", name: "Mel" };

/** The tab's title once it is `title`, and the page's `h1`s. */
async function named(page, title, headings = [title]) {
  await page.waitForFunction((t) => document.title === t, title);
  assert.deepEqual(await page.locator("h1").allInnerTexts(), headings);
}

const CHECKS = {
  // First: the later checks put rows in.
  "a chart without rows says so": async ({ page }) => {
    await page.goto("/figures");
    await page.getByTestId("chart-state").getByText("No data yet").waitFor();
  },

  "the tab and one h1 say which page it is": async ({ page, bike }) => {
    for (const [path, title] of [
      ["/", "Welcome"],
      ["/bikes", "Bikes"],
      ["/bikes/new", "Create bike"],
      ["/workflows/checkout", "Checkout"],
      ["/figures", "Figures"],
      ["/nowhere", "Not found"],
      [`/bikes/${bike}`, "Gazelle"],
    ]) {
      await page.goto(path);
      await named(page, title);
    }
    // Without a reload, and away from a page that gives its tab a title of its own.
    await page.getByRole("link", { name: "Figures" }).click();
    await named(page, "Figures");
    await page.getByRole("link", { name: "Owners" }).first().click();
    await named(page, "Owners");
  },

  "a signed-out page names the app and has a button": async ({ page, context }) => {
    await context.setExtraHTTPHeaders({});
    await page.goto("/bikes");
    await named(page, "Sign in", ["Page Look"]);
    await page.getByText("Sign in to continue.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Sign in" }).count(), 1);
  },

  "a detail page shows values as a reader writes them": async ({ page, bike }) => {
    await page.goto(`/bikes/${bike}`);
    const shown = (name) => page.getByTestId(`bikes-detail-${name}`).innerText();
    await page.getByTestId("bikes-detail-price").waitFor();
    assert.equal(await shown("price"), "1199.00");
    assert.equal(await shown("builtOn"), "Mar 14, 2026");
    assert.equal(await shown("notes"), "—");
    assert.equal(await page.getByTestId("bikes-detail-display").count(), 0);
    const owner = page.getByTestId("bikes-detail-owner").getByRole("link", { name: "Maria" });
    await owner.waitFor();
    assert.match(
      await owner.evaluate((a) => getComputedStyle(a).textDecorationLine),
      /underline/,
    );
    // A third decimal that says something stays.
    await page.getByTestId("bikes-detail-services").getByText("45.505", { exact: true }).waitFor();
  },

  "the date follows the reader's region": async ({ context, browser, base, bike }) => {
    const headers = { authorization: bearer(ADA) };
    for (const [locale, day] of [
      ["en-GB", "14 Mar 2026"],
      ["de-DE", "14. März 2026"],
    ]) {
      const own = await browser.newContext({ baseURL: base, locale, extraHTTPHeaders: headers });
      const page = await own.newPage();
      await page.goto(`/bikes/${bike}`);
      await page.getByTestId("bikes-detail-builtOn").getByText(day, { exact: true }).waitFor();
      await own.close();
    }
  },

  "the history names the operation, the time, the person and the fields": async ({ page, bike }) => {
    await page.goto(`/bikes/${bike}`);
    const entries = page.getByTestId("bikes-detail-history-timeline").locator("> li");
    await entries.first().waitFor();
    const lines = async (i) =>
      (await entries.nth(i).innerText()).split(/\n+/).map((l) => l.trim());
    const [created, title] = await lines(0);
    assert.match(created, /^Create · \w+ \d+, \d{4}, \d\d:\d\d [AP]M · Ada Office$/);
    assert.equal(title, "Title");
    const text = await entries.nth(0).innerText();
    assert.ok(text.includes("Maria") && text.includes("Main 1, Utrecht"), text);
    assert.ok(text.includes("In Stock") && !text.includes("Display"), text);
    // A text that looks like an amount stands as written; a flag reads as a word.
    assert.match(text, /Frame No\s+1\.5000\s/);
    assert.match(text, /Insured\s+Yes\s/);
    assert.deepEqual((await lines(1)).slice(1), ["Price", "1249.50 → 1199.00"]);
    assert.ok((await lines(1))[0].startsWith("Reprice For Spring · "));
    // A provenanced field shows its value, without its lineage.
    assert.match((await lines(3)).at(-1), /(^|→ )7$/);
    // Somebody else's entry is theirs, not the reader's.
    assert.ok((await lines(2))[0].endsWith("u-mel"), (await lines(2))[0]);
  },

  "a figure of an enum and a narrow row read well on a phone": async ({ page, bike }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/figures");
    await page.getByText("In Stock").first().waitFor();
    assert.equal(await page.getByText("inStock").count(), 0);
    for (const path of ["/figures", `/bikes/${bike}`]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, path);
    }
  },

  "a payload's inputs are translated": async ({ browser, base }) => {
    const headers = { authorization: bearer(ADA) };
    const own = await browser.newContext({ baseURL: base, locale: "de-DE", extraHTTPHeaders: headers });
    const page = await own.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto("/workflows/checkout");
    await page.getByText("Voller Name").waitFor();
    await page.getByTestId("workflow-checkout-input-pay-type").click();
    assert.deepEqual(await page.getByRole("option").allInnerTexts(), ["Karte", "Bar"]);
    await page.getByRole("option", { name: "Karte" }).click();
    await page.getByText("Kartennummer").waitFor();
    await own.close();
  },
};

async function seed(base) {
  const post = async (caller, path, body) => {
    const res = await fetch(`${base}/api${path}`, {
      method: "POST",
      headers: { authorization: bearer(caller), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.ok(res.ok, `${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  const owner = await post(ADA, "/owners", { name: "Maria" });
  const bike = await post(ADA, "/bikes", {
    title: "Gazelle",
    owner: owner.id,
    price: "1249.5",
    weightKg: 18.75,
    frameNo: "1.5000",
    insured: true,
    score: 0,
    builtOn: "2026-03-14",
    address: { street: "Main 1", city: "Utrecht" },
  });
  await post(ADA, `/bikes/${bike.id}/reprice_for_spring`, { price: "1199" });
  const service = { doneOn: "2026-12-20", cost: "45.505", text: "Brake pads" };
  await post(MEL, `/bikes/${bike.id}/add_service`, service);
  await post(ADA, `/bikes/${bike.id}/rescore`, { points: 7 });
  return bike.id;
}

async function main() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-page-look-ui-"));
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
    const { startServer } = await buildServerModule(findNodeDeployable(genDir), WORK);
    server = await startServer({ distDir });
    const base = `http://127.0.0.1:${server.port}`;

    const { chromium } = createRequire(import.meta.url)("playwright");
    browser = await chromium.launch(chromiumLaunchOptions(chromium.executablePath()));
    let bike;
    for (const [name, check] of Object.entries(CHECKS)) {
      const context = await browser.newContext({
        baseURL: base,
        locale: "en-US",
        extraHTTPHeaders: { authorization: bearer(ADA) },
      });
      context.setDefaultTimeout(10_000);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await check({ page, context, browser, base, bike });
        assert.deepEqual(errors, []);
        process.stdout.write(`  ✓ ${name}\n`);
      } catch (err) {
        failures++;
        const why = String(err?.message ?? err).split("\n").slice(0, 8).join("\n      ");
        process.stdout.write(`  ✗ ${name}\n      ${why}\n`);
      } finally {
        await context.close();
      }
      bike ??= await seed(base);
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
