// The browser half of `unchanged-save-ui.ddd`: open an update form, save it as
// it is, and compare the record before and after.

/** Every optional and list field unset or empty, every other one its zero. */
const ZERO = {
  title: "zero",
  day: "2026-01-01",
  at: "2026-01-01T00:00:00Z",
  amount: "0",
  rate: 0,
  big: "0",
  n: 0,
  flag: false,
  size: "Small",
  data: {},
  price: { amount: "0", currency: "EUR" },
  slot: { from: "2026-03-29T01:30:45.123Z", day: null, rate: 0, n: null, ok: null, size: null },
  texts: [],
  ints: [],
  rates: [],
  days: [],
  sizes: [],
  prices: [],
  slots: [],
};
const SLOT = { from: "2026-10-25T00:30:15.5Z", day: "2026-12-31", rate: 1e-7, n: 0, ok: false, size: "Big" };

const RECORDS = (other) => ({
  zero: ZERO,
  "optional zeros": {
    ...ZERO,
    noteO: " ",
    dayO: "0001-01-01",
    atO: "1970-01-01T00:00:00Z",
    amountO: "0",
    rateO: 0,
    bigO: "0",
    nO: 0,
    flagO: false,
    sizeO: "Small",
    dataO: 0,
    priceO: { amount: "0", currency: "" },
    otherO: other,
    textsO: [],
    sizesO: [],
    pricesO: [],
  },
  edges: {
    ...ZERO,
    title: "  lead  tail ",
    day: "2024-02-29",
    at: "2026-03-29T01:59:59.999Z",
    amount: "-1234567.8901",
    rate: 1e-7,
    big: "-9223372036854775808",
    n: -2147483648,
    flag: true,
    size: "Big",
    data: { target: { value: 1 }, list: [1, null, "é\n"], big: 1e21 },
    slot: SLOT,
    noteO: 'line1\nline2\r\n\t<b>&amp; "q" 漢字 🎉',
    amountO: "-0.0001",
    rateO: -12345678901234.123,
    bigO: "9223372036854775807",
    nO: 2147483647,
    flagO: true,
    dataO: "text",
    linkO: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
  },
  lists: {
    ...ZERO,
    data: false,
    texts: ["", " a ", "a, b", "line\nbreak"],
    ints: [0, -1, 5],
    rates: [0, -0.5, 1e-7],
    days: ["2026-03-29", "0001-01-01"],
    sizes: ["Big", "Small", "Big"],
    prices: [
      { amount: "1.10", currency: "a" },
      { amount: "0", currency: "" },
    ],
    slots: [ZERO.slot, SLOT],
    textsO: ["x"],
    sizesO: ["Big"],
    pricesO: [{ amount: "2", currency: "b" }],
  },
});

/** Returns the reasons the probe failed, empty when it passed. */
export async function unchangedSaveProbe(browser, origin) {
  const why = [];
  const api = `${origin}/api/things`;
  for (const [timezoneId, locale] of [
    ["Pacific/Auckland", "en-NZ"],
    ["America/New_York", "de-DE"],
  ]) {
    const context = await browser.newContext({ timezoneId, locale });
    const page = await context.newPage();
    page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
    const read = async (id) => (await page.request.get(`${api}/${id}`)).json();
    const create = async (data) => {
      const answer = await page.request.post(api, { data });
      if (answer.status() !== 201) throw new Error(`create answered ${answer.status()}: ${await answer.text()}`);
      return (await answer.json()).id;
    };
    const form = page.getByTestId("things-op-update-form");
    const input = (field) => page.getByTestId(`things-op-update-input-${field}`);
    const open = async (id) => {
      await page.goto(`${origin}/things/${id}`);
      await page.getByTestId("things-op-update").click({ timeout: 10_000 });
      await form.waitFor();
    };
    const save = async () => {
      await page.getByTestId("things-op-update-submit").click();
      await form.waitFor({ state: "detached", timeout: 10_000 });
    };

    const other = await create(ZERO);
    for (const [name, data] of Object.entries(RECORDS(other))) {
      const id = await create(data);
      const before = await read(id);
      try {
        await open(id);
        await save();
      } catch {
        why.push(`${timezoneId}, ${name}: not saved: ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300)}`);
        continue;
      }
      const after = await read(id);
      for (const key of Object.keys(before)) {
        const [was, is] = [before[key], after[key]].map((v) => JSON.stringify(v));
        if (was !== is) why.push(`${timezoneId}, ${name}: ${key} was ${was} and is ${is}`);
      }
    }

    // A json value is typed as its text, and text that is no JSON holds the save.
    const id = await create({ ...ZERO, dataO: [1] });
    await open(id);
    const shown = await input("data").inputValue();
    if (shown !== "{}") why.push(`the json input shows ${JSON.stringify(shown)}, not {}`);
    await input("data").fill('{"a": ');
    await page.getByTestId("things-op-update-submit").click();
    await page.waitForTimeout(500);
    if ((await form.count()) === 0) why.push("half a json value was saved");
    await input("data").fill('{"a": [1]}');
    await input("dataO").fill("");
    await save();
    const typed = await read(id);
    if (JSON.stringify(typed.data) !== '{"a":[1]}') why.push(`the typed json is stored as ${JSON.stringify(typed.data)}`);
    if (typed.dataO !== null) why.push(`an emptied json? is stored as ${JSON.stringify(typed.dataO)}`);

    // A workflow's start form sends no value for an optional field left blank.
    await page.goto(`${origin}/workflows/trial`);
    await page.getByTestId("workflow-trial-input-thing").click();
    await page.getByRole("option").first().click();
    await page.getByTestId("workflow-trial-submit").click();
    await page.waitForURL(/\/workflows\/trial\/instances\//, { timeout: 10_000 }).catch(() => {});
    const { items } = await (await page.request.get(`${origin}/api/workflows/trial/instances`)).json();
    if (items.length === 0) why.push(`the workflow did not start: ${(await page.locator("main").innerText()).replace(/\s+/g, " ")}`);
    for (const [key, value] of Object.entries(items[0] ?? {})) {
      if (!["thing", "ints"].includes(key) && value !== null) why.push(`the workflow holds ${key}: ${JSON.stringify(value)} for a blank`);
    }
    await context.close();
  }
  return why;
}
