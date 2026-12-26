// Headless behavioral UI tier — the FLUTTER leg (the SDK-built sibling of
// run-ui.mjs).
//
// Flutter was the ONE frontend with no full-stack runtime round-trip at any
// tier: `generated-flutter-build.yml` is compile-only (`flutter analyze` +
// `flutter build web`), so every defect that survives the Dart type-checker —
// a wrong REST path, a wire shape the model can't decode, a read that never
// fires — shipped invisibly.  This leg closes that: it is run-ui.mjs's exact
// topology (generate → build the frontend → serve the built bundle AND the
// generated Hono backend on PGlite from ONE in-process origin → drive it with
// a real headless Chromium), with two deliberate substitutions.
//
//   1. THE BUILD IS THE FLUTTER SDK, not npm/vite: `flutter pub get` +
//      `flutter build web --release --no-web-resources-cdn`.  The CDN flag is
//      load-bearing, not tidiness — a default `flutter build web` fetches
//      CanvasKit from `gstatic.com` at RUNTIME, so on any network-isolated
//      runner the bundle loads `main.dart.js`, silently fails to boot its
//      renderer, and renders NOTHING with no error at all.  `--no-web-resources-cdn`
//      bundles CanvasKit into `build/web/canvaskit/`, which the one-origin
//      server then serves, and the leg is hermetic.
//
//   2. THE ASSERTIONS READ THE ACCESSIBILITY TREE, not `data-testid`.  Flutter
//      web renders to a CANVAS: there is no DOM for the emitted, testid-driven
//      `*.ui.spec.ts` page objects to select, which is exactly why the flutter
//      emitter ships none (it maps `testid:` onto a widget `Key` for
//      `flutter_test` instead).  What Flutter DOES expose to a browser is its
//      semantics tree — clicking the engine's `flt-semantics-placeholder`
//      ("Enable accessibility") makes it build a real DOM mirror of the
//      rendered widget tree.  So the round-trip is asserted there: seed a row
//      over `/api`, deep-link the app at the route that lists it, and require
//      the app's OWN read to reach the real backend, answer 2xx, decode, and
//      render the seeded value into the accessible text.
//
// What this catches that the compile gates cannot: a read that never fires, a
// REST path the backend 404s, an enum/value-object the Dart model mis-decodes,
// a runtime exception on first paint.  What it shares with them: a Dart source
// that does not compile fails at step 1 (`flutter build web`), so the leg is
// also a superset of the compile gate on the case it runs.
//
// Usage:  npm ci  (in this dir, once) ; node run-ui-flutter.mjs [caseName...]
//         FLUTTER=/path/to/flutter   — SDK override (default: `flutter` on PATH)
// Exit code is non-zero if any case errors or any assertion fails.

import { startMockIssuer } from "./oidc-mock.mjs";
import { applyFrontend } from "./frontend-fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./browser-fallback.mjs";
import { copyLocales, localesBeside } from "./case-source.mjs";
import {
  FORM_FAILURE_MESSAGES,
  ENROL_INPUT,
  ENROLLED_NAME,
  judgeBlankRuleRefused,
  judgeEnrolled,
  judgeNothingPosted,
  judgePrefill,
  PREFILL_PRINCIPAL,
  signedIn,
  storedTally,
  judgeUntouchedTally,
  listRows,
  seedPolicyWithoutRegion,
} from "./form-spec-ui.mjs";
import { judgeMoneyCompare, MONEY_COMPARE_ROUTE, moneyCompareExpected } from "./money-compare-ui.mjs";
import { judgeSortOrder, SORT_ORDER_ROUTE, sortOrderExpected } from "./sort-order-ui.mjs";
import { judgeStringUnits, STRING_UNITS_ROUTE, stringUnitsExpected } from "./string-units-ui.mjs";
import { flutterExpectations, numericSeedBody } from "./numeric-ui-contract.mjs";
import { buildServerModule, findDistRoot, findNodeDeployable, walk } from "./ui-stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work-ui-flutter");
const FLUTTER = process.env.FLUTTER ?? "flutter";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/** The one `platform: flutter` deployable dir: has pubspec.yaml + lib/main.dart. */
function findFlutterDeployable(genDir) {
  const dirs = [
    ...new Set(walk(genDir, (p) => p.endsWith("/pubspec.yaml")).map((p) => dirname(p))),
  ].filter((d) => existsSync(join(d, "lib", "main.dart")));
  if (dirs.length !== 1) {
    throw new Error(
      `expected exactly one flutter deployable (pubspec.yaml + lib/main.dart), found ${dirs.length}: ${dirs.join(", ")}`,
    );
  }
  return dirs[0];
}

