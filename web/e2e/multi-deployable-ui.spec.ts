// The multi-deployable Runtime/Output surfaces: per-deployable status rows,
// the HTTP console's deployable picker, the SQL console's and Reset's database
// picker, and per-deployable log tagging + filter.  Two Node backends (the
// cross-deployable example), each on a database of its own, so a table created
// in one database must not show in the other.  Needs real internet, like
// cross-deployable-runtime.spec.ts.

import { expect, type Page, test } from "./_test";
import {
  browserCanReachNetwork,
  pgliteStarts,
  recordAndGenerate,
  startFromExample,
  waitForBundle,
} from "./_helpers";

async function pick(page: Page, testid: string, option: string): Promise<void> {
  await page.getByTestId(testid).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(page.getByTestId(testid)).toHaveValue(option);
}

async function sql(page: Page, statement: string): Promise<void> {
  await page.getByTestId("sql-input").fill(statement);
  await page.getByTestId("btn-run-sql").click();
}

test("two deployables, two databases: pickers, status rows and tagged logs", async ({ page }) => {
  await page.goto("/");
  await startFromExample(page, /Cross-deployable call/);

  if (!(await browserCanReachNetwork(page))) {
    test.skip(true, "browser cannot reach the npm registry from this environment");
  }

  await test.step("Generate, bundle", async () => {
    await recordAndGenerate(page);
    await page.getByTestId("btn-bundle").click();
    await waitForBundle(page);
  });

  await test.step("Before boot: every deployable listed, none booted", async () => {
    await page.getByTestId("devtools-tab-backend").click();
    for (const slug of ["orders_svc", "shipping_svc"]) {
      await expect(page.getByTestId(`deployable-state-${slug}`)).toHaveText("not booted");
    }
  });

  await test.step("Boot: per-deployable status with database and emulated markers", async () => {
    await page.getByTestId("btn-boot").click();
    await expect(page.getByTestId("backend-status")).toHaveText("booted", { timeout: 600_000 });
    await expect(page.getByTestId("deployable-state-orders_svc")).toHaveText("booted");
    await expect(page.getByTestId("deployable-state-shipping_svc")).toHaveText("booted");
    await expect(page.getByTestId("deployable-storage-orders_svc")).toHaveText("database orders_svc");
    await expect(page.getByTestId("deployable-storage-shipping_svc")).toHaveText("database shipping_svc");
    await expect(page.getByTestId("deployable-emulated-orders_svc")).toBeVisible();
    await expect(page.getByTestId("deployable-emulated-shipping_svc")).toBeVisible();
  });

  await test.step("HTTP console: the caption follows the picked deployable", async () => {
    await expect(page.getByTestId("req-target")).toHaveValue("orders_svc");
    await expect(page.getByTestId("req-target-caption")).toContainText("Sends to orders_svc · database orders_svc");
    await pick(page, "req-target", "shipping_svc");
    await expect(page.getByTestId("req-target-caption")).toContainText("Sends to shipping_svc · database shipping_svc");
    await expect(page.getByTestId("req-target-caption")).not.toContainText("default");
    // The endpoint list is re-read from the picked deployable's own spec.
    await expect(page.getByTestId("req-endpoint")).toHaveValue("");
    await page.getByTestId("req-endpoint").click();
    await expect(page.getByRole("option", { name: /^GET \/(api\/)?shipments$/ })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("Requests to each deployable tag the Output log with it", async () => {
    for (const slug of ["orders_svc", "shipping_svc"]) {
      await pick(page, "req-target", slug);
      await page.getByTestId("btn-send").click();
      await expect(page.getByTestId("resp-status")).toBeVisible({ timeout: 30_000 });
    }
    await page.getByTestId("devtools-tab-output").click();
    await page.getByTestId("output-stream-select").click();
    await page.getByRole("option", { name: "Runtime logs", exact: true }).click();
    const log = page.getByTestId("output-backend-log");
    await expect(log.locator('[data-source="orders_svc"]').first()).toBeVisible();
    await expect(log.locator('[data-source="shipping_svc"]').first()).toBeVisible();

    await pick(page, "output-backend-log-source", "shipping_svc");
    await expect(log.locator('[data-source="shipping_svc"]').first()).toBeVisible();
    await expect(log.locator('[data-source="orders_svc"]')).toHaveCount(0);
  });

  await test.step("SQL console: the database picker chooses the database", async () => {
    await page.getByTestId("devtools-tab-backend").click();
    await page.getByTestId("runtime-subview").getByText("Database").click();
    await expect(page.getByTestId("db-target")).toHaveValue("orders_svc");
    await sql(page, "SELECT current_schema() AS s");
    await expect(page.getByTestId("sql-result")).toBeVisible({ timeout: 30_000 });
    // Two databases: a table created in one is absent from the other.
    await sql(page, "CREATE TABLE only_in_orders (id int)");
    await expect(page.getByTestId("sql-error")).toHaveCount(0);
    await pick(page, "db-target", "shipping_svc");
    await sql(page, "SELECT * FROM only_in_orders");
    await expect(page.getByTestId("sql-error")).toContainText(/only_in_orders/, { timeout: 30_000 });
    await pick(page, "db-target", "orders_svc");
    await sql(page, "SELECT * FROM only_in_orders");
    await expect(page.getByTestId("sql-result")).toBeVisible({ timeout: 30_000 });
  });

  await test.step("Both databases started from the seeded PGlite snapshot", async () => {
    expect((await pgliteStarts(page)).sort()).toEqual(["orders_svc: snapshot", "shipping_svc: snapshot"]);
  });

  await test.step("Reset acts on the picked database only", async () => {
    await pick(page, "db-target", "shipping_svc");
    // An ad-hoc table in the snapshot-started shipping_svc database, which Reset must drop.
    await sql(page, "CREATE TABLE only_in_shipping (id int)");
    await expect(page.getByTestId("sql-error")).toHaveCount(0);
    await expect(page.getByText("Reset acts on database shipping_svc only.")).toBeVisible();
    await page.getByTestId("btn-wipe").click();
    await page.getByRole("button", { name: "Yes, clear all rows" }).click();
    // Reset leaves shipping_svc with the recorded schema only…
    await sql(page, "SELECT * FROM only_in_shipping");
    await expect(page.getByTestId("sql-error")).toContainText(/only_in_shipping/, { timeout: 30_000 });
    // …while orders_svc's ad-hoc table survives a Reset of shipping_svc.
    await pick(page, "db-target", "orders_svc");
    await sql(page, "SELECT * FROM only_in_orders");
    await expect(page.getByTestId("sql-result")).toBeVisible({ timeout: 30_000 });
  });
});
