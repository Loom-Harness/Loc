// Auto-generated smoke spec.
import type { Page, Request } from "@playwright/test";
import { test, expect } from "./fixtures";

/** Reads the api calls of the page that were refused as signed out or failed,
 *  once none is under way. */
function failedCalls(page: Page): () => Promise<string[]> {
  const failed: string[] = [];
  let open = 0;
  const counts = (r: Request) =>
    r.resourceType() !== "eventsource" && /\/api\/(?!auth\/)/.test(new URL(r.url()).pathname);
  page.on("request", (r) => {
    if (counts(r)) open += 1;
  });
  page.on("requestfailed", (r) => {
    if (counts(r)) open -= 1;
  });
  page.on("requestfinished", (r) => {
    if (counts(r)) open -= 1;
  });
  page.on("response", (r) => {
    const refused = r.status() === 401 || r.status() >= 500;
    const own = (r.headers()["content-type"] ?? "").includes("json");
    if (refused && own && counts(r.request()))
      failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return async () => {
    await expect.poll(() => open).toBe(0);
    return failed;
  };
}

test("ProductList loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/products");
  await expect(page).toHaveURL(new RegExp("/products$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("ProductNew loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/products/new");
  await expect(page).toHaveURL(new RegExp("/products/new$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("OrderList loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/orders");
  await expect(page).toHaveURL(new RegExp("/orders$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("OrderNew loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/orders/new");
  await expect(page).toHaveURL(new RegExp("/orders/new$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("PlaceOrderWorkflow loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/workflows/place_order");
  await expect(page).toHaveURL(new RegExp("/workflows/place_order$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("CustomerList loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/customers");
  await expect(page).toHaveURL(new RegExp("/customers$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("CustomerNew loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/customers/new");
  await expect(page).toHaveURL(new RegExp("/customers/new$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("Home loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/");
  await expect(page).toHaveURL(new RegExp("/$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});

test("WorkflowsIndex loads", async ({ page }) => {
  const failed = failedCalls(page);
  await page.goto("/workflows");
  await expect(page).toHaveURL(new RegExp("/workflows$"));
  // The route's lazy page chunk has loaded (its Suspense fallback is gone).
  await expect(page.getByTestId("route-loading")).toHaveCount(0);
  // The app mounted rather than crashing into its root error boundary.
  await expect(page.getByTestId("app-error")).toHaveCount(0);
  // The backend answered every call of the page.
  expect(await failed()).toEqual([]);
});
