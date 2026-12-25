// Gate for D-HEEX-I18N-FORMAT, D-I18N-ATTR, D-I18N-HEEX-ICU (docs/decisions).
// The Phoenix translated-locale leg: the rendered LiveView under `fr-FR`.
//
// `run-heex-ui.mjs i18n` copies this in as `heex-i18n.spec.ts` beside the
// emitted page objects and runs it against the booted Phoenix app.  The
// generator-level tests pin the emitted `pgettext` / `icu` / `format_date`
// calls; they cannot say the French sentence reaches a screen — a catalog key
// the `.po` lacks, a CLDR locale the backend did not compile, a Decimal the ICU
// step rejects, or a `Calendar.strftime` left in place all emit and compile
// fine and render English or ISO.  So every probe reads the TRANSLATED text off
// the DOM.

import { expect, test } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://127.0.0.1:4111";

/** Replace the no-break / narrow no-break spaces CLDR puts between a number and
 *  its currency sign with a plain space, so the assertions read naturally. */
const plain = (s: string): string => s.replace(/[  ]/g, " ");

/** Poll a cheap GET until it answers 2xx — a freshly booted server can reset the
 *  first connection (`SocketError: other side closed`) before it is warm. */
async function waitReady(path: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}${path}`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = String((e as Error)?.cause ?? e);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `server not ready: GET ${path} did not return 2xx within ${timeoutMs}ms (last: ${last})`,
  );
}

test.beforeAll(async () => {
  await waitReady("/api/invoices");
});

test.describe("fr-FR", () => {
  test.use({ locale: "fr-FR" });

  test("the titled page's nav link reads the fr catalog", async ({ page }) => {
    await page.goto(`${BASE}/price`);
    const nav = page.getByTestId("sidebar");
    await expect(nav.getByRole("link", { name: "Tarifs" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Pricing" })).toHaveCount(0);
  });

  test("an ICU money hole renders the amount in French currency format", async ({ page }) => {
    await page.goto(`${BASE}/bill`);
    await expect(page.locator("body")).toContainText("Montant total", { timeout: 15_000 });
    expect(plain(await page.locator("body").innerText())).toContain("Montant total : 12,50 €");
  });
});

test.describe("en-US control", () => {
  test.use({ locale: "en-US" });

  test("the same page under en-US keeps the source language", async ({ page }) => {
    await page.goto(`${BASE}/bill`);
    await expect(page.locator("body")).toContainText("Total", { timeout: 15_000 });
    const body = plain(await page.locator("body").innerText());
    expect(body).toContain("Total €12.50");
    expect(body).not.toContain("Montant total");
  });
});
