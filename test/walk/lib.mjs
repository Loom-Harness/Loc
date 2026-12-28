// What a walk script needs: a browser, a person signed in, and a log of what the
// page sent.  `test/walk/README.md` says what to do with them.
import { existsSync } from "node:fs";
import { chromium } from "playwright";

// The cloud container ships one browser, whatever version Playwright asks for.
const SHIPPED = "/opt/pw-browsers/chromium";
export const browser = await chromium.launch(existsSync(SHIPPED) ? { executablePath: SHIPPED } : {});

/** A browser of its own for one person: own cookies, time zone and language. */
export async function person(timezoneId = "Pacific/Auckland", locale = "en-NZ") {
  const context = await browser.newContext({ timezoneId, locale, viewport: { width: 1200, height: 900 } });
  context.setDefaultTimeout(5000);
  return context;
}

/** Sign `username` in through the emulated provider's page. */
export async function signIn(page, base, username) {
  await page.goto(`${base}/`);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.locator("input:visible:not([type=password])").first().fill(username);
  const password = page.locator("input[type=password]");
  if (await password.count()) await password.fill("x");
  await page.locator("button:visible, input[type=submit]:visible").first().click();
  await page.waitForURL((u) => u.href.startsWith(base));
  await page.locator("main").waitFor();
}

/** Print each write, each refusal and each script error of `page`. */
export function watch(page, name) {
  page.on("pageerror", (e) => console.log(name, "ERROR", e.message));
  page.on("response", (r) => {
    const method = r.request().method();
    if (method !== "GET" || r.status() >= 400) console.log(name, r.status(), method, new URL(r.url()).pathname);
  });
}

/** Answer requests that match `glob` only after `ms`. */
export const slow = (page, glob, ms) =>
  page.route(glob, async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue().catch(() => {});
  });

/** The server handles the first write that matches `glob`, and its answer is lost. */
export async function loseFirstAnswer(page, glob) {
  let lost = false;
  await page.route(glob, async (route) => {
    if (lost || route.request().method() === "GET") return route.continue();
    lost = true;
    await route.fetch();
    await route.abort("connectionreset");
  });
}

/** Come back to a tab: a read older than 5 s is read again. */
export const comeBack = (page) => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
