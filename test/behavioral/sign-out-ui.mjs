import { createServer } from "node:http";

// The `signOut()` probe — `sign-out-ui.ddd` on the BUILT app, in a browser.
//
// What the generated markup cannot show: that the frame banner's button runs
// the component's `action leave() { signOut() }` and ends the session the
// login handshake established.  run-ui.mjs calls `signOutProbe` for a case
// with `textProbe: "sign-out"`, with the emulated provider's `demo` user.

/** Every check of the probe, run on one Playwright page; returns the failures. */
export async function signOutProbe(page, origin) {
  const why = [];
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      why.push(`${label}: ${String(err?.message ?? err).split("\n").slice(0, 4).join(" ")}`);
    }
  };
  const ME = /\/auth\/me(?:\?.*)?$/;

  // The app probes its session on mount; that request names the API origin
  // the backend's /auth routes live on.
  const probe = page.waitForResponse((r) => ME.test(new URL(r.url()).pathname));
  await page.goto(`${origin}/`);
  const meUrl = (await probe).url();
  const loginUrl = meUrl.replace(ME, "/auth/login");

  await page.goto(loginUrl);
  await page.locator("#username").fill("demo");
  await page.locator("#password").fill("demo");
  await page.locator("#kc-login").click();
  await page.waitForURL((u) => u.origin === new URL(origin).origin, { timeout: 30000 });

  const signOutButton = page.getByRole("banner").getByRole("button", { name: "Sign out", exact: true });
  await check("signed in: the banner shows the component's Sign out button", () =>
    signOutButton.waitFor({ timeout: 30000 }),
  );
  await check("signed in: /auth/me answers the principal", async () => {
    const r = await page.request.get(meUrl);
    if (!r.ok()) throw new Error(`status ${r.status()}`);
  });

  // A page on another port is the same site, so SameSite=Lax lets its form
  // send the session cookies; the api has to refuse the request itself.
  await check("a form on another origin's page cannot use the session cookie", async () => {
    const refreshUrl = meUrl.replace(ME, "/auth/refresh");
    const attacker = createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(
        `<form id="f" method="post" enctype="text/plain" action="${refreshUrl}"></form><script>f.submit()</script>`,
      );
    });
    await new Promise((resolve) => attacker.listen(0, "127.0.0.1", resolve));
    const other = await page.context().newPage();
    try {
      const answer = other.waitForResponse((r) => r.url() === refreshUrl);
      await other.goto(`http://${new URL(origin).hostname}:${attacker.address().port}/`, { waitUntil: "commit" });
      const r = await answer;
      const sent = (await r.request().allHeaders()).cookie ?? "";
      if (!/(^|; )refresh=/.test(sent)) throw new Error("the browser sent no cookie, so nothing was proven");
      if (r.status() !== 403) throw new Error(`status ${r.status()}`);
    } finally {
      // `other` stays open until the context closes: closing a page whose
      // navigation has just been answered can take the whole browser down.
      attacker.close();
      attacker.closeAllConnections();
    }
    const own = await page.evaluate((u) => fetch(u, { method: "POST", credentials: "include" }).then((r) => r.status), refreshUrl);
    if (own !== 200) throw new Error(`the app's own renewal answers ${own}`);
  });

  // Opened while signed in; the sign-out below happens in the first tab.
  const tab = await page.context().newPage();
  await check("a second tab opens signed in", async () => {
    await tab.goto(`${origin}/`);
    await tab.getByRole("banner").getByRole("button", { name: "Sign out", exact: true }).waitFor({ timeout: 30000 });
  });

  await check("the Sign out button ends the session", async () => {
    await signOutButton.click();
    let status = 0;
    for (let i = 0; i < 30; i++) {
      status = (await page.request.get(meUrl)).status();
      if (status === 401) return;
      await page.waitForTimeout(500);
    }
    throw new Error(`/auth/me still answers ${status} after sign-out`);
  });
  await check("sign-out passes the provider and comes back to the app", () =>
    page.waitForURL((u) => u.origin === new URL(origin).origin, { timeout: 10000 }),
  );
  await check("signed out: the app shows its Sign in screen, not the banner button", async () => {
    await page.goto(`${origin}/`);
    await page.getByRole("button", { name: "Sign in", exact: true }).waitFor({ timeout: 30000 });
    if ((await signOutButton.count()) !== 0) throw new Error("Sign out button still rendered");
  });
  await check("the other tab goes to the Sign in screen at its next read", async () => {
    // A read is fresh for 5 seconds; coming back to the tab re-reads a stale one.
    await tab.waitForTimeout(5500);
    await tab.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await tab.getByRole("button", { name: "Sign in", exact: true }).waitFor({ timeout: 10000 });
  });
  // One browser, two people: a tab left open must not go on as the first one.
  const logIn = async (p, user) => {
    await p.goto(loginUrl);
    await p.locator("#username").fill(user);
    await p.locator("#password").fill(user);
    await p.locator("#kc-login").click();
    await p.waitForURL((u) => u.origin === new URL(origin).origin, { timeout: 30000 });
  };
  await check("a tab starts over when another tab signs in as someone else", async () => {
    await logIn(page, "demo");
    await tab.goto(`${origin}/`);
    const who = tab.getByTestId("who");
    await who.waitFor({ timeout: 30000 });
    const first = await who.innerText();
    await signOutButton.click();
    await tab.getByRole("button", { name: "Sign in", exact: true }).waitFor({ timeout: 10000 });
    await logIn(page, "demo");
    await tab.goto(`${origin}/`);
    await who.waitFor({ timeout: 30000 });
    await logIn(page, "clerk");
    await page.getByTestId("who").waitFor({ timeout: 30000 });
    for (let i = 0; i < 40; i++) {
      const now = await who.innerText({ timeout: 1000 }).catch(() => first);
      if (now !== first) return;
      await tab.waitForTimeout(250);
    }
    throw new Error("the first tab still shows the first user");
  });
  await check("a tab keeps what is typed when the same user signs in again", async () => {
    await logIn(page, "demo");
    await tab.goto(`${origin}/`);
    const name = tab.getByTestId("customers-new-input-name");
    await name.fill("half typed");
    await logIn(page, "demo");
    await page.getByTestId("who").waitFor({ timeout: 30000 });
    await tab.waitForTimeout(1500);
    const now = await name.inputValue();
    if (now !== "half typed") throw new Error(`the field now holds ${JSON.stringify(now)}`);
  });
  // With no message from the other tab, coming back to this one makes it ask.
  for (const [how, wake] of [
    ["gets the focus", () => window.dispatchEvent(new Event("focus"))],
    ["is restored by the back button", () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))],
  ]) {
    await check(`a tab starts over when it ${how}`, async () => {
      await logIn(page, "demo");
      const back = await page.context().newPage();
      await back.addInitScript(() => delete window.BroadcastChannel);
      await back.goto(`${origin}/`);
      const who = back.getByTestId("who");
      await who.waitFor({ timeout: 30000 });
      const first = await who.innerText();
      await logIn(page, "clerk");
      if ((await who.innerText()) !== first) throw new Error("the tab had started over before, so nothing was proven");
      await back.evaluate(wake);
      await back.waitForFunction(
        (before) => {
          const now = document.querySelector('[data-testid="who"]')?.textContent;
          return now && now !== before;
        },
        first,
        { timeout: 10000 },
      );
      await back.close();
    });
  }
  // A tab that slept hears of nothing, so only the api can stop its next request.
  await check("a tab that missed the other sign-in cannot write under it", async () => {
    await logIn(page, "demo");
    const asleep = await page.context().newPage();
    await asleep.addInitScript(() => {
      delete window.BroadcastChannel;
      const listen = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, ...rest) {
        if (["focus", "visibilitychange", "pageshow"].includes(type)) return;
        listen.call(this, type, ...rest);
      };
    });
    await asleep.goto(`${origin}/`);
    const who = asleep.getByTestId("who");
    await who.waitFor({ timeout: 30000 });
    const first = await who.innerText();
    await asleep.getByTestId("customers-new-input-name").fill("typed by demo");
    await logIn(page, "clerk");
    if ((await who.innerText()) !== first) throw new Error("the tab was not asleep, so nothing was proven");
    await asleep.getByTestId("customers-new-submit").click();
    await asleep.waitForFunction(
      (before) => {
        const now = document.querySelector('[data-testid="who"]')?.textContent;
        return now && now !== before;
      },
      first,
      { timeout: 10000 },
    );
    const customers = await (await page.request.get(meUrl.replace(ME, "/customers"))).text();
    if (!customers.includes('"items"') && !customers.startsWith("[")) throw new Error(`no list: ${customers}`);
    if (customers.includes("typed by demo")) throw new Error("the second user saved the first one's form");
    await asleep.close();
  });
  await check("an event stream of another user's page is refused", async () => {
    await logIn(page, "demo");
    const me = (await page.request.get(meUrl)).headers()["x-session-user"];
    const connect = (user) =>
      page.evaluate(
        async (url) => {
          const stop = new AbortController();
          // The harness holds an open stream's headers back, so no answer is a yes.
          const answer = await Promise.race([
            fetch(url, { credentials: "include", signal: stop.signal }).then((r) => r.status),
            new Promise((resolve) => setTimeout(() => resolve(200), 2000)),
          ]);
          stop.abort();
          return answer;
        },
        `${meUrl.replace(ME, "/realtime/events")}?sessionUser=${encodeURIComponent(user)}`,
      );
    const own = await connect(me);
    const others = await connect("someone-else");
    if (own !== 200 || others !== 401) throw new Error(`own ${own}, another user's ${others}`);
  });
  await check("a store kept in the browser belongs to the user who filled it", async () => {
    const note = page.getByTestId("note");
    await logIn(page, "demo");
    await page.getByRole("button", { name: "Keep a note", exact: true }).click();
    await page.reload();
    await page.getByTestId("who").waitFor({ timeout: 30000 });
    const own = await note.innerText();
    if (!own.startsWith("note of ")) throw new Error(`a reload shows ${JSON.stringify(own)}`);
    await logIn(page, "clerk");
    await page.getByTestId("who").waitFor({ timeout: 30000 });
    const others = await note.innerText();
    if (others !== "") throw new Error(`the next user reads ${JSON.stringify(others)}`);
    await logIn(page, "demo");
    await page.getByTestId("who").waitFor({ timeout: 30000 });
    if ((await note.innerText()) !== own) throw new Error("the first user's note is gone");
  });
  return why;
}
