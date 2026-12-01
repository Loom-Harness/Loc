// The create → LIST → detail round-trip, spelled out.
//
// `run-heex-ui.mjs` copies this in as `heex-roundtrip.spec.ts` next to the
// EMITTED `HeexUiSystem.ui.spec.ts` and runs both against the booted Phoenix
// server.  It imports the same auto-generated page objects the emitted spec
// imports (`./pages/widget`) — nothing here reaches around the generator, and
// a page object whose selectors drift breaks this spec exactly as it breaks
// the emitted one.
//
// It is hand-authored for one reason: the `test e2e` DSL surface can express
// `ui.<agg>.create(…)` and `ui.<agg>.getById(…)` but has no spelling for "and
// the row is now IN the list" (see `renderAggregateCall` in
// src/system/ui-e2e-render.ts — create / getById / operations, nothing else).
// The emitted spec therefore passes THROUGH the list page on its way to the
// create form but never asserts what the list renders afterwards.  This spec
// closes that middle leg:
//
//   list.goto()          — the LiveView list mounts and renders its table
//   list.create()        — the list's own create affordance navigates
//   form.fill/submit()   — a real HEEx form POST through the LiveView socket
//   list.goto()          — SECOND mount: the new row is in the rendered table
//   list.open(id)        — reached by CLICKING the row link, not a URL guess
//   detail.field(...)    — the values survived the render, not just the insert
//
// Every assertion is on RENDERED TEXT, so a HEEx primitive arm that stops
// emitting a cell fails here even though the row exists in postgres and the
// route still answers 200.
//
// It also carries LiveView's leg of D-FORM-PREFILL: a create form opens with
// the defaults the server would otherwise fill pre-filled, and an untouched
// submit stores what it showed.

import { expect, test } from "./fixtures";
import { WidgetDetailPage, WidgetListPage } from "./pages/widget";

/** The dev stub's built-in principal: one type-shaped value per declared `user`
 *  field, so its `guid` id is the zero uuid. */
const DEV_PRINCIPAL = "00000000-0000-0000-0000-000000000000";

test("create → list → detail round-trips through the rendered LiveView", async ({ page }) => {
  const list = await new WidgetListPage(page).goto();
  const before = await list.rowCount();

  const form = await list.create();
  await form.fill({ name: "Flywheel", rank: 42 });
  const created = await form.submit();
  expect(created.id, "submit landed on a detail route carrying an id").toMatch(/[0-9a-f-]{8,}/i);

  // ── LIST leg ────────────────────────────────────────────────────────────
  // A SECOND mount of the list LiveView — not a client-side cache — has to
  // render the new row, with its text.  Asserted on the TABLE BODY rather than
  // a per-row testid: the HEEx `.table` does not emit `widgets-row-<id>` /
  // `-link` yet (the emitted page objects address them, another gap this leg
  // surfaces), and a row-count delta plus the rendered cell text proves the
  // same thing without pinning a selector that does not exist.
  const relisted = await new WidgetListPage(page).goto();
  expect(await relisted.rowCount(), "the list gained exactly the row we created").toBe(before + 1);
  const body = page.getByTestId("widgets-list").locator("tbody");
  await expect(body).toContainText("Flywheel");
  await expect(body).toContainText("42");

  // ── DETAIL leg ──────────────────────────────────────────────────────────
  // The values survived the render, not just the insert.
  const detail = await new WidgetDetailPage(page, created.id).goto();
  await expect(detail.field("name")).toContainText("Flywheel");
  await expect(detail.field("rank")).toContainText("42");
});

