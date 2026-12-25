// The `frame:` probe — `frame-ui.ddd` on the BUILT app, in a browser.
//
// What the generated markup cannot show: which landmarks a page actually
// renders in, which menu link the router marks as the current page, that the
// frame stays mounted across a navigation, and where an unknown address lands.
// run-ui.mjs calls `frameProbe` for a case with `textProbe: "frame"`.

/** The principal a context signs in as: the backend's dev stub reads it from
 *  the `x-dev-claims` header of every request the app makes. */
export const claimsHeader = (principal) => ({
  "x-dev-claims": Buffer.from(JSON.stringify(principal)).toString("base64"),
});

/** The menu-link gates, on one page per principal: a link to a page whose
 *  `requires` the session fails is absent — from the component menu and from
 *  the frame's own footer menu — and present for a session that passes.
 *  `open(principal)` returns a fresh page signed in as that principal. */
export async function navGateProbe(open, origin) {
  const why = [];
  const settle = async (page, label) => {
    // The menu renders once the session probe resolves; poll for the ungated link.
    for (let i = 0; i < 30; i++) {
      if ((await page.getByRole("link", { name: "Home", exact: true }).count()) > 0) return;
      await page.waitForTimeout(500);
    }
    why.push(`${label}: the menu never rendered`);
  };
  const names = async (page) =>
    (await page.getByRole("link").allInnerTexts()).map((t) => t.trim().toLowerCase());
  const probes = [
    { who: "admin", principal: { id: "u-admin", role: "admin" }, shown: ["console", "audit", "console (footer)"] },
    { who: "auditor", principal: { id: "u-aud", role: "auditor" }, shown: ["audit"], hidden: ["console", "console (footer)"] },
    { who: "viewer", principal: { id: "u-view", role: "viewer" }, shown: [], hidden: ["console", "audit", "console (footer)"] },
  ];
  for (const p of probes) {
    const page = await open(p.principal);
    try {
      await page.goto(`${origin}/about`);
      await settle(page, p.who);
      const links = await names(page);
      for (const n of p.shown) if (!links.includes(n)) why.push(`${p.who}: no "${n}" link in ${JSON.stringify(links)}`);
      for (const n of p.hidden ?? []) if (links.includes(n)) why.push(`${p.who}: a "${n}" link is shown in ${JSON.stringify(links)}`);
      // The ungated links are unaffected.
      for (const n of ["home", "about us", "revenue"]) if (!links.includes(n)) why.push(`${p.who}: the ungated "${n}" link is missing`);
    } finally {
      await page.context().close().catch(() => {});
    }
  }
  return why;
}

