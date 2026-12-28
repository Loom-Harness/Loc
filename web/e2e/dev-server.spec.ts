// The playground under `npm run dev`, where nothing is bundled the way
// `vite build` bundles it.  Monaco's services are module singletons, so a
// package served twice, or a question to Monaco before they are up, leaves the
// Source pane blank with a working production build beside it.
//
// Starts its own dev server, with a cold dependency cache as on a first run.

import { type ChildProcess, spawn } from "node:child_process";
import { expect, test } from "./_test";
import { fatalConsoleErrors, waitForPlaygroundReady } from "./_helpers";

const PORT = 5198;
const URL = `http://127.0.0.1:${PORT}/`;
let server: ChildProcess;

test.beforeAll(async () => {
  server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort", "--force"], {
    stdio: "ignore",
    detached: true,
  });
  await expect
    .poll(() => fetch(URL).then((r) => r.ok, () => false), { timeout: 60_000 })
    .toBe(true);
});

test.afterAll(() => {
  if (server.pid !== undefined) process.kill(-server.pid);
});

test("the dev server shows the source, highlighted, with live diagnostics", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  // Vite reloads the page when it finds a dependency its pre-bundle list
  // misses: the list must be whole, so the page loads only when this spec asks.
  let loads = 0;
  page.on("load", () => loads++);

  // The second load finds every module in the browser's cache, so they are
  // evaluated in another order.
  for (const load of ["first", "second"]) {
    await page.goto(URL);
    await waitForPlaygroundReady(page);
    const lines = page.locator(".monaco-editor .view-lines .view-line");
    await expect(lines.first(), `${load} load`).toBeVisible();
    expect(await lines.allInnerTexts(), `${load} load`).not.toEqual([]);
    // A keyword and the text around it differ in colour once the grammar runs.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Set(
              [...document.querySelectorAll(".monaco-editor .view-line span span")].map(
                (e) => getComputedStyle(e).color,
              ),
            ).size,
        ),
      )
      .toBeGreaterThan(2);
  }
  expect(fatalConsoleErrors(errors), "console errors").toEqual([]);

  // The language server answers: an unknown word is underlined.
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("nonsense here\n");
  await expect(page.locator(".monaco-editor .squiggly-error").first()).toBeVisible();
  expect(loads, "page loads").toBe(2);
});
