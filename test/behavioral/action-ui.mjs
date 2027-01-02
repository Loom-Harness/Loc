// What a page action that awaits does — `action-ui.ddd` on the BUILT app, in a
// browser.  run-ui.mjs calls `actionProbe` for a case with
// `textProbe: "action"`.
//
//   - an arm of `match await` runs for the failure it names, and only for it;
//   - `else` runs for every other failure: a 500, a 401, a version conflict, a
//     request that never reached the server;
//   - without `else`, such a failure shows the refusal message and runs no arm;
//   - a second click while the first waits sends nothing, and the control is
//     disabled and marked busy until the answer is there;
//   - an action called with two arguments gets both;
//   - a create, a delete, a handler and a workflow start are sent like an
//     operation, and the success arm binds what the route answers.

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

  for (const [mode, text] of [["ok", "seat A1"], ["gone", "gone Mr seat withdrawn"], ["full", "full 2"]]) {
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
  // The actions of a store, on page `Shared`.
  const shared = async () => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.goto(`${origin}/shared/${id}`);
    await at("take").waitFor();
  };
  for (const [word, text] of [[undefined, "seat A1"], ["gone", "gone Mr seat withdrawn"], ["full", "something else"]]) {
    await check(`a store action's arm, ${word ?? "ok"}`, async () => {
      await shared();
      if (word) await at(word).click();
      await at("take").click();
      await says("said", text);
      await says("runs", "1");
    });
  }
  await check("a store action gets both its arguments", async () => {
    await shared();
    await at("jot").click();
    await says("said", "jotted");
    await says("runs", "4");
  });
  await check("a store action tells another store what came back", async () => {
    await shared();
    await at("store-count").click();
    await says("said", "count 3");
    await says("last", "3");
  });
  await check("a store action's write shows on the page", async () => {
    await shared();
    await at("settle").click();
    await says("said", "settled");
    await says("claims", "9");
  });
  await check("a store action without `else` shows the message and runs no arm", async () => {
    await shared();
    await at("gone").click();
    await at("store-count").click();
    await toast.waitFor({ timeout: 5000 });
    await says("said", "nothing");
  });
  for (const control of ["store-count", "page-count", "recount"]) {
    await check(`${control}: a second click while the first waits`, async () => {
      await shared();
      let sent = 0;
      let answer;
      const held = new Promise((resolve) => {
        answer = resolve;
      });
      await page.route(/\/api\/count$/, async (route) => {
        sent++;
        await held;
        await route.continue();
      });
      await at(control).evaluate((b) => {
        b.click();
        b.click();
      });
      await page.waitForTimeout(300);
      if (sent !== 1) throw new Error(`${sent} requests were sent`);
      if (!(await at(control).isDisabled())) throw new Error("the control is not disabled");
      answer();
      await says("said", "count 3");
      if (await at(control).isDisabled()) throw new Error("the control stays disabled");
    });
  }

  // Every other write an api routes, on page `Writes`.
  const writes = async (word = "ok") => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.goto(`${origin}/writes/${id}`);
    await at("action").waitFor();
    await at("word").fill(word);
  };
  const heard = async (prefix) => {
    for (let i = 0; i < 50; i++) {
      const text = await at("said").innerText().catch(() => "");
      if (text.startsWith(prefix)) return text.slice(prefix.length);
      await page.waitForTimeout(100);
    }
    throw new Error(`said reads ${JSON.stringify(await at("said").innerText())}, not ${JSON.stringify(prefix)}…`);
  };
  const nameOf = async (seat) => (await (await fetch(`${origin}/api/seats/${seat}`)).json()).name;
  for (const [control, prefix] of [["create", "made "], ["add", "added "]]) {
    await check(`${control} binds the id of the new record`, async () => {
      await writes(`by ${control}`);
      await at(control).click();
      const made = await heard(prefix);
      const name = await nameOf(made);
      if (name !== `by ${control}`) throw new Error(`'${made}' names a record called ${name}`);
    });
  }
  await check("a create opens the page of the new record", async () => {
    await writes("opened");
    await at("open").click();
    await page.waitForURL(/\/claim\//, { timeout: 5000 });
    const made = new URL(page.url()).pathname.split("/").pop();
    if (made === id || (await nameOf(made)) !== "opened") throw new Error(`the page is ${page.url()}`);
  });
  await check("a refused create runs `else`", async () => {
    await writes();
    await page.route(/\/api\/seats$/, UNNAMED[0][1]);
    await at("create").click();
    await says("said", "not made");
  });
  for (const [control, word, text] of [
    ["count", "ok", "count 3"],
    ["count", "gone", "no such prefix"],
    ["book-one", "Ada", "ticket 7 for Ada"],
    ["book-three", "Ada", "full 2"],
  ]) {
    await check(`${control} with '${word}'`, async () => {
      await writes(word);
      await at(control).click();
      await says("said", text);
    });
  }
  await check("a handler's write shows on the page", async () => {
    await writes("B2");
    await at("rename").click();
    await says("said", "renamed");
    await says("name", "B2");
  });
  await check("an operation's plain answer is bound, and the row is read again", async () => {
    await writes();
    await at("close").click();
    await says("said", "closed");
    await says("claims", "0");
    await at("widen").click();
    await says("said", "claims 2");
    await says("claims", "2");
  });
  await check("a workflow start that answers nothing runs `Ok`", async () => {
    await writes();
    await at("clear").click();
    await says("said", "cleared");
    await says("claims", "0");
  });
  await check("a delete runs `Ok`", async () => {
    await writes();
    await at("remove").click();
    await says("said", "removed");
    const gone = (await fetch(`${origin}/api/seats/${id}`)).status;
    if (gone !== 404) throw new Error(`the record still answers ${gone}`);
  });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  return why;
}