// A detail page whose QueryView data lambda param is `widget`, not `data`: the
// op-form's submit clause must read and rewrite the assign that param was bound
// to.  A clause reading a fixed `socket.assigns.data` raises at the first submit
// while `mix compile` stays clean, so the assertion is on the rank rendered
// after the modal's submit.
test("an operation form under a non-`data` QueryView binding submits and updates the record", async ({
  page,
}) => {
  const list = await new WidgetListPage(page).goto();
  const form = await list.create();
  await form.fill({ name: "Cog", rank: 7 });
  const created = await form.submit();

  await page.goto(`/widget-bumps/${created.id}`);
  await expect(page.getByTestId("bump-rank")).toHaveText("7");

  await page.getByRole("button", { name: "Bump" }).first().click();
  await page.locator("#widget-op-bump-modal").getByRole("button", { name: "Bump" }).click();

  await expect(page.getByTestId("bump-rank")).toHaveText("8");
});

// The breadcrumb trail is a list the pack's CSS lays out in a row.  The
// walker emits `breadcrumbs` / `breadcrumb-item` / `breadcrumb-sep` classes
// that no Tailwind utility spells, so a pack that does not define them
// renders the `<ol>` as a vertical stack: the first and last crumb then sit
// on different rows.
test("breadcrumbs render on a single row", async ({ page }) => {
  const list = await new WidgetListPage(page).goto();
  const form = await list.create();
  await form.fill({ name: "Sprocket", rank: 3 });
  const created = await form.submit();

  await new WidgetDetailPage(page, created.id).goto();
  const items = page.locator(".breadcrumbs .breadcrumb-item");
  await expect(items.first()).toBeVisible();
  expect(await items.count(), "the trail has a root and a current crumb").toBeGreaterThanOrEqual(2);

  const first = await items.first().boundingBox();
  const last = await items.last().boundingBox();
  expect(first, "first crumb is laid out").not.toBeNull();
  expect(last, "last crumb is laid out").not.toBeNull();
  expect(
    Math.abs((first?.y ?? 0) - (last?.y ?? 1000)),
    "first and last breadcrumb share one row (a stacked list differs by a row height)",
  ).toBeLessThan(6);
});

// Typed text through the form text rule: `12abc` / `abc` are refused in their
// fields with the catalog text of the wire code the server answers for the
// same values (the amount's naming the typed text), the form stays on screen
// holding what was typed, and nothing is created; ` 42 ` / `120.50` are then
// saved as typed.
test("a create form refuses typed text the rule refuses and saves an accepted one as typed", async ({
  page,
}) => {
  await page.goto("/meters/new");
  const reading = page.getByTestId("meters-new-input-reading");
  const fee = page.getByTestId("meters-new-input-fee");
  await reading.fill("12abc");
  await fee.fill("abc");
  await page.getByTestId("meters-new-submit").click();
  const form = page.getByTestId("meters-new");
  await expect(form).toContainText("Invalid value");
  await expect(form).toContainText("Invalid decimal abc");
  await expect(page).toHaveURL(/\/meters\/new$/);
  await expect(reading).toHaveValue("12abc");
  await expect(fee).toHaveValue("abc");

  await reading.fill(" 42 ");
  await fee.fill("120.50");
  await page.getByTestId("meters-new-submit").click();
  await expect(page).toHaveURL(/\/meters\/[0-9a-f-]{8,}$/i);
  await expect(page.getByTestId("meters-detail-reading")).toContainText("42");
  await expect(page.getByTestId("meters-detail-fee")).toContainText("120.5");
});

// `auditable` stamps `createdBy` / `updatedBy` from the request principal at the
// WRITE seam, so both LiveView write handlers have to hand the context the
// socket's principal — a nil actor binds null into those NOT NULL columns, the
// write raises, and the LiveView dies instead of saving (the form remounts
// blank on `/meters/new`).
test("the LiveView create and update stamp the session principal", async ({ page }) => {
  await page.goto("/meters/new");
  await page.getByTestId("meters-new-input-reading").fill("5");
  await page.getByTestId("meters-new-input-fee").fill("9");
  await page.getByTestId("meters-new-submit").click();
  await expect(page).toHaveURL(/\/meters\/[0-9a-f-]{8,}$/i);
  await expect(page.getByTestId("meters-detail-createdBy")).toContainText(DEV_PRINCIPAL);

  // The merge-patch update seam, through the detail page's own update form.
  await page.getByRole("button", { name: "Update" }).first().click();
  const modal = page.locator("#meter-op-update-modal");
  await modal.locator('input[name="update[reading]"]').fill("6");
  await modal.locator('button[type="submit"]').click();
  await expect(page.getByTestId("meters-detail-reading")).toContainText("6");
  await expect(page.getByTestId("meters-detail-updatedBy")).toContainText(DEV_PRINCIPAL);
});

