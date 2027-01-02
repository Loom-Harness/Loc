// The browser half of `filter-bar-ui/filter-bar-ui.ddd`: what the filters of a
// list send, what the address says, and how they answer to the keyboard, a
// phone, another time zone and a second language.

/** Returns the reasons the probe failed, empty when it passed. */
export async function filterBarProbe(browser, origin) {
  const why = [];
  const json = JSON.stringify;
  /** A tab, with the searches it sent and what it can be asked. */
  const open = async (options = {}) => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
    const searches = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname === "/api/task-find") searches.push(url.searchParams);
    });
    page.on("response", (r) => {
      if (r.status() >= 400) why.push(`${r.status()} ${r.url()}`);
    });
    const at = (testid) => page.getByTestId(testid);
    return {
      context,
      page,
      searches,
      at,
      rows: () => at("f-row").allTextContents(),
      query: async () => new URL(page.url()).search,
      last: (name) => searches.at(-1)?.getAll(name),
      entries: () => page.evaluate(() => window.history.length),
    };
  };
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
  const part = async (what, options, run) => {
    const tab = await open(options);
    await run(tab).catch((e) => why.push(`${what}: ${e.message.split("\n").slice(0, 3).join(" ")}`));
    await tab.context.close();
  };

  const seed = await browser.newPage();
  const post = async (path, data) => {
    const sent = await seed.request.post(`${origin}/api/${path}`, { data });
    if (!sent.ok()) why.push(`seed ${json(data)}: ${sent.status()} ${await sent.text()}`);
    return sent.ok() ? (await sent.json()).id : undefined;
  };
  const ann = await post("people", { name: "Ann" });
  await post("people", { name: "Bob" });
  const task = (title, rest = {}) =>
    post("tasks", { title, status: "Open", cost: "1.50", done: false, ...rest });
  await task("attic", { status: "Blocked", cost: "9.00" });
  await task("boiler", { effort: 3, done: true });
  await task("cellar", { assignee: ann, day: "2027-01-31" });
  // The last minute of 31 January in Los Angeles, and in Tokyo.
  await task("door", { due: "2027-02-01T07:59:00Z", status: "Done" });
  await task("eaves", { due: "2027-01-31T14:59:00Z", effort: 5 });
  await seed.close();
  const FIRST = ["attic", "boiler"];
  const home = async (tab, search = "") => {
    await tab.page.goto(`${origin}/filtered${search}`);
    if (!search) await settles("the rows at first", tab.rows, FIRST);
  };
  /** Ticks or picks `option` in the select `control`. */
  const pick = async ({ at }, control, option) => {
    await at(control).click();
    await at(`${control}-option-${option}`).click();
  };

  await part("each control", {}, async (tab) => {
    const { page, at, rows, query, last, entries } = tab;
    /** One change from the second page: one entry, back on page 1, and Back undoes it. */
    const narrows = async (what, change, want, address) => {
      await home(tab);
      await at("f-next").click();
      await settles(`${what}: the second page`, rows, ["cellar", "door"]);
      const before = await entries();
      await change();
      await settles(`${what}: its rows`, rows, want);
      await settles(`${what}: its address`, query, address);
      expect(`${what}: its entries`, (await entries()) - before, 1);
      expect(`${what}: the page asked for`, last("page"), ["1"]);
      await page.goBack();
      await settles(`${what}: undone`, rows, ["cellar", "door"]);
      await settles(`${what}: the address undone`, query, "?pageNum=2");
    };
    await narrows(
      "text",
      () => at("f-q").pressSequentially("eave", { delay: 40 }),
      ["eaves"],
      "?q=eave",
    );
    expect("the text undone", await at("f-q").inputValue(), "");
    await narrows("a status", () => pick(tab, "f-status", "Done"), ["door"], "?status=Done");
    await page.keyboard.press("Escape");
    await narrows("yes", () => pick(tab, "f-done", "true"), ["boiler"], "?done=true");
    await narrows("a person", () => pick(tab, "f-assignee", ann), ["cellar"], `?assignee=${ann}`);
    await narrows(
      "a first day",
      () => at("f-day-from").fill("2027-01-31"),
      ["cellar"],
      "?dayFrom=2027-01-31",
    );
    await narrows(
      "a last day",
      () => at("f-day-to").fill("2027-01-31"),
      ["cellar"],
      "?dayTo=2027-01-31",
    );
    await narrows(
      "a number",
      () => at("f-effort").pressSequentially("4", { delay: 40 }),
      ["eaves"],
      "?effortFrom=4",
    );
    await narrows(
      "an amount",
      async () => {
        await at("f-cost").pressSequentially("1.50", { delay: 40 });
        await at("f-cost").press("Enter");
      },
      FIRST.slice(1).concat("cellar"),
      "?costTo=1.5",
    );
  });

  await part("several at once", {}, async (tab) => {
    const { page, at, rows, query, last } = tab;
    await home(tab);
    await at("f-status").click();
    await at("f-status-option-Done").click();
    await at("f-status-option-Blocked").click();
    await settles("the rows of two statuses", rows, ["attic", "door"]);
    // In the order of the enum, whatever the order of the clicks.
    expect("the statuses sent", last("status"), ["Blocked", "Done"]);
    expect("what the select reads", await at("f-status").innerText(), "Blocked, Done");
    await page.keyboard.press("Escape");
    await at("f-q").fill("oo");
    await at("f-q").press("Enter");
    await settles("the rows of both filters", rows, ["door"]);
    await page.reload();
    await settles("the rows of the link", rows, ["door"]);
    expect("the text of the link", await at("f-q").inputValue(), "oo");
    await at("bar-clear").click();
    await settles("the rows after Clear", rows, FIRST);
    expect("the address after Clear", await query(), "");
    expect("the text after Clear", await at("f-q").inputValue(), "");
    expect("what the select reads after Clear", await at("f-status").innerText(), "Any");
    expect("Clear itself", await at("bar-clear").count(), 0);
    expect(
      "where the focus is after Clear",
      await page.evaluate(() => document.activeElement?.getAttribute("role")),
      "search",
    );
    await page.goBack();
    await settles("Clear undone", rows, ["door"]);
    await at("f-status").click();
    await at("f-status-option-Done").click();
    await at("f-status-option-Blocked").click();
    await settles("nothing ticked", query, "?q=oo");
    expect("no status sent", last("status"), []);
  });

  await part("typing", {}, async (tab) => {
    const { page, at, rows, searches, last } = tab;
    await home(tab);
    const sent = searches.length;
    await at("f-q").pressSequentially("cellar", { delay: 60 });
    await settles("the rows of a text", rows, ["cellar"]);
    expect(
      "the texts sent",
      searches.slice(sent).map((s) => s.get("q")),
      ["cellar"],
    );
    // Back while a text is being typed gives it up.
    await at("f-q").pressSequentially("xyz");
    await page.goBack();
    await page.waitForTimeout(500);
    await settles("the rows after Back", rows, FIRST);
    expect("the text given up", await at("f-q").inputValue(), "");
    // Also where the step undone is another filter's.
    await pick(tab, "f-done", "true");
    await settles("the rows of the other filter", rows, ["boiler"]);
    await at("f-q").pressSequentially("xyz");
    await page.goBack();
    await page.waitForTimeout(500);
    expect("the address after Back", await tab.query(), "");
    expect("the text given up again", await at("f-q").inputValue(), "");
    // A date typed by hand passes through years that are not meant.
    const dates = searches.length;
    await at("f-day-from").focus();
    await page.keyboard.type("01312027", { delay: 450 });
    await settles("the rows of a typed date", rows, ["cellar"]);
    expect(
      "the dates sent",
      searches.slice(dates).map((s) => s.get("dayFrom")),
      ["2027-01-31"],
    );
    // A year of five digits is no date the server takes.
    for (const end of ["f-day-from", "f-due-to"]) {
      const years = searches.length;
      await at(end).fill("12027-01-31");
      await page.waitForTimeout(400);
      expect(`a year of five digits in ${end}`, await at(end).getAttribute("aria-invalid"), "true");
      expect(`the long years sent from ${end}`, searches.length - years, 0);
      await at("f-q").focus();
    }
    await at("f-day-from").focus();
    // Half a date is none, and goes when the input is left.
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Tab");
    await at("f-q").focus();
    expect("half a date", await at("f-day-from").inputValue(), "2027-01-31");
    await at("f-day-from").fill("");
    await settles("no date", rows, FIRST);
    expect("no date sent", last("dayFrom"), []);
    // A number too large for the field is not asked for.
    const numbers = searches.length;
    await at("f-effort").fill("99999999999");
    await at("f-effort").press("Enter");
    await page.waitForTimeout(400);
    expect("a wrong number", await at("f-effort").getAttribute("aria-invalid"), "true");
    expect("the wrong numbers sent", searches.length - numbers, 0);
  });

  await part("an input method", {}, async (tab) => {
    const { context, page, at, rows, searches, entries } = tab;
    await home(tab);
    const keys = await context.newCDPSession(page);
    await at("f-q").focus();
    const sent = searches.length;
    const before = await entries();
    for (const text of ["d", "do"]) {
      await keys.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      await page.waitForTimeout(400);
    }
    await keys.send("Input.insertText", { text: "door" });
    await settles("the rows of a composed text", rows, ["door"]);
    expect(
      "the composed texts sent",
      searches.slice(sent).map((s) => s.get("q")),
      ["door"],
    );
    expect("the entries of a composed text", (await entries()) - before, 1);
  });

  await part("a slow first answer", {}, async (tab) => {
    const { page, at, rows } = tab;
    await home(tab);
    let late;
    await page.route("**/api/task-find*", async (route) => {
      if (new URL(route.request().url()).searchParams.get("q") !== "attic") return route.continue();
      const answer = await route.fetch();
      await new Promise((go) => {
        late = go;
      });
      await route.fulfill({ response: answer }).catch(() => {});
    });
    await at("f-q").fill("attic");
    await at("f-q").press("Enter");
    await settles("the first question", async () => late !== undefined, true);
    await at("f-q").fill("door");
    await at("f-q").press("Enter");
    await settles("the answer to the second question", rows, ["door"]);
    late();
    await page.waitForTimeout(400);
    expect("the rows once the first answer is there", await rows(), ["door"]);
  });

  for (const [timezoneId, before, want] of [
    ["America/Los_Angeles", "2027-02-01T08:00:00.000Z", ["door", "eaves"]],
    ["Asia/Tokyo", "2027-01-31T15:00:00.000Z", ["eaves"]],
  ])
    await part(timezoneId, { timezoneId }, async (tab) => {
      const { at, rows, last, page } = tab;
      await home(tab);
      await at("f-due-to").fill("2027-01-31");
      await settles(`until 31 January in ${timezoneId}`, rows, want);
      expect(`the end sent from ${timezoneId}`, last("dueBefore"), [before]);
      await page.reload();
      await settles(`the day shown in ${timezoneId}`, () => at("f-due-to").inputValue(), "2027-01-31");
      await at("f-due-from").fill("2027-01-31");
      await settles(`on 31 January in ${timezoneId}`, rows, want);
    });

  await part("the keyboard alone", {}, async (tab) => {
    const { page, rows, query } = tab;
    await home(tab);
    const bar = page.getByRole("search", { name: "Filters" });
    await bar.getByRole("textbox", { name: "Search" }).focus();
    /** The focus moves a moment after the key: waits for the option `name` to have it. */
    const focused = (name) =>
      page.waitForFunction((n) => document.activeElement?.textContent === n, name);
    await page.keyboard.press("Tab");
    const status = bar.getByRole("button", { name: /^Status/ });
    expect("Tab goes to the status", await status.evaluate((e) => e === document.activeElement), true);
    await page.keyboard.press("Enter");
    const done = page.getByRole("menuitemcheckbox", { name: "Done" });
    await focused("Open");
    await page.keyboard.press("End");
    await focused("Done");
    await page.keyboard.press("Space");
    await settles("a status ticked by key", rows, ["door"]);
    expect("what is announced", await done.getAttribute("aria-checked"), "true");
    await page.keyboard.press("Escape");
    await settles("the focus back", () => status.evaluate((e) => e === document.activeElement), true);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await focused("Any");
    await page.keyboard.press("End");
    await focused("No");
    await page.keyboard.press("Enter");
    await settles("No picked by key", query, "?status=Done&done=false");
    await settles("the group of the days", () => bar.getByRole("group", { name: "Due" }).count(), 1);
    const clear = bar.getByRole("button", { name: "Clear" });
    await clear.focus();
    await page.keyboard.press("Enter");
    await settles("cleared by key", rows, FIRST);
  });

  await part("a phone", { viewport: { width: 375, height: 800 } }, async (tab) => {
    const { page, at } = tab;
    await home(tab);
    const width = async (testid) => Math.round((await at(testid).boundingBox()).width);
    const bar = await width("bar");
    for (const testid of ["f-q", "f-status", "f-done", "f-effort"])
      expect(`the width of ${testid}`, await width(testid), bar);
    expect(
      "what stands out to the right",
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      0,
    );
  });

  await part("another language", {}, async (tab) => {
    const { page, at, rows } = tab;
    await page.goto(`${origin}/filtered?lang=fr&status=Done&done=false`);
    await settles("the rows of a link", rows, ["door"]);
    const bar = page.getByRole("search", { name: "Filtres" });
    expect("the status", await bar.getByRole("button", { name: /^État/ }).innerText(), "Terminé");
    expect("yes or no", await at("f-done").innerText(), "Non");
    expect("no person", await at("f-assignee").innerText(), "Tous");
    expect("the group of the days", await bar.getByRole("group", { name: "Échéance" }).count(), 1);
    expect("the first day", await at("f-due-from").getAttribute("aria-label"), "Du");
    expect("Clear", await at("bar-clear").innerText(), "Effacer");
  });

  await part("controls by themselves", {}, async (tab) => {
    const { page, at } = tab;
    await page.goto(`${origin}/controls`);
    const held = () => at("c-held").textContent();
    await settles("the page", held, "nothing");
    for (const [control, text] of [
      ["c-text", "a"],
      ["c-amount", "7"],
      ["c-big", "9007199254740993"],
    ]) {
      await at(control).fill(text);
      await settles(`${control} filled`, held, "something");
      expect(`the text of ${control}`, await at(control).inputValue(), text);
      await at(control).fill("");
      await settles(`${control} emptied`, held, "nothing");
    }
    await pick(tab, "c-size", "Large");
    await settles("a size", held, "something");
    await pick(tab, "c-size", "none");
    await settles("no size", held, "nothing");
    await at("c-sizes").click();
    await at("c-sizes-option-Large").click();
    await at("c-sizes-option-Small").click();
    await settles("two sizes", () => at("c-sizes").innerText(), "Small, Large");
    await page.keyboard.press("Escape");
    await at("c-one").click();
    expect("a select that always holds a value", await at("c-one-option-none").count(), 0);
    await at("c-one-option-Done").click();
    await settles("the one picked", () => at("c-chosen").textContent(), "done");
    expect("the message of a day", await page.getByRole("alert").textContent(), "Pick a day");
    await at("c-day").fill("2027-02-28");
    await settles("no message", () => page.getByRole("alert").count(), 0);
    expect("no Clear", await at("c-bar-clear").count(), 0);
    await at("c-sure").click();
    await at("c-bar-clear").click();
    await settles("the switch put back", () => at("c-sure").getAttribute("aria-checked"), "false");
  });

  return why;
}
