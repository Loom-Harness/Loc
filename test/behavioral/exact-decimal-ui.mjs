// What a page sends for an exact decimal — `exact-decimal-ui.ddd` on the BUILT app, in
// a browser.  run-ui.mjs calls `exactDecimalProbe` for a case with
// `textProbe: "exact-decimal"`.
//
//   - an amount typed with more decimals than its type holds is refused, at the call and
//     at the field of a form, and nothing is stored: it is never rounded;
//   - an amount the page computed is rounded half-even to its type and stored.

/** Every check of the probe, run on one Playwright page; returns the failures. */
export async function exactDecimalProbe(page, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const at = (testid) => page.getByTestId(testid);
  const seed = await fetch(`${origin}/api/rates`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fx: "1", share: 0.5, price: "2" }),
  });
  if (!seed.ok) return [`seed POST /api/rates -> ${seed.status}: ${await seed.text()}`];
  const { id } = await seed.json();

  const stored = async (fx, share, price) => {
    const row = await (await fetch(`${origin}/api/rates/${id}`)).json();
    const got = JSON.stringify([row.fx, row.share, row.price]);
    const want = JSON.stringify([fx, share, price]);
    if (got !== want) throw new Error(`stored ${got}, not ${want}`);
  };
  const says = async (text) => {
    for (let i = 0; i < 50; i++) {
      if ((await at("said").innerText().catch(() => "")) === text) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`the page says ${JSON.stringify(await at("said").innerText())}, not ${text}`);
  };
  const open = async (by, part, to) => {
    await page.goto(`${origin}/reprice/${id}`);
    await at("by").fill(by);
    await at("part").fill(part);
    await at("to").fill(to);
  };

  for (const [label, ...typed] of [
    ["a typed money with five decimals", "1", "0.5", "2.34565"],
    ["a typed decimal(5, 2) with three", "1", "0.215", "2"],
    ["a typed decimal(28, 10) with eleven", "1.00000000001", "0.5", "2"],
  ]) {
    await check(`${label} is refused`, async () => {
      await open(...typed);
      await at("send").click();
      await says("refused");
      await stored("1.0000000000", 0.5, "2.0000");
    });
  }
  await check("a typed amount its type holds is stored digit for digit", async () => {
    await open("0.0000000001", "0.25", "2.3456");
    if ((await at("by").inputValue()) !== "0.0000000001") throw new Error("the input rewrote it");
    await at("send").click();
    await says("sent");
    await stored("0.0000000001", 0.25, "2.3456");
  });
  await check("a computed amount is rounded half-even", async () => {
    // 1.0000 * 1.00005 = 1.00005 → 1.0000 (the even neighbour).
    await open("10", "0.5", "1");
    await at("keep").click();
    await at("computed").click();
    await says("computed");
    await stored("3.3333333333", 0.17, "1.0000");
  });
  await check("a form refuses the digits at the field and sends nothing", async () => {
    let sent = 0;
    const count = (r) => {
      if (r.method() === "POST" && /\/api\/rates$/.test(r.url())) sent++;
    };
    page.on("request", count);
    await page.goto(`${origin}/rates/new`);
    await at("rates-new-input-fx").fill("1.5");
    await at("rates-new-input-share").fill("0.255");
    await at("rates-new-input-price").fill("2");
    await page.locator('button[type="submit"]').click();
    await page.getByText("At most 2 digits after the point").waitFor({ timeout: 5000 });
    page.off("request", count);
    if (sent !== 0) throw new Error("the refused form was sent");
  });
  return why;
}
