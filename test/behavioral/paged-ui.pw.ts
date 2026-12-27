// Runtime acceptance for the hand-written paged table.
//
// Copied into the GENERATED frontend's `e2e/` dir by `paged-ui.mjs` (as
// `paged-ui.spec.ts`) and run by the emitted Playwright config against the
// live one-origin stack — built React bundle + generated Hono backend on
// PGlite — after 1000 widgets have been seeded over the real HTTP surface.
//
// It is hand-authored rather than emitted because the property under test
// needs a thousand rows and a click: the DSL's `test e2e` has no loop, so it
// can only ever seed a handful of rows — never enough for a real second page.
//
// What it proves, on data rather than on emitted text:
//   - the first window is one PAGE, not the whole table;
//   - `Next` fetches rows the first window never contained (the
//     point of the pager: rows 21+ are reachable);
//   - the pager's page count comes from the server's `totalPages`;
//   - the sort a column header writes reaches the server as a FIELD and a
//     DIRECTION, not as a client-side reshuffle of the rows in hand.
//
// The seed runs `name` opposite to `rank` (name asc == rank desc), so a sort
// that arrived on the wrong column is caught rather than masked.

import { expect, test } from "./fixtures";

const PAGE_SIZE = 20;
const TOTAL = 1000;
const PAGES = TOTAL / PAGE_SIZE;

const rows = (page: import("@playwright/test").Page) => page.locator("table tbody tr");
const pager = (page: import("@playwright/test").Page) => page.getByTestId("pager");
/** Nth row's Rank cell (column 1 — Name is column 0). */
const rankAt = (page: import("@playwright/test").Page, i: number) =>
  rows(page).nth(i).locator("td").nth(1);
const nameAt = (page: import("@playwright/test").Page, i: number) =>
  rows(page).nth(i).locator("td").nth(0);

/** Sort by a column, waiting for the re-fetch to land on `expectedFirstRank`. */
async function sortBy(
  page: import("@playwright/test").Page,
  header: string,
  expectedFirstRank: number,
) {
  await page.getByRole("button", { name: new RegExp(`^${header}`) }).click();
  await expect(rankAt(page, 0)).toHaveText(String(expectedFirstRank));
}

test.beforeEach(async ({ page }, info) => {
  if (info.title.startsWith("a grid")) return;
  await page.goto("/widgets");
  // The rows arrive from the network; everything below is meaningless until
  // the first window has rendered.
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
});

