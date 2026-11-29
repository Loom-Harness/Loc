// The shell-parity gate's LiveView leg: load the rendered root page and dump
// its ARIA snapshot where run-shell-parity.mjs reads it.  The landmark judgement
// (normalise, golden, waivers) happens there, so every target is judged by the
// same code.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("the shell renders and its ARIA snapshot is captured", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main, [role=main]").first()).toBeVisible();
  const out = process.env.LOOM_SHELL_PARITY_OUT;
  if (!out) throw new Error("LOOM_SHELL_PARITY_OUT is not set");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "heex.aria.yml"), await page.locator("body").ariaSnapshot());
});
