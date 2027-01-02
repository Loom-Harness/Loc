// The browser half of `list-filter-ui.ddd`: what the filters of a page send and
// which rows they leave.

/** Returns the reasons the probe failed, empty when it passed. */
export async function listFilterProbe(browser, origin) {
  const why = [];
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const at = (testid) => page.getByTestId(testid);
  const expect = (what, got, want) => {
    const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
    if (g !== w) why.push(`${what}: ${g}, not ${w}`);
  };
  /** Waits until `read` answers `want`, and says what it answered last. */
  const settles = async (what, read, want) => {
    const deadline = Date.now() + 5_000;
    let got = await read();
    while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < deadline) {
      await page.waitForTimeout(50);
      got = await read();
    }
    expect(what, got, want);
  };
  const part = async (what, run) => {
    await run().catch((e) => why.push(`${what}: ${e.message.split("\n")[0]}`));
  };
  const searches = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/api/task-search") searches.push(url.searchParams);
  });
  const refused = [];
  page.on("response", (r) => {
    if (r.status() >= 400) refused.push(`${new URL(r.url()).pathname} ${r.status()}`);
  });
  for (const data of [
    { title: "door", status: "Open", cost: "1.50" },
    { title: "roof", status: "Blocked", cost: "1.50" },
    { title: "wall", status: "Done", cost: "2.00" },
    { title: "well", status: "Done", cost: "3.00" },
  ]) {
    const sent = await page.request.post(`${origin}/api/tasks`, { data });
    if (!sent.ok()) why.push(`seed ${data.title}: ${sent.status()} ${await sent.text()}`);
  }
  const rows = (testid) => async () => (await at(testid).allTextContents()).sort();

  await part("several", async () => {
    await page.goto(`${origin}/several`);
    await settles("rows of one status", rows("several-row"), ["door"]);
    await at("several-two").click();
    await settles("rows of two statuses", rows("several-row"), ["door", "wall"]);
    expect("the statuses sent", searches.at(-1)?.getAll("status"), ["Open", "Done"]);
    expect("the amounts sent", searches.at(-1)?.getAll("costs"), ["1.5", "2"]);
  });

  const kept = rows("kept-row");
  const query = async () => new URL(page.url()).search;
  const entries = () => page.evaluate(() => window.history.length);
  const ALL = ["door", "roof"]; // a page holds two rows

  await part("a link", async () => {
    await page.goto(
      `${origin}/kept?status=Open&status=Done&sure=true&least=1.50&size=5&sortKey=title&sortDir=desc&q=from%20a%20link`,
    );
    await settles("its rows", () => at("kept-row").allTextContents(), ["well", "wall", "door"]);
    expect("its text", await at("kept-title").inputValue(), "from a link");
    expect("its switch", await at("kept-sure").getAttribute("aria-checked"), "true");
    expect("its amount", await at("kept-least").textContent(), "least");
  });

  await part("a wrong link", async () => {
    await page.goto(
      `${origin}/kept?status=Open&status=Lost&only=Lost&sure=maybe&least=much&from=soon&who=me&size=0&pageNum=-3&sortKey=lost&sortDir=sideways`,
    );
    await settles("its rows", kept, ALL);
    expect("its switch", await at("kept-sure").getAttribute("aria-checked"), "false");
    expect("its amount", await at("kept-least").textContent(), "any");
  });

  await part("changes", async () => {
    await page.goto(`${origin}/kept?other=1`);
    await settles("the rows at first", kept, ALL);
    const before = await entries();
    await at("kept-more").click();
    await settles("the second page", kept, ["wall", "well"]);
    expect("its address", await query(), "?other=1&pageNum=2");
    await at("kept-open").click();
    await settles("the open rows", kept, ["door"]);
    // The start value of the page number leaves the address.
    expect("their address", await query(), "?other=1&status=Open");
    expect("entries of two changes, one of them of two states", (await entries()) - before, 2);
    await at("kept-note").fill("mine");
    await page.goBack();
    await settles("the second page again", kept, ["wall", "well"]);
    await page.goBack();
    await settles("the rows at first again", kept, ALL);
    expect("the address at first", await query(), "?other=1");
    await page.goForward();
    await settles("the second page, going forward", kept, ["wall", "well"]);
    expect("a state of the page alone", await at("kept-note").inputValue(), "mine");
    await page.reload();
    await settles("the second page, loaded anew", kept, ["wall", "well"]);
  });

  await part("typing", async () => {
    await page.goto(`${origin}/kept`);
    await settles("the rows at first", kept, ALL);
    const before = await entries();
    await at("kept-title").pressSequentially("front door", { delay: 40 });
    await settles("the address of a text", query, "?q=front+door");
    expect("the entries of a text", (await entries()) - before, 1);
    expect("the text typed", await at("kept-title").inputValue(), "front door");
    // A change right after typing takes the text along.
    await at("kept-title").pressSequentially("s");
    await at("kept-more").click();
    await settles("the address after both", query, "?q=front+doors&pageNum=2");
    await page.goBack();
    await page.goBack();
    await settles("the text one step before", () => at("kept-title").inputValue(), "front door");
    await page.goBack();
    await settles("the text at first", () => at("kept-title").inputValue(), "");
  });

  await part("leaving", async () => {
    await page.goto(`${origin}/kept`);
    await settles("the rows at first", kept, ALL);
    await at("kept-title").pressSequentially("half a wo");
    await at("kept-away").click();
    await page.waitForURL("**/several");
    await page.waitForTimeout(400);
    expect("the page gone to", new URL(page.url()).pathname, "/several");
    await page.goBack();
    await settles("the switch set on leaving", () => at("kept-sure").getAttribute("aria-checked"), "true");
    expect("the text typed on leaving", await at("kept-title").inputValue(), "half a wo");
    await at("kept-afresh").click();
    await settles("the address of a link to the page", query, "");
    await settles("its text", () => at("kept-title").inputValue(), "");
  });

  expect("refused searches", refused, []);
  await page.close();
  return why;
}
