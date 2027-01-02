// The History section's probe (fixture `history-ui.ddd`).  run-ui.mjs calls
// `historyProbe` for a case with `textProbe: "history"`.
//
// What the generated page cannot show: that each step reads another page of the
// trail, that the entries across the pages are the whole trail in order, that
// neither button leads outside it, and which arm of a `QueryView` a failed read
// shows: `forbidden:` for a 403 (nothing at all in the scaffolded section),
// `error:` for any other failure.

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
    const left = id("timeline").locator("li").first().locator("dd");
    await left.filter({ hasText: new RegExp(`(^|→ )${first}$`) }).waitFor();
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
  why.push(...(await failedReadProbe(page, origin, order.id)));
  return why;
}

/** A read answered 403, then 500: what the scaffolded section and the page
 *  with a `forbidden:` arm of its own (`Trail`) show for each. */
async function failedReadProbe(page, origin, orderId) {
  const why = [];
  const section = page.getByTestId("orders-detail-history");
  const heading = page.getByRole("heading", { name: "History" });
  const arms = ["trail-error", "trail-forbidden", "trail-entries"];
  for (const [status, sections, arm] of [
    [403, 0, "trail-forbidden"],
    [500, 1, "trail-error"],
  ]) {
    let answered = 0;
    const history = /\/orders\/[^/]+\/history/;
    await page.route(history, async (route) => {
      await route.fulfill({
        status,
        contentType: "application/problem+json",
        body: JSON.stringify({ title: "Failed", status }),
      });
      answered++;
    });
    try {
      await page.goto(`${origin}/trail/${orderId}`);
      await page.getByTestId(arm).waitFor();
      for (const other of arms.filter((a) => a !== arm))
        if (await page.getByTestId(other).count()) why.push(`${status}: Trail also shows ${other}`);

      answered = 0;
      await page.goto(`${origin}/orders/${orderId}`);
      await page.getByText("c22").first().waitFor();
      // The client asks a failed read once more; the skeleton leaves with the
      // second answer.
      await page.locator(".animate-pulse").first().waitFor({ state: "detached" });
      if (!answered) why.push(`${status}: the section never read the history`);
      const shown = [await section.count(), await heading.count()];
      if (shown.join() !== [sections, sections].join())
        why.push(`${status}: section, heading shown = ${shown.join()}`);
    } catch (e) {
      why.push(`${status}: ${String(e.message).split("\n")[0]}`);
    } finally {
      await page.unroute(history);
    }
  }
  return why;
}
