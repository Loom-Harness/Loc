// The browser half of `form-record-ui.ddd`: what a form of a write to a stored
// record opens on, and that a blank it could not avoid is refused, not stored.

const NORTH = { id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", desk: "north" };
const SOUTH = { id: "3f2504e0-4f89-41d3-9a0c-0305e82c3302", desk: "south" };

/** Returns the reasons the probe failed, empty when it passed.  `open(principal)`
 *  returns a page signed in as that principal. */
export async function formRecordProbe(open, origin) {
  const why = [];
  const api = `${origin}/api`;
  const page = await open(NORTH);
  const expect = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want))
      why.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const read = async (id) => (await page.request.get(`${api}/people/${id}`)).json();
  const hire = async (name) =>
    (await (await page.request.post(`${api}/people`, { data: { name, phone: "1" } })).json()).id;

  /** The dialog `form` of the page `p`. */
  const dialog = (p, form) => {
    const at = (id) => p.getByTestId(id);
    const input = (name) => at(`${form}-input-${name}`);
    return {
      input,
      open: async () => {
        await at(form).click();
        await at(`${form}-form`).waitFor({ timeout: 10_000 });
      },
      values: async (names) => {
        const out = {};
        for (const n of names) out[n] = await input(n).inputValue();
        return out;
      },
      /** Submit, and answer the body sent; null when the form held it back. */
      submit: async () => {
        const sent = p
          .waitForResponse((r) => r.request().method() === "POST", { timeout: 3_000 })
          .then((r) => ({ body: r.request().postDataJSON(), status: r.status() }), () => null);
        await at(`${form}-submit`).click();
        return sent;
      },
      /** The inputs that show a missing value. */
      missing: async (names) => {
        const out = [];
        for (const n of names) {
          const item = at(`${form}-form`).locator("div").filter({ has: input(n) }).last();
          if (await item.getByText("Required", { exact: true }).count()) out.push(n);
        }
        return out;
      },
      closed: () => at(`${form}-form`).waitFor({ state: "detached", timeout: 10_000 }),
      close: async () => {
        await p.keyboard.press("Escape");
        await at(`${form}-form`).waitFor({ state: "detached", timeout: 10_000 });
      },
    };
  };
  const texts = ["name", "salary", "level", "memo"];

  // A caller who may read the masked fields changes the name, and nothing else.
  // The read has its own path, and its handler one statement more than needed.
  const ann = await hire("ann");
  await page.goto(`${origin}/desk/${ann}`);
  const revise = dialog(page, "revise");
  await revise.open();
  expect("the form opens on", await revise.values(texts), {
    name: "ann",
    salary: "5000.0000",
    level: "7",
    memo: "quiet",
  });
  await revise.input("name").fill("anna");
  expect("the rename answers", (await revise.submit())?.status, 204);
  await revise.closed();
  const kept = await read(ann);
  expect(
    "after the name alone was changed",
    [kept.name, kept.salary, kept.level, kept.memo, kept.grade, kept.active],
    ["anna", "5000.0000", 7, "quiet", "Senior", true],
  );

  await page.goto(`${origin}/held/${ann}`);
  const held = dialog(page, "held");
  await held.open();
  expect("the form beside a `use` handle opens on", await held.values(texts), {
    name: "anna",
    salary: "5000.0000",
    level: "7",
    memo: "quiet",
  });
  await page.goto(`${origin}/desk/${ann}`);

  // A number that was cleared is no zero; a text the user saw and cleared is sent.
  await revise.open();
  await revise.input("level").fill("");
  expect("a cleared number is sent", await revise.submit(), null);
  expect("a cleared number", await revise.missing(texts), ["level"]);
  await revise.input("level").fill("8");
  await revise.input("memo").fill("");
  expect("a cleared text answers", (await revise.submit())?.status, 204);
  await revise.closed();
  expect("the cleared text", (await read(ann)).memo, "");

  // A caller who may not read them sees blanks, and cannot send them.
  const south = await open(SOUTH);
  await south.goto(`${origin}/desk/${ann}`);
  const blind = dialog(south, "revise");
  await blind.open();
  expect("the form of a caller who may not read opens on", await blind.values(texts), {
    name: "anna",
    salary: "",
    level: "",
    memo: "",
  });
  await blind.input("memo").fill("x");
  await blind.input("memo").fill("");
  expect("unread values are sent", await blind.submit(), null);
  expect("the unread values", await blind.missing([...texts, "active"]), [
    "salary",
    "level",
    "memo",
    "active",
  ]);

  // An empty optional field a write requires, and the arms of `onResult:`.
  const rename = dialog(page, "rename");
  await rename.open();
  expect("an empty nick is sent", await rename.submit(), null);
  expect("the empty nick", await rename.missing(["name", "nick"]), ["nick"]);
  await rename.input("nick").fill("no");
  expect("a declared error answers", (await rename.submit())?.status, 409);
  const toast = (text) =>
    page
      .getByText(text)
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => why.push(`no toast says ${JSON.stringify(text)}`));
  await toast("not that one");
  await rename.input("nick").fill("nan");
  expect("the accepted nick answers", (await rename.submit())?.status, 200);
  await toast("Renamed");
  await rename.closed();

  // A value object with a member no read answers.
  const move = dialog(page, "move");
  await move.open();
  expect("the contact opens on", await move.values(["contact-city", "contact-phone"]), {
    "contact-city": "Bern",
    "contact-phone": "",
  });
  expect("an unread phone is sent", await move.submit(), null);
  expect("the unread phone", await move.missing(["contact-city", "contact-phone"]), [
    "contact-phone",
  ]);
  await move.input("contact-phone").fill("1");
  await move.input("contact-phone").fill("");
  expect("a cleared phone is sent", await move.submit(), null);
  await move.input("contact-phone").fill("2");
  expect("the move sends", await move.submit(), {
    body: { contact: { city: "Bern", phone: "2" } },
    status: 204,
  });
  await toast("Moved");

  // A file: nothing chosen is refused, a chosen one is sent.
  const attach = dialog(page, "attach");
  await attach.open();
  expect("no file is sent", await attach.submit(), null);
  const uploaded = page.waitForResponse((r) => r.url().includes("/files"), { timeout: 10_000 });
  await attach.input("scan").setInputFiles({
    name: "scan.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("scan"),
  });
  await uploaded;
  await page.getByText("scan.txt").waitFor({ timeout: 10_000 });
  expect("the file form answers", (await attach.submit())?.status, 204);
  await attach.closed();

  // The response leaves two stored fields out: the required one is asked for, and
  // the optional one is emptied only by its own button.
  const stored = async () => {
    const card = await (await page.request.get(`${api}/people/${ann}/card`)).json();
    return [card.code, card.note];
  };
  const annotate = dialog(page, "annotate");
  await annotate.open();
  expect("fields no read answers are sent", await annotate.submit(), null);
  expect("the fields no read answers", await annotate.missing(["name", "code", "note"]), [
    "code",
    "note",
  ]);
  await annotate.input("code").fill("c-2");
  expect("an unseen note is sent", await annotate.submit(), null);
  expect("what is stored after two refusals", await stored(), ["c-1", "kept"]);
  await annotate.input("note-unseen-clear").click();
  await annotate.input("note-unseen").waitFor({ state: "detached", timeout: 10_000 });
  expect("the cleared note answers", (await annotate.submit())?.status, 204);
  await annotate.closed();
  expect("what is stored after the clear", await stored(), ["c-2", null]);

  // The page shows bob, the form writes to ann: it opens on neither's values.
  const bob = await hire("bob");
  await page.goto(`${origin}/pair/${ann}/${bob}`);
  const other = dialog(page, "other");
  await other.open();
  expect("beside another record the form opens on", await other.values(texts), {
    name: "",
    salary: "",
    level: "",
    memo: "",
  });
  expect("values of no record are sent", await other.submit(), null);
  expect("the values of no record", await other.missing(texts), texts);
  await other.close();
  // The card answers the name alone.
  const card = dialog(page, "card");
  await card.open();
  expect("beside a card the form opens on", await card.values(texts), {
    name: "anna",
    salary: "",
    level: "",
    memo: "",
  });
  expect("values the card leaves out are sent", await card.submit(), null);
  expect("the values the card leaves out", await card.missing(texts), ["salary", "level", "memo"]);
  return why;
}
