// The Dropdown menu button, driven by keyboard: Enter opens it and moves focus
// into the `role="menu"`, Escape closes it and returns focus to the trigger,
// and a click outside closes it.  Copied into the generated frontend's `e2e/`
// dir by `dropdown-ui.mjs` (as `dropdown-ui.spec.ts`).

import { expect, test } from "./fixtures";

test("Enter opens the menu with focus inside; Escape closes and returns focus", async ({
  page,
}) => {
  await page.goto("/menu");
  const trigger = page.getByTestId("account-menu");
  await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const menu = page.getByRole("menu", { name: "Account menu" });
  await expect(menu).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="menu"]')))
    .toBe(true);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
});

test("ArrowDown on the trigger opens the menu", async ({ page }) => {
  await page.goto("/menu");
  const trigger = page.getByTestId("account-menu");
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("menu", { name: "Account menu" })).toBeVisible();
});

test("a click outside closes the menu", async ({ page }) => {
  await page.goto("/menu");
  const trigger = page.getByTestId("account-menu");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Account menu" });
  await expect(menu).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});
