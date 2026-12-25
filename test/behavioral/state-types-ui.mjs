// The typed-cells probe (fixture `state-types-ui.ddd`).  run-ui.mjs calls
// `stateTypesProbe` for a case with `textProbe: "state-types"`.  The app's own
// build has type-checked every cell by then; the probe opens the page while the
// cells are empty (a read off an empty `File` or value-object cell shows
// nothing), fills them from a record and reads them back, then reads the label
// of the scaffolded form's customer picker.

async function post(origin, path, body) {
  const r = await fetch(`${origin}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}

const EMPTY = {
  "page-file": "page file []",
  "page-address": "",
  "page-order": "page empty",
  "store-order": "store empty",
  "store-address": "",
  "store-file": "store file []",
  "component-file": "component file []",
  "component-order": "component empty",
  "component-chosen": "none chosen",
  "component-city": "Oslo",
};

const FILLED = {
  ...EMPTY,
  "page-address": "Oslo",
  "page-order": "PO-1",
  "store-order": "PO-1",
  "store-address": "Oslo",
  "component-order": "PO-1",
  "component-chosen": "PO-1",
};

/** Problems found, `[]` when the page is right. */
export async function stateTypesProbe(page, origin) {
  const why = [];
  const read = async (rows, when) => {
    for (const [id, want] of Object.entries(rows)) {
      const got = await page.getByTestId(id).textContent({ timeout: 15000 }).catch((e) => String(e.message));
      if (got !== want) why.push(`${when}, ${id}: "${got}", want "${want}"`);
    }
  };
  const customer = await post(origin, "/customers", { name: "Ada" });
  await post(origin, "/purchase_orders", {
    code: "PO-1",
    total: "12.5",
    shipTo: { city: "Oslo" },
    customerId: customer.id,
  });
  await page.goto(`${origin}/cells`);
  await page.getByTestId("pick").waitFor({ timeout: 15000 });
  await read(EMPTY, "empty");
  for (const id of ["pick", "move", "hold", "send", "component-take"]) await page.getByTestId(id).click();
  await read(FILLED, "filled");
  // The page's own `hold` empties the store; a click on a row fills it again.
  await page.getByTestId("clear").click();
  await read({ "store-order": "store empty" }, "cleared");
  await page.getByTestId("rows").getByText("PO-1").click();
  await read({ "store-order": "PO-1" }, "row clicked");

  await page.goto(`${origin}/purchase_orders/new`);
  const picker = page.getByTestId("purchase_orders-new-input-customerId");
  await picker.waitFor({ timeout: 15000 });
  const labels = await page.locator("form label").allTextContents();
  if (!labels.includes("Customer") || labels.includes("Customer Id")) {
    why.push(`the customer picker's label: ${JSON.stringify(labels)}`);
  }
  return why;
}