test("the first window is one page of the seeded 1000, with a pager that says so", async ({
  page,
}) => {
  // Not 1000 rows, and not a silent 20 either — a page, labelled as one.
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  // The count is the SERVER's totalPages.  A client that divided the rows it
  // holds by the page size would say "Page 1 of 1".
  await expect(pager(page)).toContainText(`Page 1 of ${PAGES}`);
  await expect(page.getByRole("button", { name: "Prev" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
});

test("Next reaches rows the first window never contained", async ({ page }) => {
  await sortBy(page, "Rank", 0);
  await expect(rankAt(page, PAGE_SIZE - 1)).toHaveText(String(PAGE_SIZE - 1));

  await page.getByRole("button", { name: "Next" }).click();

  await expect(pager(page)).toContainText(`Page 2 of ${PAGES}`);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  // ranks 20..39 — the window that was unreachable before this shipped.
  await expect(rankAt(page, 0)).toHaveText(String(PAGE_SIZE));
  await expect(rankAt(page, PAGE_SIZE - 1)).toHaveText(String(2 * PAGE_SIZE - 1));

  // …and back, so the pager is navigation rather than a one-way ratchet.
  await page.getByRole("button", { name: "Prev" }).click();
  await expect(pager(page)).toContainText(`Page 1 of ${PAGES}`);
  await expect(rankAt(page, 0)).toHaveText("0");
});

test("the last page is reachable and the pager stops there", async ({ page }) => {
  await sortBy(page, "Rank", 0);
  // Page state lives in React, not in the URL, so the tail is reached the way
  // a user reaches it — one hop at a time.  Each hop asserts the new page
  // number BEFORE the next click: the click handler closes over `pageNum`, so
  // two clicks landing inside one render would both write the same value and
  // the walk would silently come up short.
  const next = page.getByRole("button", { name: "Next" });
  for (let i = 1; i < PAGES; i++) {
    await next.click();
    await expect(pager(page)).toContainText(`Page ${i + 1} of ${PAGES}`);
  }
  await expect(next).toBeDisabled();
  // rank 999 is the highest seeded value — the true tail, not a repeat of a
  // window the server clamped.
  await expect(rankAt(page, PAGE_SIZE - 1)).toHaveText(String(TOTAL - 1));
});

test("a column header sorts on the SERVER, by field and by direction", async ({ page }) => {
  // asc on rank → 0 first.
  await sortBy(page, "Rank", 0);
  // Clicking the same header again flips direction: 999 is on the far side of
  // the table from the rows in hand, so a client-side reversal of one window
  // could not produce it.
  await page.getByRole("button", { name: /^Rank/ }).click();
  await expect(rankAt(page, 0)).toHaveText(String(TOTAL - 1));

  // A DIFFERENT field.  `name` was seeded opposite to `rank`, so name-asc
  // must put the highest rank first — a server still ordering by `rank`
  // (or ignoring `sort` entirely) cannot produce this pair.
  await page.getByRole("button", { name: /^Name/ }).click();
  await expect(nameAt(page, 0)).toHaveText("w0000");
  await expect(rankAt(page, 0)).toHaveText(String(TOTAL - 1));
});

test("a paged handler's rows page beside its own parameter", async ({ page }) => {
  await page.goto("/ranked");
  // Ranks 950..999 pass the handler's `least: 950`: 50 rows, three pages.
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await expect(pager(page)).toContainText("Page 1 of 3");
  const seen = new Set(await rows(page).locator("td:first-child").allTextContents());
  const next = page.getByRole("button", { name: "Next" });
  for (const [i, count] of [
    [2, PAGE_SIZE],
    [3, 10],
  ] as const) {
    await next.click();
    await expect(pager(page)).toContainText(`Page ${i} of 3`);
    await expect(rows(page)).toHaveCount(count);
    for (const n of await rows(page).locator("td:first-child").allTextContents()) seen.add(n);
  }
  expect(seen.size).toBe(50);
  await expect(next).toBeDisabled();
});

test("a built-in enum value compares, and a badge takes any color", async ({ page }) => {
  await page.goto("/ranked");
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  // The seed alternates currencies, so either word alone would be a constant.
  await expect(rows(page).getByText("euro").first()).toBeVisible();
  await expect(rows(page).getByText("other").first()).toBeVisible();
  const [green, plain] = await Promise.all(
    ["badge-green", "badge-mauve"].map((id) =>
      page.getByTestId(id).evaluate((e) => getComputedStyle(e).backgroundColor),
    ),
  );
  expect(green).not.toBe(plain);
});

test("a grid sorts, filters and pages every row, not the first page of the list", async ({
  page,
}) => {
  await page.goto("/widget-grid");
  const grid = page.getByTestId("widget-grid");
  await expect(grid.locator("tbody tr")).toHaveCount(25);
  await expect(page.getByTestId("grid-total")).toHaveText(String(TOTAL));
  await expect(grid).toContainText(`Page 1 of ${TOTAL / 25}`);

  // A numeric column sorts highest first: rank 999 is on the far side of the
  // list from its first page, and rank 0 comes with the second click.
  const rank = grid.locator("tbody tr").first().locator("td").nth(1);
  const sort = grid.getByRole("button", { name: /^Rank/ });
  await sort.click();
  await expect(rank).toHaveText(String(TOTAL - 1));
  await sort.click();
  await expect(rank).toHaveText("0");

  // One row, from the far end of the list.
  await grid.locator("thead input").first().fill("w0500");
  await expect(grid.locator("tbody tr")).toHaveCount(1);
  await expect(rank).toHaveText("499");
});

test("a body that counts, filters or repeats the rows has every row", async ({ page }) => {
  await page.goto("/widget-count");
  await expect(page.getByTestId("count-all")).toHaveText(String(TOTAL));
  await expect(page.getByTestId("count-some")).toHaveText(String(TOTAL - 500));
  await expect(page.getByTestId("count-last")).toHaveText(`w0${TOTAL - 1}`);
});

test("a grid whose list fails on a later page says so, and shows no shorter table", async ({
  page,
}) => {
  await page.route(/\/api\/widgets\?.*page=2&/, (r) => r.fulfill({ status: 500, body: "{}" }));
  await page.goto("/widget-grid");
  await expect(page.getByText("The list could not be read")).toBeVisible();
  await expect(page.getByTestId("widget-grid")).toHaveCount(0);
});

test("a grid over a paged handler's read holds every row the read finds", async ({ page }) => {
  await page.goto("/ranked-grid");
  const grid = page.getByTestId("ranked-grid");
  // Ranks 100 to 999: 900 rows, two pages of the walk.
  await expect(grid).toContainText("Page 1 of 36");
  const rank = grid.locator("tbody tr").first().locator("td").nth(1);
  const sort = grid.getByRole("button", { name: /^Rank/ });
  await sort.click();
  await expect(rank).toHaveText(String(TOTAL - 1));
  await sort.click();
  await expect(rank).toHaveText("100");
});

test("a grid over a paged handler's read says so when a later page fails", async ({ page }) => {
  await page.route(/[?&]page=2(&|$)/, (r) => r.fulfill({ status: 500, body: "{}" }));
  await page.goto("/ranked-grid");
  await expect(page.getByText("The ranking could not be read")).toBeVisible();
  await expect(page.getByTestId("ranked-grid")).toHaveCount(0);
});
