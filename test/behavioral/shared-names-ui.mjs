// Two contexts' types and events of one name in a frontend — `shared-names-ui.ddd`
// on the BUILT app, in a browser.  run-ui.mjs calls `sharedNamesProbe` for a case
// with `textProbe: "shared-names"`.
//
//   - a form offers the values of its own field's enum, a namesake's nowhere, and
//     what it saves is read back;
//   - a page state holds either context's type, and a `match` on an answer takes
//     the arm of the value object the api answers;
//   - each live event shows its own notice, and not the other's.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every check of the probe, run on one Playwright page; returns the failures. */
export async function sharedNamesProbe(page, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const same = (label, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${label} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const at = (testid) => page.getByTestId(testid);
  const reads = async (testid, text) => {
    for (let i = 0; i < 50; i++) {
      if ((await at(testid).innerText().catch(() => "")) === text) return;
      await sleep(100);
    }
    throw new Error(`${testid} reads ${JSON.stringify(await at(testid).innerText())}, not ${JSON.stringify(text)}`);
  };
  /** Open a select, answer its options and pick `value`. */
  const pick = async (testid, value) => {
    await at(testid).click();
    const options = page.getByRole("option");
    await options.first().waitFor();
    const texts = await options.allInnerTexts();
    await options.filter({ hasText: value }).click();
    return texts;
  };
  const post = async (path, body) => {
    const r = await fetch(`${origin}/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`POST ${path} -> ${r.status}: ${await r.text()}`);
    return r.status === 204 ? undefined : r.json();
  };

  let deal;
  await check("the form saves each field with its own enum and value object", async () => {
    await page.goto(`${origin}/deals/new`);
    await at("deals-new-input-title").fill("first");
    same("the deal's own kinds", await pick("deals-new-input-kind", "Offer"), ["Quote", "Offer"]);
    same("the bill's kinds", await pick("deals-new-input-billKind", "Paid"), ["Draft", "Paid"]);
    await at("deals-new-input-total-net").fill("4");
    await at("deals-new-submit").click();
    await at("deals-detail").waitFor();
    await reads("deals-detail-kind", "Offer");
    await reads("deals-detail-billKind", "Paid");
    deal = new URL(page.url()).pathname.split("/").pop();
    const saved = await (await fetch(`${origin}/api/deals/${deal}`)).json();
    same("the saved deal", [saved.kind, saved.billKind, saved.total], ["offer", "paid", { net: 4 }]);
  });
  await check("a page holds both types, and a match takes the answered one", async () => {
    await page.goto(`${origin}/kinds/${deal}`);
    await reads("mine", "Offer");
    await reads("theirs", "Paid");
    await reads("sum", "8 EUR");
    await at("ask").click();
    await reads("said", "net 8");
  });
  await check("a live event shows its own notice only", async () => {
    const bill = (await post("/bills", { code: "b", kind: "draft", total: { cents: 1, currency: "EUR" } })).id;
    const notices = { bill: page.getByText("a bill was placed"), deal: page.getByText("a deal was placed") };
    for (const [mine, other, path] of [["bill", "deal", `/bills/${bill}/place`], ["deal", "bill", `/deals/${deal}/place`]]) {
      const streaming = page.waitForRequest((r) => r.url().endsWith("/realtime/events"));
      await page.goto(`${origin}/deals`);
      await streaming;
      await sleep(500);
      await post(path, {});
      await notices[mine].waitFor({ timeout: 10_000 });
      await sleep(300);
      same(`notices of the ${other}`, await notices[other].count(), 0);
    }
  });
  return why;
}
