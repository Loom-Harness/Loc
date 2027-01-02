// The browser half of `generated-lists-ui.ddd`: the search box, the filters and the
// address of the lists `has pages` writes.

import { bearer } from "../support/bearer.mjs";

const ANN = { id: "ann", boss: false };
const BOSS = { id: "bo", boss: true };

/** Returns the reasons the probe failed, empty when it passed. */
export async function generatedListsProbe(browser, origin) {
  const why = [];
  const json = JSON.stringify;
  const expect = (what, got, want) => {
    if (json(got) !== json(want)) why.push(`${what}: ${json(got)}, not ${json(want)}`);
  };
  /** Waits until `read` answers `want`, and says what it answered last. */
  const settles = async (what, read, want) => {
    const deadline = Date.now() + 4_000;
    let got = await read();
    while (json(got) !== json(want) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
      got = await read();
    }
    expect(what, got, want);
  };
  /** A browser of its own, signed in as `who`. */
  const open = async (who) => {
    const context = await browser.newContext({
      extraHTTPHeaders: { authorization: bearer(who) },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
    page.on("response", (r) => {
      if (r.status() >= 400) why.push(`${r.status()} ${r.url()}`);
    });
    const at = (testid) => page.getByTestId(testid);
    return {
      context,
      page,
      at,
      /** The text of the first cell of each row of the list `of`. */
      rows: (of) => () =>
        page.locator(`[data-testid^="${of}-row-"] td:first-child`).allTextContents(),
      query: async () => new URL(page.url()).search,
    };
  };
  const part = async (what, who, run) => {
    const tab = await open(who);
    await run(tab).catch((e) => why.push(`${what}: ${e.message.split("\n").slice(0, 3).join(" ")}`));
    await tab.context.close();
  };

  const seed = await open(BOSS);
  const post = async (path, data) => {
    const sent = await seed.context.request.post(`${origin}/api/${path}`, { data });
    if (!sent.ok()) why.push(`seed ${json(data)}: ${sent.status()} ${await sent.text()}`);
    return sent.ok() ? (await sent.json()).id : undefined;
  };
  const ann = await post("people", { name: "Ann" });
  for (let i = 0; i < 11; i++) await post("people", { name: `Person ${String(i).padStart(2, "0")}` });
  const task = (title, rest = {}) =>
    post("tasks", {
      title,
      status: "Open",
      urgent: false,
      cost: "1.50",
      lang: "English",
      pay: 10,
      ...rest,
    });
  const ordinary = Array.from({ length: 11 }, (_, i) => `job ${String(i).padStart(2, "0")}`);
  for (const title of ordinary) await task(title);
  await task("paint the side door", { status: "Done", urgent: true, lang: "French", assignee: ann });
  await task("paint the roof", { status: "Blocked", cost: "70.00", due: "2027-01-31T10:00:00Z", pay: 99 });
  for (const [name, status, weight] of [
    ["first", "Open", 1],
    ["second", "Done", 2],
    ["third", "Done", 3],
  ])
    await post("marks", { name, status, weight, pay: weight * 10 });
  await seed.context.close();

  const FIRST = ordinary.slice(0, 10);
  const SECOND = ["job 10", "paint the roof", "paint the side door"];
  const byTitle = "sortKey=title&sortDir=asc";

  let link;
  await part("the list", ANN, async ({ page, at, rows, query }) => {
    const tasks = rows("tasks");
    await page.goto(`${origin}/tasks?${byTitle}`);
    await settles("the first page", tasks, FIRST);
    await page.getByRole("button", { name: "Next" }).click();
    await settles("the second page", tasks, SECOND);
    await settles("its address", query, `?${byTitle}&pageNum=2`);
    await page.goBack();
    await settles("the first page again", tasks, FIRST);
    // A row of the second page, found from the first.
    await at("tasks-filter-q").pressSequentially("door", { delay: 30 });
    await settles("a row of the second page", tasks, ["paint the side door"]);
    await at("tasks-filter-q").fill("paint");
    await settles("two rows", tasks, SECOND.slice(1));
    await at("tasks-filter-status").click();
    await at("tasks-filter-status-option-Done").click();
    await settles("one of them", tasks, ["paint the side door"]);
    await page.keyboard.press("Escape");
    link = page.url();
    expect("the link", new URL(link).searchParams.get("q"), "paint");
    await page.goBack();
    await settles("the status undone", tasks, SECOND.slice(1));
    await at("tasks-filter-q").fill("nothing of the kind");
    await settles("no row", () => page.getByText("No tasks found.").count(), 1);
    await at("tasks-filters-clear").click();
    await settles("cleared", tasks, FIRST);
    await settles("the address once cleared", query, `?${byTitle}`);
    // The app reads `lang` from the address itself, so this filter is not in it.
    await at("tasks-filter-lang").click();
    await at("tasks-filter-lang-option-French").click();
    await settles("a filter the address leaves out", tasks, ["paint the side door"]);
    await settles("its address", query, `?${byTitle}`);
  });

  await part("the link, for someone else", BOSS, async ({ page, at, rows }) => {
    await page.goto(link);
    await settles("the same row", rows("tasks"), ["paint the side door"]);
    expect("the same text", await at("tasks-filter-q").inputValue(), "paint");
    expect("the same status", await at("tasks-filter-status").innerText(), "Done");
    const heard = page.getByRole("button", { name: "Status", description: "Done", exact: true });
    expect("the status a screen reader says", await heard.count(), 1);
  });

  await part("a masked field", ANN, async ({ page, rows }) => {
    const asked = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (/^\/api\/(tasks|marks)$/.test(url.pathname)) asked.push(url.search);
    });
    await page.goto(`${origin}/tasks?${byTitle}&payFrom=90`);
    await settles("its parameter in the address of the page", rows("tasks"), FIRST);
    await page.goto(`${origin}/marks?payFrom=30&sortKey=name&sortDir=asc`);
    await settles("the same on a record of the author's own", async () => (await rows("marks")()).length, 3);
    expect("the controls of masked fields", await page.locator('[data-testid*="-filter-pay"]').count(), 0);
    expect("what the lists were asked", asked.filter((s) => s.includes("pay")), []);
  });

  await part("a record of the author's own", ANN, async ({ page, at }) => {
    const marks = () => page.locator('[data-testid^="marks-row-"]').count();
    await page.goto(`${origin}/marks`);
    await settles("every mark", marks, 3);
    await at("marks-filter-status").click();
    await at("marks-filter-status-option-Done").click();
    await settles("the marks done", marks, 2);
    await at("marks-filter-least").fill("3");
    await settles("the heavy one of them", marks, 1);
    await page.goBack();
    await settles("both again", marks, 2);
  });

  await part("a list without filters", ANN, async ({ page, at, rows, query }) => {
    await page.goto(`${origin}/people`);
    await settles("ten people", async () => (await rows("people")()).length, 10);
    expect("no controls", await at("people-filters").count(), 0);
    await page.getByRole("button", { name: "Name" }).click();
    await settles("in order", async () => (await rows("people")())[0], "Ann");
    await page.getByRole("button", { name: "Next" }).click();
    await settles("the last two", rows("people"), ["Person 09", "Person 10"]);
    await settles("the address", query, "?sortKey=name&sortDir=asc&pageNum=2");
    await page.reload();
    await settles("the last two, loaded anew", rows("people"), ["Person 09", "Person 10"]);
  });

  await part("a page past the last one", ANN, async ({ page, at, rows, query }) => {
    await page.goto(`${origin}/tasks?${byTitle}&pageNum=9`);
    await at("past-last-page").waitFor();
    expect("no word of an empty list", await page.getByText("No tasks found.").count(), 0);
    await at("past-last-page").getByRole("button").click();
    await settles("the last page", rows("tasks"), SECOND);
    await settles("its address", query, `?${byTitle}&pageNum=2`);
  });

  await part("an amount with too many digits", ANN, async ({ page, at, rows, query }) => {
    await page.goto(`${origin}/tasks?${byTitle}&costFrom=1.23456`);
    await settles("a link with one filters nothing", rows("tasks"), FIRST);
    await at("tasks-filter-costFrom").fill("60.12345");
    await settles("marked", () => at("tasks-filter-costFrom").getAttribute("aria-invalid"), "true");
    await at("tasks-filter-costFrom").press("Enter");
    await page.waitForTimeout(400);
    expect("its rows", await rows("tasks")(), FIRST);
    await at("tasks-filter-costFrom").fill("60.1000");
    await settles("one that fits", rows("tasks"), ["paint the roof"]);
    await settles("as the address has it", async () => (await query()).includes("costFrom=60.1"), true);
  });

  await part("a slow first answer", ANN, async ({ page, at, rows }) => {
    await page.goto(`${origin}/tasks?${byTitle}`);
    await settles("the first page", rows("tasks"), FIRST);
    let late;
    await page.route("**/api/tasks?*", async (route) => {
      if (new URL(route.request().url()).searchParams.get("q") !== "roof") return route.continue();
      const answer = await route.fetch();
      await new Promise((go) => {
        late = go;
      });
      await route.fulfill({ response: answer }).catch(() => {});
    });
    await at("tasks-filter-q").fill("roof");
    await settles("the first question", async () => late !== undefined, true);
    await at("tasks-filter-q").fill("door");
    await settles("the second answer", rows("tasks"), ["paint the side door"]);
    late();
    await page.waitForTimeout(400);
    expect("the rows once the first answer is there", await rows("tasks")(), ["paint the side door"]);
  });

  return why;
}
