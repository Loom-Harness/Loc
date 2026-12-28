// The `OrgSwitch` probe — `tenant-switch-ui.ddd` on the BUILT app, in a browser.
//
// What the generated code cannot show: what each caller is offered, that
// entering a tenant reloads the live list in it, that support access sends the
// reason it asked for (the server answers 400 without one), and that nothing is
// sent once the tab leaves the tenant.  run-ui.mjs calls `orgSwitchProbe` for
// a case with `textProbe: "tenant-switch"`.


const CLICK_MARK = "org-switch-probe: click";

const TENANT = {
  acme: "00000000-0000-4000-8000-0000000000a1",
  globex: "00000000-0000-4000-8000-0000000000b2",
  support: "00000000-0000-4000-8000-0000000000e5",
};

/** `open(principal)` returns a fresh page signed in as that principal. */
export async function orgSwitchProbe(open, origin) {
  const why = [];
  const fail = (msg) => why.push(msg);
  const principal = (id, home) => ({ id, tenantId: TENANT[home], permissions: [] });
  const waitText = async (page, needle, label) => {
    for (let i = 0; i < 40; i++) {
      if ((await page.getByRole("main").innerText()).includes(needle)) return true;
      await page.waitForTimeout(250);
    }
    fail(`${label}: ${JSON.stringify(needle)} never appeared`);
    return false;
  };
  const absent = async (page, needle, label) => {
    const t = await page.getByRole("main").innerText();
    if (t.includes(needle)) fail(`${label}: ${JSON.stringify(needle)} is shown`);
  };
  /** The tenant headers of every api read of the notes list.  `seen.fromClick(x)`
   *  drops what was recorded before the next click on `x`: a read the page sends
   *  on its own between two steps belongs to the tenant it is leaving.  The mark
   *  is logged by the page as the click lands, ahead of the app's handler, so it
   *  is ordered with the page's requests. */
  const watch = (page) => {
    const seen = [];
    page.on("console", (m) => {
      if (m.text() === CLICK_MARK) seen.length = 0;
    });
    seen.fromClick = (target) => {
      seen.length = 0;
      return target.evaluate(
        (el, mark) =>
          el.addEventListener("click", () => console.log(mark), { capture: true, once: true }),
        CLICK_MARK,
      );
    };
    page.on("request", (r) => {
      if (!new URL(r.url()).pathname.startsWith("/api/notes")) return;
      const h = r.headers();
      seen.push({ tenant: h["x-tenant-context"], reason: h["x-access-reason"] });
    });
    return seen;
  };
  const current = (page) => page.getByTestId("org-switch-current");
  const names = async (page, testId) =>
    (await page.getByTestId(testId).allInnerTexts()).map((t) => t.split(/\s+/)[0]);
  const step = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      fail(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const session = async (label, who, fn) => {
    const page = await open(who);
    page.setDefaultTimeout(15000);
    try {
      await step(label, () => fn(page));
    } finally {
      await page.context().close().catch(() => {});
    }
  };

  // A member of two tenants: both listed with a role, no support section, and
  // entering one reloads the list in it with no reason.
  await session("ann", principal("ann", "acme"), async (page) => {
    const seen = watch(page);
    await page.goto(`${origin}/`);
    await waitText(page, "acme-note", "ann at home");
    await current(page).click();
    await page.getByTestId("org-switch-mine").nth(1).waitFor();
    const mine = await names(page, "org-switch-mine");
    // Exactly her own two: no one else's membership is listed.
    if (mine.slice().sort().join() !== "Acme,Globex") fail(`ann: "Your tenants" lists ${mine}`);
    if ((await page.getByTestId("org-switch-support").count()) !== 0) fail("ann: a support section is shown");
    // A link to a link-only route names no tenant before one is chosen.
    const where = async () => {
      const href = await page.getByRole("link", { name: "Where" }).getAttribute("href");
      // Followed as a browser follows it: no tenant header, the session only.
      const res = await page.request.get(new URL(href, origin).href, { maxRedirects: 0 });
      return { href, status: res.status(), location: res.headers().location };
    };
    const atHome = await where();
    if (atHome.href.includes("tenant=") || atHome.location !== "/seen/acme-note")
      fail(`ann: the link at home is ${JSON.stringify(atHome)}`);
    const globex = page.getByTestId("org-switch-mine").filter({ hasText: "Globex" });
    await seen.fromClick(globex);
    await globex.click();
    await waitText(page, "globex-note", "ann in Globex");
    await absent(page, "acme-note", "ann in Globex");
    if (!seen.length || seen.some((h) => h.tenant !== TENANT.globex || h.reason !== undefined))
      fail(`ann: wrong headers in Globex: ${JSON.stringify(seen)}`);
    const inGlobex = await where();
    if (!inGlobex.href.includes(`tenant=${TENANT.globex}`) || inGlobex.location !== "/seen/globex-note")
      fail(`ann: the link in Globex is ${JSON.stringify(inGlobex)}`);
    // Any other route refuses the parameter: the header alone names the tenant.
    const listed = await page.request.get(`${origin}/api/notes?tenant=${TENANT.globex}`);
    const answer = await listed.text();
    if (listed.status() !== 422 || !answer.includes('"/tenant"') || answer.includes("globex-note"))
      fail(`ann: a list read took \`tenant\` from the query: ${listed.status()} ${answer}`);
    // Per tab: a reload stays in the chosen tenant.
    await page.reload();
    await waitText(page, "globex-note", "ann after a reload");
    if (!(await current(page).innerText()).includes("Globex")) fail("ann: the frame does not name Globex");
  });

  // Support: the search, the reason, and nothing sent after leaving.
  await session("sam", principal("sam", "support"), async (page) => {
    const seen = watch(page);
    await page.goto(`${origin}/`);
    await current(page).click();
    await page.getByTestId("org-switch-support").waitFor();
    await page.getByTestId("org-switch-other").first().waitFor();
    const before = await names(page, "org-switch-other");
    if (before.includes("Support")) fail(`sam: a tenant of "Your tenants" is offered as support: ${before}`);
    await page.getByTestId("org-switch-search").fill("glo");
    for (let i = 0; i < 40; i++) {
      if ((await names(page, "org-switch-other")).join() === "Globex") break;
      await page.waitForTimeout(250);
    }
    const found = await names(page, "org-switch-other");
    if (found.join() !== "Globex") fail(`sam: searching "glo" offers ${found}`);
    await page.getByTestId("org-switch-other").first().click();
    await page.getByTestId("org-switch-reason").fill("ticket 42");
    await seen.fromClick(page.getByTestId("org-switch-enter"));
    await page.getByTestId("org-switch-enter").click();
    await waitText(page, "globex-note", "sam in Globex");
    const shown = await current(page).innerText();
    if (!shown.includes("ticket 42")) fail(`sam: the frame does not show the reason: ${shown}`);
    if (!seen.length || seen.some((h) => h.tenant !== TENANT.globex || h.reason !== "ticket 42"))
      fail(`sam: wrong headers in Globex: ${JSON.stringify(seen)}`);
    await current(page).click();
    await seen.fromClick(page.getByTestId("org-switch-mine").first());
    await page.getByTestId("org-switch-mine").first().click();
    for (let i = 0; i < 40 && !seen.length; i++) await page.waitForTimeout(250);
    if (!seen.length || seen.some((h) => h.tenant !== TENANT.support || h.reason !== undefined))
      fail(`sam: wrong headers after leaving Globex: ${JSON.stringify(seen)}`);
  });

  // One tenant and no other to enter: no switcher.
  await session("bob", principal("bob", "acme"), async (page) => {
    await page.goto(`${origin}/`);
    await waitText(page, "acme-note", "bob at home");
    await page.waitForTimeout(1500);
    if ((await page.getByTestId("org-switch").count()) !== 0) fail("bob: a switcher is shown for one tenant");
  });

  // The page names whose session it was opened in, the home tenant included: the
  // same person signed in to another organization is somebody else to it.
  await session("ann moved", principal("ann", "globex"), async (moved) => {
    const at = await open(principal("ann", "acme"));
    const opened = await at.request.get(`${origin}/api/auth/me`);
    const user = opened.headers()["x-session-user"];
    const notes = (page) =>
      page.request.get(`${origin}/api/notes`, { headers: { "x-session-user": user } });
    const own = (await notes(at)).status();
    if (own !== 200) fail(`ann: her own page is answered ${own}`);
    const other = await notes(moved);
    if (other.status() !== 401) fail(`ann: a page of her old organization is answered ${other.status()}`);
    await at.context().close();
  });

  return why;
}