/** POST a create over the live origin; returns the created id. */
async function create(origin, coll, body) {
  const res = await fetch(`${origin}/api/${coll}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status >= 300) throw new Error(`seed POST /api/${coll} -> ${res.status}: ${text}`);
  return JSON.parse(text).id;
}

/** Seed the fixture rows the probes read back, straight over the same origin
 *  the browser will use.  Deliberately NOT through the UI: Flutter's semantics
 *  tree exposes text fields only while focused, so a form-driven write is a
 *  flake source; the READ half is where the wire contract actually lives. */
async function seed(origin) {
  const customer = await create(origin, "customers", {
    name: "Zaphod Beeblebrox",
    email: "zaphod@heart.test",
  });
  // The numeric row (M-T9.38) comes from `numeric-ui-contract.mjs` — the same
  // table the probe below reads its expectations from, and the same table the
  // fast suite asserts the two fixtures against.  Spelling the values here
  // instead would let the seed and the probe drift apart, and a drifted pair
  // does not fail: it goes vacuous.
  const product = await create(origin, "products", {
    sku: "FLUTTER-WIDGET",
    price: { amount: "12.5", currency: "USD" },
    ...numericSeedBody(),
  });
  const order = await create(origin, "orders", {
    customerId: customer,
    status: "Draft",
    placedAt: "2024-01-01T00:00:00Z",
  });
  const addLine = await fetch(`${origin}/api/orders/${order}/add_line`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ productId: product, qty: 2 }),
  });
  if (addLine.status >= 300) {
    throw new Error(`seed addLine -> ${addLine.status}: ${await addLine.text()}`);
  }
  const confirm = await fetch(`${origin}/api/orders/${order}/confirm`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (confirm.status >= 300) {
    throw new Error(`seed confirm -> ${confirm.status}: ${await confirm.text()}`);
  }
  return { customer, product, order };
}

/** The per-route round-trips.  `expect` is a value the SEEDED row carries, so a
 *  hit proves the whole chain: the app's read fired, the backend answered it,
 *  the Dart model decoded the payload, and the widget rendered it. */
const PROBES = [
  {
    name: "the customers list renders a customer read from the live backend",
    route: "#/customers",
    api: "/api/customers",
    expect: ["Zaphod Beeblebrox", "zaphod@heart.test"],
  },
  {
    // `price` is a value object — its Dart model has its own `fromJson`, so a
    // wire/model divergence shows up here and nowhere in `flutter analyze`.
    name: "the products list renders a value-object-priced product",
    route: "#/products",
    api: "/api/products",
    expect: ["FLUTTER-WIDGET"],
  },
  {
    // The NUMERIC probe (M-T9.38).  The four host types reach Dart through four
    // different decoders, and every one of them is a place where `flutter
    // analyze` and `flutter build web` are structurally blind: F1 — the audit
    // finding this mission was minted from — was `(json['listPrice'] as num)`
    // over the money STRING, which compiles, analyzes clean and throws on the
    // first read.  Asserting the RENDERED text (not merely that the row
    // appeared) is what makes a silently-wrong decode fail too, not only a
    // throwing one: `money` renders through `Money.toNum` +
    // `NumberFormat.decimalPattern`, `decimal`/`int`/`long` through Dart's own
    // `toString`, so a double-backed money or a truncated `long` reads
    // differently here while still rendering SOMETHING.
    //
    // It is a separate probe from the one above, on the same route, so a failure
    // names which contract broke — the value-object price or the numeric row —
    // instead of one red line covering both.
    name: "the products list renders every numeric host type as the wire spells it",
    route: "#/products",
    api: "/api/products",
    expect: flutterExpectations(),
  },
  {
    // `status` is an enum — decoded from the wire string, rendered as a badge.
    name: "the orders list renders the confirmed order's enum status",
    route: "#/orders",
    api: "/api/orders",
    expect: ["Confirmed"],
  },
];

/** The money-comparison probe (#3263) for a `textProbe: "money-compare"` case:
 *  `money-compare-ui.ddd` computes every comparison from its own page `state`,
 *  so there is no seed and no backend read — `api: null` — and the verdict is
 *  `judgeMoneyCompare` (every right `<name>=yes|no` token present, no wrong
 *  one) over the accessibility tree. */
