// The README's quick example in a browser: every step of an order on the pages
// the scaffold writes, adding a line on the order's own page included.

/** Returns the reasons the probe failed, empty when it passed. */
export async function quickstartProbe(browser, origin) {
  const why = [];
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const at = (id) => page.getByTestId(id);
  const read = async (path) => (await page.request.get(`${origin}/api${path}`)).json();
  const post = async (path, data) =>
    (await (await page.request.post(`${origin}/api${path}`, { data })).json()).id;
  const expect = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want))
      why.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const product = await post("/products", {
    sku: "W-1",
    price: { amount: "5.0000", currency: "USD" },
  });
  const order = await post("/orders", { customerId: "c-1", placedAt: "2024-01-01T00:00:00Z" });

  // The page asks for the product and the quantity, and shows no price to choose.
  await page.goto(`${origin}/orders/${order}`);
  const form = "orders-op-addProduct";
  await at(form).click();
  await at(`${form}-form`).waitFor({ timeout: 10_000 });
  const ids = await at(`${form}-form`)
    .locator("[data-testid]")
    .evaluateAll((all) => all.map((e) => e.getAttribute("data-testid")));
  expect(
    "the form asks",
    ids.flatMap((id) => id.match(/-input-(\w+)$/)?.[1] ?? []),
    ["product", "qty"],
  );
  await at(`${form}-input-product`).click();
  await at(`${form}-input-product-option-${product}`).click();
  await at(`${form}-input-qty`).fill("3");
  await at(`${form}-submit`).click();
  await at(`${form}-form`).waitFor({ state: "detached", timeout: 10_000 });
  const { lines, total } = await read(`/orders/${order}`);
  expect(
    "the stored line",
    lines.map((l) => [l.productId, l.quantity, l.unitPrice.amount]),
    [[product, 3, "5.0000"]],
  );
  expect("the total", total.amount, "15.0000");
  // The page shows the new total without a reload.
  await at("orders-detail")
    .getByText("15.00")
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the order's page does not show the new total"));

  await at("orders-op-confirm").click();
  await at("orders-op-confirm-submit").click();
  await at("orders-op-confirm-form").waitFor({ state: "detached", timeout: 10_000 });
  expect("the order after its confirm", (await read(`/orders/${order}`)).status, "Confirmed");
  return why;
}
