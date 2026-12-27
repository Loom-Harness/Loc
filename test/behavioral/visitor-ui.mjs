// What a visitor reads when something is missing, down or refused, and in which
// language (fixture `visitor-ui/visitor-ui.ddd`, with a German translator tree).
// run-ui.mjs calls `visitorProbe` for a case with `textProbe: "visitor"`.
//
// The visitor's browser asks for German, so an English word on screen is a text
// that bypassed the catalog.  Each outage is one request answered in the
// browser's place, as the proxy in front of a stopped server answers it (502);
// everything else is the generated backend.

import { claimsHeader } from "./frame-ui.mjs";

const NOBODY = "00000000-0000-4000-8000-00000000dead";
const CLERK = { id: "u-1", role: "clerk" };

async function post(origin, path, body) {
  const r = await fetch(`${origin}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...claimsHeader(CLERK) },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}

/** Problems found, `[]` when the app is right.  `browser` opens the pages. */
export async function visitorProbe(browser, origin) {
  const why = [];
  const owner = await post(origin, "/people", { name: "Ada" });
  const task = await post(origin, "/tasks", { title: "Glaze", level: "High", owner: owner.id });

  const context = await browser.newContext({ locale: "de-DE", extraHTTPHeaders: claimsHeader(CLERK) });
  const page = await context.newPage();
  page.on("pageerror", (e) => why.push(`pageerror: ${e.message}`));
  page.on("dialog", (d) => d.accept());
  const byId = (id) => page.getByTestId(id);
  const reads = async (id, want, when) => {
    const el = byId(id).first();
    let got = "";
    for (let i = 0; i < 50; i++) {
      got = (await el.textContent({ timeout: 100 }).catch(() => null)) ?? "(absent)";
      if (got === want) return;
      await page.waitForTimeout(100);
    }
    why.push(`${when}: ${id} reads "${got}", want "${want}"`);
  };
  const absent = async (id, when) => {
    if ((await byId(id).count()) > 0) why.push(`${when}: ${id} is on the page`);
  };
  /** Answer `glob` with `status` until the returned function is called. */
  const answers = async (glob, status) => {
    const seen = [];
    const handler = (route) => {
      seen.push(route.request().method());
      return route.fulfill({ status, contentType: "text/html", body: "<h1>Bad Gateway</h1>" });
    };
    await page.route(glob, handler);
    return { seen, restore: () => page.unroute(glob, handler) };
  };

  // A record that is not there.
  let asked = 0;
  const count = (r) => {
    if (r.url().includes(`/api/tasks/${NOBODY}`)) asked++;
  };
  page.on("request", count);
  await page.goto(`${origin}/tasks/${NOBODY}`);
  await reads("task-empty", "Diese Aufgabe gibt es nicht", "a missing record");
  await absent("task-error", "a missing record");
  if (asked !== 1) why.push(`a missing record was asked for ${asked} times, want 1`);
  page.off("request", count);

  // One that could not be read.
  const broken = await answers(`**/api/tasks/${task.id}`, 500);
  await page.goto(`${origin}/tasks/${task.id}`);
  await reads("task-error", "Die Aufgabe ist nicht lesbar", "a failed read");
  await absent("task-empty", "a failed read");
  await broken.restore();

  // A refused delete, in the pack's toaster.
  await page.goto(`${origin}/tasks/${task.id}`);
  await reads("task-title", "Glaze", "an ordinary read");
  const refused = await answers(`**/api/tasks/${task.id}`, 403);
  await page.locator('[data-testid$="delete"], [data-testid$="destroy"]').first().click();
  const refusal = page.locator('[data-sonner-toaster] [data-testid="refusal-toast"]');
  await refusal.waitFor({ timeout: 10_000 }).catch(() => why.push("a refused delete shows no toast in the pack's toaster"));
  await refused.restore();

  // A picker whose options did not load.
  const noPeople = await answers("**/api/people?*", 502);
  await page.goto(`${origin}/assign`);
  const failure = byId("tasks-new-input-owner-failure");
  await failure.waitFor({ timeout: 15_000 }).catch(() => why.push("a picker without its options says nothing"));
  const reason = (await failure.textContent().catch(() => "")) ?? "";
  if (!reason.includes("Der Server ist nicht erreichbar")) why.push(`the picker's reason reads "${reason}"`);
  await noPeople.restore();
  await failure.getByRole("button", { name: "Erneut versuchen" }).click({ timeout: 5_000 }).catch(() => why.push("the picker offers no retry"));
  await failure.waitFor({ state: "detached", timeout: 10_000 }).catch(() => why.push("the picker keeps its reason after a retry that worked"));
  await byId("tasks-new-input-owner").click({ timeout: 5_000 });
  await byId(`tasks-new-input-owner-option-${owner.id}`).waitFor({ timeout: 5_000 }).catch(() => why.push("the retried picker has no options"));

  // A submit the proxy answers for a stopped server.
  const noServer = await answers("**/api/tasks", 502);
  await byId(`tasks-new-input-owner-option-${owner.id}`).click();
  await byId("tasks-new-input-level").click();
  await page.getByRole("option").first().click();
  // A rule's text, from the refusal's code.
  await byId("tasks-new-submit").click();
  await page.getByText("Der Titel fehlt noch").waitFor({ timeout: 5_000 }).catch(() => why.push("a broken rule is not named in the visitor's language"));
  await byId("tasks-new-input-title").fill("Late");
  await byId("tasks-new-submit").click();
  await page.getByRole("alert").getByText("Der Server ist nicht erreichbar.").waitFor({ timeout: 5_000 }).catch(() => why.push("a submit to a stopped server does not say that it is unreachable"));
  if (noServer.seen.length !== 1) why.push(`the stopped server was asked ${noServer.seen.length} times, want 1`);
  await noServer.restore();

  // The texts without a slot of their own.
  await page.goto(`${origin}/words`);
  await reads("conditional", "Jetzt geschlossen", "a conditional");
  await reads("derived", "Der Laden ist zu", "a derived value");
  await reads("initial", "Guten Tag", "an initial state");
  await reads("note", "Vorsicht, Stufe", "a component parameter");
  await reads("value", "calm", "a value that is compared");
  await reads("compared", "Alles ist ruhig", "the page of a compared value");
  if (!(await page.locator("body").innerText()).includes("Der Name fehlt")) why.push("an input's error is not translated");
  await byId("flip").click();
  await reads("conditional", "Jetzt offen", "a conditional, flipped");
  await reads("derived", "Der Laden ist offen", "a derived value, flipped");
  await byId("save").click();
  await reads("state", "2 Entwürfe behalten", "a sentence kept in state");
  await reads("store", "Am Brett angekündigt", "a store's text");
  await reads("app-toast", "Gut gespeichert", "a page's own toast");
  if ((await page.locator('[data-sonner-toaster] [data-testid="app-toast"]').count()) !== 1) {
    why.push("a page's own toast is outside the pack's toaster");
  }

  // A chart's category names.
  await page.goto(`${origin}/levels`);
  await byId("levels").getByText("Hoch").first().waitFor({ timeout: 15_000 }).catch(() => why.push("a chart shows an enum's member name"));

  // The gate in front of a server that does not answer.
  const noSession = await answers("**/api/auth/me", 502);
  await page.goto(`${origin}/words`);
  const gate = byId("session-failure");
  await gate.waitFor({ timeout: 15_000 }).catch(() => why.push("the gate does not say that the server is down"));
  if ((await page.getByRole("button", { name: "Anmelden" }).count()) > 0) why.push("a signed-in user is asked to sign in while the server is down");
  await noSession.restore();
  await gate.getByRole("button", { name: "Erneut versuchen" }).click({ timeout: 5_000 }).catch(() => why.push("the gate offers no retry"));
  await reads("initial", "Guten Tag", "the app after the server is back");
  const signedOut = await answers("**/api/auth/{me,refresh}", 401);
  await page.goto(`${origin}/words`);
  await page.getByRole("button", { name: "Anmelden" }).waitFor({ timeout: 15_000 }).catch(() => why.push("a signed-out visitor is not asked to sign in"));
  await signedOut.restore();

  await context.close().catch(() => {});
  return why;
}
