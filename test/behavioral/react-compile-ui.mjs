// The probe of `react-compile-ui/main.ddd`.  run-ui.mjs calls
// `reactCompileProbe` for a case with `textProbe: "react-compile"`.  The app's
// own build has type-checked every page by then; the probe drives the built app
// and reads back what each page computes.

async function post(origin, path, body) {
  const r = await fetch(`${origin}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}

/** Problems found, `[]` when every page is right. */
export async function reactCompileProbe(page, origin) {
  const why = [];
  const say = async (id, want, when) => {
    const got = await page
      .getByTestId(id)
      .first()
      .textContent({ timeout: 15000 })
      .catch((e) => String(e.message));
    if (got !== want) why.push(`${when}, ${id}: "${got}", want "${want}"`);
  };

  await post(origin, "/tasks", { title: "kiln", due: "2031-05-02T10:00:00.000Z" });

  // `now()`, `today()` and datetime arithmetic.
  let reads = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/due") reads += 1;
  });
  await page.goto(`${origin}/clock`);
  await say("clock-row-plus", "2031-05-09T10:00:00.000Z", "clock");
  await say("clock-row-minus", "2031-05-02T09:00:00.000Z", "clock");
  await say("clock-row-when", "future", "clock");
  await say("clock-today", new Date().toISOString().slice(0, 10), "clock");
  await page.getByTestId("clock-later").click();
  await say("clock-picked", "2031-05-09T10:00:00.000Z", "after Later");
  // A read whose argument is the clock keeps one key for the life of the page.
  await page.waitForTimeout(1000);
  if (reads !== 1) why.push(`clock: the read ran ${reads} times, want 1`);

  return why;
}
