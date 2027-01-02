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

  await page.close();
  return why;
}