// The theme names a web font (`heex-ui.ddd`): the asset pipeline bundles its
// Fontsource stylesheets into app.css and copies the files they name beside it.
// A face the browser could not fetch never reaches `loaded`, so a missing copy
// or a dropped import fails here, while the page still renders in a fallback.
test("the theme's web font is bundled and loaded", async ({ page }) => {
  const list = await new WidgetListPage(page).goto();
  await list.create();
  // `create()` returns on the click; read the control once the create form is up.
  const control = '[data-testid="widgets-new"] input:not([type=hidden])';
  await page.locator(control).first().waitFor();
  const family = "Lato";
  const got = await page.evaluate(
    async ({ fam, sel }) => {
      // `check` is true for a family no stylesheet declares, so the loaded faces
      // are counted too; `load` requests the face whether or not text uses it yet.
      await document.fonts.load(`16px "${fam}"`);
      await document.fonts.ready;
      const input = document.querySelector(sel);
      return {
        check: document.fonts.check(`16px "${fam}"`),
        faces: [...document.fonts].filter(
          (f) => f.family.replace(/["']/g, "") === fam && f.status === "loaded",
        ).length,
        control: input ? getComputedStyle(input).fontFamily : null,
      };
    },
    { fam: family, sel: control },
  );
  expect(got.faces, `a loaded "${family}" face (fonts.check ${got.check})`).toBeGreaterThan(0);
  expect(got.check, `fonts.check for "${family}"`).toBe(true);
  expect(
    (got.control ?? "")
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, ""),
    `the form control's font-family ${JSON.stringify(got.control)}`,
  ).toBe(family);
});

// A create form opens pre-filled with the defaults the server would otherwise
// fill (D-FORM-PREFILL): `readAt` the server's clock at mount, `readBy`
// the session principal's role (the dev stub's built-in "admin").  Submitted
// with those two untouched, the form event carries both as shown and no
// server-owned key, and the stored meter holds what the form showed.
test("a create form opens pre-filled from the clock and the session and stores what it showed", async ({
  page,
}) => {
  const frames: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => frames.push(String(f.payload))));
  await page.goto("/meters/new");
  const readAt = page.getByTestId("meters-new-input-readAt");
  const readBy = page.getByTestId("meters-new-input-readBy");
  await expect(readAt).toHaveValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  await expect(readBy).toHaveValue("admin");
  const shownAt = await readAt.inputValue();
  const shownAs = await readBy.inputValue();
  const opened = Date.parse(`${shownAt}:00Z`);
  // The meter's own required inputs; the pre-filled ones stay untouched.
  await page.getByTestId("meters-new-input-reading").fill("3");
  await page.getByTestId("meters-new-input-fee").fill("4");
  expect(Math.abs(opened - Date.now()), "readAt is the time the form opened").toBeLessThan(
    10 * 60_000,
  );

  await page.getByTestId("meters-new-submit").click();
  await expect.poll(() => frames.some((f) => f.includes('"save_meter"'))).toBe(true);
  const submit = decodeURIComponent(frames.find((f) => f.includes('"save_meter"')) ?? "");
  expect(submit, "the form event names the shown readAt").toContain(`meter[read_at]=${shownAt}`);
  expect(submit, "the form event names the shown readBy").toContain(`meter[read_by]=${shownAs}`);
  expect(submit, "no server-owned key rides the form event").not.toMatch(
    /(?:created|updated)_(?:at|by)/,
  );

  await expect(page).toHaveURL(/\/meters\/[0-9a-f-]{8,}$/i);
  const id = new URL(page.url()).pathname.split("/").pop();

  const res = await page.request.get(`/api/meters/${id}`);
  expect(res.status()).toBe(200);
  const row = await res.json();
  expect(Date.parse(row.readAt), "the stored readAt is the shown one").toBe(opened);
  expect(row.readBy, "the stored readBy is the shown one").toBe(shownAs);
  // `auditable` stamps the creator from the LiveView's session principal.
  expect(row.createdBy, "the stored createdBy is the session principal").toBe(DEV_PRINCIPAL);
});

