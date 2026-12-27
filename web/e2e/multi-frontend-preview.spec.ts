// Every frontend of a system previews, each against the backend its
// `targets:` names — the React `backoffice`, and the Angular `ops`, Vue
// `shopfront` and SvelteKit `kiosk`, whose components the preview compiles in
// the browser.  In the four-frontends example `admin` serves the products and
// `storefront` the offers, so what a call from inside a preview answers tells
// which backend it reached: a preview that sent every frontend's calls to one
// backend would answer the other's route.  `admin` requires a signed-in caller,
// so its two apps are signed in through the playground's identity provider.
// Needs real internet, like runtime.spec.ts.

import { expect, type FrameLocator, type Page, test } from "./_test";
import {
  browserCanReachNetwork,
  recordAndGenerate,
  startFromExample,
  waitForBundle,
} from "./_helpers";

const preview = (page: Page): FrameLocator =>
  page.frameLocator('[data-testid="preview-iframe"]');

async function pickFrontend(page: Page, label: string): Promise<void> {
  await page.getByTestId("preview-frontend").click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await expect(page.getByTestId("preview-frontend")).toHaveValue(label);
}

/** The status of `GET <api><path>` sent from inside the preview, as the app's
 *  own fetches go. */
async function status(page: Page, path: string): Promise<number> {
  const handle = await page.locator('[data-testid="preview-iframe"]').elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error("no preview frame");
  return frame.evaluate(async (p) => {
    const base = (window as unknown as { __APP_API_BASE__: string }).__APP_API_BASE__;
    return (await fetch(`${base}${p}`, { credentials: "include" })).status;
  }, path);
}

/** The app is mounted on its landing page, past its sign-in screen when its
 *  backend asks for one. */
async function expectMounted(page: Page, heading: string, signIn: boolean): Promise<void> {
  const app = preview(page);
  if (signIn) {
    const landed = app.getByRole("heading", { name: heading });
    const button = app.getByRole("button", { name: "Sign in" });
    await expect(landed.or(button).first()).toBeVisible({ timeout: 60_000 });
    if (await button.isVisible()) {
      await button.click();
      await app.getByTestId("loom-idp-persona-demo-admin").click();
    }
  }
  await expect(app.getByRole("heading", { name: heading })).toBeVisible({ timeout: 60_000 });
}

test("every frontend: the picker previews each against its own backend", async ({ page }) => {
  await page.goto("/");
  await startFromExample(page, /Four frontends/);

  if (!(await browserCanReachNetwork(page))) {
    test.skip(true, "browser cannot reach the npm registry from this environment");
  }

  await test.step("Generate, bundle the frontends, boot both backends", async () => {
    await recordAndGenerate(page);
    await page.getByTestId("btn-bundle").click();
    await waitForBundle(page);
    await page.getByTestId("devtools-tab-backend").click();
    await page.getByTestId("btn-boot").click();
    await expect(page.getByTestId("backend-status")).toHaveText("booted", { timeout: 600_000 });
  });

  await test.step("backoffice (React) → admin", async () => {
    await expect(page.getByTestId("preview-frontend")).toHaveValue("backoffice → admin");
    await expectMounted(page, "Back office", true);
    expect(await status(page, "/products")).toBe(200);
    expect(await status(page, "/offers")).toBe(404);
  });

  await test.step("ops (Angular) → admin", async () => {
    await pickFrontend(page, "ops → admin");
    await expectMounted(page, "Operations", true);
    expect(await status(page, "/products")).toBe(200);
    expect(await status(page, "/offers")).toBe(404);
  });

  await test.step("shopfront (Vue) → storefront", async () => {
    await pickFrontend(page, "shopfront → storefront");
    await expectMounted(page, "Shop", false);
    expect(await status(page, "/offers")).toBe(200);
    expect(await status(page, "/products")).toBe(404);
  });

  await test.step("kiosk (SvelteKit) → storefront", async () => {
    await pickFrontend(page, "kiosk → storefront");
    await expectMounted(page, "Kiosk", false);
    expect(await status(page, "/offers")).toBe(200);
    expect(await status(page, "/products")).toBe(404);
  });
});
