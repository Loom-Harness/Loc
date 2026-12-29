// The browser half of `upload-time-ui.ddd`: what the create form sends for a
// picked file and a typed time, and what the reloaded pages show for them.

const ZONE = "Asia/Tokyo"; // UTC+9, no daylight saving
const TYPED = "2027-03-01T19:30";
const INSTANT = "2027-03-01T10:30:00.000Z";
const BYTES = "poster bytes";

/** Returns the reasons the probe failed, empty when it passed. */
export async function uploadTimeProbe(browser, origin) {
  const why = [];
  const context = await browser.newContext({ timezoneId: ZONE, locale: "en-US" });
  const page = await context.newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const file = { name: "poster.txt", mimeType: "text/plain", buffer: Buffer.from(BYTES) };

  await page.goto(`${origin}/shows/new`);
  // `listedAt` defaults to `now()`: the form opens on the current time.
  const opened = page.getByTestId("shows-new-input-listedAt");
  const listed = `${await opened.inputValue()}:00+09:00`;
  if (Math.abs(Date.parse(listed) - Date.now()) > 5 * 60_000) {
    why.push(`the form opens \`listedAt\` on ${listed}, not on the current time`);
  }
  await page.getByTestId("shows-new-input-title").fill("Hamlet");
  await page.getByTestId("shows-new-input-startsAt").fill(TYPED);
  const uploaded = page.waitForResponse((r) => r.url().endsWith("/api/files"), { timeout: 15_000 });
  await page.getByTestId("shows-new-input-poster").setInputFiles(file);
  const status = (await uploaded).status();
  if (status !== 201) why.push(`upload answered ${status}`);
  await page.getByTestId("shows-new-submit").click();
  await page.waitForURL(/\/shows\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  const id = page.url().split("/").pop();

  const record = await (await page.request.get(`${origin}/api/shows/${id}`)).json();
  if (new Date(record.startsAt).toISOString() !== INSTANT) {
    why.push(`stored ${record.startsAt} for ${TYPED} typed in ${ZONE}, expected ${INSTANT}`);
  }

  await page.reload();
  const shown = await page.getByTestId("shows-detail-startsAt").innerText();
  if (!shown.includes("07:30 PM")) why.push(`detail shows ${JSON.stringify(shown)}, not 07:30 PM`);
  const link = page.getByTestId("shows-detail-poster").locator("a");
  const text = await link.innerText();
  if (text !== file.name) why.push(`the link reads ${JSON.stringify(text)}, not ${file.name}`);
  const [saved] = await Promise.all([page.waitForEvent("download", { timeout: 10_000 }), link.click()]);
  if (saved.suggestedFilename() !== file.name) why.push(`it saves as ${saved.suggestedFilename()}`);
  const href = await page.getByTestId("shows-detail-poster").locator("a").getAttribute("href");
  const got = await page.request.get(new URL(href ?? "/", origin).href);
  if (got.status() !== 200 || (await got.text()) !== BYTES) {
    why.push(`download of ${href} answered ${got.status()}`);
  }

  await page.getByTestId("shows-op-update").click();
  const prefill = await page.getByTestId("shows-op-update-input-startsAt").inputValue();
  if (prefill !== TYPED) why.push(`update form holds ${prefill}, not ${TYPED}`);

  // An edit of the title leaves the times alone, seconds included, and an unset
  // `bool?` unset.
  const stamped = "2027-03-01T10:30:45.678Z";
  const { id: other } = await (
    await page.request.post(`${origin}/api/shows`, {
      data: { title: "Lear", startsAt: stamped, listedAt: stamped, saleOpens: "2027-01-05" },
    })
  ).json();
  await page.goto(`${origin}/shows/${other}`);
  await page.getByTestId("shows-op-update").click();
  await page.getByTestId("shows-op-update-input-title").fill("King Lear");
  const updated = page.waitForResponse((r) => r.url().endsWith("/update"), { timeout: 15_000 });
  await page.getByTestId("shows-op-update-submit").click();
  await updated;
  const edited = await (await page.request.get(`${origin}/api/shows/${other}`)).json();
  if (edited.title !== "King Lear") why.push(`the edit saved the title ${edited.title}`);
  if (edited.soldOut !== null) why.push(`editing the title set soldOut to ${edited.soldOut}`);
  for (const at of ["startsAt", "listedAt"]) {
    if (Date.parse(edited[at]) !== Date.parse(stamped)) {
      why.push(`editing the title changed ${at} from ${stamped} to ${edited[at]}`);
    }
  }
  // A calendar day is that day in every zone, and a moment is not.
  for (const [timezoneId, starts] of [
    [ZONE, "Mar 01, 2027, 07:30 PM"],
    ["America/New_York", "Mar 01, 2027, 05:30 AM"],
  ]) {
    const there = await browser.newContext({ timezoneId, locale: "en-US" });
    const p = await there.newPage();
    await p.goto(`${origin}/programme/${other}`);
    for (const [testid, want] of [["sale", "Jan 05, 2027"], ["starts", starts]]) {
      const got = await p.getByTestId(testid).innerText({ timeout: 10_000 }).catch((e) => String(e));
      if (got !== want) why.push(`${timezoneId}: ${testid} reads ${JSON.stringify(got)}, not ${want}`);
    }
    await there.close();
  }

  // `label:` replaces the name; a file stored without a name reads "Download".
  const reads = async (testid) => page.getByTestId(testid).innerText({ timeout: 10_000 }).catch((e) => String(e));
  await page.goto(`${origin}/programme/${id}`);
  const labelled = [await reads("labelled"), await reads("named")];
  if (labelled.join("|") !== `Get the poster|${file.name}`) why.push(`the links read ${labelled.join(" and ")}`);
  await page.route(`**/api/shows/${id}`, async (route) => {
    const answer = await route.fetch();
    const { poster, ...show } = await answer.json();
    const { name: _name, ...nameless } = poster;
    await route.fulfill({ response: answer, json: { ...show, poster: nameless } });
  });
  await page.goto(`${origin}/programme/${id}`);
  const unnamed = await reads("named");
  if (unnamed !== "Download") why.push(`a file without a name reads ${unnamed}`);

  // A save waits for the upload that still runs, and takes the file picked last.
  const SLOW = "a slow upload";
  await page.route("**/api/files", async (route) => {
    if (route.request().postDataBuffer()?.includes(SLOW)) await new Promise((r) => setTimeout(r, 2000));
    await route.continue().catch(() => {});
  });
  const pick = (testid, text) =>
    page.getByTestId(testid).setInputFiles({ name: "poster.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  const posterOf = async (show) => {
    const { poster } = await (await page.request.get(`${origin}/api/shows/${show}`)).json();
    return poster ? (await page.request.get(new URL(poster.url, origin).href)).text() : "no file";
  };
  const createWith = async (title, ...texts) => {
    await page.goto(`${origin}/shows/new`);
    await page.getByTestId("shows-new-input-title").fill(title);
    await page.getByTestId("shows-new-input-startsAt").fill(TYPED);
    for (const text of texts) await pick("shows-new-input-poster", text);
    // The first of two picks answers last, and before the save.
    if (texts.length > 1) await page.waitForTimeout(2500);
    await page.getByTestId("shows-new-submit").click();
    await page.waitForURL(/\/shows\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    return page.url().split("/").pop();
  };
  const early = await createWith("Early", SLOW);
  if ((await posterOf(early)) !== SLOW) why.push(`a save during the upload stored ${await posterOf(early)}`);
  const twice = await createWith("Twice", SLOW, "the second pick");
  if ((await posterOf(twice)) !== "the second pick") why.push(`of two picked files the record has ${await posterOf(twice)}`);
  await page.goto(`${origin}/shows/${twice}`);
  await page.getByTestId("shows-op-update").click();
  await pick("shows-op-update-input-poster", `${SLOW} again`);
  await page.getByTestId("shows-op-update-submit").click();
  await page.getByTestId("shows-op-update-form").waitFor({ state: "detached", timeout: 15_000 });
  if ((await posterOf(twice)) !== `${SLOW} again`) why.push(`an update during the upload stored ${await posterOf(twice)}`);
  await page.unroute("**/api/files");

  // A file over the limit is refused on the field, and never sent.
  let sent = 0;
  await page.route("**/api/files", (route) => {
    sent++;
    return route.continue();
  });
  await page.goto(`${origin}/shows/new`);
  await page.getByTestId("shows-new-input-poster").evaluate((input) => {
    const files = new DataTransfer();
    files.items.add(new File([new Uint8Array(25 * 1024 * 1024 + 1)], "big.bin"));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page
    .getByText("This file is larger than 25 MB")
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("a file over the limit shows no message"));
  if (sent > 0) why.push("a file over the limit was sent");
  await page.unroute("**/api/files");

  // A refused upload is said on the field, and a save that waited for it is not sent.
  await page.goto(`${origin}/shows/new`);
  await page.route("**/api/files", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      body: JSON.stringify({ title: "Server Error", detail: "the store is full" }),
    });
  });
  await page.getByTestId("shows-new-input-title").fill("Refused");
  await page.getByTestId("shows-new-input-startsAt").fill(TYPED);
  await page.getByTestId("shows-new-input-poster").setInputFiles(file);
  await page.getByTestId("shows-new-submit").click();
  await page
    .getByText("the store is full")
    .waitFor({ timeout: 10_000 })
    .catch(async () => why.push(`a failed upload shows no message: ${(await page.locator("body").innerText()).replace(/\n/g, " | ")}`));

  const { items } = await (await page.request.get(`${origin}/api/shows?pageSize=100`)).json();
  if (items.some((show) => show.title === "Refused")) why.push("a form whose upload failed was saved");

  await context.close();
  return why;
}
