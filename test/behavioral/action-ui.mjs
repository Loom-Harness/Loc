// What a page action that awaits does — `action-ui.ddd` on the BUILT app, in a
// browser.  run-ui.mjs calls `actionProbe` for a case with
// `textProbe: "action"`.
//
//   - an arm of `match await` runs for the failure it names, and only for it;
//   - `else` runs for every other failure: a 500, a 401, a version conflict, a
//     request that never reached the server;
//   - without `else`, such a failure shows the refusal message and runs no arm;
//   - a second click while the first waits sends nothing, and the control is
//     disabled and marked busy until the answer is there.

const PROBLEM = "application/problem+json";
/** Failures no arm of the fixture names. */
const UNNAMED = [
  ["a 500", (r) => r.fulfill({ status: 500, contentType: PROBLEM, body: JSON.stringify({ type: "about:blank", title: "Internal Server Error" }) })],
  ["a 401", (r) => r.fulfill({ status: 401, contentType: PROBLEM, body: JSON.stringify({ type: "about:blank", title: "Unauthorized" }) })],
  ["a version conflict", (r) => r.fulfill({ status: 409, contentType: PROBLEM, body: JSON.stringify({ type: "/errors/version-conflict", title: "Conflict" }) })],
  ["a proxy's 502", (r) => r.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" })],
  ["no connection", (r) => r.abort("internetdisconnected")],
];

/** Every check of the probe, run on one Playwright page; returns the failures. */
export async function actionProbe(page, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const seed = await fetch(`${origin}/api/seats`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "A1" }),
  });
  if (!seed.ok) return [`seed POST /api/seats -> ${seed.status}: ${await seed.text()}`];
  const { id } = await seed.json();

  const WRITE = /\/api\/seats\/[^/]+\/(claim|release|close)(\?.*)?$/;
  const at = (testid) => page.getByTestId(testid);
  const toast = page.getByTestId("refusal-toast");
  const says = async (testid, text) => {
    for (let i = 0; i < 50; i++) {
      if ((await at(testid).innerText().catch(() => "")) === text) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`${testid} reads ${JSON.stringify(await at(testid).innerText())}, not ${JSON.stringify(text)}`);
  };
  const open = async (mode = "ok") => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.goto(`${origin}/claim/${id}`);
    await at("action").waitFor();
    await at("mode").fill(mode);
  };

  for (const [mode, text] of [["ok", "seat A1"], ["gone", "gone seat withdrawn"], ["full", "full 2"]]) {
    await check(`named arms, ${mode}`, async () => {
      await open(mode);
      await at("named").click();
      await says("said", text);
    });
  }
  await check("`else` answers the refusal no arm names", async () => {
    await open("full");
    await at("caught").click();
    await says("said", "something else");
    await at("bare").click();
    await says("said", "refused");
  });

  for (const [label, answer] of UNNAMED) {
    await check(`${label} runs \`else\``, async () => {
      await open();
      await page.route(WRITE, answer);
      await at("caught").click();
      await says("said", "something else");
      await at("bare").click();
      await says("said", "refused");
      if (await toast.count()) throw new Error("a covered failure also shows the refusal message");
    });
    await check(`${label} without \`else\` shows the message and runs no arm`, async () => {
      await open();
      await page.route(WRITE, answer);
      await at("named").click();
      await toast.waitFor({ timeout: 5000 });
      if (!(await toast.innerText()).trim()) throw new Error("the message is empty");
      await says("runs", "1");
      await says("said", "nothing");
      await open();
      await page.route(WRITE, answer);
      await at("release").click();
      await toast.waitFor({ timeout: 5000 });
      await says("said", "nothing");
    });
  }

  await check("an action of a page that waits for its record", async () => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const errors = [];
    const note = (e) => errors.push(String(e.message ?? e).split("\n")[0]);
    page.on("pageerror", note);
    await page.goto(`${origin}/loaded/${id}`);
    await says("name", "A1");
    await at("take").click();
    await says("said", "took A1");
    page.off("pageerror", note);
    if (errors.length > 0) throw new Error(errors[0]);
  });

  // A page action refuses a second start in the same task, before React can
  // render the button disabled.  An `Action` button is the mutation's own
  // pending state, which arrives a tick later: 20 ms apart, faster than a hand.
  for (const [control, gap] of [["caught", 0], ["through", 0], ["panel", 0], ["action", 20]]) {
    await check(`${control}: a second click while the first waits`, async () => {
      await open();
      let sent = 0;
      let answer;
      const held = new Promise((resolve) => {
        answer = resolve;
      });
      await page.route(WRITE, async (route) => {
        sent++;
        await held;
        await route.continue();
      });
      await at(control).evaluate(async (b, ms) => {
        b.click();
        if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
        b.click();
      }, gap);
      await page.waitForTimeout(300);
      if (sent !== 1) throw new Error(`${sent} requests were sent`);
      if (!(await at(control).isDisabled())) throw new Error("the control is not disabled");
      const busy = await at(control).getAttribute("aria-busy");
      if (busy !== "true") throw new Error(`aria-busy is ${busy}`);
      answer();
      for (let i = 0; i < 50 && (await at(control).isDisabled()); i++) await page.waitForTimeout(100);
      if (await at(control).isDisabled()) throw new Error("the control stays disabled");
      if ((await at(control).getAttribute("aria-busy")) === "true") throw new Error("it stays busy");
      await at(control).click();
      for (let i = 0; i < 50 && sent < 2; i++) await page.waitForTimeout(100);
      if (sent !== 2) throw new Error("the next click sends nothing");
    });
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
  return why;
}
