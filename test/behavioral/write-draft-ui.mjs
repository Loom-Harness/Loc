// The browser half of `write-draft-ui.ddd`: what reaches the server when an
// answer is lost, a button is pressed twice, or the user has moved on.  The rule
// is `kit/react/src/platform/draft.ts`; `test/kit/react-draft.test.ts` holds it
// row by row, and here each message is seen in the app.

const UNREACHABLE = "Could not reach the server. Try again.";
const SAVED = "Your first save went through.";
const UNKNOWN = "This may already have been saved.";
/** What the server answers when another caller holds the key. */
const ANOTHER_CALLER = {
  status: 403,
  contentType: "application/problem+json",
  body: JSON.stringify({
    status: 403,
    title: "Forbidden",
    detail: "the idempotency-key belongs to another caller",
    code: "problem.request-key-taken",
  }),
};

/** Returns the reasons the probe failed, empty when it passed. */
export async function writeDraftProbe(browser, origin) {
  const why = [];
  let count = 0;

  /** One case on a page of its own.  `writes` are the POSTs the page sent. */
  const it = async (what, run) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (e) => why.push(`${what}: pageerror: ${e.message}`));
    const writes = [];
    page.on("request", (r) => {
      if (r.method() === "POST")
        writes.push({ body: r.postDataJSON(), key: r.headers()["idempotency-key"] });
    });
    const api = `${origin}/api/invoices`;
    const at = (testid) => page.getByTestId(testid);
    const expect = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want))
        why.push(`${what}: ${name}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    };
    const t = {
      page,
      at,
      writes,
      expect,
      number: `${++count}`,
      create: async (data) =>
        (await (await page.request.post(api, { data: { paid: 0, ...data } })).json()).id,
      paid: async (id) => (await (await page.request.get(`${api}/${id}`)).json()).paid,
      numbers: async (prefix) =>
        (await (await page.request.get(`${api}?pageSize=500`)).json()).items
          .map((i) => i.number)
          .filter((n) => n.startsWith(`${prefix}-`))
          .sort(),
      /** What happens to each write to `path`, in turn; after them all, nothing. */
      fates: async (path, ...fates) => {
        await page.route(`**/api/invoices${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          const fate = fates.shift();
          if (fate === "answer lost") await route.fetch();
          if (fate === "answer lost" || fate === "never arrives") return route.abort();
          if (typeof fate === "object") return route.fulfill(fate);
          return route.continue();
        });
      },
      says: async (testid, text) => {
        await at(testid)
          .getByText(text)
          .waitFor()
          .catch(async () =>
            why.push(
              `${what}: ${testid} says ${JSON.stringify(await at(testid).textContent({ timeout: 100 }).catch(() => null))}, not ${JSON.stringify(text)}`,
            ),
          );
      },
      keys: () => new Set(writes.map((w) => w.key)).size,
    };
    await run(t).catch((e) => why.push(`${what}: ${e.message.split("\n")[0]}`));
    await page.close();
  };

  const newForm = async ({ page, at }, number) => {
    await page.goto(`${origin}/invoices/new`);
    await at("invoices-new-input-number").fill(number);
  };
  const submit = ({ at }) => at("invoices-new-submit").click();
  const quick = async ({ page, at }, id) => {
    await page.goto(`${origin}/quick/${id}`);
    await at("quick-paid").waitFor();
  };

  await it("a create pressed again after a lost answer", async (t) => {
    await newForm(t, `${t.number}-a`);
    await t.fates("", "answer lost");
    await submit(t);
    await t.says("invoices-new-error", UNREACHABLE);
    await submit(t);
    await t.page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
    t.expect("the records", await t.numbers(t.number), [`${t.number}-a`]);
  });

  await it("a create changed after a lost answer", async (t) => {
    await newForm(t, `${t.number}-a`);
    await t.fates("", "answer lost");
    await submit(t);
    await t.says("invoices-new-error", UNREACHABLE);
    await t.at("invoices-new-input-number").fill(`${t.number}-b`);
    await submit(t);
    await t.says("invoices-new-error", SAVED);
    t.expect("the records", await t.numbers(t.number), [`${t.number}-a`]);
    t.expect("the form keeps", await t.at("invoices-new-input-number").inputValue(), `${t.number}-b`);
    await t.at("invoices-new-error-open").click();
    await t.at("invoices-detail-number").getByText(`${t.number}-a`).waitFor();
  });

  await it("a changed create the server refused in its first form", async (t) => {
    await t.create({ number: `${t.number}-taken` });
    await newForm(t, `${t.number}-taken`);
    await t.fates("", "never arrives");
    await submit(t);
    await t.says("invoices-new-error", UNREACHABLE);
    await t.at("invoices-new-input-number").fill(`${t.number}-free`);
    await submit(t);
    await t.page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
    t.expect("the records", await t.numbers(t.number), [`${t.number}-free`, `${t.number}-taken`]);
    t.expect("the numbers sent", t.writes.map((w) => w.body.number.split("-")[1]), [
      "taken",
      "taken",
      "free",
    ]);
  });

  await it("a changed create while the server stays away", async (t) => {
    await newForm(t, `${t.number}-a`);
    await t.fates("", "never arrives", "never arrives");
    await submit(t);
    await t.says("invoices-new-error", UNREACHABLE);
    await t.at("invoices-new-input-number").fill(`${t.number}-b`);
    await submit(t);
    await t.page.waitForTimeout(500);
    await t.says("invoices-new-error", UNREACHABLE);
    t.expect("the numbers sent", t.writes.map((w) => w.body.number), [
      `${t.number}-a`,
      `${t.number}-a`,
    ]);
    t.expect("the keys", t.keys(), 1);
  });

  await it("a create corrected after a request that keeps failing", async (t) => {
    const failed = { status: 500, contentType: "application/problem+json", body: '{"type":"about:blank","title":"Internal Server Error","status":500}' };
    await newForm(t, `${t.number}-boom`);
    await t.fates("", failed, failed);
    await submit(t);
    await t.at("invoices-new-error").waitFor();
    await t.at("invoices-new-input-number").fill(`${t.number}-fine`);
    await submit(t);
    await t.says("invoices-new-error", UNKNOWN);
    await submit(t);
    await t.page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
    t.expect("the records", await t.numbers(t.number), [`${t.number}-fine`]);
  });

  await it("a create repeated by another caller", async (t) => {
    await newForm(t, `${t.number}-a`);
    await t.fates("", "never arrives", ANOTHER_CALLER);
    await submit(t);
    await t.says("invoices-new-error", UNREACHABLE);
    await submit(t);
    await t.says("invoices-new-error", UNKNOWN);
    t.expect("the writes", t.writes.length, 2);
    await t.at("invoices-new-error-open").click();
    await t.page.waitForURL("**/invoices");
  });

  await it("a create pressed again the next morning", async (t) => {
    await t.page.clock.install();
    await newForm(t, `${t.number}-a`);
    await t.fates("", "answer lost");
    await submit(t);
    await t.says("invoices-new-error", UNREACHABLE);
    await t.page.clock.fastForward("13:00:00");
    await submit(t);
    await t.says("invoices-new-error", UNKNOWN);
    t.expect("the writes", t.writes.length, 1);
    t.expect("the records", await t.numbers(t.number), [`${t.number}-a`]);
  });

  /** Lose the answer of an update that sets `paid`, and load the saved record. */
  const lostUpdate = async (t, paid) => {
    const id = await t.create({ number: `${t.number}-a` });
    await t.page.goto(`${origin}/invoices/${id}`);
    await t.at("invoices-op-update").click();
    await t.at("invoices-op-update-input-paid").fill(paid);
    await t.fates("/*/update", "answer lost");
    await t.at("invoices-op-update-submit").click();
    await t.says("invoices-op-update-error", UNREACHABLE);
    await t.at("invoices-detail-paid").getByText(paid, { exact: true }).waitFor({ state: "attached" });
    return id;
  };

  await it("an update pressed again once the page shows it saved", async (t) => {
    const id = await lostUpdate(t, "5");
    await t.at("invoices-op-update-submit").click();
    await t.at("invoices-op-update-form").waitFor({ state: "detached" });
    t.expect("paid", await t.paid(id), 5);
  });

  await it("an update changed after a lost answer", async (t) => {
    const id = await lostUpdate(t, "5");
    await t.at("invoices-op-update-input-paid").fill("6");
    await t.at("invoices-op-update-submit").click();
    await t.says("invoices-op-update-error", SAVED);
    t.expect("paid", await t.paid(id), 5);
    await t.at("invoices-op-update-submit").click();
    await t.at("invoices-op-update-form").waitFor({ state: "detached" });
    t.expect("paid after one more press", await t.paid(id), 6);
  });

  await it("an update changed after a lost answer, and someone else's change", async (t) => {
    const id = await lostUpdate(t, "5");
    await t.page.request.post(`${origin}/api/invoices/${id}/bump`, { data: {} });
    await t.at("invoices-op-update-input-paid").fill("9");
    await t.at("invoices-op-update-submit").click();
    await t.says("invoices-op-update-error", SAVED);
    await t.at("invoices-op-update-submit").click();
    await t.says("invoices-op-update-error", "Someone else changed this.");
    t.expect("paid", await t.paid(id), 6);
  });

  await it("the same payment made twice on purpose", async (t) => {
    const id = await t.create({ number: `${t.number}-a` });
    await t.page.goto(`${origin}/invoices/${id}`);
    await t.fates("/*/pay", "answer lost");
    for (const lost of [true, false]) {
      await t.at("invoices-op-pay").click();
      await t.at("invoices-op-pay-input-amount").fill("10");
      await t.at("invoices-op-pay-submit").click();
      if (lost) {
        await t.says("invoices-op-pay-error", UNREACHABLE);
        await t.page.keyboard.press("Escape");
        await t.at("invoices-detail-paid").getByText("10", { exact: true }).waitFor();
      }
      await t.at("invoices-op-pay-form").waitFor({ state: "detached" });
    }
    t.expect("paid", await t.paid(id), 20);
  });

  await it("a double click on an Action button", async (t) => {
    const id = await t.create({ number: `${t.number}-a` });
    await quick(t, id);
    await t.at("quick-bump").dblclick();
    await t.at("quick-paid").getByText("1", { exact: true }).waitFor();
    await t.page.waitForTimeout(300);
    t.expect("paid", await t.paid(id), 1);
  });

  await it("a double click on an Action button that opens a page", async (t) => {
    const id = await t.create({ number: `${t.number}-a` });
    await t.page.goto(`${origin}/elsewhere`);
    await quick(t, id);
    await t.at("quick-close").dblclick();
    await t.at("paid").waitFor();
    await t.page.waitForTimeout(300);
    await t.page.goBack();
    await t.page.waitForTimeout(300);
    t.expect("the page one step back", new URL(t.page.url()).pathname, `/quick/${id}`);
  });

  await it("an Action button pressed again after a lost answer", async (t) => {
    const id = await t.create({ number: `${t.number}-a` });
    await quick(t, id);
    await t.fates("/*/bump", "answer lost");
    await t.at("quick-bump").click();
    await t.says("refusal-toast", UNREACHABLE);
    await t.at("quick-bump").click();
    await t.page.waitForTimeout(500);
    t.expect("paid", await t.paid(id), 1);
    await t.at("quick-bump").click();
    await t.at("quick-paid").getByText("2", { exact: true }).waitFor();
  });

  await it("an awaited payment changed after a lost answer", async (t) => {
    const id = await t.create({ number: `${t.number}-a` });
    await quick(t, id);
    await t.fates("/*/pay", "answer lost");
    await t.at("quick-pay").click();
    await t.page.getByText("refused", { exact: true }).waitFor();
    await t.at("quick-due").fill("20");
    await t.at("quick-pay").click();
    await t.says("refusal-toast", SAVED);
    // `else` ran for the first press only, what follows the match for both.
    await t.at("quick-ran").getByText("2", { exact: true }).waitFor();
    t.expect("refusals", await t.at("quick-refused").innerText(), "1");
    t.expect("paid", await t.paid(id), 10);
    t.expect("the page", new URL(t.page.url()).pathname, `/quick/${id}`);
  });

  await it("an awaited payment that answers after the user has left", async (t) => {
    const id = await t.create({ number: `${t.number}-a` });
    await quick(t, id);
    let answered;
    const done = new Promise((r) => {
      answered = r;
    });
    await t.page.route("**/api/invoices/*/pay", async (route) => {
      const answer = await route.fetch();
      await new Promise((r) => setTimeout(r, 1_000));
      await route.fulfill({ response: answer });
      answered();
    });
    await t.at("quick-pay").click();
    await t.at("quick-leave").click();
    await t.at("elsewhere").waitFor();
    await done;
    await t.page.waitForTimeout(500);
    t.expect("the page", new URL(t.page.url()).pathname, "/elsewhere");
    t.expect("paid", await t.paid(id), 10);
  });

  await it("a component that is given another record", async (t) => {
    const a = await t.create({ number: `${t.number}-a` });
    const b = await t.create({ number: `${t.number}-b` });
    await t.page.goto(`${origin}/desk`);
    await t.page.getByRole("button", { name: `${t.number}-b`, exact: true }).click();
    await t.at("desk-to").fill("typed for b");
    // An argument that names no record keeps what was typed.
    await t.at("desk-typed").fill("label");
    await t.at("desk-label").getByText("label", { exact: true }).waitFor();
    t.expect("the field after another argument", await t.at("desk-to").inputValue(), "typed for b");
    await t.page.getByRole("button", { name: `${t.number}-a`, exact: true }).click();
    await t.page.waitForTimeout(200);
    t.expect("the field on the other record", await t.at("desk-to").inputValue(), "");
    await t.at("desk-to").fill(`${t.number}-c`);
    await t.at("desk-save").click();
    await t.page.getByText("renamed", { exact: true }).waitFor();
    const number = async (id) =>
      (await (await t.page.request.get(`${origin}/api/invoices/${id}`)).json()).number;
    t.expect("the numbers", [await number(a), await number(b)], [`${t.number}-c`, `${t.number}-b`]);
  });

  await it("a double click on the Action button of a row", async (t) => {
    const [a, b] = [
      await t.create({ number: `${t.number}-a` }),
      await t.create({ number: `${t.number}-b` }),
    ];
    await t.page.goto(`${origin}/desk`);
    await t.at(`${t.number}-a`).getByRole("button", { name: "Bump" }).dblclick();
    await t.page.waitForTimeout(500);
    t.expect("paid", [await t.paid(a), await t.paid(b)], [1, 0]);
  });

  return why;
}