const MONEY_COMPARE_PROBES = [
  {
    name: `the money comparison page (${MONEY_COMPARE_ROUTE}) compares money by value and an absent money? as false`,
    route: `#${MONEY_COMPARE_ROUTE}`,
    api: null,
    expect: moneyCompareExpected(),
    judge: judgeMoneyCompare,
  },
];

/** The sort-order probe for a `textProbe: "sort-order"` case:
 *  `sort-order-ui.ddd` sorts its own page `state`, so there is no seed and no
 *  backend read, and the verdict is `judgeSortOrder` over the accessibility
 *  tree. */
const SORT_ORDER_PROBES = [
  {
    name: `the sort order page (${SORT_ORDER_ROUTE}) sorts text by code point and an enum by name`,
    route: `#${SORT_ORDER_ROUTE}`,
    api: null,
    expect: sortOrderExpected(),
    judge: judgeSortOrder,
  },
];

/** The string-units probe for a `textProbe: "string-units"` case:
 *  `string-units-ui.ddd` measures its own page `state`, so there is no seed and
 *  no backend read, and the verdict is `judgeStringUnits` over the
 *  accessibility tree. */
const STRING_UNITS_PROBES = [
  {
    name: `the string units page (${STRING_UNITS_ROUTE}) counts string positions in code points`,
    route: `#${STRING_UNITS_ROUTE}`,
    api: null,
    expect: stringUnitsExpected(),
    judge: judgeStringUnits,
  },
];

/** The scaffolded-form probes for a `textProbe: "form-spec"` case — the
 *  untouched-submit halves of `form-spec-ui.mjs`, driven over the
 *  accessibility tree: an untouched `Tally` create form sends each required
 *  field's zero, and a `Claim` create form with its required reference unpicked
 *  sends nothing. */
