// The `InstanceView` probe (fixture `instance-view-ui.ddd`).  run-ui.mjs calls
// `instanceViewProbe` for a case with `textProbe: "instance-view"`: it starts a
// workflow over the api, opens the instance's page on the BUILT app and reads
// each row's text.

/** Row test id → the text it must show, for the instance the probe starts. */
const ROWS = {
  "ship-instance-order": "Order SO-7",
  "ship-instance-status": "Status Ready To Go",
  "ship-instance-fee": "Fee 12.5000",
  "ship-instance-express": "Express Yes",
  "ship-instance-carrier": "Carrier —",
  "ship-instance-delivered_at": "Delivered At —",
};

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

/** Problems found, `[]` when the page is right. */
export async function instanceViewProbe(page, origin) {
  const why = [];
  const order = await post(origin, "/orders", { code: "SO-7" });
  await post(origin, "/workflows/ship", { order: order.id, fee: "12.5" });
  await page.goto(`${origin}/ships/${order.id}`);
  await page.getByTestId("ship-instance").waitFor({ timeout: 15000 });
  // The link's label arrives with the order it names.
  await page.getByRole("link", { name: "SO-7" }).waitFor({ timeout: 15000 }).catch(() => {});
  for (const [id, want] of Object.entries(ROWS)) {
    // A row's test id sits on its value; the label is the element before it.
    const got = await page
      .getByTestId(id)
      .evaluate((el) => `${el.previousElementSibling?.textContent ?? ""} ${el.textContent ?? ""}`)
      .catch((e) => String(e.message));
    if (got.trim() !== want) why.push(`${id}: "${got.trim()}", want "${want}"`);
  }
  const href = await page.getByTestId("ship-instance-order").getByRole("link").getAttribute("href");
  if (href !== `/orders/${order.id}`) why.push(`the order links to ${href}`);

  await page.goto(`${origin}/ships/00000000-0000-4000-8000-000000000000`);
  await page
    .getByText("Couldn't load this record.")
    .waitFor({ timeout: 30000 })
    .catch(() => why.push("an unknown id shows no failure message"));
  if (await page.getByTestId("ship-instance").count()) why.push("an unknown id shows rows");
  return why;
}
