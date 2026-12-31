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
  // The api's author replaced this operation's route, so no form offers it.
  await expect(page.getByTestId("tickets-op-retitle")).toHaveCount(0);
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

test("the same write asked for on another visit is a new one", async ({ page }) => {
  const title = `Again ${Date.now()}`;
  let lost = 0;
  await page.route("**/api/tickets", async (route) => {
    if (route.request().method() !== "POST" || lost > 0) return route.continue();
    lost = (await route.fetch()).status();
    await route.abort("connectionreset");
  });
  await page.goto("/tickets");
  const create = async () => {
    await page.getByTestId("tickets-list-create").click();
    await page.getByTestId("tickets-new-input-title").fill(title);
    await page.getByTestId("tickets-new-submit").click();
  };
  await create();
  await expect(page.getByTestId("tickets-new-error")).toBeVisible();
  await page.goBack();
  await create();
  await expect(page).not.toHaveURL(/\/tickets\/new$/);
  const { items } = await (await page.request.get("/api/tickets?pageSize=100")).json();
  expect(items.filter((t: { title: string }) => t.title === title)).toHaveLength(2);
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

test("a page shows what an api read answers, through a handle or straight from the call", async ({
  page,
}) => {
  const id = await seat(page, "Stalls-one", 41);
  await seat(page, "Stalls-two", 41);
  await seat(page, "Circle", 42);
  // The server's answer is held back, so the page is first drawn without it.
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route(`**/api/seats/${id}`, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/seat-facts/${id}`);
  await expect(page.getByTestId("facts-waited")).toHaveText("loading");
  await expect(page.getByTestId("facts-count")).toHaveText("2");
  // The same read with another argument shows its own answer.
  await expect(page.getByTestId("facts-other-count")).toHaveText("1");
  await expect(page.getByTestId("facts-both")).toHaveText("1 of 2");
  await expect(page.getByTestId("facts-name")).toHaveCount(0);
  release();
  await expect(page.getByTestId("facts-name")).toHaveText("Stalls-one");
  await expect(page.getByTestId("facts-waited")).toHaveText("Stalls-one");
  await expect(page.getByTestId("facts-place")).toHaveText("back");
  await page.getByTestId("facts-pick").click();
  await expect(page.getByTestId("facts-picked")).toHaveText("Stalls-one");
});

test("a failed read behind a handle shows its message in the page's place", async ({ page }) => {
  await page.route("**/api/seats/*", (route) =>
    route.fulfill({ status: 404, json: { title: "Not Found", status: 404 } }),
  );
  await page.goto("/seat-facts/00000000-0000-4000-8000-000000000001");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("facts-count")).toHaveCount(0);
});

test("a list read through a handle shows its rows, its total and its empty text", async ({
  page,
}) => {
  await seat(page, "Gallery", 9);
  const total = (await (await page.request.get("/api/seats")).json()).total as number;
  await page.goto("/seat-handle");
  await expect(page.getByTestId("handle-list")).toContainText("Gallery");
  await expect(page.getByTestId("handle-total")).toHaveText(`${total} seats`);
  await expect(
    page.getByTestId("handle-table").locator("tbody tr").filter({ hasText: "Gallery" }),
  ).toHaveCount(1);

  await page.route("**/api/seats?*", (route) =>
    route.fulfill({ json: { items: [], page: 1, pageSize: 50, total: 0, totalPages: 0 } }),
  );
  await page.goto("/seat-handle");
  await expect(page.getByTestId("handle-list")).toHaveText("no seats");
  await expect(page.getByTestId("handle-table").locator("th").first()).toHaveText("Name");
});

test("a page reads the response record a route answers: one, a list, a page and a hand-written one", async ({
  page,
}) => {
  const id = await seat(page, "Balcony", 12);
  await page.goto(`/seat-records/${id}`);
  await expect(page.getByTestId("record-one")).toHaveText("Balcony");
  // The record leaves the row's id out; the route answers it all the same.
  await expect(page.getByTestId("record-list")).toHaveText(id);
  await expect(page.getByTestId("record-page").locator(`a[href="/seat-records/${id}"]`)).toHaveText(
    "Balcony",
  );
  await expect(page.getByTestId("note-label")).toHaveText("Balcony");
  // Each value element carries the test id the page gives it, an empty one too.
  await expect(page.getByTestId("note-price")).toHaveText(/12\.50/);
  await expect(page.getByTestId("note-at")).toContainText(String(new Date().getFullYear()));
  await expect(page.getByTestId("note-until")).toHaveText("—");
  await expect(page.getByTestId("note-block")).toHaveText("B");
  await expect(page.getByTestId("note-side")).toHaveText("left");
});

test("a page reads a money answer by a number in the path, and a lambda calls its actions", async ({
  page,
}) => {
  await page.goto("/seat-fees");
  await expect(page.getByTestId("fee-front")).toHaveText(/12\.75/);
  const picked = page.getByTestId("fee-picked");
  await page.getByTestId("fee-near").click();
  await expect(picked).toHaveText("near");
  await page.getByTestId("fee-next").click();
  await expect(picked).toHaveText("middle");
  await page.getByTestId("fee-next").click();
  await expect(picked).toHaveText("near");
  await page.getByTestId("fee-far").click();
  await expect(picked).toHaveText("far");
});

test("a striped table shades every other row, and a sticky one keeps its header in view", async ({
  page,
}) => {
  const table = page.getByTestId("seat-table");
  const rows = table.locator("tbody tr");
  const box = () =>
    table.evaluate((t) => {
      const b = t.parentElement!;
      const th = t.querySelector("th")!;
      return {
        tall: b.scrollHeight > b.clientHeight + 1,
        at: b.scrollTop,
        tab: b.tabIndex,
        header: getComputedStyle(th).position,
        // The header's distance from the top of the box, as shown.
        gap: Math.round(th.getBoundingClientRect().top - b.getBoundingClientRect().top),
      };
    });

  // A table no taller than the window has no box: Tab does not stop there.
  await page.setViewportSize({ width: 1280, height: 720 });
  await seat(page, "Row", 30);
  await page.goto("/seat-board");
  await expect(rows.first()).toBeVisible();
  expect(await box()).toMatchObject({ tall: false, tab: -1, header: "static" });

  for (let i = 0; i < 25; i++) await seat(page, `Row ${i}`, 30 + i);
  await page.goto("/seat-board");
  await expect.poll(() => rows.count()).toBeGreaterThan(20);
  await page.mouse.move(0, 0);
  const shade = (i: number) => rows.nth(i).evaluate((r) => getComputedStyle(r).backgroundColor);
  await expect.poll(() => shade(1)).not.toBe(await shade(0));
  expect(await shade(3)).toBe(await shade(1));

  // The keyboard reaches the box and scrolls it to its last row, and the
  // column names stay on top.
  await expect.poll(async () => (await box()).tab).toBe(0);
  await table.evaluate((t) => t.parentElement!.focus());
  await page.keyboard.press("End");
  await expect.poll(async () => (await box()).at).toBeGreaterThan(100);
  await expect(rows.last()).toBeInViewport();
  expect((await box()).gap).toBe(0);

  // A printed page and a phone show the whole table.
  await page.emulateMedia({ media: "print" });
  await expect.poll(box).toMatchObject({ tall: false, header: "static" });
  await page.emulateMedia({ media: "screen" });
  await page.setViewportSize({ width: 390, height: 720 });
  await expect.poll(box).toMatchObject({ tall: false, tab: -1, header: "static" });
});