const FORM_SPEC_PROBES = [
  {
    // D-FORM-PREFILL: opened as the principal its token names, the
    // tallies create form shows `countedAt` (the clock, the picker's DateTime)
    // and `countedIn` (the session's region); submitted untouched it sends both
    // as shown and no stamped key, and the server stores what was shown.
    name: "a create form pre-filled from the clock and the session stores what it showed",
    route: "#/tallies/new",
    expect: [],
    api: "",
    async drive(page, origin) {
      const bodies = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/api/tallies") {
          bodies.push(r.postData() ?? "");
        }
      });
      const before = new Set((await listRows(origin, "tallies")).map((o) => o.id));
      // What the form shows.  The picker's text (the DateTime it holds) is in
      // the accessibility tree; a text field's value is not — Flutter fills
      // its semantics input only while the field has focus, so each input is
      // focused and read in turn.
      let countedAt;
      for (let i = 0; i < 60 && !countedAt; i++) {
        countedAt = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?/.exec(await accessibleText(page))?.[0];
        if (!countedAt) await page.waitForTimeout(250);
      }
      const values = [];
      for (const input of await page.$$("input, textarea")) {
        await input.click({ force: true, timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(300);
        values.push(await page.evaluate(() => document.activeElement?.value ?? ""));
      }
      const region = PREFILL_PRINCIPAL.region;
      const shown = { countedAt, countedIn: values.includes(region) ? region : values.join("|") };
      await clickSemantic(page, "Create");
      const row = await storedTally(origin, before, (ms) => page.waitForTimeout(ms));
      const body = bodies[0] ? JSON.parse(bodies[0]) : undefined;
      const why = judgePrefill(shown, body, row);
      if (why.length) throw new Error(why.join("; "));
    },
  },
  {
    // An absent optional field shows as empty text on the detail page, never
    // as the word `null` (Dart interpolates a null as "null").
    name: "an absent optional field shows as empty text on the detail page",
    route: "#/policies",
    expect: [],
    api: "",
    async drive(page, origin) {
      const id = await seedPolicyWithoutRegion(origin);
      await page.goto(`${origin}/#/policies/${id}`);
      const text = await waitForText(page, ["Region", "Absent Region Towing"], "the policy detail page");
      if (/\bnull\b/.test(text)) {
        const at = text.search(/\bnull\b/);
        throw new Error(`an absent optional field reads as "null": …${JSON.stringify(text.slice(Math.max(0, at - 120), at + 40))}`);
      }
    },
  },
  {
    name: 'an untouched create form submits each required field\'s zero ({ label: "", count: 0, amount: "0" })',
    route: "#/tallies/new",
    expect: [],
    api: "",
    async drive(page, origin) {
      const before = new Set((await listRows(origin, "tallies")).map((t) => t.id));
      await clickSemantic(page, "Create");
      const why = await judgeUntouchedTally(origin, before, (ms) => page.waitForTimeout(ms));
      if (why.length) throw new Error(why.join("; "));
    },
  },
  {
    name: "a create form with its required reference unpicked sends nothing",
    route: "#/claims/new",
    expect: [],
    api: "",
    async drive(page, origin) {
      const posts = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/claims")) {
          posts.push(`${r.method()} ${new URL(r.url()).pathname}`);
        }
      });
      await clickSemantic(page, "Create");
      await page.waitForTimeout(3_000);
      const why = await judgeNothingPosted(origin, posts);
      if (why.length) throw new Error(why.join("; "));
    },
  },
  {
    name: "a rule on a required field judges its blank: the form sends nothing and shows the rule",
    route: "#/badges/new",
    expect: [],
    api: "",
    async drive(page, origin) {
      const posts = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/badges")) {
          posts.push(`${r.method()} ${new URL(r.url()).pathname}`);
        }
      });
      await clickSemantic(page, "Create");
      await page.waitForTimeout(3_000);
      const why = await judgeBlankRuleRefused(origin, posts, await accessibleText(page));
      if (why.length) throw new Error(why.join("; "));
    },
  },
  {
    // A refused `Action` button (422) and a refused `DestroyForm` (403) each
    // show the server's message in a toast and leave the lock desk as it was.
    name: "a refused action or delete button shows a toast and keeps the page",
    refuses: true,
    route: "",
    expect: [],
    api: "",
    async drive(page, origin) {
      const r = await fetch(`${origin}/api/locks`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signedIn() },
        body: JSON.stringify({ label: "Desk lock", held: true }),
      });
      if (!r.ok) throw new Error(`seed failed: POST /locks -> ${r.status} ${await r.text()}`);
      const lock = await r.json();
      const answers = [];
      page.on("response", (res) => {
        const u = new URL(res.url());
        if (u.pathname.startsWith(`/api/locks/${lock.id}`)) {
          answers.push({ method: res.request().method(), path: u.pathname, status: res.status() });
        }
      });
      await renderRoute(page, origin, `#/lock-desk/${lock.id}`, ["Desk lock"]);
      const readToast = () =>
        page.evaluate(
          () =>
            [...document.querySelectorAll("[flt-semantics-identifier='refusal-toast']")]
              .map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim())
              .find((t) => t) ?? "",
        );
      const refused = async (what, method, status, label) => {
        // The previous refusal's toast must be gone, so the one read below is
        // this refusal's own.
        for (let i = 0; i < 60 && (await readToast()); i++) await page.waitForTimeout(250);
        const seen = answers.length;
        await clickSemantic(page, label);
        const deadline = Date.now() + 15_000;
        let hit;
        while (!(hit = answers.slice(seen).find((a) => a.method === method)) && Date.now() < deadline) {
          await page.waitForTimeout(250);
        }
        if (hit?.status !== status) {
          throw new Error(`${what}: expected the server to answer ${status}, got ${hit?.status ?? "no request"}`);
        }
        let toast = "";
        for (let i = 0; i < 40 && !toast; i++) {
          toast = await readToast();
          if (!toast) await page.waitForTimeout(250);
        }
        if (!toast) throw new Error(`${what}: refused with ${status} but no refusal-toast showed a message`);
        const text = await accessibleText(page);
        if (!text.includes("Desk lock")) throw new Error(`${what}: the lock desk no longer shows the lock`);
        await page.waitForTimeout(500);
      };
      await clickSemantic(page, "Bump");
      await page.waitForTimeout(1_000);
      await refused("a second bump", "POST", 422, "Bump");
      await refused("deleting a held lock", "DELETE", 403, "Delete Lock");
      const after = await fetch(`${origin}/api/locks/${lock.id}`, { headers: signedIn() });
      if (!after.ok) throw new Error(`the refused delete removed the lock (GET -> ${after.status})`);
      if ((await after.json()).count !== 1) throw new Error("the refused bump changed the lock's count");
    },
  },
  {
    // A workflow parameter typed as a payload record is a nested field group:
    // one input per field of `ContactInput` and of the `Postal` value object
    // inside it, submitted as the nested object the run reads.
    name: "a payload-typed workflow parameter is a field group and submits as its record",
    route: "#/workflows/enrol_provider",
    expect: [],
    api: "",
    async drive(page, origin) {
      for (const [label, value] of [
        [/^name/i, ENROL_INPUT.name],
        [/contact email/i, ENROL_INPUT.email],
        [/contact postal city/i, ENROL_INPUT.city],
      ]) {
        await page.getByRole("textbox", { name: label }).fill(value);
      }
      await clickSemantic(page, "Run");
      let provider;
      for (let i = 0; i < 60 && !provider; i++) {
        provider = (await listRows(origin, "providers")).find((p) => p.name === ENROLLED_NAME);
        if (!provider) await page.waitForTimeout(500);
      }
      const why = judgeEnrolled(provider);
      if (why.length) throw new Error(why.join("; "));
    },
  },
  {
    // A refusal other than field errors, then a submit that gets no answer: each
    // is ONE message inside the form — the refusal's catalog text, the
    // unreachable sentence — and the form stays on screen.
    name: "a refused or unanswered submit shows one form message and keeps the form",
    refuses: true,
    route: "#/meters/new",
    expect: [],
    api: "",
    async drive(page) {
      const isCreate = (url) => url.pathname === "/api/meters";
      const attempt = async (handler, want, label) => {
        await page.route(isCreate, (r) => (r.request().method() === "POST" ? handler(r) : r.continue()));
        try {
          await clickSemantic(page, "Create");
          await waitForText(page, [want], `after ${label}`);
        } finally {
          await page.unroute(isCreate);
        }
      };
      await attempt(
        (r) =>
          r.fulfill({
            status: 409,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "Conflict",
              status: 409,
              code: "problem.version-conflict",
              detail: FORM_FAILURE_MESSAGES.conflict,
            }),
          }),
        FORM_FAILURE_MESSAGES.conflict,
        "a 409 refusal",
      );
      await attempt((r) => r.abort("failed"), FORM_FAILURE_MESSAGES.unreachable, "a network failure");
    },
  },
];