/** Every check of the probe, run on one Playwright page; returns the failures. */
export async function frameProbe(page, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]}`);
    }
  };
  const text = (locator) => locator.innerText({ timeout: 15000 });
  // Pages are lazy chunks: poll until the text arrives.  Case-insensitive,
  // because a pack may upper-case a heading with CSS (`innerText` follows it).
  const expectText = async (locator, needle) => {
    let t = "";
    for (let i = 0; i < 30; i++) {
      t = await text(locator);
      if (t.toLowerCase().includes(needle.toLowerCase())) return;
      await page.waitForTimeout(500);
    }
    throw new Error(`expected ${JSON.stringify(needle)} in ${JSON.stringify(t.slice(0, 200))}`);
  };
  const current = (name) => page.getByRole("link", { name, exact: true });

  await page.goto(`${origin}/about`);
  await check("/about renders the page in the main landmark", () =>
    expectText(page.getByRole("main"), "about-body"),
  );
  await check("/about renders the banner", () => expectText(page.getByRole("banner"), "banner-end"));
  await check("/about renders the footer", () =>
    expectText(page.getByRole("contentinfo"), "frame-footer"),
  );
  await check("the menu is a navigation landmark", () =>
    expectText(page.getByRole("navigation", { name: "Primary navigation" }), "Reports"),
  );
  await check("the link to /about is the current page", async () => {
    const v = await current("About us").getAttribute("aria-current");
    if (v !== "page") throw new Error(`aria-current=${v}`);
  });
  await check("the link to / is not current on /about", async () => {
    const v = await current("Home").getAttribute("aria-current");
    if (v !== null) throw new Error(`aria-current=${v}`);
  });

  // A component fires the action its caller handed over, with and without a value.
  await check("a component's button runs the page's action with its value", async () => {
    await expectText(page.getByRole("main"), "nowhere");
    await page.getByRole("button", { name: "By mail", exact: true }).click();
    await page.getByRole("main").getByText("nowhere").waitFor({ state: "detached", timeout: 15000 });
    await expectText(page.getByRole("main").locator(":not(button)", { hasText: /^By mail$/ }).last(), "By mail");
  });
  await check("a component's button runs the page's action without a value", async () => {
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await expectText(page.getByRole("main"), "nowhere");
  });

  // A followed menu link swaps the page and keeps the frame mounted.
  await page.evaluate(() => {
    document.querySelector("footer")?.setAttribute("data-probe-mark", "kept");
  });
  await check("following a menu link swaps the page", async () => {
    await current("Revenue").click();
    await page.waitForURL(`${origin}/reports/revenue`);
    await expectText(page.getByRole("main"), "revenue-body");
  });
  await check("the frame stays mounted across the navigation", async () => {
    const mark = await page.locator("footer").getAttribute("data-probe-mark");
    if (mark !== "kept") throw new Error("the footer was re-created");
  });
  await check("the followed link is now current", async () => {
    const v = await current("Revenue").getAttribute("aria-current");
    if (v !== "page") throw new Error(`aria-current=${v}`);
  });

  // An area's sub-frame sits inside the ui's frame: its side menu and top bar
  // wrap the page, and only the pages of its area (and below) get them.
  await page.goto(`${origin}/settings/profile`);
  await check("a sub-frame renders its side menu and top bar around the page", async () => {
    await expectText(page.getByRole("main"), "profile-body");
    await expectText(page.getByTestId("subframe-top"), "settings-top");
    await expectText(page.getByRole("navigation", { name: "Settings sections" }), "Team");
  });
  await check("the ui's frame still wraps the sub-framed page", async () => {
    await expectText(page.getByRole("banner"), "banner-end");
    await expectText(page.getByRole("contentinfo"), "frame-footer");
    await expectText(page.getByRole("navigation", { name: "Primary navigation" }), "Reports");
  });
  await check("the sub-frame adds no second main landmark", async () => {
    const mains = await page.getByRole("main").count();
    if (mains !== 1) throw new Error(`${mains} main landmarks`);
  });
  await check("the sub-frame stays mounted across a sibling page", async () => {
    await page.evaluate(() => {
      document.querySelector('[data-testid="subframe-top"]')?.setAttribute("data-probe-mark", "kept");
    });
    await page.getByRole("link", { name: "Team", exact: true }).click();
    await page.waitForURL(`${origin}/settings/team`);
    await expectText(page.getByRole("main"), "team-body");
    const mark = await page.getByTestId("subframe-top").getAttribute("data-probe-mark");
    if (mark !== "kept") throw new Error("the sub-frame was re-created");
  });
  await page.goto(`${origin}/settings/advanced/flags`);
  await check("a nested area's sub-frame stacks inside its parent's", async () => {
    await expectText(page.getByRole("main"), "flags-body");
    await expectText(page.getByRole("navigation", { name: "Settings sections" }), "Profile");
    const tops = await page.getByTestId("subframe-top").allInnerTexts();
    if (tops.length !== 2 || !tops[0].includes("settings-top") || !tops[1].includes("advanced-top")) {
      throw new Error(`sub-frame top bars: ${JSON.stringify(tops)}`);
    }
  });
  await page.goto(`${origin}/reports/revenue`);
  await check("a page outside the area has no sub-frame", async () => {
    await expectText(page.getByRole("main"), "revenue-body");
    const n = await page.getByTestId("subframe-top").count();
    if (n !== 0) throw new Error(`${n} sub-frame top bar(s) outside the area`);
  });

  await page.goto(`${origin}/admin/users`);
  await check("an area frame replaces the ui frame", async () => {
    await expectText(page.getByRole("banner"), "Admin console");
    await expectText(page.getByRole("main"), "users-body");
    const navs = await page.getByRole("navigation").count();
    if (navs !== 0) throw new Error(`${navs} navigation landmark(s) under the admin frame`);
  });

  await page.goto(`${origin}/kiosk`);
  await check("`frame: none` renders the page bare", async () => {
    await expectText(page.locator("body"), "scan-body");
    const landmarks = await page.locator("header, nav, footer").count();
    if (landmarks !== 0) throw new Error(`${landmarks} frame landmark(s) around a frameless page`);
  });

  await page.goto(`${origin}/no/such/address`);
  await check("an unknown address renders the not-found region inside the frame", async () => {
    await expectText(page.getByRole("main"), "no-such-page");
    await expectText(page.getByRole("banner"), "banner-end");
  });
  return why;
}
