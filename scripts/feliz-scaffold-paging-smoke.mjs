// Feliz list paging smoke — drives the list page of the CRUD-shaped app and
// asserts that its pager follows the rows the page holds.
//
// The table is paged in the browser over page state, so the window and the page
// count are both recomputed from the rows on every render.  What this guards is
// a pager that captured either one: the rows GROW while a later page is shown,
// which must raise the count and refill the page without moving it.  It also
// asserts that the app sends no list request, since its pages name no api.
import { chromium } from "playwright";

const BASE = process.env.SMOKE_URL ?? "http://localhost:4175/";
const browser = await chromium.launch(
  process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM } : {},
);
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).split("\n")[0]));

const eq = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want))
    throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

/** Every request to the products api the app has issued. */
const requests = [];
page.on("request", (r) => {
  if (/\/api\/products/.test(r.url())) requests.push(r.url());
});

const rows = () =>
  page.locator('[data-testid="products-list"] tbody tr td:first-child').allTextContents();

try {
  // The auth gate probes the session; the preview server's SPA fallback would
  // answer with HTML, so answer it explicitly.
  await page.route("**/api/auth/me", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: "u1", role: "admin" }),
    }),
  );

  await page.goto(`${BASE}products`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Products" }).waitFor({ timeout: 10000 });
  const add = page.getByRole("button", { name: "Add three" });
  const next = page.getByRole("button", { name: "Next" });

  // 1. No rows: one page.
  await page.getByText("Page 1 of 1").waitFor({ timeout: 10000 });

  // 2. Three rows at two a page: the count comes off the rows.
  await add.click();
  await page.getByText("Page 1 of 2").waitFor();
  eq(await rows(), ["Item A", "Item B"], "page 1");
  await next.click();
  await page.getByText("Page 2 of 2").waitFor();
  eq(await rows(), ["Item C"], "page 2, half full");

  // 3. Three more while page 2 is shown: it stays, fills up, and a page follows.
  await add.click();
  await page.getByText("Page 2 of 3").waitFor();
  eq(await rows(), ["Item C", "Item A"], "page 2, refilled");
  await next.click();
  await page.getByText("Page 3 of 3").waitFor();
  eq(await rows(), ["Item B", "Item C"], "page 3");
  if (!(await next.isDisabled())) throw new Error("Next should be disabled on the last page");

  // 4. Prev walks back.
  await page.getByRole("button", { name: "Prev" }).click();
  await page.getByText("Page 2 of 3").waitFor();

  eq(requests, [], "requests to the products api");
  if (errors.length > 0) throw new Error(`page errors: ${errors.join(" | ")}`);
  console.log("feliz list paging smoke OK");
} catch (e) {
  // Report what the PAGE said before re-throwing.  The collected `errors` are
  // otherwise only printed by the check at the end of the happy path, so a
  // failure before it (in practice a `locator.waitFor` timeout, the normal shape
  // when the page rendered nothing) would lose them, and CI would report
  // "waiting for getByText(...)" with no cause.
  if (errors.length > 0) {
    e.message += `\n  page errors collected before the failure:\n    ${errors.join("\n    ")}`;
  }
  throw e;
} finally {
  await browser.close();
}