/** Probes that DRIVE the app after it renders: each `drive(page, origin, seeded)`
 *  throws on a miss.  They run on a plain (non-`textProbe`) case, whose seed
 *  gives them an order and a customer. */
const DRIVEN_PROBES = [
  {
    // The app's only navigation to an aggregate's list is the drawer the app bar
    // opens: land on Home, open it, follow the Customers link, and require the
    // list read to fire and the seeded row to render.
    name: "the navigation drawer reaches a list page",
    route: "#/",
    expect: [],
    api: "/api/customers",
    async drive(page) {
      await clickSemantic(page, "Open navigation menu");
      // Let the drawer finish sliding in: its tiles take taps once settled.
      await page.waitForTimeout(1_500);
      await clickSemantic(page, "Customers");
      await waitForText(page, ["Zaphod Beeblebrox"], "after following the drawer's Customers link");
    },
  },
  {
    // A successful operation drops the aggregate's cached reads, so the detail
    // page the dialog closed over shows the new state without a reload.
    name: "an operation's new state shows on the detail page without a reload",
    route: "",
    expect: [],
    api: "",
    async drive(page, origin, seeded) {
      const draft = await create(origin, "orders", {
        customerId: seeded.customer,
        status: "Draft",
        placedAt: "2024-01-01T00:00:00Z",
      });
      const line = await fetch(`${origin}/api/orders/${draft}/add_line`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ productId: seeded.product, qty: 1 }),
      });
      if (line.status >= 300) throw new Error(`add_line -> ${line.status}`);
      await renderRoute(page, origin, `#/orders/${draft}`, ["Draft"]);
      await clickSemantic(page, "Confirm");
      await clickSemantic(page, "Confirm");
      await waitForText(page, ["Confirmed"], "after the confirm operation");
    },
  },
  {
    // A workflow whose start answers the created record's id opens that record
    // (`placeOrder: … Order id`): fill the form through the accessibility tree,
    // run it, and require the created order's detail page.
    name: "a workflow run opens the record it created",
    route: "#/workflows/place_order",
    expect: [],
    api: "",
    async drive(page, origin, seeded) {
      const pick = async (label, option) => {
        await clickSemantic(page, label);
        await clickSemantic(page, option);
      };
      await pick("Customer Id", "Zaphod Beeblebrox");
      await pick("Product Id", "FLUTTER-WIDGET");
      await page.getByRole("textbox", { name: /Qty/ }).fill("3");
      await clickSemantic(page, "Run");
      const deadline = Date.now() + 30_000;
      while (!/#\/orders\/[0-9a-f-]{36}$/.test(page.url())) {
        if (Date.now() > deadline) {
          throw new Error(`the workflow run did not open the order it created (at ${page.url()})`);
        }
        await page.waitForTimeout(250);
      }
      await waitForText(page, ["Confirmed"], "on the order the workflow created");
    },
  },
];

