// A page that reads an api route renders what the route answers.
//
// Copied into the GENERATED frontend's `e2e/` dir by `route-read-ui.mjs` (as
// `route-read-ui.spec.ts`) and run against the one-origin stack.  The fixture
// is `route-read-ui.ddd`: the Detail page's History section reads
// `DeskApi.getTicketHistory(id: id)` and Home reads `DeskApi.getTicketTotals()`.
//
// Hand-authored because the page objects the `test e2e` DSL emits cover an
// aggregate's operations, not what a page renders from a route.

import { expect, test } from "./fixtures";

// Both tests create a ticket in the one database, and "Home" compares a page
// against a count read beforehand, so they run one after the other.
test.describe.configure({ mode: "serial" });

test("the Detail page renders the history its route answers", async ({ page }) => {
  const created = await page.request.post("/api/tickets", { data: { title: "Printer" } });
  expect(created.ok()).toBe(true);
  const id = (await created.json()).id as string;
  expect((await page.request.post(`/api/tickets/${id}/close`, { data: {} })).ok()).toBe(true);

  const asked: string[] = [];
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.endsWith("/history")) asked.push(pathname);
  });
  await page.goto(`/tickets/${id}`);
  await expect(page.getByTestId("tickets-detail-history-timeline")).toBeVisible();
  // The page reads the route at its path, once the id is known.
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((p) => p.endsWith(`/tickets/${id}/history`))).toBe(true);
});

test("an operation on the page refetches the history it reads from a route", async ({ page }) => {
  const created = await page.request.post("/api/tickets", { data: { title: "Plotter" } });
  const id = (await created.json()).id as string;

  await page.goto(`/tickets/${id}`);
  const entries = page.getByTestId("tickets-detail-history-timeline").locator("li");
  await expect(entries).toHaveCount(1);
  await page.getByTestId("tickets-op-close").click();
  await page.getByTestId("tickets-op-close-submit").click();
  // Without a reload: the write invalidates the route read.
  await expect(entries).toHaveCount(2);
});

test("Home renders the KPI row its route answers", async ({ page }) => {
  const created = await page.request.post("/api/tickets", { data: { title: "Scanner" } });
  expect(created.ok()).toBe(true);
  // The tests share one database, so the row count is whatever the list answers.
  const total = (await (await page.request.get("/api/tickets")).json()).total as number;
  await page.goto("/");
  await expect(page.getByTestId("ticket-totals")).toContainText(`Tickets${total}`);
});

test("each submit attempt names itself with its own Idempotency-Key", async ({ page }) => {
  const keys: (string | undefined)[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/api/tickets")) {
      keys.push(r.headers()["idempotency-key"]);
    }
  });
  for (const title of ["Router", "Router"]) {
    await page.goto("/tickets/new");
    await page.getByTestId("tickets-new-input-title").fill(title);
    await page.getByTestId("tickets-new-submit").click();
    await expect(page).not.toHaveURL(/\/tickets\/new$/);
  }
  expect(keys).toHaveLength(2);
  expect(keys.every((k) => (k?.length ?? 0) >= 16)).toBe(true);
  expect(keys[0]).not.toBe(keys[1]);
});

test("pressing Create again after a lost answer saves the record once", async ({ page }) => {
  const title = `Lost ${Date.now()}`;
  let lost = 0;
  await page.route("**/api/tickets", async (route) => {
    if (route.request().method() !== "POST" || lost > 0) return route.continue();
    // The server saves it, and the connection breaks before the answer arrives.
    lost = (await route.fetch()).status();
    await route.abort("connectionreset");
  });
  await page.goto("/tickets/new");
  await page.getByTestId("tickets-new-input-title").fill(title);
  await page.getByTestId("tickets-new-submit").click();
  await expect(page.getByTestId("tickets-new-error")).toBeVisible();
  expect(lost).toBe(201);
  await page.getByTestId("tickets-new-submit").click();
  await expect(page).not.toHaveURL(/\/tickets\/new$/);
  const { items } = await (await page.request.get("/api/tickets?pageSize=100")).json();
  expect(items.filter((t: { title: string }) => t.title === title)).toHaveLength(1);
});

test("a slow save leaves the user on the page they moved on to", async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/tickets", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.goto("/tickets/new");
  await page.getByTestId("tickets-new-input-title").fill("Slow");
  await page.getByTestId("tickets-new-submit").click();
  // Away and back to a fresh form while the first one saves.
  await page.getByRole("link", { name: "Tickets", exact: true }).first().click();
  await page.getByTestId("tickets-list-create").click();
  await page.getByTestId("tickets-new-input-title").fill("Half typed");
  answer();
  await expect(page.getByText("Ticket created")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/tickets\/new$/);
  await expect(page.getByTestId("tickets-new-input-title")).toHaveValue("Half typed");
});

test("an unwritten hand-written component renders a placeholder listing its props", async ({
  page,
}) => {
  await page.goto("/priority");
  const stub = page.getByTestId("extern-PriorityBadge");
  await expect(stub).toContainText("PriorityBadge is not written yet.");
  await expect(stub.locator("li")).toHaveText(["score: int", "label: string?"]);
});
