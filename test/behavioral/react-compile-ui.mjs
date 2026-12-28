// The probe of `react-compile-ui/main.ddd`.  run-ui.mjs calls
// `reactCompileProbe` for a case with `textProbe: "react-compile"`.  The app's
// own build has type-checked every page by then; the probe drives the built app
// and reads back what each page computes.

async function post(origin, path, body) {
  const r = await fetch(`${origin}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}

/** Problems found, `[]` when every page is right. */
export async function reactCompileProbe(page, origin) {
  const why = [];
  const say = async (id, want, when) => {
    const got = await page
      .getByTestId(id)
      .first()
      .textContent({ timeout: 15000 })
      .catch((e) => String(e.message));
    if (got !== want) why.push(`${when}, ${id}: "${got}", want "${want}"`);
  };

  const task = await post(origin, "/tasks", {
    title: "kiln",
    due: "2031-05-02T10:00:00.000Z",
    price: "12.50",
    n: 3,
    note: "glaze",
  });

  // `now()`, `today()` and datetime arithmetic.
  let reads = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/due") reads += 1;
  });
  await page.goto(`${origin}/clock`);
  await say("clock-row-plus", "2031-05-09T10:00:00.000Z", "clock");
  await say("clock-row-minus", "2031-05-02T09:00:00.000Z", "clock");
  await say("clock-row-when", "future", "clock");
  await say("clock-today", new Date().toISOString().slice(0, 10), "clock");
  await page.getByTestId("clock-later").click();
  await say("clock-picked", "2031-05-09T10:00:00.000Z", "after Later");
  // A read whose argument is the clock keeps one key for the life of the page.
  await page.waitForTimeout(1000);
  if (reads !== 1) why.push(`clock: the read ran ${reads} times, want 1`);

  // Orderings over optional datetimes, dates and texts.
  await page.goto(`${origin}/absent`);
  await say("present-string", "before", "absent");
  for (const id of ["datetime", "datetimes", "dates", "strings", "state"])
    await say(`absent-${id}`, "no", "absent");

  // Money arithmetic, and a number field bound to money (a page and a component).
  const typed = async (id, text) => {
    await page.getByTestId(id).fill("");
    await page.getByTestId(id).pressSequentially(text);
    const shown = await page.getByTestId(id).inputValue();
    if (shown !== text) why.push(`money, ${id}: the field shows "${shown}" after typing "${text}"`);
  };
  await page.goto(`${origin}/money`);
  await say("money-row-sum", "12.5", "money");
  await say("money-row-less", "12", "money");
  await say("money-row-half", "6.25", "money");
  await say("money-total", "39", "money");
  await say("money-discount", "no discount", "money");
  await typed("money-amount", "1.05");
  await say("money-doubled", "2.1", "typed");
  await say("money-row-sum", "13.55", "typed");
  await typed("money-extra", "2.50");
  await say("money-total", "40", "typed");
  await typed("money-off", "1.");
  await say("money-discount", "discounted", "typed");
  await typed("money-off", "");
  await say("money-discount", "no discount", "emptied");

  // Route parameters have their declared types; text that does not parse is
  // the not-found region.
  await page.goto(`${origin}/`);
  await page.getByTestId("route-link").click();
  await say("done-text", "2 seats in kiln", "route");
  await say("done-next", "3", "route");
  await page.goto(`${origin}/seats/kiln/2/1.25/true/2031-05-02T10:00:00Z`);
  await say("route-next", "3", "route");
  await say("route-upper", "KILN", "route");
  await say("route-price", "2.5", "route");
  await say("route-open", "open", "route");
  await say("route-at", "2031-05-03T10:00:00.000Z", "route");
  for (const bad of ["x/1.25/true/2031-05-02", "2/abc/true/2031-05-02", "2/1.25/yes/2031-05-02"]) {
    await page.goto(`${origin}/seats/kiln/${bad}`);
    const shown = await page
      .getByTestId("not-found")
      .waitFor({ timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    if (!shown) why.push(`route: /seats/kiln/${bad} shows no not-found region`);
  }

  // Page state that starts from a store field shows the restored search.
  await page.goto(`${origin}/search`);
  await page.getByTestId("search-box").fill("kiln");
  await page.getByTestId("search-go").click();
  await page.reload();
  const box = await page.getByTestId("search-box").inputValue();
  if (box !== "kiln") why.push(`search: after a reload the box shows "${box}", want "kiln"`);
  // The frame banner's language picker, over two shipped locales.
  const pickers = await page.getByTestId("locale-switcher").count();
  if (pickers !== 1) why.push(`frame: ${pickers} language pickers, want 1`);

  // A `File?` state takes an upload and is sent to an operation that takes a
  // `File`; with nothing chosen the call is refused.
  await page.goto(`${origin}/attach/${task.id}`);
  const toast = async (text) => {
    const shown = await page
      .getByText(text, { exact: true })
      .waitFor({ timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    if (!shown) why.push(`attach: no "${text}" toast`);
  };
  await page.getByTestId("attach-save").click();
  await toast("refused");
  const uploaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/files");
  await page
    .getByTestId("attach-file")
    .setInputFiles({ name: "glaze.txt", mimeType: "text/plain", buffer: Buffer.from("cobalt") });
  await uploaded;
  await page.getByTestId("attach-save").click();
  await toast("attached");

  await page.goto(`${origin}/fare`);
  await say("fare", "A 1", "fare");
  await page.getByTestId("fare-raise").click();
  await say("fare", "B 3", "after Raise");

  // The error arm of the second context's operation.
  const kiln = await post(origin, "/kilns", { name: "full" });
  await page.goto(`${origin}/claim/${kiln.id}`);
  await page.getByTestId("claim").click();
  await toast("no shelf left");

  // Components, pages and state named like the shell's own bindings.
  await page.goto(`${origin}/names`);
  await say("name-fragment", "a fragment", "names");
  await say("name-link", "a link", "names");
  await say("name-prop", "a tag", "names");
  await say("name-literal", "translated", "names");
  await say("name-state", "kept", "names");
  await say("name-row", "row", "names");
  await page.getByTestId("name-go").click();
  await say("name-back", "Back", "names");
  for (const via of ["name-go-page", "name-link-page"]) {
    await page.goto(`${origin}/names`);
    await page.getByTestId(via).click();
    await say("name-page", "a page", via);
  }

  // A table over a projection's rows.
  await page.goto(`${origin}/titles`);
  const cell = await page
    .getByTestId("titles")
    .getByText("kiln", { exact: true })
    .waitFor({ timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  if (!cell) why.push("titles: the table shows no projection row");

  // A `use` handle: nothing until the call answers, then the record.
  await page.goto(`${origin}/handle/${task.id}`);
  await say("use-title", "kiln", "use");
  await say("use-count", "4", "use");
  await page.getByTestId("use-say").click();
  await toast("about kiln");

  // A component's action writes and calls back, and a workflow run refreshes the
  // record on the page.
  const bumped = await post(origin, "/tasks", {
    title: "wheel",
    due: "2031-05-02T10:00:00.000Z",
    price: "1",
    n: 1,
  });
  await page.goto(`${origin}/writes/${bumped.id}`);
  await say("writes-n", "1", "writes");
  await page.getByTestId("writes-bump").click();
  await page.getByText("bumped", { exact: true }).waitFor({ timeout: 10_000 }).catch(() => {});
  await say("writes-slot", "bumped", "after Bump");
  await page.waitForTimeout(500);
  await say("writes-n", "2", "after Bump");
  await page.getByTestId("writes-twice").locator("[role=combobox]").click();
  await page.getByRole("option", { name: "wheel" }).click();
  await page.getByTestId("writes-twice-submit").click();
  await page.waitForTimeout(1500);
  await say("writes-n", "4", "after the workflow");

  // One operation behind an action's button and an `Action` button of one page.
  await page.goto(`${origin}/twice/${task.id}`);
  await say("more-count", "3", "twice");
  const counts = (n, when) =>
    page
      .getByTestId("more-count")
      .getByText(n, { exact: true })
      .waitFor({ timeout: 15000 })
      .catch(() => why.push(`twice: the count is not ${n} after ${when}`));
  await page.getByTestId("more-add").click();
  await counts("4", "the action");
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await counts("5", "the `Action` button");

  // Two actions of one page, each on its own record.
  await page.goto(`${origin}/pair/${task.id}/${bumped.id}`);
  const count = async (id) => (await (await fetch(`${origin}/api/tasks/${id}`)).json()).n;
  const before = [await count(task.id), await count(bumped.id)];
  await page.getByTestId("pair-second").click();
  await page.getByText("second", { exact: true }).waitFor({ timeout: 10_000 }).catch(() => {});
  const after = [await count(task.id), await count(bumped.id)];
  if (after[0] !== before[0] || after[1] !== before[1] + 1)
    why.push(`pair: Second changed the two counts from ${before} to ${after}`);

  return why;
}
