// The browser half of `page-per-path-ui.ddd`: a route opened on one record and
// then on another, inside the app and with the browser's Back button.

/** Returns the reasons the probe failed, empty when it passed. */
export async function pagePerPathProbe(browser, origin) {
  const why = [];
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));

  const create = async (data) =>
    (await (await page.request.post(`${origin}/api/invoices`, { data })).json()).id;
  const read = async (id) => (await page.request.get(`${origin}/api/invoices/${id}`)).json();
  const expect = (what, got, want) => {
    if (got !== want) why.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const at = (testid) => page.getByTestId(testid);
  const writes = [];
  page.on("request", (r) => {
    if (r.method() === "POST") writes.push(new URL(r.url()).pathname);
  });

  /** Run one part on records of its own; what stops it is one more reason. */
  const part = async (what, run) => {
    const b = await create({ number: `${what} B`, pieces: 2 });
    const a = await create({ number: `${what} A`, pieces: 1, replaces: b });
    await run(a, b).catch((e) => why.push(`${what}: ${e.message.split("\n")[0]}`));
  };

  // A generated detail page: the Update dialog is open on B when Back leads to A.
  await part("detail", async (a, b) => {
  await page.goto(`${origin}/invoices/${a}`);
  await at("invoices-detail-replaces").getByRole("link").click();
  await page.waitForURL(`**/invoices/${b}`);
  await at("invoices-detail-number").getByText("detail B", { exact: true }).waitFor();
  await at("invoices-op-update").click();
  await at("invoices-op-update-input-pieces").fill("77");
  await page.goBack();
  await page.waitForURL(`**/invoices/${a}`);
  await at("invoices-detail-number").getByText("detail A", { exact: true }).waitFor();
  await at("invoices-op-update-form")
    .waitFor({ state: "detached", timeout: 5_000 })
    .catch(() => why.push("the dialog opened on B is still open on A"));
  // The page behind the dialog takes clicks again, and its dialog holds A.
  await at("invoices-op-update").click({ timeout: 5_000 }).catch(() => {});
  expect("A's dialog holds the number", await at("invoices-op-update-input-number").inputValue(), "detail A");
  await at("invoices-op-update-input-pieces").fill("5");
  await at("invoices-op-update-submit").click();
  await at("invoices-op-update-form").waitFor({ state: "detached", timeout: 10_000 });
  const [savedA, savedB] = [await read(a), await read(b)];
  expect("A's number", savedA.number, "detail A");
  expect("A's pieces", savedA.pieces, 5);
  expect("B's pieces", savedB.pieces, 2);
  });

  // A written page: a text typed for B is not in the field on A.
  await part("note", async (a, b) => {
  await page.goto(`${origin}/note/${b}`);
  await at("note-to").fill("typed for B");
  await page.getByRole("link", { name: "note A", exact: true }).click();
  await page.waitForURL(`**/note/${a}`);
  await at("note-number").getByText("note A", { exact: true }).waitFor();
  expect("the field on A holds", await at("note-to").inputValue(), "");
  await at("note-to").fill("A2");
  await at("note-save").click();
  await page.getByText("saved", { exact: true }).waitFor({ timeout: 10_000 });
  expect("A's new number", (await read(a)).number, "A2");
  expect("B's number", (await read(b)).number, "note B");
  expect("the last write", writes.at(-1), `/api/invoices/${a}/rename`);
  // The save reloaded the record; the page is still A's and keeps its text.
  expect("the field after the save holds", await at("note-to").inputValue(), "A2");
  });

  // The same path with another query string is the same page; another text in
  // the path is another one.
  await part("draft", async () => {
  await page.goto(`${origin}/draft/a`);
  await at("draft-text").fill("kept");
  await at("draft-filter").click();
  await at("draft-q").getByText("open", { exact: true }).waitFor();
  expect("the query string", new URL(page.url()).search.includes("open"), true);
  expect("the text after a filter", await at("draft-text").inputValue(), "kept");
  await at("draft-next").click();
  await at("draft-code").getByText("b", { exact: true }).waitFor();
  expect("the text on the next path", await at("draft-text").inputValue(), "");
  });

  await page.close();
  return why;
}