/** Load a hash route, turn the semantics tree on, and return what the app
 *  actually rendered (accessible text) once it settles.
 *
 *  It polls for `expect` rather than for "any text at all": the page CHROME
 *  (app bar, nav buttons) paints on the first frame, long before the async read
 *  resolves, so a "text is non-empty" wait samples the tree too early and the
 *  seeded row is legitimately not there yet. */
async function renderRoute(page, origin, route, expect) {
  await page.goto(`${origin}/${route}`, { waitUntil: "load" });
  // `waitForSelector` is flaky against the placeholder (the engine re-creates
  // it), so poll for it instead, then click it from inside the page — that is
  // what makes Flutter build the DOM mirror of the widget tree.
  await page.waitForFunction(() => !!document.querySelector("flt-semantics-placeholder"), null, {
    timeout: 120_000,
    polling: 250,
  });
  await page.evaluate(() => document.querySelector("flt-semantics-placeholder").click());
  await page.waitForFunction(() => !!document.querySelector("flt-semantics"), null, {
    timeout: 60_000,
    polling: 250,
  });
  const deadline = Date.now() + 30_000;
  let text = "";
  for (;;) {
    // Both halves matter: Flutter puts most rendered strings in the semantics
    // node's TEXT, but a widget that sets its own `Semantics(label:)` (a Chip,
    // for instance — which is how an enum cell renders) carries it as
    // `aria-label` and contributes no innerText at all.
    text = await page.evaluate(
      () =>
        `${document.body.innerText ?? ""}\n${[...document.querySelectorAll("[aria-label]")]
          .map((e) => e.getAttribute("aria-label"))
          .join("\n")}`,
    );
    if (expect.every((e) => text.includes(e))) break;
    if (Date.now() > deadline) break;
    await page.waitForTimeout(250);
  }
  return text;
}

/** Click the semantics node whose accessible text or label is exactly `label`
 *  (the LAST one when several match: an operation's dialog submit repeats its
 *  trigger's label and renders after it).  Flutter builds its tappable nodes as
 *  DOM elements that act on `click`, the same way the placeholder is enabled. */
async function clickSemantic(page, label) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const hit = await page.evaluate((want) => {
      const nodes = [...document.querySelectorAll("flt-semantics")].filter(
        (e) => (e.getAttribute("aria-label") ?? e.innerText ?? "").trim() === want,
      );
      const el = nodes[nodes.length - 1];
      if (!el) return false;
      el.click();
      return true;
    }, label);
    if (hit) return;
    if (Date.now() > deadline) {
      const seen = await page.evaluate(() =>
        [...document.querySelectorAll("flt-semantics")]
          .map((e) => `${e.getAttribute("role") ?? ""}:${(e.getAttribute("aria-label") ?? e.innerText ?? "").trim().slice(0, 40)}`)
          .slice(0, 60),
      );
      throw new Error(`no semantics node labelled ${JSON.stringify(label)} (saw ${JSON.stringify(seen)})`);
    }
    await page.waitForTimeout(250);
  }
}

/** The accessible text now on screen (see `renderRoute`). */
async function accessibleText(page) {
  return page.evaluate(
    () =>
      `${document.body.innerText ?? ""}\n${[...document.querySelectorAll("[aria-label]")]
        .map((e) => e.getAttribute("aria-label"))
        .join("\n")}`,
  );
}

/** Poll the accessible text until it carries every string in `want`. */
async function waitForText(page, want, what) {
  const deadline = Date.now() + 30_000;
  let text = "";
  for (;;) {
    text = await accessibleText(page);
    if (want.every((w) => text.includes(w))) return text;
    if (Date.now() > deadline) {
      throw new Error(`${what}: not rendered: ${want.join(", ")} — accessible text was ${JSON.stringify(text.slice(0, 300))}`);
    }
    await page.waitForTimeout(250);
  }
}

