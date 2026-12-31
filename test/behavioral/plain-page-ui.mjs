// How a page written without layout looks, and whether it can be used without a
// mouse or a screen (fixture `plain-page-ui.ddd`).  run-ui.mjs calls
// `plainPageProbe` for a case with `textProbe: "plain-page"`.  Every distance is
// read off the rendered boxes, so what is held is what a visitor sees, not a
// class name.

const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

/** Problems found, `[]` when the page is right. */
export async function plainPageProbe(browser, origin) {
  const why = [];
  for (const title of ["Bowl", "Cup", "Vase"]) {
    const r = await fetch(`${origin}/api/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!r.ok) throw new Error(`POST /items → ${r.status} ${await r.text()}`);
  }

  const page = await (await browser.newContext({ viewport: DESK })).newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const boxes = async (id) => {
    await page.getByTestId(id).first().waitFor({ timeout: 15_000 });
    return page.getByTestId(id).evaluateAll((els) =>
      els.map((el) => {
        const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
        return { x, y, width, height, right, bottom };
      }),
    );
  };
  const box = async (id) => (await boxes(id))[0];
  const holds = (ok, what) => {
    if (!ok) why.push(what);
  };

  // --- 1280 px --------------------------------------------------------------
  await page.goto(`${origin}/`);
  const cells = await boxes("cell");
  const grid = await box("grid");
  holds(cells.length === 3, `the grid shows ${cells.length} cards, want 3`);
  holds(new Set(cells.map((c) => Math.round(c.y))).size === 1, "desk: the cards of a list stack instead of standing side by side");
  holds(grid.right - Math.max(...cells.map((c) => c.right)) < 24, "desk: the cards leave part of the grid empty");
  const badge = await box("badge");
  holds(badge.width < 140, `a badge is ${Math.round(badge.width)} px wide`);
  const alone = await box("stack-button");
  holds(alone.width < 160, `a button in a stack is ${Math.round(alone.width)} px wide`);
  const card = await box("card");
  const first = await box("card-first");
  holds(first.y - card.y >= 12, `a card's first line is ${Math.round(first.y - card.y)} px from its border`);
  const [name, mail, button] = [await box("name"), await box("mail"), await box("card-button")];
  holds(mail.y - name.bottom >= 28, `the next field's label is squeezed under an input (${Math.round(mail.y - name.bottom)} px)`);
  holds(button.y - mail.bottom >= 12, "a button in a card touches the input above it");
  holds(button.width < 200, "a button in a card is as wide as the card");
  const bar = [await box("bar-1"), await box("bar-2"), await box("bar-3")];
  holds(bar[1].x - bar[0].right < 24 && bar[2].x - bar[1].right < 24, "a toolbar of buttons spreads them over the page");
  const split = [await box("split"), await box("split-2")];
  holds(split[0].right - split[1].right < 4, "a toolbar with a title no longer keeps its action on the far side");

  // --- 390 px ---------------------------------------------------------------
  await page.setViewportSize(PHONE);
  const stacked = await boxes("cell");
  holds(stacked.every((c) => c.width > 250), `phone: a card is ${Math.round(Math.min(...stacked.map((c) => c.width)))} px wide`);
  holds((await box("bar-3")).right <= PHONE.width, "phone: a toolbar's last button is cut off");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  holds(wide <= PHONE.width, `phone: the page is ${wide} px wide`);
  await page.setViewportSize(DESK);

  // --- Use ------------------------------------------------------------------
  await page.goto(`${origin}/use`);
  const field = page.getByTestId("mail");
  await field.waitFor({ timeout: 15_000 });
  await field.fill("ann");
  holds((await field.getAttribute("aria-invalid")) === "true", "an input with an error is not marked invalid");
  const described = await field.getAttribute("aria-describedby");
  const message = described ? page.locator(`[id="${described}"]`) : undefined;
  holds((message && (await message.textContent())) === "Please enter a valid address", "an input does not name its error");
  holds(message !== undefined && (await message.getAttribute("role")) === "alert", "an input's error is not announced");
  await field.fill("ann@example.com");
  holds((await field.getAttribute("aria-invalid")) !== "true", "an input without an error is marked invalid");
  holds((await field.getAttribute("aria-describedby")) === null, "an input names an error that is not there");
  holds((await page.getByLabel("Picture").count()) === 1, "a file input has no label");

  const ask = page.getByTestId("ask");
  await ask.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached", timeout: 5_000 });
  holds(await ask.evaluate((el) => el === document.activeElement), "a closed dialog does not give the focus back to its opener");

  const menu = page.getByTestId("menu");
  const named = await page.getByRole("button", { name: /ann@example\.com.*Account/ }).count();
  holds(named === 1, `a menu button's name leaves out the text it shows ("${await menu.textContent()}", aria-label ${await menu.getAttribute("aria-label")})`);

  const header = page.locator("th").first();
  holds((await header.getAttribute("aria-sort")) === "none", "a sortable header does not say that it is unsorted");
  await header.getByRole("button", { name: "Title", exact: true }).click();
  await page.locator('th[aria-sort="ascending"]').waitFor({ timeout: 5_000 }).catch(() => why.push("a sorted header does not say its order"));
  holds((await header.getByRole("button", { name: "Title", exact: true }).count()) === 1, "a sorted header's arrow is part of its name");

  const next = page.getByTestId("pager").getByRole("button").last();
  const previous = page.getByTestId("pager").getByRole("button").first();
  const looks = (el) =>
    el.evaluate((b) => {
      const s = getComputedStyle(b);
      return { border: s.borderTopWidth, opacity: s.opacity };
    });
  holds((await looks(next)).border !== "0px", "the pager's buttons are plain text");
  holds((await looks(next)).opacity !== (await looks(previous)).opacity, "a disabled pager button looks like an enabled one");

  // Text contrast of an inactive tab (WCAG 1.4.3: 4.5 to 1).
  const ratio = await page.getByRole("tab", { name: "Second" }).evaluate((tab) => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const luminance = (color) => {
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const text = luminance(getComputedStyle(tab).color);
    const ground = luminance(getComputedStyle(tab.parentElement).backgroundColor);
    return (Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05);
  });
  holds(ratio >= 4.5, `an inactive tab's text contrast is ${ratio.toFixed(2)}`);

  // --- Words ----------------------------------------------------------------
  await page.goto(`${origin}/hold`);
  const submit = page.getByRole("button", { name: "Hold Item" });
  await submit.waitFor({ timeout: 15_000 }).catch(() => why.push("a workflow form's button does not say what it does"));
  await page.locator('button[type="submit"]').click();
  await page.getByText("Required").first().waitFor({ timeout: 5_000 }).catch(() => why.push("a picker with nothing chosen does not say that it is required"));
  holds((await page.getByText("Invalid value").count()) === 0, "a picker with nothing chosen says 'Invalid value'");
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: "Cup" }).click();
  await page.getByLabel("Guest").fill("Ann");
  await page.locator('button[type="submit"]').click();
  await page.locator("[data-sonner-toast]").getByText("Done", { exact: true }).waitFor({ timeout: 10_000 }).catch(() => why.push("a finished workflow form does not say 'Done'"));

  // --- Pages ----------------------------------------------------------------
  const crate = await page.request.post(`${origin}/api/crates`, {
    data: { title: "Box", sealed: true, tags: ["red", "tall"], marks: [7, 9] },
  });
  holds(crate.status() === 201, `a crate is not created: ${crate.status()}`);
  const { id } = await crate.json();
  await page.goto(`${origin}/`);
  await page.getByTestId("nav-crates").click();
  await page.getByText("stock-body").waitFor({ timeout: 10_000 }).catch(() => why.push("the menu does not open the author's List page"));
  holds(new URL(page.url()).pathname === "/stock", `the author's List page stands at ${page.url()}`);
  await page.goto(`${origin}/crates`);
  await page.getByText("404").or(page.getByText("not found", { exact: false })).first().waitFor({ timeout: 10_000 }).catch(() => why.push("a route no page declares answers"));
  await page.goto(`${origin}/stock/${id}/open`);
  await page.getByTestId("seal").waitFor({ timeout: 10_000 }).catch(() => why.push("the author's Detail page is not at its route"));
  holds((await page.getByTestId("seal").innerText()) === "is sealed", "a card does not show the element its conditional chose");
  holds((await page.getByTestId("crates-detail-tags").innerText()).includes("red, tall"), "a provenanced string list does not show its values");
  const marks = await page.getByTestId("crates-detail-marks").locator("tbody tr").allInnerTexts();
  holds(marks.join() === "7,9", `a provenanced number list shows ${JSON.stringify(marks)}`);

  const label = await page.request.post(`${origin}/api/labels`, { data: { name: "Fragile", crate: id } });
  await page.goto(`${origin}/label/${(await label.json()).id}`);
  await page.locator(`a[href$="/stock/${id}/open"]`).click({ timeout: 10_000 }).catch(() => why.push("a reference does not link to the Detail page at its own route"));
  await page.getByTestId("seal").waitFor({ timeout: 10_000 }).catch(() => why.push("a reference does not open the record's page"));

  if (process.env.LOOM_PROBE_SHOTS) {
    for (const [name, size] of Object.entries({ desk: DESK, phone: PHONE })) {
      await page.setViewportSize(size);
      for (const path of ["", "use", "hold"]) {
        await page.goto(`${origin}/${path}`);
        await page.waitForTimeout(700);
        await page.screenshot({ path: `${process.env.LOOM_PROBE_SHOTS}/${name}-${path || "cards"}.png`, fullPage: true });
      }
    }
  }
  await page.context().close().catch(() => {});
  return why;
}
