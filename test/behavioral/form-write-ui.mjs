// The browser half of `form-write-ui.ddd`: what each form asks for, the body it
// sends, and where a refusal shows.

/** Returns the reasons the probe failed, empty when it passed. */
export async function formWriteProbe(browser, origin) {
  const why = [];
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const at = (id) => page.getByTestId(id);
  const api = `${origin}/api`;
  const post = async (path, data) => (await page.request.post(`${api}${path}`, { data })).json();
  const read = async (path) => (await page.request.get(`${api}${path}`)).json();
  const expect = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want))
      why.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  /** The names of the inputs the open form `form` shows. */
  const asked = async (form) => {
    await at(`${form}-form`).waitFor({ timeout: 10_000 });
    const ids = await at(`${form}-form`)
      .locator("[data-testid]")
      .evaluateAll((all) => all.map((e) => e.getAttribute("data-testid")));
    return ids.flatMap((id) => id.match(new RegExp(`^${form}-input-(\\w+)$`))?.[1] ?? []);
  };
  /** Submit the open form `form`, and answer what it sent and got. */
  const submit = async (form) => {
    const answered = page.waitForResponse((r) => r.request().method() === "POST", {
      timeout: 15_000,
    });
    await at(`${form}-submit`).click();
    const r = await answered;
    return {
      path: new URL(r.url()).pathname,
      body: r.request().postDataJSON(),
      status: r.status(),
    };
  };
  const closed = (form) => at(`${form}-form`).waitFor({ state: "detached", timeout: 10_000 });

  const tea = (await post("/products", { name: "tea", price: "2.50" })).id;
  const order = (await post("/orders", { buyer: "ann" })).id;

  // Two forms of one operation, each with its own given value.
  await page.goto(`${origin}/desk/${order}`);
  await at("reject").click();
  expect("the reject form asks", await asked("reject"), ["note"]);
  await at("reject-input-note").fill("too late");
  expect("the reject form sent", await submit("reject"), {
    path: `/api/orders/${order}/decide`,
    body: { status: "Rejected", note: "too late" },
    status: 204,
  });
  await closed("reject");
  await at("approve").click();
  await asked("approve");
  expect("the approve form opens on", await at("approve-input-note").inputValue(), "too late");
  await page.keyboard.press("Escape");

  // A command given the row it stands on.
  await at("add-line").click();
  expect("the line form asks", await asked("add-line"), ["qty"]);
  await at("add-line-input-qty").fill("3");
  expect("the line form sent", await submit("add-line"), {
    path: `/api/orders/${order}/add_order_line`,
    body: { product: tea, qty: 3, price: "2.5000" },
    status: 204,
  });
  await closed("add-line");
  expect("the stored total", (await read(`/orders/${order}`)).total, "7.5000");

  // A form on a record writes to that record, not to the one of the page's address.
  const milk = (await post("/products", { name: "milk", price: "1.00" })).id;
  await page.goto(`${origin}/swap/${tea}/${milk}`);
  await at("swap-update").click();
  await asked("swap-update");
  await at("swap-update-input-name").fill("oat");
  expect("the update went to", (await submit("swap-update")).path, `/api/products/${milk}/update`);
  await closed("swap-update");
  page.once("dialog", (d) => d.accept());
  const deleted = page.waitForRequest((r) => r.method() === "DELETE", { timeout: 15_000 });
  await at("swap-destroy").click();
  expect("the delete went to", new URL((await deleted).url()).pathname, `/api/products/${milk}`);

  // Nothing given: every field.
  await page.goto(`${origin}/bench/${order}`);
  await at("orders-op-importOrder").click();
  expect("the import form asks", await asked("orders-op-importOrder"), ["buyer"]);
  await at("orders-op-importOrder-input-buyer").fill("bob");
  const imported = await submit("orders-op-importOrder");
  expect("the import form sent", [imported.path, imported.body], [
    "/api/orders/import",
    { buyer: "bob" },
  ]);
  await closed("orders-op-importOrder");

  // The server refuses a field of a hand-written command: at that field.
  const pick = async (form) => {
    await at(`${form}-input-product`).click();
    await at(`${form}-input-product-option-${tea}`).click();
  };
  const line = "orders-op-addOrderLine";
  await at(line).click();
  expect("the bench form asks", await asked(line), ["product", "qty", "price"]);
  await pick(line);
  await at(`${line}-input-qty`).fill("7000");
  expect("a refused quantity answers", (await submit(line)).status, 422);
  const item = at(`${line}-form`)
    .locator("div")
    .filter({ has: at(`${line}-input-qty`) })
    .last();
  await item
    .getByText("Not met: qty limit")
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the refused quantity is not shown at its field"));
  await page.keyboard.press("Escape");
  await closed(line);

  // The same refusal of a value the form was given has no field: the form says it.
  await at("too-many").click();
  expect("the form with a given quantity asks", await asked("too-many"), ["product", "price"]);
  await pick("too-many");
  expect("a refused given quantity answers", (await submit("too-many")).status, 422);
  await at("too-many-error")
    .getByText("Not met: qty limit")
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the refused given quantity is not shown in the form"));

  // The scaffold offers a command on the page of the record its `id` names.
  await page.goto(`${origin}/orders/${order}`);
  await at(line).click();
  expect("the scaffolded line form asks", await asked(line), ["product", "qty", "price"]);
  await pick(line);
  await at(`${line}-input-qty`).fill("1");
  await at(`${line}-input-price`).fill("2.50");
  expect("the scaffolded line form answers", (await submit(line)).status, 204);
  await closed(line);
  expect("the total after it", (await read(`/orders/${order}`)).total, "10.0000");

  // Commands at the route of a create and of a destroy.  The New page stays: its
  // form sends the author's command and opens the new record.  The command on the
  // record returns to the list.
  const created = async (slug, label) => {
    await page.goto(`${origin}/${slug}`);
    await at(`${slug}-list-create`).click();
    await page.waitForURL(`${origin}/${slug}/new`, { timeout: 10_000 });
    await at(`${slug}-new-input-label`).fill(label);
    const { path, body } = await submit(`${slug}-new`);
    expect(`the new form of ${slug} sent`, [path, body], [`/api/${slug}`, { label }]);
    const [made] = (await read(`/${slug}`)).items;
    await page
      .waitForURL(`${origin}/${slug}/${made.id}`, { timeout: 10_000 })
      .catch(() => why.push(`the page after the new ${slug} is ${page.url()}`));
    return made.id;
  };
  await page.goto(`${origin}/pallets/new`);
  expect("a create that asks for nothing", (await submit("pallets-new")).body, {});
  await at("pallets-detail").waitFor({ timeout: 10_000 });
  const toasts = () => page.locator("[data-sonner-toast]").allInnerTexts();
  await created("trays", "t1");
  await page.reload();
  await at("trays-op-scrapTray").click();
  await asked("trays-op-scrapTray");
  await at("trays-op-scrapTray-submit").click();
  await page
    .waitForURL(`${origin}/trays`, { timeout: 10_000 })
    .catch(() => why.push(`the page after the scrap is ${page.url()}`));
  expect("the trays left", (await read("/trays")).items, []);
  expect("the toasts of a form with a `then:`", await toasts(), []);

  // A create that answers `T or E`: the refusal stands at the form, which keeps
  // what was typed, and the accepted one opens the new record.
  await page.goto(`${origin}/tickets/new`);
  await at("tickets-new-input-label").fill("bad");
  await at("tickets-new-input-note").fill("by hand");
  expect("the refused create sent", (await submit("tickets-new")).body, {
    label: "bad",
    note: "by hand",
    seats: 7,
  });
  await at("tickets-new-error")
    .getByText("Unknown Code")
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the refusal is not shown at the form"));
  // The disabled button lost the focus: it stands at the refusal, one Tab ahead of the
  // button, and not at the top of the page.
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  expect("the focus after the refusal", await focused(), "tickets-new-error");
  await page.keyboard.press("Tab");
  expect("the focus after a Tab", await focused(), "tickets-new-submit");
  expect("the note after the refusal", await at("tickets-new-input-note").inputValue(), "by hand");
  expect("the tickets after the refusal", (await read("/tickets")).items, []);
  // An `errors` of the refusal's own is no list of refused fields, and a refusal of
  // any status is an answer: what is corrected goes out.
  for (const [label, text, status] of [
    ["many", "Many Faults", 422],
    ["seat", "No Seat", 401],
  ]) {
    await at("tickets-new-input-label").fill(label);
    const refused = await submit("tickets-new");
    expect(`the ${label} refusal`, [refused.body.label, refused.status], [label, status]);
    await at("tickets-new-error")
      .getByText(text)
      .waitFor({ timeout: 10_000 })
      .catch(() => why.push(`the refusal '${text}' is not shown at the form`));
  }
  expect("the seats offered", await at("tickets-new-input-seats").inputValue(), "7");
  await at("tickets-new-input-label").fill("good");
  await submit("tickets-new");
  const [ticket] = (await read("/tickets")).items;
  expect("the stored seats", ticket?.seats, 7);
  await page
    .waitForURL(`${origin}/tickets/${ticket.id}`, { timeout: 10_000 })
    .catch(() => why.push(`the page after the new ticket is ${page.url()}`));

  // The scaffolded pages over handlers the author wrote out, of which some do
  // more than one thing.
  const crate = await created("crates", "c1");
  await at("crates-op-ship").click();
  expect("the ship form asks", await asked("crates-op-ship"), ["carrier"]);
  await at("crates-op-ship-input-carrier").fill("post");
  expect("the ship form sent", await submit("crates-op-ship"), {
    path: `/api/crates/${crate}/ship`,
    body: { carrier: "post" },
    status: 204,
  });
  await closed("crates-op-ship");
  const shipped = await read(`/crates/${crate}`);
  expect("the stored crate", [shipped.carrier, shipped.moves], ["post", 2]);
  // Commands named like the page's own `deleteCrate`, `navigate` and `window`,
  // beside the delete button that uses all three.
  await at("crates-op-deleteCrate").click();
  expect("the command's form asks", await asked("crates-op-deleteCrate"), ["reason"]);
  await at("crates-op-deleteCrate-input-reason").fill("lost");
  expect("its path", (await submit("crates-op-deleteCrate")).path, `/api/crates/${crate}/delete`);
  await closed("crates-op-deleteCrate");
  for (const name of ["navigate", "window"]) {
    await at(`crates-op-${name}`).click();
    await asked(`crates-op-${name}`);
    expect(`the ${name} form answers`, (await submit(`crates-op-${name}`)).status, 204);
    await closed(`crates-op-${name}`);
  }
  let question;
  page.once("dialog", (d) => {
    question = d.message();
    void d.accept();
  });
  await at("crates-destroy").click();
  await page
    .waitForURL(`${origin}/crates`, { timeout: 10_000 })
    .catch(() => why.push(`the page after the crate's destroy is ${page.url()}`));
  expect("the question of the delete button", question, "Delete this crate?");
  expect("the crates left", (await read("/crates")).items, []);

  // A generated operation over a value object with a `secret` member: no read
  // answers it, so the form asks, and an untouched submit is held at the input.
  const depot = (await post("/depots", { contact: { city: "Bern", phone: "1" } })).id;
  await page.goto(`${origin}/depots/${depot}`);
  await at("depots-op-move").click();
  await at("depots-op-move-form").waitFor({ timeout: 10_000 });
  const inputs = ["city", "phone"].map((n) => at(`depots-op-move-input-contact-${n}`));
  expect("the move form opens on", await Promise.all(inputs.map((i) => i.inputValue())), [
    "Bern",
    "",
  ]);
  let posts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST") posts++;
  });
  await at("depots-op-move-submit").click();
  await at("depots-op-move-form")
    .getByText("Required", { exact: true })
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the unread phone is not asked for at its field"));
  expect("the writes sent without the phone", posts, 0);
  await inputs[1].fill("2");
  expect("the move form sent", await submit("depots-op-move"), {
    path: `/api/depots/${depot}/move`,
    body: { contact: { city: "Bern", phone: "2" } },
    status: 204,
  });

  // An untouched optional input sends nothing, in the dialog, in an optional
  // group and in a list's row; a required choice nobody made is asked for.
  const sheet = (await post("/sheets", { label: "s1" })).id;
  const mark = "sheets-op-mark";
  await page.goto(`${origin}/sheets/${sheet}`);
  await at(mark).click();
  await at(`${mark}-form`).waitFor({ timeout: 10_000 });
  await at(`${mark}-input-cell-present`).check();
  await at(`${mark}-form`).getByRole("button", { name: "Add Cell" }).click();
  await at(`${mark}-form`).getByRole("button", { name: "Add Slip" }).click();
  posts = 0;
  await at(`${mark}-submit`).click();
  const asks = at(`${mark}-form`).getByText("Required", { exact: true });
  await asks
    .nth(2)
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the three choices nobody made are not asked for"));
  expect("the choices asked for", await asks.count(), 3);
  expect("the marks sent without them", posts, 0);
  for (const need of ["need", "cell-need", "cells-0-need"]) {
    await at(`${mark}-input-${need}`).click();
    await page.getByRole("option", { name: "Rejected" }).click();
  }
  const cell = { grade: null, count: null, hold: null, need: "Rejected" };
  expect("the untouched mark form sent", await submit(mark), {
    path: `/api/sheets/${sheet}/mark`,
    body: {
      grade: null,
      hold: null,
      count: null,
      due: null,
      note: null,
      cell,
      cells: [cell],
      slips: [{ count: 4, due: true }],
      need: "Rejected",
    },
    status: 204,
  });
  await closed(mark);
  // An optional flag shows which of its three states it has.
  await at(mark).click();
  await at(`${mark}-form`).waitFor({ timeout: 10_000 });
  const hold = at(`${mark}-input-hold`);
  const chosen = [];
  for (const answer of ["true", "false", "none"]) {
    chosen.push(await hold.innerText());
    await hold.click();
    await at(`${mark}-input-hold-option-${answer}`).click();
  }
  expect("the flag shows", [...chosen, await hold.innerText()], ["—", "Yes", "No", "—"]);
  await hold.click();
  await at(`${mark}-input-hold-option-false`).click();
  await at(`${mark}-input-need`).click();
  await page.getByRole("option", { name: "Open" }).click();
  expect("the flag sent", (await submit(mark)).body.hold, false);
  await closed(mark);

  // The update of a record with members no read answers sends none of them, so
  // they stay; an optional one can be emptied on purpose.
  const slots = [{ sku: "a", qty: 1 }];
  const locker = (await post("/lockers", { label: "l1", pin: "1", alt: "2", slots })).id;
  const update = "lockers-op-update";
  const openUpdate = async () => {
    await page.goto(`${origin}/lockers/${locker}`);
    await at(update).click();
    await at(`${update}-form`).waitFor({ timeout: 10_000 });
  };
  await openUpdate();
  await at(`${update}-input-label`).fill("l2");
  expect("the update sent", (await submit(update)).body, { label: "l2", slots });
  await closed(update);
  await openUpdate();
  await at(`${update}-input-alt-unseen-clear`).click();
  expect("the update that empties sent", (await submit(update)).body, {
    label: "l2",
    alt: null,
    slots,
  });
  await closed(update);
  // A number cleared in a row is refused in its row.
  await openUpdate();
  posts = 0;
  await at(`${update}-form`).locator('input[inputmode="numeric"]').first().fill("");
  await at(`${update}-submit`).click();
  await at(`${update}-form`)
    .getByText("Required", { exact: true })
    .waitFor({ timeout: 10_000 })
    .catch(() => why.push("the number cleared in a row is not asked for"));
  expect("the updates sent without the number", posts, 0);
  return why;
}