async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-bhfl-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  let server;
  let browser;
  const results = [];
  try {
    // A `frontend` case fills its fixture's placeholders (`frontend-fixture.mjs`).
    let dddPath = join(REPO, c.ddd);
    if (c.frontend) {
      mkdirSync(workDir, { recursive: true });
      dddPath = join(workDir, "case.ddd");
      writeFileSync(
        dddPath,
        applyFrontend(readFileSync(join(REPO, c.ddd), "utf8"), c.frontend),
      );
      copyLocales(localesBeside(join(REPO, c.ddd)), workDir);
    }
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", dddPath, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", dddPath, "-o", genDir], {
      stdio: "pipe",
    });
    const flutterDir = findFlutterDeployable(genDir);
    const deplDir = findNodeDeployable(genDir);
    // Mutation-proof seam, as in run-ui.mjs: a module named by LOOM_UI_MUTATE
    // receives the GENERATED tree before anything is built.  Never set in CI.
    if (process.env.LOOM_UI_MUTATE) {
      const mutate = await import(pathToFileURL(resolve(process.env.LOOM_UI_MUTATE)).href);
      await mutate.default({ genDir, frontendDir: flutterDir, caseName: c.name });
    }

    // 1. Build the generated Flutter app with the SDK.  This is also the
    //    compile gate: non-parsing / non-type-checking Dart fails right here.
    execFileSync(FLUTTER, ["pub", "get"], { cwd: flutterDir, stdio: "pipe" });
    execFileSync(FLUTTER, ["build", "web", "--release", "--no-web-resources-cdn"], {
      cwd: flutterDir,
      stdio: "pipe",
    });
    const distDir = findDistRoot(flutterDir); // build/web

    // 2. ONE origin: the built Flutter bundle + the generated Hono backend on
    //    PGlite at /api.  No proxy, no CORS — the same invariant run-ui.mjs
    //    relies on, from the same shared module.
    // A `signedIn` case has no login page: the browser sends a signed token
    // with every request, which picks the session principal.
    if (c.signedIn) await startMockIssuer();
    const { startServer } = await buildServerModule(deplDir, workDir);
    server = await startServer({ distDir });
    const origin = `http://127.0.0.1:${server.port}`;
    process.stdout.write(`    stack on :${server.port}\n`);

    const probes =
      c.textProbe === "money-compare"
        ? MONEY_COMPARE_PROBES
        : c.textProbe === "sort-order"
          ? SORT_ORDER_PROBES
          : c.textProbe === "string-units"
          ? STRING_UNITS_PROBES
          : c.textProbe === "form-spec"
          ? FORM_SPEC_PROBES
          : [...PROBES, ...DRIVEN_PROBES];
    const seeded = c.textProbe ? undefined : await seed(origin);

    // Fetch the browser build THIS playwright expects (run-ui.mjs does the same
    // in the generated e2e dir).  A no-op once cached; without it a harness
    // playwright a minor ahead of whatever is in the browser cache fails at
    // launch with "Executable doesn't exist".
    execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
      cwd: HERE,
      stdio: "pipe",
    });
    browser = await chromium.launch({
      // The full chromium build, not `headless_shell`: CanvasKit needs a real
      // WebGL context, and swiftshader is what provides it on a GPU-less runner.
      channel: "chromium",
      args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
      ...chromiumLaunchOptions(chromium.executablePath()),
    });
    for (const probe of probes) {
      const page = await browser.newPage();
      // A signed-in case sends its caller's token to the
      // app's own origin only: on a cross-origin fetch (the engine's fonts) the
      // header fails the CORS preflight.
      const headers = c.signedIn ? signedIn() : undefined;
      if (headers) {
        await page.route(
          (url) => url.origin === origin,
          (route) => route.continue({ headers: { ...route.request().headers(), ...headers } }),
        );
      }
      const api = [];
      const errors = [];
      /** Cross-origin request failures — reported, never fatal (see the
       *  `requestfailed` listener).  The leg's whole contract is same-origin. */
      const crossOrigin = [];
      page.on("response", (r) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/api/")) {
          api.push({ method: r.request().method(), path: u.pathname, status: r.status() });
        }
      });
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      // A failed request, WITH THE URL.  Chromium's console line for one is the
      // opaque `Failed to load resource: net::ERR_…`, which names neither the
      // resource nor its origin — so a red probe said only "something failed to
      // load" and the next reader had to re-run the leg to learn what.  This
      // listener is what makes the console line actionable, and it is also what
      // lets the filter below distinguish the app's OWN origin (a real finding)
      // from a cross-origin fetch the environment refused.
      page.on("requestfailed", (r) => {
        const failed = `${r.method()} ${r.url()} — ${r.failure()?.errorText ?? "failed"}`;
        if (new URL(r.url()).origin === origin) errors.push(`requestfailed: ${failed}`);
        else crossOrigin.push(failed);
      });
      page.on("console", (m) => {
        // `/favicon.ico` is not emitted by the Flutter target and the browser
        // asks for it unprompted — its 404 is noise, not a finding.
        //
        // `Failed to load resource` is likewise not a finding BY ITSELF: it is
        // the console's echo of a failed request, and the `requestfailed`
        // listener above has already decided whether that request was the app's
        // own (recorded, fails the probe) or a cross-origin one the sandbox/proxy
        // reset (recorded separately and reported, but not failing).  Keeping
        // both would double-count the same event as one actionable line and one
        // opaque one — and the opaque one used to be the ONLY one, which is how
        // an environment-level reset of a CDN URL the leg does not need read as
        // "the generated Flutter app is broken".
        const t = m.text();
        if (
          m.type() === "error" &&
          !/favicon/i.test(t) &&
          !/status of 404/.test(t) &&
          !/Failed to load resource/.test(t)
        ) {
          errors.push(`console: ${t}`);
        }
      });
      try {
        let text;
        if (probe.drive) {
          if (probe.route) await renderRoute(page, origin, probe.route, probe.expect);
          await probe.drive(page, origin, seeded);
          text = "";
        } else text = await renderRoute(page, origin, probe.route, probe.expect);
        const missing = probe.judge ? [] : probe.expect.filter((e) => !text.includes(e));
        const read = api.find((r) => r.method === "GET" && r.path === probe.api);
        // A probe that FORCES refusals and dropped requests expects them: the
        // refused answers and aborted requests are its input, not a finding.
        const bad = probe.refuses ? [] : api.filter((r) => r.status >= 400);
        const why = [];
        if (probe.judge) {
          const wrong = probe.judge(text);
          if (wrong.length) why.push(`${wrong.join(", ")} — accessible text was ${JSON.stringify(text.slice(0, 400))}`);
        } else if (!probe.api) {
          // A driven probe with no fixed read asserts through `drive` alone.
        } else if (!read) why.push(`the app never issued GET ${probe.api} (saw: ${api.map((r) => `${r.method} ${r.path}`).join(", ") || "nothing"})`);
        else if (read.status >= 300) why.push(`GET ${probe.api} -> ${read.status}`);
        if (bad.length) why.push(`api errors: ${bad.map((r) => `${r.method} ${r.path} -> ${r.status}`).join(", ")}`);
        if (missing.length)
          why.push(`not rendered: ${missing.join(", ")} — accessible text was ${JSON.stringify(text.slice(0, 300))}`);
        const found = probe.refuses ? errors.filter((e) => !e.startsWith("requestfailed:")) : errors;
        if (found.length) why.push(found.slice(0, 3).join(" | "));
        // Cross-origin failures never decide the verdict, but they are printed
        // next to it either way: this leg is hermetic by construction
        // (`--no-web-resources-cdn`), so a cross-origin fetch at all is worth
        // seeing — it means either the environment injected one or the emitter
        // grew a remote dependency the header above says it must not have.
        const note = crossOrigin.length
          ? ` [cross-origin, not fatal: ${crossOrigin.slice(0, 3).join(" | ")}]`
          : "";
        results.push({
          name: probe.name,
          status: why.length ? "fail" : "pass",
          error: why.length ? why.join("; ") + note : note.trim(),
        });
      } catch (err) {
        results.push({ name: probe.name, status: "fail", error: String(err?.message ?? err) });
      } finally {
        await page.close().catch(() => {});
      }
    }
    return { results };
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    rmSync(genDir, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8")).cases.filter(
  (c) => c.uiFlutter === true && (only.length === 0 || only.includes(c.name)),
);
if (corpus.length === 0) {
  process.stdout.write("no flutter UI cases selected\n");
  process.exit(1);
}

let pass = 0;
let fail = 0;
let errored = 0;
for (const c of corpus) {
  process.stdout.write(`\n▶ ${c.name}  (${c.ddd})\n`);
  let out;
  try {
    out = await runCase(c);
  } catch (err) {
    errored++;
    process.stdout.write(`  ERROR: ${err?.message ?? err}\n`);
    continue;
  }
  for (const r of out.results) {
    const ok = r.status === "pass";
    ok ? pass++ : fail++;
    process.stdout.write(`  ${ok ? "✓" : "✗"} [ui-flutter] ${r.name}\n`);
    // The note prints on a PASS too, not only on a failure: a cross-origin
    // request failure never decides the verdict, but "it passed and something
    // off-origin was refused" is exactly the observation a reader needs (the
    // leg is supposed to be hermetic).  A diagnostic shown only in the failing
    // branch is a diagnostic nobody reads on the run that mattered — §111.
    if (r.error) process.stdout.write(`      ${r.error}\n`);
  }
}

process.stdout.write(
  `\n${pass} passed, ${fail} failed${errored ? `, ${errored} cases errored` : ""}\n`,
);
process.exit(fail > 0 || errored > 0 ? 1 : 0);