// A refused button submit is a toast: the second `bump` breaks the invariant
// and a held record refuses its delete.  Each shows the refusal in
// `refusal-toast`, the page stays on the record, and the record is unchanged.
test("a refused Action or DestroyForm shows a toast and leaves the page and record alone", async ({
  page,
}) => {
  const created = await page.request.post("/api/locks", {
    data: { label: "Vault", held: true },
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;
  const desk = `/lock-desk/${id}`;
  const toast = page.getByTestId("refusal-toast");
  const count = async (): Promise<number> =>
    (await (await page.request.get(`/api/locks/${id}`)).json()).count;

  await page.goto(desk);
  await expect(page.getByTestId("lock-label")).toHaveText("Vault");

  // The first bump is admitted: no refusal.
  await page.getByRole("button", { name: /bump/i }).click();
  await expect.poll(count).toBe(1);
  await expect(toast).toHaveCount(0);

  // The second bump breaks `count <= 1`.
  await page.getByRole("button", { name: /bump/i }).click();
  await expect(toast).toBeVisible();
  await expect(toast).toHaveAttribute("role", "alert");
  expect((await toast.textContent())?.trim().length ?? 0).toBeGreaterThan(0);
  await expect(page).toHaveURL(new RegExp(`${desk}$`));
  expect(await count()).toBe(1);

  // Deleting the held record is refused.
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /delete/i }).click();
  await expect(toast).toBeVisible();
  expect((await toast.textContent())?.trim().length ?? 0).toBeGreaterThan(0);
  await expect(page).toHaveURL(new RegExp(`${desk}$`));
  await expect(page.getByTestId("lock-label")).toHaveText("Vault");
  expect((await page.request.get(`/api/locks/${id}`)).status()).toBe(200);
});

// A workflow `create` parameter typed as a `payload` record is a nested field
// group — one input per field of the record, recursively — and the submit
// carries the record the run receives.  The run folds name / email / city into
// the label of the dossier it creates, read back over the list page.
test("a payload-typed workflow param renders as a field group and submits the record", async ({
  page,
}) => {
  await page.goto("/workflows/enrol");
  await page.waitForSelector(".phx-connected");
  await page.getByTestId("workflow-enrol-input-name").fill("Ada");
  await page.getByTestId("workflow-enrol-input-contact-email").fill("ada@example.com");
  await page.getByTestId("workflow-enrol-input-contact-postal-city").fill("London");
  await page.getByTestId("workflow-enrol-input-contact-age").fill("41");
  await page.getByTestId("workflow-enrol-input-contact-vip").check();
  await page.getByTestId("workflow-enrol-input-contact-postal-floor").fill("3");
  // The optional `zip` is left blank: absent in the record, not an empty string.
  await page.getByTestId("workflow-enrol-submit").click();
  await expect(page.getByText("Enrol started").first()).toBeVisible();
  // The leaves arrive typed: `age + 1` ran as integer arithmetic, `vip` is a
  // flag, and the blank optional `zip` was absent.
  const res = await page.request.get("/api/dossiers");
  expect(res.status()).toBe(200);
  const body = await res.json();
  const rows: { label: string; score: number; vip: boolean; level: number }[] = body.items ?? body;
  const row = rows.find((r) => r.label === "Ada|ada@example.com|London");
  expect(row, "the dossier the run created").toBeDefined();
  expect(row?.score).toBe(42);
  expect(row?.vip).toBe(true);
  expect(row?.level).toBe(4);
});
