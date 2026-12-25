// The scaffolded frame's probe — `scaffold-frame-ui.ddd` on the BUILT app, in a
// browser.
//
// What the generated code cannot show: that the frame `scaffold` writes stands
// around its pages with every link a menu lists, that a link to a gated page is
// there only for a member whose role passes the gate, that one entry at a time is
// marked current, and that the banner's controls work inside it.  run-ui.mjs
// calls `scaffoldFrameProbe` for a case with `textProbe: "scaffold-frame"`.

const ACME = "00000000-0000-4000-8000-0000000000a1";

/** `open(principal)` returns a fresh page signed in as that principal. */
export async function scaffoldFrameProbe(open, origin) {
  const why = [];
  const step = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const same = (got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    }
  };
  const session = async (id, fn) => {
    const page = await open({ id, tenantId: ACME, permissions: [] });
    page.setDefaultTimeout(15000);
    try {
      await fn(page);
    } finally {
      await page.context().close().catch(() => {});
    }
  };
  const links = (page) =>
    page
      .getByTestId("nav-sidebar")
      .getByRole("link")
      .evaluateAll((as) => as.map((a) => a.getAttribute("data-testid")));
  const heading = (page) => page.getByTestId("nav-sidebar").getByText("Pages", { exact: true });
  /** The address changes before the page behind it has loaded, so this waits. */
  const isCurrent = async (page, testid) => {
    await page.getByTestId("nav-sidebar").locator(`[data-testid="${testid}"][aria-current="page"]`).waitFor();
    const marked = await page
      .getByTestId("nav-sidebar")
      .locator('[aria-current="page"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute("data-testid")));
    same(marked, [testid]);
  };

  // No session may read the membership's own two workflows (`requires false`),
  // so their instance lists never show in the menu.
  const ungated = [
    "nav-orgs",
    "nav-members",
    "nav-notes",
    "nav-member_erasures",
    "nav-workflows",
    "nav-workflow-file_note",
  ];

  await session("ann", async (page) => {
    await step("a clerk: the menu omits the gated page and its heading", async () => {
      await page.goto(`${origin}/`);
      await page.getByTestId("nav-notes").waitFor();
      same(await links(page), ungated);
      if (await heading(page).count()) throw new Error("the heading over no link is shown");
    });
    await step("the banner names the system and offers the tenant switch and sign-out", async () => {
      const banner = page.getByRole("banner");
      await banner.getByRole("link", { name: "Scaffold Frame Ui", exact: true }).waitFor();
      await banner.getByTestId("org-switch-current").waitFor();
      await banner.getByTestId("sign-out").waitFor();
    });
    await step("a menu link opens its page and is the current one", async () => {
      await page.getByTestId("nav-notes").click();
      await page.waitForURL(`${origin}/notes`);
      await page.getByRole("main").getByText("acme-note").first().waitFor();
      await isCurrent(page, "nav-notes");
    });
    await step("the workflows index is not current on a workflow's own page", async () => {
      await page.getByTestId("nav-workflow-file_note").click();
      await page.waitForURL(`${origin}/workflows/file_note`);
      await isCurrent(page, "nav-workflow-file_note");
      await page.getByTestId("nav-workflows").click();
      await page.waitForURL(`${origin}/workflows`);
      await isCurrent(page, "nav-workflows");
    });
    await step("the brand leads back to the landing page", async () => {
      await page.getByRole("banner").getByRole("link", { name: "Scaffold Frame Ui" }).click();
      await page.waitForURL(`${origin}/`);
    });
    await step("on a phone the menu opens from the toggle", async () => {
      await page.setViewportSize({ width: 390, height: 800 });
      if (await page.getByTestId("nav-notes").isVisible()) throw new Error("the menu starts open");
      await page.getByTestId("nav-burger").click();
      await page.getByTestId("nav-notes").click();
      await page.waitForURL(`${origin}/notes`);
      await page.getByTestId("nav-notes").waitFor({ state: "hidden" });
    });
  });
  await session("bob", async (page) => {
    await step("an admin: the gated page is in the menu", async () => {
      await page.goto(`${origin}/`);
      await page.getByTestId("nav-board").waitFor();
      same(await links(page), [...ungated, "nav-board"]);
      await heading(page).waitFor();
    });
  });
  return why;
}
