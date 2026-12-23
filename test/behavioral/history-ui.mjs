// The History section's probe (fixture `history-ui.ddd`).  run-ui.mjs calls
// `historyProbe` for a case with `textProbe: "history"`.
//
// What the generated page cannot show: that each step reads another page of the
// trail, that the entries across the pages are the whole trail in order, and
// that neither button leads outside it.

async function post(origin, path, body) {
  const r = await fetch(`${origin}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status} ${await r.text()}`);
  const text = await r.text();
  return text ? JSON.parse(text) : undefined;
}

/** A create and 22 renames: 23 entries, 20 a page. */
const RENAMES = 22;

/** Problems found, `[]` when the section is right. */
export async function historyProbe(page, origin) {
  const why = [];
  const order = await post(origin, "/orders", { code: "c0" });
  for (let i = 1; i <= RENAMES; i++)
    await post(origin, `/orders/${order.id}/rename`, { to: `c${i}` });

  page.setDefaultTimeout(15000);
  await page.goto(`${origin}/orders/${order.id}`);
  const id = (part) => page.getByTestId(`orders-detail-history-${part}`);
  /** The code each entry left, once `first` heads the page. */
  const shown = async (first) => {
    await id("timeline").locator("li").first().getByText(`→ ${first}`).waitFor();
    const rows = await id("timeline").locator("li dd").allInnerTexts();
    return rows.map((t) => t.split("→").pop().trim());
  };
  const codes = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `c${from + i}`);
  const step = async (label, first, want, edges) => {
    try {
      const got = await shown(first);
      if (got.join() !== want.join()) why.push(`${label}: shows ${got.join()}`);
      const off = [await id("previous").isDisabled(), await id("next").isDisabled()];
      if (off.join() !== edges.join()) why.push(`${label}: previous, next disabled = ${off.join()}`);
    } catch (e) {
      why.push(`${label}: ${String(e.message).split("\n")[0]}`);
    }
  };
  await step("page 1", "c0", codes(0, 19), [true, false]);
  await id("next").click();
  await step("page 2", "c20", codes(20, RENAMES), [false, true]);
  await id("previous").click();
  await step("back on page 1", "c0", codes(0, 19), [true, false]);
  return why;
}
