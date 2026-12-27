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

test("an unwritten hand-written component renders a placeholder listing its props", async ({
  page,
}) => {
  await page.goto("/priority");
  const stub = page.getByTestId("extern-PriorityBadge");
  await expect(stub).toContainText("PriorityBadge is not written yet.");
  await expect(stub.locator("li")).toHaveText(["score: int", "label: string?"]);
});

/** Create a seat through the api and answer its id. */
async function seat(page: import("@playwright/test").Page, name: string, row: number) {
  const created = await page.request.post("/api/seats", { data: { name, row } });
  expect(created.ok()).toBe(true);
  return (await created.json()).id as string;
}

test("a create form posts to a hand-written route", async ({ page }) => {
  await page.goto("/seat-new");
  await page.getByTestId("seat-new-input-name").fill("Balcony");
  await page.getByTestId("seat-new-input-row").fill("7");
  const answered = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/seats",
  );
  await page.getByTestId("seat-new-submit").click();
  expect((await answered).ok()).toBe(true);
  const stored = await (await page.request.get("/api/seats")).json();
  expect(stored.items).toContainEqual(expect.objectContaining({ name: "Balcony", row: 7 }));
});

test("a match over a hand-written route tells its answer from the context's error", async ({
  page,
}) => {
  const back = await seat(page, "Back", 3);
  await page.goto(`/seat/${back}`);
  await page.getByTestId("seat-claim").click();
  await expect(page.getByTestId("seat-outcome")).toHaveText("claimed");

  const front = await seat(page, "Front", 0);
  await page.goto(`/seat/${front}`);
  await page.getByTestId("seat-claim").click();
  await expect(page.getByTestId("seat-outcome")).toHaveText("front row is kept");
});

test("an action navigates to an address built at run time", async ({ page }) => {
  const id = await seat(page, "Aisle", 1);
  await page.goto("/seat-board");
  await page.getByTestId("seat-chosen").fill(id);
  await page.getByTestId("seat-by-text").click();
  await expect(page).toHaveURL(new RegExp(`/seat/${id}$`));

  await page.goto("/seat-board");
  await page.getByTestId("seat-by-state").click();
  await expect(page).toHaveURL(/\/priority$/);
});

test("a read written straight into rows shows its rows, a match in a cell its elements", async ({
  page,
}) => {
  await seat(page, "Loge-front", 0);
  await seat(page, "Loge-far", 5);
  await page.goto("/seat-board");
  const cells = (testid: string, name: string) =>
    page.getByTestId(testid).locator("tbody tr").filter({ hasText: name }).locator("td");
  await expect(cells("seat-table", "Loge-front")).toHaveText(["Loge-front", "front", "near"]);
  await expect(cells("seat-table", "Loge-far")).toHaveText(["Loge-far", "back", "far"]);
  await expect(cells("seat-grid", "Loge-front")).toHaveText(["Loge-front", "front", "1"]);
  await expect(cells("seat-grid", "Loge-far")).toHaveText(["Loge-far", "back", "6"]);
  await expect(page.getByTestId("seat-list")).toContainText("Loge-far");
});
