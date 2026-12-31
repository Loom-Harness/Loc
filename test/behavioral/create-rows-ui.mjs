// The browser half of `create-rows-ui.ddd`: a create form with a list of
// records.  What the user adds, removes and leaves in the form is what the
// create body gets, and a create the body leaves incomplete is refused in the
// form.

/** Returns the reasons the probe failed, empty when it passed. */
export async function createRowsProbe(browser, origin) {
  const why = [];
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const input = (name) => page.getByTestId(`orders-new-input-${name}`);
  const add = page.getByRole("button", { name: "Add Line Input" });

  await page.goto(`${origin}/orders/new`);
  await input("buyer").fill("ann");

  // Without a row the body leaves the order without a line: the server refuses it.
  const refused = page.waitForResponse((r) => r.request().method() === "POST", { timeout: 15_000 });
  await page.getByTestId("orders-new-submit").click();
  const status = (await refused).status();
  if (status !== 422) why.push(`an order without rows answered ${status}, not 422`);
  await page
    .getByText("Has lines")
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the refusal is not shown in the form"));

  // Two rows, the first one taken out again.
  await add.click();
  await input("items-0-product").fill("tea");
  await input("items-0-units").fill("1");
  await add.click();
  await input("items-1-product").fill("cup");
  await input("items-1-units").fill("3");
  await page.getByRole("button", { name: "Remove" }).first().click();
  const left = await input("items-0-product").inputValue();
  if (left !== "cup") why.push(`after removing the first row the form holds ${left}, not cup`);

  await page.getByTestId("orders-new-submit").click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  const id = page.url().split("/").pop();
  const order = await (await page.request.get(`${origin}/api/orders/${id}`)).json();
  const lines = order.lines.map((l) => `${l.product} ${l.units}`).join(", ");
  if (order.buyer !== "ann" || order.lineCount !== 1 || lines !== "cup 3") {
    why.push(`stored ${JSON.stringify(order)}`);
  }

  // The page of the new record shows its lists, and "—" for one it does not have.
  const shows = async (part, wanted) => {
    const at = page.getByTestId(`orders-detail-${part}`);
    const text = await at.innerText({ timeout: 10_000 }).catch(() => "nothing");
    const words = text.split(/[\s,]+/);
    if (!wanted.every((w) => words.includes(w)))
      why.push(`the page shows ${JSON.stringify(text)} as ${part}, not ${wanted.join(" ")}`);
  };
  await shows("sizes", ["41", "42"]);
  await shows("labels", ["red", "blue"]);
  await shows("hints", ["—"]);
  await shows("lines", ["cup", "3", "71", "72", "—"]);
  return why;
}
