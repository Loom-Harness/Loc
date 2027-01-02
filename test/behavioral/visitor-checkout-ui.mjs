// A visitor on a public page, a sign-in and a checkout, in a browser: the basket
// filled before the sign-in is there after it, a start form over a union asks for
// the chosen variant's fields, a page's action sends a variant it builds, and a
// link or `navigate` to a computed address stays inside the app.
// Fixture `visitor-checkout-ui/main.ddd`, whose ui stands in a file of its own.
//
// Usage:  npm ci  (in this dir, once) ; node visitor-checkout-ui.mjs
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
const DDD = join(HERE, "visitor-checkout-ui", "main.ddd");
const WORK = join(HERE, ".work-visitor-checkout-ui");
process.env.LOG_LEVEL ??= "warn";

const BUYER = { id: "u-buyer", role: "buyer" };
const OTHER = { id: "u-other", role: "buyer" };

/** Each check gets a browser of its own, signed out; `signIn` and `signOut` are
 *  what the identity provider's round trip does, a header and a fresh page. */
const CHECKS = {
  "a visitor's basket is the user's after the sign-in": async ({ page, signIn, signOut }) => {
    const basket = (id) => page.getByTestId(id).innerText();
    await page.goto("/");
    await page.getByTestId("window-take").click();
    await page.getByTestId("window-basket").getByText("Tourer").waitFor();
    await signIn(BUYER);
    await page.goto("/pay");
    await page.getByTestId("pay-basket").getByText("Tourer").waitFor();
    // The next one on this browser finds neither half of it.
    await signOut();
    await page.goto("/");
    await page.getByTestId("window-take").waitFor();
    assert.equal(await basket("window-basket"), "");
    await signIn(OTHER);
    await page.goto("/pay");
    await page.getByTestId("pay-card").waitFor();
    assert.equal(await basket("pay-basket"), "");
    // A visitor who put nothing in takes nothing from the user's own.
    await signOut();
    await page.goto("/");
    await page.getByTestId("window-take").waitFor();
    await signIn(BUYER);
    await page.goto("/pay");
    await page.getByTestId("pay-basket").getByText("Tourer").waitFor();
  },

  "a full storage at the sign-in leaves no copy behind": async (t) => {
    const { page, signIn, signOut } = t;
    const basket = (id) => page.getByTestId(id).innerText();
    await page.goto("/");
    await page.getByTestId("window-take").click();
    await page.getByTestId("window-basket").getByText("Tourer").waitFor();
    await page.evaluate(() => {
      for (let n = 1 << 22, fill = ""; n >= 1; )
        try {
          localStorage.setItem("fill", fill + "x".repeat(n));
          fill += "x".repeat(n);
        } catch {
          n = Math.floor(n / 2);
        }
    });
    await signIn(BUYER);
    await page.goto("/pay");
    await page.getByTestId("pay-card").waitFor();
    await page.evaluate(() => localStorage.removeItem("fill"));
    await signOut();
    await page.goto("/");
    await page.getByTestId("window-take").waitFor();
    assert.equal(await basket("window-basket"), "");
    await signIn(OTHER);
    await page.goto("/pay");
    await page.getByTestId("pay-card").waitFor();
    assert.equal(await basket("pay-basket"), "");
  },

  "a start form asks for the fields of the chosen variant": async ({ page, signIn, sales }) => {
    await signIn(BUYER);
    await page.goto("/form");
    const input = (name) => page.getByTestId(`workflow-checkout-input-${name}`);
    const choose = async (tag) => {
      await input("pay-type").click();
      await page.getByTestId(`workflow-checkout-input-pay-type-option-${tag}`).click();
    };
    await input("bike").fill("Racer");
    // Nothing chosen is refused at the field.
    await page.getByTestId("workflow-checkout-submit").click();
    await input("pay").locator("p").filter({ hasText: /\S/ }).first().waitFor();
    await choose("Cash");
    assert.equal(await input("pay-token").count(), 0);
    await input("pay-note").fill("at noon");
    await input("pay-amount").fill("12");
    await choose("Card");
    assert.equal(await input("pay-note").count(), 0);
    await input("pay-token").fill("t-9");
    await input("pay-slot").click();
    await page.getByRole("option", { name: "Late Evening" }).click();
    await page.getByTestId("workflow-checkout-submit").click();
    await page.getByText("Done").waitFor();
    assert.deepEqual(await sales("Racer"), ["card t-9"]);
    await input("bike").fill("Racer");
    await choose("Later");
    await page.getByTestId("workflow-checkout-submit").click();
    for (let i = 0; i < 50 && (await sales("Racer")).length < 2; i++) await page.waitForTimeout(100);
    assert.deepEqual((await sales("Racer")).sort(), ["card t-9", "later"]);
  },

  "a page's action sends the variant it builds": async ({ page, signIn, sales }) => {
    await signIn(BUYER);
    await page.goto("/");
    await page.getByTestId("window-take").click();
    for (const how of ["card", "later"]) {
      await page.goto("/pay");
      await page.getByTestId(`pay-${how}`).click();
      await page.waitForURL("**/sales");
    }
    assert.deepEqual((await sales("Tourer")).sort(), ["card t-1", "later"]);
  },

  "a computed target stays inside the app": async ({ page }) => {
    const there = page.getByTestId("links-there");
    const open = async (name) => {
      // By history: the harness answers an address that ends like a file with 404.
      await page.goto("/links/start");
      await there.waitFor();
      await page.evaluate((to) => {
        window.history.pushState(null, "", to);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, `/links/${encodeURIComponent(name)}`);
      await page.getByTestId("links-name").getByText(name, { exact: true }).waitFor();
      return page.evaluate(() => window.location.href);
    };
    for (const name of [
      "https://example.com/x",
      "//example.com",
      "/\\example.com",
      "/\t/example.com",
      "/.//example.com",
      "javascript:document.title='ran'",
      "data:text/html,x",
    ]) {
      const at = await open(name);
      assert.equal(await there.innerText(), "there", name);
      assert.equal(await there.locator("a").count(), 0, name);
      await page.getByTestId("links-go").click();
      assert.equal(await page.evaluate(() => window.location.href), at, name);
    }
    // A backslash in a query is text.
    await open("/form?x=a\\b");
    assert.equal(await there.locator("a").getAttribute("href"), "/form?x=a\\b");
    await open("/form?x=1");
    assert.equal(await there.locator("a").getAttribute("href"), "/form?x=1");
    const under = await page.getByTestId("links-under").locator("a").getAttribute("href");
    assert.ok(under.startsWith("/links/"), under);
    const outside = page.getByTestId("links-outside").locator("a");
    assert.equal(await outside.getAttribute("href"), "https://example.com/terms");
    await page.getByTestId("links-go").click();
    await page.waitForURL("**/form?x=1");
  },
};

async function main() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-visitor-checkout-ui-"));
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
    const sales = async (bike) => {
      const res = await fetch(`${base}/api/sales?pageSize=100`, {
        headers: { authorization: bearer(BUYER) },
      });
      assert.ok(res.ok, `sales: ${res.status}`);
      return (await res.json()).items.filter((s) => s.bike === bike).map((s) => s.paid);
    };

    const { chromium } = createRequire(import.meta.url)("playwright");
    browser = await chromium.launch(chromiumLaunchOptions(chromium.executablePath()));
    for (const [name, check] of Object.entries(CHECKS)) {
      const context = await browser.newContext({ baseURL: base });
      context.setDefaultTimeout(10_000);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const signIn = (caller) => context.setExtraHTTPHeaders({ authorization: bearer(caller) });
      const signOut = () => context.setExtraHTTPHeaders({});
      try {
        await check({ page, signIn, signOut, sales });
        assert.deepEqual(errors, []);
        process.stdout.write(`  ✓ ${name}\n`);
      } catch (err) {
        failures++;
        const why = String(err?.message ?? err).split("\n").slice(0, 8).join("\n      ");
        process.stdout.write(`  ✗ ${name}\n      ${why}\n`);
      } finally {
        await context.close();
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
