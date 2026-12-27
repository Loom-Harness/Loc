// What an action reads once a state has changed — `state-now-ui.ddd` on the
// BUILT app, in a browser.  run-ui.mjs calls `stateNowProbe` for a case with
// `textProbe: "state-now"`.  Every action starts on a freshly loaded page.

/** Every check of the probe, run on one Playwright page; returns the failures. */
export async function stateNowProbe(page, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const seat = async () => {
    const made = await fetch(`${origin}/api/seats`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "A1" }),
    });
    if (!made.ok) throw new Error(`seed POST /api/seats -> ${made.status}: ${await made.text()}`);
    return (await made.json()).id;
  };
  const at = (testid) => page.getByTestId(testid);
  const says = async (wanted) => {
    for (const [testid, text] of Object.entries(wanted)) {
      for (let i = 0; i < 50; i++) {
        if ((await at(testid).innerText().catch(() => "")) === text) break;
        await page.waitForTimeout(100);
      }
      const now = await at(testid).innerText();
      if (now !== text) throw new Error(`${testid} reads ${JSON.stringify(now)}, not ${JSON.stringify(text)}`);
    }
  };
  const id = await seat();
  /** Opens `path`, presses the buttons and reads the texts. */
  const press = (path, buttons, wanted) =>
    check(`${path} ${buttons.join(", ")}`, async () => {
      await page.goto(`${origin}/${path}/${id}`);
      for (const b of buttons) await at(b).click();
      await says(wanted);
    });

  await press("now", ["plus"], { ran: "11" });
  await press("now", ["assign"], { ran: "11" });
  await press("now", ["read"], { ran: "1", copy: "1" });
  await press("now", ["read-derived"], { copy: "2", from: "is 2" });
  await press("now", ["nested"], { ran: "2", copy: "2" });
  await press("now", ["list"], { lines: "x,y" });
  await press("now", ["pay"], { cash: "6" });
  await press("now", ["move"], { place: "B3" });
  await press("now", ["pick"], { from: id });
  await press("now", ["own"], { from: id, sent: id });
  await press("now", ["till"], { copy: "12" });
  await press("now", ["step"], { steps: "2 4" });
  await press("now", ["plus", "done", "plus"], { ran: "23" });

  // What changes while the action waits for its answer is there after it.
  for (const [label, ran] of [["an arm", "1013"], ["else", "1103"]]) {
    await check(`changes during a wait, ${label}`, async () => {
      let answer;
      const held = new Promise((resolve) => {
        answer = resolve;
      });
      await page.route(/\/take(\?.*)?$/, async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(`${origin}/now/${id}`);
      await at("take").click();
      await says({ ran: "1" });
      await at("bump").click();
      await at("bump").click();
      await at("typed").fill("later");
      answer();
      await says({ ran, sent: "later" });
      await page.unrouteAll({ behavior: "wait" });
    });
  }

  await press("shared", ["twice"], { sum: "12" });
  await press("shared", ["copy-it"], { before: "2", sum: "4" });
  await press("shared", ["both"], { before: "12" });
  await press("shared", ["note"], { log: "a,after a" });
  await press("shared", ["pay"], { cash: "6" });
  await press("shared", ["twice", "look"], { seen: "12" });
  await press("shared", ["audit-bump"], { sum: "12", seen: "12" });
  // The seat is taken by now, so `else` runs.
  await press("shared", ["take"], { before: "103", sum: "206" });
  await press("shared", ["take-this"], { before: "103", sum: "206" });
  await press("shared", ["move"], { trip: "B2 6" });
  await press("shared", ["begin"], { before: "107", sum: "214" });
  return why;
}
