// The LiveView page gate.
//
// `run-heex-ui.mjs` copies this in as `heex-auth.spec.ts` next to the emitted
// spec and runs it against the booted Phoenix server.  Each principal is a
// browser context signed in at the provider's login page as the user named
// after its role, so the LiveView mounts as it.
//
// `/adjusters` declares `requires currentUser.role == adjuster`: the mount admits an
// adjuster and sends anybody else to the home page.

import type { Browser, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:4000";

async function as(browser: Browser, role: string): Promise<Page> {
  // A clean session: the suite's own one is signed in as `demo`.
  const context = await browser.newContext({
    baseURL: BASE,
    storageState: { cookies: [], origins: [] },
  });
  const page = await context.newPage();
  await page.goto("/api/auth/login");
  await page.fill("#username", role);
  await page.fill("#password", role);
  await page.click("#kc-login");
  await page.waitForURL(`${BASE}/**`);
  return page;
}

test("a gated page renders for the role it requires", async ({ browser }) => {
  const page = await as(browser, "adjuster");
  await page.goto("/adjusters");
  await expect(page.getByTestId("adjusters")).toHaveText("Adjusters only");
});

test("a gated page sends another role home", async ({ browser }) => {
  const page = await as(browser, "viewer");
  await page.goto("/adjusters");
  await expect(page.getByTestId("home")).toHaveText("Heex");
  await expect(page.getByTestId("adjusters")).toHaveCount(0);
});
