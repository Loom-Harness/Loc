// The browser half of `page-macros-ui.ddd`: pages written out by an unfold show
// and offer what the model gained later, and an `except:` keeps its entry out.

/** Returns the reasons the probe failed, empty when it passed. */
export async function pageMacrosProbe(browser, origin) {
  const why = [];
  const page = await browser.newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const at = (id) => page.getByTestId(id);
  const post = (path, data) => page.request.post(`${origin}/api${path}`, { data });
  const expect = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want))
      why.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const task = { title: "roof", done: true, pin: "77", estimate: 5, marks: [3, 4] };
  const { id } = await (await post("/tasks", task)).json();

  // The menu links the pages written by hand, and none that takes a parameter.
  await page.goto(`${origin}/`);
  await at("nav-board").waitFor({ timeout: 10_000 });
  const links = await at("nav-sidebar").locator("a").evaluateAll((all) =>
    all.map((a) => `${a.innerText.trim()} ${a.getAttribute("href")}`),
  );
  expect("the links of the menu", links, ["Tasks /tasks", "Board /board"]);

  // The list and the record, each with what came after the unfold.
  await page.goto(`${origin}/tasks`);
  await at(`tasks-row-${id}`).waitFor({ timeout: 10_000 });
  const heads = async (table) => (await table.locator("thead th").allInnerTexts()).map((t) => t.trim());
  expect("the columns of the list", await heads(page.locator("table")), ["Title", "Done", "Estimate"]);
  await page.goto(`${origin}/tasks/${id}`);
  await at("tasks-detail-estimate").getByText("5").waitFor({ timeout: 10_000 });
  const cells = async (card) => (await at(card).locator("tbody td").allInnerTexts()).map((t) => t.trim());
  expect("the card of the list field", await cells("tasks-detail-marks"), ["3", "4"]);
  expect("the card of the parts, before one", await cells("tasks-detail-steps"), []);
  await at("tasks-detail-lead").getByText("—").waitFor({ timeout: 10_000 });

  // A part the task has not: every line says so.
  await page.goto(`${origin}/glance/${id}`);
  await at("glance").waitFor({ timeout: 10_000 });
  const missing = (await at("glance").innerText()).match(/—/g) ?? [];
  expect("the lines of the missing part", missing.length, 4);
  await page.goto(`${origin}/tasks/${id}`);
  await at("tasks-detail-steps").waitFor({ timeout: 10_000 });

  expect("the plan answers", (await post(`/tasks/${id}/plan`, { name: "tiles", hours: 8 })).status(), 204);
  await page.reload();
  await at("tasks-detail-lead").getByText("tiles").waitFor({ timeout: 10_000 });
  expect("the card of the parts", await cells("tasks-detail-steps"), ["tiles", "8", "Yes", "a, b"]);
  const text = await page.locator("body").innerText();
  if (/pin/i.test(text)) why.push("the secret `pin` is on the page");

  // The page written by hand.
  await page.goto(`${origin}/board`);
  await page.getByRole("link", { name: "roof" }).waitFor({ timeout: 10_000 });
  await at("board-totals").getByText("Total estimate").waitFor({ timeout: 10_000 });
  const figures = (await at("board-totals").innerText()).split(/\s*\n\s*/).filter(Boolean);
  expect("the figures of the board", figures, ["Tasks", "1", "Total estimate", "5"]);
  const widest = (await at("board-widest").innerText()).split(/\s*\n\s*/).filter(Boolean);
  expect("a figure no row gives", widest, ["Hours", "—"]);
  expect("the columns of the board", await heads(page.locator("table")), ["Task", "Estimate"]);
  await page.getByRole("link", { name: "roof" }).click();
  await at("glance").getByText("tiles").waitFor({ timeout: 10_000 });
  await at("glance-plan").getByText("Total hours").waitFor({ timeout: 10_000 });
  const plan = (await at("glance-plan").innerText()).split(/\s*\n\s*/).filter(Boolean);
  const day = plan.splice(5, 1)[0] ?? "";
  expect("the figures of the plan", plan, ["Total hours", "8", "Open", "Yes", "Day", "Shut", "—"]);
  if (!day || /T\d\d:/.test(day)) why.push(`the day of the plan is not formatted: ${day}`);
  expect("the title on the glance", await at("tasks-detail-title").innerText(), "roof");
  expect("the display on the glance", await at("tasks-detail-display").count(), 0);

  // What may be done with a record: the operations that came later, on the unfolded
  // page and on the one written by hand.
  const offered = async () => {
    await at("tasks-op-finish").waitFor({ timeout: 10_000 });
    const ids = await page.locator("button[data-testid^=tasks-op-]").evaluateAll((all) =>
      all.map((b) => b.dataset.testid),
    );
    return [...ids, ...((await at("tasks-destroy").count()) ? ["tasks-destroy"] : [])];
  };
  expect("the actions of the glance", await offered(), ["tasks-op-finish", "tasks-destroy"]);
  expect("a finished task offers `finish`", await at("tasks-op-finish").isDisabled(), true);
  const open = await (await post("/tasks", { ...task, title: "door", done: false })).json();
  await page.goto(`${origin}/tasks/${open.id}`);
  expect("the actions of the record", await offered(), [
    "tasks-op-plan",
    "tasks-op-finish",
    "tasks-op-update",
    "tasks-destroy",
  ]);
  await page.locator("[data-testid=tasks-op-finish]:enabled").click({ timeout: 10_000 });
  await at("tasks-op-finish-submit").click();
  await at("tasks-detail-done").getByText("Yes").waitFor({ timeout: 10_000 });
  page.on("dialog", (d) => d.accept());
  await page.goto(`${origin}/glance/${open.id}`);
  await at("tasks-destroy").click({ timeout: 10_000 });
  await page.waitForURL(`${origin}/tasks`, { timeout: 10_000 });
  expect("the deleted task", (await page.request.get(`${origin}/api/tasks/${open.id}`)).status(), 404);
  return why;
}
