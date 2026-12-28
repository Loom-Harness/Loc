// The browser half of `reopened-dialog-ui.ddd`: what an operation dialog holds
// each time it opens, and what a save sends when the record changed meanwhile.

const json = { "content-type": "application/json" };

/** Returns the reasons the probe failed, empty when it passed. */
export async function reopenedDialogProbe(browser, origin) {
  const why = [];
  const page = await browser.newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));

  const { id } = await (
    await page.request.post(`${origin}/api/invoices`, {
      data: { number: "INV-1", customer: "Ann", pieces: 1 },
    })
  ).json();
  const read = async () => (await page.request.get(`${origin}/api/invoices/${id}`)).json();
  const expect = (what, got, want) => {
    if (got !== want) why.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const input = (op, field) => page.getByTestId(`invoices-op-${op}-input-${field}`);
  const open = async (op) => {
    await page.getByTestId(`invoices-op-${op}`).click();
    await page.getByTestId(`invoices-op-${op}-form`).waitFor();
  };
  const dismiss = async (op) => {
    if ((await page.getByTestId(`invoices-op-${op}-form`).count()) > 0) await page.keyboard.press("Escape");
    await page.getByTestId(`invoices-op-${op}-form`).waitFor({ state: "detached" });
  };
  /** Press the dialog's button and wait until it closes on the saved record. */
  const save = async (op) => {
    await page.getByTestId(`invoices-op-${op}-submit`).click();
    await page.getByTestId(`invoices-op-${op}-form`).waitFor({ state: "detached", timeout: 10_000 });
  };

  await page.goto(`${origin}/invoices/${id}`);

  // An operation, then an update that touches another field.
  await open("move");
  await input("move", "to").fill("Bob");
  await save("move");
  await page.getByTestId("invoices-detail-customer").getByText("Bob").waitFor();
  await open("update");
  expect("Update after Move holds the customer", await input("update", "customer").inputValue(), "Bob");
  await input("update", "number").fill("INV-2");
  await save("update");
  const moved = await read();
  expect("the customer after both", moved.customer, "Bob");
  expect("the number after both", moved.number, "INV-2");

  // A cancelled edit is gone.
  await page.getByTestId("invoices-detail-number").getByText("INV-2").waitFor();
  await open("update");
  await input("update", "number").fill("CANCELLED");
  await dismiss("update");
  await open("update");
  expect("Update after Cancel holds the number", await input("update", "number").inputValue(), "INV-2");
  await dismiss("update");

  // A second line starts empty.
  await open("addLine");
  await input("addLine", "what").fill("first");
  await save("addLine");
  await open("addLine");
  expect("a second Add Line holds", await input("addLine", "what").inputValue(), "");
  await dismiss("addLine");
  await page.getByText("first", { exact: true }).waitFor();

  // A double click submits once.
  await open("addLine");
  await input("addLine", "what").fill("once");
  await page.getByTestId("invoices-op-addLine-submit").dblclick();
  await page.getByText("once", { exact: true }).first().waitFor();
  await page.waitForTimeout(500);
  expect(
    "lines after a double click",
    (await read()).lines.filter((l) => l.what === "once").length,
    1,
  );
  await dismiss("addLine");

  // The server saves the update and its answer is lost.  The page loads the new
  // version when the tab comes back; pressing Update again repeats the same save.
  await open("update");
  await input("update", "number").fill("LOST");
  let answers = 0;
  await page.route(`**/api/invoices/${id}/update`, async (route) => {
    if (answers++ > 0) return route.continue();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await page.getByTestId("invoices-op-update-submit").click();
  await page.getByTestId("invoices-op-update-error").waitFor({ timeout: 10_000 });
  const stored = await read();
  expect("the number the server saved", stored.number, "LOST");
  await page.waitForTimeout(5_500);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.getByTestId("invoices-detail-number").getByText("LOST").waitFor();
  await save("update").catch(() => why.push("repeating a save whose answer was lost is refused"));
  expect("the version after the repeat", (await read()).rowVersion, stored.rowVersion);
  await page.unroute(`**/api/invoices/${id}/update`);
  await dismiss("update");

  // Someone else saves while the dialog is open, and the page loads their
  // version when the tab comes back.  The form was filled from the older one.
  await open("update");
  await input("update", "number").fill("MINE");
  const { rowVersion } = await read();
  const other = await page.request.post(`${origin}/api/invoices/${id}/update`, {
    headers: { ...json, "if-match": `"${rowVersion}"` },
    data: { pieces: 99 },
  });
  expect("the other person's save", other.status(), 204);
  await page.waitForTimeout(5_500); // the read counts as fresh for 5 s
  const reloaded = page.waitForResponse(
    (r) => r.request().method() === "GET" && r.url().endsWith(`/api/invoices/${id}`),
    { timeout: 10_000 },
  );
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await reloaded;
  expect("the typed number after the reload", await input("update", "number").inputValue(), "MINE");
  await page.getByTestId("invoices-op-update-submit").click();
  await page
    .getByText("Someone else changed this")
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("a save over someone else's change shows no message"));
  expect("the other person's value", (await read()).pieces, 99);

  await page.close();
  return why;
}
