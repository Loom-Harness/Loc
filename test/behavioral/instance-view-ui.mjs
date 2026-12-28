// The `InstanceView` probe (fixture `instance-view-ui.ddd`).  run-ui.mjs calls
// `instanceViewProbe` for a case with `textProbe: "instance-view"`: it starts a
// workflow over the api, opens the instance's page on the BUILT app and reads
// each row's text, then the scaffolded pages that show a built-in `Money`.

/** Row test id → the text it must show, for the instance the probe starts. */
const ROWS = {
  "ship-instance-order": "Order SO-7",
  "ship-instance-status": "Status Ready To Go",
  "ship-instance-fee": "Fee 12.5000",
  "ship-instance-express": "Express Yes",
  "ship-instance-carrier": "Carrier —",
  "ship-instance-delivered_at": "Delivered At —",
};

/** The same for the built-in `Money` on the scaffolded order page. */
const MONEY_ROWS = {
  "orders-detail-total": "Total EUR 12.5000",
  "orders-detail-discount": "Discount —",
};

/** Compare each row's label and value with `rows`. */
async function readRows(page, rows, where, why) {
  for (const [id, want] of Object.entries(rows)) {
    // A row's test id sits on its value; the label is the element before it.
    const got = await page
      .getByTestId(id)
      .evaluate((el) => `${el.previousElementSibling?.textContent ?? ""} ${el.textContent ?? ""}`)
      .catch((e) => String(e.message));
    if (got.trim() !== want) why.push(`${where}, ${id}: "${got.trim()}", want "${want}"`);
  }
}

async function post(origin, path, body) {
  const r = await fetch(`${origin}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status} ${await r.text()}`);
  // The workflow start answers no body.
  const text = await r.text();
  return text ? JSON.parse(text) : undefined;
}

/** The scaffolded list of instances over two pages: ten rows, then the other
 *  two, and back.  The probe has started one `Ship` before. */
async function instanceListProbe(page, origin) {
  const why = [];
  for (let i = 0; i < 11; i++) {
    const order = await post(origin, "/orders", {
      code: `P-${i}`,
      total: { amount: "1", currency: "EUR" },
    });
    await post(origin, "/workflows/ship", { order: order.id, fee: "1" });
  }
  await page.goto(`${origin}/workflows/ship/instances`);
  const rows = page.locator('[data-testid^="ship-instances-row-"]');
  const pager = page.getByTestId("pager");
  const ids = () => rows.evaluateAll((all) => all.map((r) => r.getAttribute("data-testid")));
  const shows = async (label, count) => {
    await pager
      .getByText(label)
      .waitFor({ timeout: 15000 })
      .catch(() => why.push(`the instance list does not show "${label}"`));
    await page
      .waitForFunction(
        (n) => document.querySelectorAll('[data-testid^="ship-instances-row-"]').length === n,
        count,
        { timeout: 15000 },
      )
      .catch(async () => why.push(`"${label}" shows ${await rows.count()} rows, want ${count}`));
    return ids();
  };
  const first = await shows("Page 1 of 2", 10);
  // A row is known by its order's `display` and opens the instance.
  const links = rows.getByRole("link");
  await links.filter({ hasText: /^P-\d+$/ }).first().waitFor({ timeout: 15000 }).catch(() => {});
  const shown = await links.evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute("href")]));
  for (const [text, href] of shown)
    if (!/^(P-\d+|SO-7)$/.test(text) || !href.startsWith("/workflows/ship/instances/"))
      why.push(`an instance is listed as "${text}", linking to ${href}`);
  await pager.getByRole("button", { name: "Next" }).click();
  const second = await shows("Page 2 of 2", 2);
  if (new Set([...first, ...second]).size !== 12) why.push("the two pages do not hold every row once");
  await pager.getByRole("button", { name: "Prev" }).click();
  const again = await shows("Page 1 of 2", 10);
  if (again.join() !== first.join()) why.push("the first page holds other rows the second time");
  return why;
}

/** The start form, sent from the browser, lands on the started instance's
 *  page. */
async function startFormProbe(page, origin) {
  const order = await post(origin, "/orders", {
    code: "SO-9",
    total: { amount: "1", currency: "EUR" },
  });
  await page.goto(`${origin}/workflows/ship`);
  await page.getByTestId("workflow-ship-input-order").click();
  await page.getByTestId(`workflow-ship-input-order-option-${order.id}`).click();
  await page.getByTestId("workflow-ship-input-fee").fill("2.5");
  await page.getByTestId("workflow-ship-submit").click();
  const want = `/workflows/ship/instances/${order.id}`;
  const why = [];
  await page
    .waitForURL(`${origin}${want}`, { timeout: 15000 })
    .catch(() => why.push(`the start form landed on ${page.url()}, want ${want}`));
  await page
    .getByTestId("ship-instance-fee")
    .waitFor({ timeout: 15000 })
    .catch(() => why.push("the page the start form opened shows no instance"));
  return why;
}

/** Problems found, `[]` when the page is right. */
export async function instanceViewProbe(page, origin) {
  const why = [];
  const order = await post(origin, "/orders", {
    code: "SO-7",
    total: { amount: "12.5", currency: "EUR" },
  });
  await post(origin, "/workflows/ship", { order: order.id, fee: "12.5" });
  // The hand-written page and the scaffolded one show the same view.
  for (const path of [`/ships/${order.id}`, `/workflows/ship/instances/${order.id}`]) {
    await page.goto(`${origin}${path}`);
    await page.getByTestId("ship-instance").waitFor({ timeout: 15000 });
    // The link's label arrives with the order it names.
    await page
      .getByRole("link", { name: "SO-7" })
      .waitFor({ timeout: 15000 })
      .catch(() => {});
    await readRows(page, ROWS, path, why);
    const link = page.getByTestId("ship-instance-order").getByRole("link");
    const href = await link.getAttribute("href");
    if (href !== `/orders/${order.id}`) why.push(`${path}: the order links to ${href}`);
  }

  // `Money` where the scaffold shows one.
  await page.goto(`${origin}/orders/${order.id}`);
  await page.getByTestId("orders-detail-total").waitFor({ timeout: 15000 });
  await readRows(page, MONEY_ROWS, "the order page", why);
  for (const [path, testid, want] of [
    ["/orders", `orders-row-${order.id}`, "EUR 12.5000"],
    ["/", "order-totals", "12.5000"],
  ]) {
    await page.goto(`${origin}${path}`);
    const shown = page.getByTestId(testid);
    await shown.waitFor({ timeout: 15000 });
    const text = (await shown.textContent()) ?? "";
    if (!text.includes(want)) why.push(`${path}: "${text}" does not show "${want}"`);
  }

  await page.goto(`${origin}/ships/00000000-0000-4000-8000-000000000000`);
  await page
    .getByText("Couldn't load this record.")
    .waitFor({ timeout: 30000 })
    .catch(() => why.push("an unknown id shows no failure message"));
  if (await page.getByTestId("ship-instance").count()) why.push("an unknown id shows rows");

  why.push(...(await instanceListProbe(page, origin)));
  // Last: the list probe counts the instances.
  why.push(...(await startFormProbe(page, origin)));
  return why;
}
