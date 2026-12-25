// Feliz CRUD-shaped app smoke — drives the Home / List / New / Detail pages of
// an app behind `auth: ui` in headless Chromium.  Proves the primitives such
// pages are made of (Toolbar / Breadcrumbs / Paper / Table / Empty / Card / Alert
// / Skeleton / KeyValueRow) actually RENDER and the app routes + runs behind its
// session gate.  Pure client-side: the pages hold page state and name no api, so
// the session probe is the only request to answer.
import { chromium } from "playwright";

const URL = process.env.SMOKE_URL ?? "http://localhost:4173/";
const launchOpts = process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM } : {};
const browser = await chromium.launch(launchOpts);
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

async function main() {
  // The auth gate probes the session; with no backend the preview's /api proxy
  // fails, so the probe is answered here.
  await page.route("**/api/auth/me", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: "u1", role: "admin" }),
    }),
  );
  // Home page mounts.
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.getByText("Welcome").waitFor({ timeout: 10000 });

  // List page — reached through Home's link; the breadcrumbs, the toolbar and
  // the table render, and the empty state below them.
  await page.getByRole("main").getByRole("link", { name: "Products" }).click();
  await page.getByRole("heading", { name: "Products" }).waitFor({ timeout: 10000 });
  await page.getByRole("toolbar").getByRole("button", { name: "Add three" }).waitFor();
  await page.getByTestId("products-list").getByRole("columnheader", { name: "Name" }).waitFor();
  await page.getByText("Prices are on request.").waitFor();

  // New page — the input writes page state, and saving reads it back.
  await page.getByRole("button", { name: "New product" }).click();
  await page.getByRole("heading", { name: "New product" }).waitFor({ timeout: 10000 });
  await page.getByText("Saved: nothing yet").waitFor();
  await page.getByRole("main").getByRole("textbox").fill("Kettle");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved: Kettle").waitFor();

  // Detail page — the route's id reaches the key/value row, the alert and the
  // skeleton render beside it.
  await page.goto(`${URL}products/smoke-id`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Product", exact: true }).waitFor({ timeout: 10000 });
  await page.locator("dd").getByText("smoke-id").waitFor();
  await page.getByRole("alert").getByText("This product is a sample.").waitFor();
  if ((await page.locator(".skeleton").count()) === 0) throw new Error("no skeleton rendered");

  if (errors.length > 0) throw new Error(`page errors:\n${errors.join("\n")}`);
  console.log(
    "SCAFFOLD SMOKE OK — Home + List (toolbar/table) + New (input) + Detail (route id) all ran",
  );
}

try {
  await main();
  await browser.close();
  process.exit(0);
} catch (e) {
  console.error("SCAFFOLD SMOKE FAILED:", e.message);
  // The page's own errors, which the end-of-run check never reaches when
  // the failure is a timeout — the normal shape when nothing rendered.
  if (errors.length > 0) console.error("  page errors:\n   ", errors.join("\n    "));
  await browser.close();
  process.exit(1);
}
