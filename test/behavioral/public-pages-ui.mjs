// The public-pages probe — `public-pages-ui.ddd` on the BUILT app, in a browser.
//
// What the generated text cannot show: that a visitor gets the public pages and
// their frame with no sign-in, that a closed page asks for it on its own address
// and is the page the sign-in comes back to, and that a session ending under a
// public page leaves the page up, read again as nobody.  run-ui.mjs calls it for a
// case with `textProbe: "public-pages"`, with the emulated provider's `demo` user.

const shown = (page, text) => page.getByText(text, { exact: true }).first();

async function gone(page, text) {
  const n = await page.getByText(text, { exact: true }).count();
  if (n !== 0) throw new Error(`'${text}' is on the page`);
}

/** Every check of the probe, on pages of one browser; returns the failures. */
export async function publicPagesProbe(browser, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      const at = await page.evaluate(() => `${location.pathname}: ${document.body.innerText.slice(0, 120)}`).catch(() => "");
      why.push(`${label}: ${String(err?.message ?? err).split("\n")[0]} [${at.replaceAll("\n", " / ")}]`);
    }
  };
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  const signOut = page.getByTestId("sign-out");
  const closedAt = async (path, body) => {
    // The sign-in screen stands alone: no frame around it, nothing of the page.
    await page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
    if ((await page.getByRole("banner").count()) !== 0) throw new Error("the frame is up");
    await gone(page, body);
    const at = new URL(page.url()).pathname;
    if (at !== path) throw new Error(`the address is ${at}`);
  };
  const login = async () => {
    await signIn.click();
    await page.locator("#username").fill("demo");
    await page.locator("#password").fill("demo");
    await page.locator("#kc-login").click();
    await page.waitForURL((u) => u.origin === new URL(origin).origin);
  };

  const created = await fetch(`${origin}/api/notices`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "fair on sunday", marks: ["kept"], votes: [7], note: "bring a chair" }),
  });
  if (created.status >= 300) why.push(`a visitor's create of a public row answers ${created.status}`);
  const { id } = await created.json();

  // ---- signed out ---------------------------------------------------------
  await check("signed out: the public page shows, with its data and its frame", async () => {
    await page.goto(`${origin}/`);
    await shown(page, "hello visitor").waitFor();
    await shown(page, "fair on sunday").waitFor();
    await page.getByRole("banner").getByTestId("sign-in").waitFor();
  });
  const jot = async () => {
    await shown(page, "memo blank").waitFor();
    await page.getByRole("button", { name: "Jot", exact: true }).click();
    await shown(page, "memo jotted").waitFor();
  };
  await check("signed out: a kept store is the visitor's own, and outlives a reload", async () => {
    await jot();
    await page.reload();
    await shown(page, "memo jotted").waitFor();
  });
  await check("signed out: a component of a public page knows nobody is there", () =>
    shown(page, "greeting for nobody").waitFor(),
  );
  await check("signed out: the menu hides a link whose gate nobody passes, and keeps the others", async () => {
    const nav = page.getByRole("navigation").first();
    await nav.getByRole("link", { name: "Desk", exact: true }).waitFor();
    if ((await nav.getByRole("link", { name: "Boss", exact: true }).count()) !== 0) {
      throw new Error("the Boss link shows");
    }
  });
  await check("signed out: the scaffolded list of a public read shows too", async () => {
    await page.goto(`${origin}/notices`);
    await shown(page, "fair on sunday").waitFor();
  });
  await check("signed out: a public page in an area's own frame", async () => {
    await page.goto(`${origin}/kiosk`);
    await shown(page, "kiosk stand").waitFor();
    await shown(page, "kiosk open").waitFor();
  });
  const pinged = await fetch(`${origin}/api/notices/${id}/ping`, { method: "POST" });
  if (pinged.status >= 300) why.push(`a visitor's ping of a public row answers ${pinged.status}`);
  for (let i = 0; i < 200; i++) {
    if ((await fetch(`${origin}/api/projections/tolls/${id}`)).status !== 404) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const toll = async () => {
    await page.goto(`${origin}/toll/${id}`);
    const fee = await page.getByTestId("toll-fee").textContent();
    if (!/2\.50/.test(fee ?? "")) throw new Error(`the fee reads ${fee}`);
    const hits = await page.getByTestId("toll-hits").textContent();
    if (!/Hits/.test(hits ?? "") || /\d/.test(hits)) throw new Error(`the hits read ${hits}`);
  };
  await check("signed out: a folded projection shows its row without the masked field", toll);
  await check("signed out: fields named as collection ops show, and a workflow's instances list", async () => {
    await page.goto(`${origin}/figures`);
    for (const text of ["sum 4 of 1", "watched"]) await shown(page, text).waitFor();
    for (const id of ["sizes-avg", "sizes-min", "sizes-max"]) {
      const figure = await page.getByTestId(id).textContent();
      if (!/4/.test(figure ?? "")) throw new Error(`${id} reads ${figure}`);
    }
  });
  for (const [path, body] of [
    ["/kiosk/till", "kiosk till"],
    ["/tasks", "Tasks"],
    ["/boss", "boss room"],
    ["/notices/new", "New notice"],
    ["/no-such-page", "Page not found"],
  ]) {
    await check(`signed out: ${path} asks for sign-in`, async () => {
      await page.goto(`${origin}${path}`);
      await closedAt(path, body);
    });
  }

  // ---- the server cannot say who is there ---------------------------------
  await check("no answer to the session check: a public page shows, a closed one says so and asks again", async () => {
    const ME = "**/api/auth/me";
    await page.route(ME, (route) => route.fulfill({ status: 503, contentType: "text/plain", body: "down" }));
    await page.goto(`${origin}/`);
    await shown(page, "hello visitor").waitFor();
    await page.goto(`${origin}/tasks`);
    const failure = page.getByTestId("session-failure");
    await failure.waitFor();
    await gone(page, "Tasks");
    if (await signIn.isVisible()) throw new Error("it asks for sign-in");
    await page.unroute(ME);
    await failure.getByRole("button").click();
    await closedAt("/tasks", "Tasks");
  });

  // ---- a closed page and back ---------------------------------------------
  await check("a link from the public page to a closed one asks for sign-in there", async () => {
    await page.goto(`${origin}/`);
    await page.getByRole("link", { name: "Desk", exact: true }).click();
    await closedAt("/desk", "desk of");
  });
  await check("signing in comes back to that page, with the state its address holds", async () => {
    await page.goto(`${origin}/desk?shelf=low`);
    await closedAt("/desk", "desk of");
    await login();
    await shown(page, "shelf low").waitFor();
    await page.getByText(/^desk of ./).waitFor();
    const at = new URL(page.url()).pathname;
    if (at !== "/desk") throw new Error(`the address is ${at}`);
  });

  // ---- signed in ----------------------------------------------------------
  await check("signed in: the public page and its component know the user", async () => {
    await page.goto(`${origin}/`);
    await page.getByText(/^hello (?!visitor)./).waitFor();
    await page.getByText(/^greeting for (?!nobody)./).waitFor();
    await signOut.waitFor();
  });
  await check("signed in: a kept store holds what the visitor put in, and outlives a reload", async () => {
    await shown(page, "memo jotted").waitFor();
    await page.reload();
    await page.getByText(/^hello (?!visitor)./).waitFor();
    await shown(page, "memo jotted").waitFor();
  });
  await check("signed in: the detail page shows a list the user may not read as empty", async () => {
    await page.goto(`${origin}/notices/${id}`);
    await page.getByTestId("notices-detail-title").getByText("fair on sunday", { exact: true }).waitFor();
    // Its value is empty, so it has no box to be visible in.
    await page.getByTestId("notices-detail-marks").waitFor({ state: "attached" });
    await page.getByTestId("notices-detail-votes").waitFor();
    await gone(page, "kept");
    await gone(page, "7");
  });
  await check("signed in: a null test on a page finds a hidden list, and an optional field", async () => {
    await page.goto(`${origin}/tally/${id}`);
    await shown(page, "marks hidden").waitFor();
    await shown(page, "votes hidden").waitFor();
    await shown(page, "BRING A CHAIR").waitFor();
  });
  await check("signed in: so does a folded projection for a user its mask refuses", toll);
  await check("signed in: the area's frame knows the user", async () => {
    await page.goto(`${origin}/kiosk`);
    await shown(page, "kiosk staff").waitFor();
  });

  // ---- the session ends ---------------------------------------------------
  /** Make the access token a dead one; `renewable` keeps what renews it. */
  const expire = async ({ renewable = false } = {}) => {
    if (!renewable) await context.clearCookies({ name: "refresh" });
    await context.addCookies([
      { name: "session", value: "expired.token.value", url: origin, httpOnly: true, sameSite: "Lax" },
    ]);
  };
  // A read is fresh for 5 seconds; coming back to a tab re-reads a stale one.
  const readAgain = async (...tabs) => {
    await page.waitForTimeout(5500);
    await Promise.all(
      tabs.map((t) => t.evaluate(() => window.dispatchEvent(new Event("visibilitychange")))),
    );
  };
  await check("two tabs that renew at once both stay signed in", async () => {
    const other = await context.newPage();
    for (const t of [page, other]) {
      await t.goto(`${origin}/`);
      await t.getByText(/^hello (?!visitor)./).waitFor();
    }
    await expire({ renewable: true });
    const read = (t) =>
      t.waitForResponse((r) => new URL(r.url()).pathname === "/api/notices" && r.status() === 200);
    const answers = Promise.all([read(page), read(other)]);
    await readAgain(page, other);
    await answers;
    await page.waitForTimeout(1000);
    for (const t of [page, other]) {
      if (!(await t.getByText(/^hello (?!visitor)./).isVisible())) throw new Error("a tab is signed out");
    }
    await page.reload();
    await page.getByText(/^hello (?!visitor)./).waitFor();
    await other.close();
  });
  await check("an ended session leaves the public page up, as nobody, with its data", async () => {
    await page.goto(`${origin}/`);
    await page.getByText(/^hello (?!visitor)./).waitFor();
    await page.getByRole("link", { name: "Notices", exact: true }).click();
    await page.getByTestId("notices-list").getByText("fair on sunday", { exact: true }).waitFor();
    await page.goBack();
    await page.getByText(/^hello (?!visitor)./).waitFor();
    await shown(page, "memo jotted").waitFor();
    await expire();
    // The page asks again as nobody: the dead cookie is gone from the request.
    const again = page.waitForResponse(
      async (r) =>
        new URL(r.url()).pathname === "/api/notices" &&
        r.status() === 200 &&
        !/session=/.test((await r.request().allHeaders()).cookie ?? ""),
    );
    await readAgain(page);
    await again;
    await shown(page, "hello visitor").waitFor();
    await shown(page, "fair on sunday").waitFor();
    await page.getByTestId("sign-in").waitFor();
    // The user's kept store is off the screen too, before and after a reload.
    await shown(page, "memo blank").waitFor();
    await gone(page, "memo jotted");
    await page.reload();
    await shown(page, "hello visitor").waitFor();
    await shown(page, "memo blank").waitFor();
  });
  await check("what the ended session had read is not shown to the visitor", async () => {
    // No answer comes for the list, so rows on it would be the ones read before.
    const unanswered = (route) => new Promise(() => void route);
    await page.route("**/api/notices*", unanswered);
    await page.getByRole("link", { name: "Notices", exact: true }).click();
    await page.getByTestId("notices-list").waitFor();
    await page.waitForTimeout(1000);
    await gone(page, "fair on sunday");
    await page.unroute("**/api/notices*", unanswered);
  });
  await check("a dead session cookie does not keep a visitor off a public page", async () => {
    await expire();
    await page.goto(`${origin}/`);
    await shown(page, "hello visitor").waitFor();
    await shown(page, "fair on sunday").waitFor();
  });
  await check("the closed page asks for sign-in again", async () => {
    await page.getByRole("link", { name: "Desk", exact: true }).click();
    await closedAt("/desk", "desk of");
  });

  // ---- sign-in and sign-out from the frame's own button ---------------------
  await check("signIn() on a public page comes back to it, signed in", async () => {
    await page.goto(`${origin}/kiosk`);
    await page.goto(`${origin}/`);
    await page.getByTestId("sign-in").click();
    // The provider still knows the user, or asks again.
    const form = page.locator("#username");
    await Promise.race([form.waitFor(), page.getByText(/^hello (?!visitor)./).waitFor()]);
    if (await form.isVisible()) {
      await form.fill("demo");
      await page.locator("#password").fill("demo");
      await page.locator("#kc-login").click();
    }
    await page.getByText(/^hello (?!visitor)./).waitFor();
    // The user finds their own copy of the kept store again.
    await shown(page, "memo jotted").waitFor();
  });
  await check("signing out lands on the public page, as nobody", async () => {
    await signOut.click();
    await shown(page, "hello visitor").waitFor();
  });
  await context.close();
  return why;
}
