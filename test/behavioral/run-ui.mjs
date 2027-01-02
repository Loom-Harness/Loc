// Headless behavioral UI test tier (the sibling of run.mjs).
//
// For each corpus case with a React frontend + UI e2e: generate the
// system, `vite build` its generated React frontend, then serve that
// built bundle AND the generated Hono backend (on PGlite, in-process —
// no docker) from ONE in-process node HTTP server (static dist + `/api`
// delegated straight to `app.fetch`, same origin, no proxy/CORS), and
// run the EMITTED Playwright spec — the one Loom lowers from
//   test e2e "…" against <react-deployable>
// — against the live stack with a real (headless Chromium) browser.
//
// This is the UI counterpart to run.mjs's `api`/`unit` tiers: a fast,
// docker-free, per-PR gate for the page-object round-trips
// (`ui.orders.create(...)` → submit → read back) that the in-process
// `app.fetch` API tier can't exercise.  It closes the rollup gap run.mjs
// flagged: `against <web>` UI testCases were "unverified" until this tier
// landed.  It sidesteps the playground's in-browser npm bundle entirely
// (and so issue #1242) — the frontend is built with the same `vite build`
// the generated-*-e2e workflows use.
//
// The stack wiring itself (locate the deployables, build the frontend,
// serve dist + /api from one origin) lives in `ui-stack.mjs`, shared with
// `paged-ui.mjs`.  Two things about it are easy to get wrong:
//   1. The browser, the backend and the static bundle all share ONE
//      origin (one node server), so there is no proxy and no CORS.
//   2. Playwright is launched with async `spawn` (NOT `spawnSync`):
//      `spawnSync` blocks the event loop, which would freeze the
//      in-process server so every request hangs.
//
// Heavier than run.mjs (a real `npm install` of the React/Mantine tree +
// `vite build` + a Chromium download), so it is opt-in: its own npm
// script + CI workflow, never part of the fast `npm test`.
//
// Usage:  npm ci  (in this dir, once) ; node run-ui.mjs [caseName...]
// Exit code is non-zero if any case errors, any UI test fails, or any
// requirement is FAILING in the Definition-of-Done rollup.

import { actionProbe } from "./action-ui.mjs";
import { sharedNamesProbe } from "./shared-names-ui.mjs";
import { stateNowProbe } from "./state-now-ui.mjs";
import { exactDecimalProbe } from "./exact-decimal-ui.mjs";
import { applyFrontend } from "./frontend-fixture.mjs";
import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromiumLaunchOptions, playwrightFallbackArgs } from "./browser-fallback.mjs";
import { copyLocales, localesBeside } from "./case-source.mjs";
import { filterBarProbe } from "./filter-bar-ui.mjs";
import { generatedListsProbe } from "./generated-lists-ui.mjs";
import { listFilterProbe } from "./list-filter-ui.mjs";
import { pagePerPathProbe } from "./page-per-path-ui.mjs";
import { createRowsProbe } from "./create-rows-ui.mjs";
import { formRecordProbe } from "./form-record-ui.mjs";
import { formWriteProbe } from "./form-write-ui.mjs";
import { quickstartProbe } from "./quickstart-ui.mjs";
import { pageMacrosProbe } from "./page-macros-ui.mjs";
import { reopenedDialogProbe } from "./reopened-dialog-ui.mjs";
import { unchangedSaveProbe } from "./unchanged-save-ui.mjs";
import { uploadTimeProbe } from "./upload-time-ui.mjs";
import { writeDraftProbe } from "./write-draft-ui.mjs";
import {
  driveAddRider,
  driveAddVehicle,
  driveUpdate,
  judgeDetailCollections,
  judgeBlankReference,
  judgeBlankRule,
  judgeCreatePrefill,
  judgeOneTypeface,
  judgeThemeFont,
  judgeEventSourcedCreate,
  judgeFormSpec,
  judgeRiderAdded,
  judgeVehicleAdded,
  judgeNoEarlyErrors,
  judgePartTable,
  judgeStaysOnRecord,
  judgeAbsentShowsEmpty,
  judgeTransportFailure,
  judgeTypedText,
  judgeUntouchedCreate,
  judgeWorkflowOpensResult,
  judgeRefusedButtons,
  judgeWorkflowPayloadGroup,
  readPolicy,
  seedCoverage,
  seedFormSpec,
  signedIn,
  withThemeFont,
} from "./form-spec-ui.mjs";
import { claimsHeader, frameProbe, navGateProbe } from "./frame-ui.mjs";
import { historyProbe } from "./history-ui.mjs";
import { instanceViewProbe } from "./instance-view-ui.mjs";
import { reactCompileProbe } from "./react-compile-ui.mjs";
import { stateTypesProbe } from "./state-types-ui.mjs";
import { orgSwitchProbe } from "./org-switch-ui.mjs";
import { scaffoldFrameProbe } from "./scaffold-frame-ui.mjs";
import { plainPageProbe } from "./plain-page-ui.mjs";
import { publicPagesProbe } from "./public-pages-ui.mjs";
import { signOutProbe } from "./sign-out-ui.mjs";
import { visitorProbe } from "./visitor-ui.mjs";
import { judgeMoneyCompare, MONEY_COMPARE_ROUTE } from "./money-compare-ui.mjs";
import { judgeSortOrder, SORT_ORDER_ROUTE } from "./sort-order-ui.mjs";
import { judgeStringUnits, STRING_UNITS_ROUTE } from "./string-units-ui.mjs";
import { startLoginIssuer, startMockIssuer } from "./oidc-mock.mjs";
import {
  buildFrontend,
  buildServerModule,
  findFrontendDeployable,
  findNodeDeployable,
  outcomesFromPlaywrightJson,
  preserveArtifacts,
  walk,
} from "./ui-stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work-ui");

/** Definition-of-Done rollup: join UI outcomes onto the requirements
 *  graph via the same computeVerification run.mjs / the playground use. */
async function rollup(genDir, workDir, outcomes) {
  const traceFile = join(genDir, "docs", "traceability.json");
  if (!existsSync(traceFile)) return null;
  const entry = join(workDir, "verify-entry.mts");
  const bundle = join(workDir, "verify-bundle.mjs");
  writeFileSync(
    entry,
    `export { computeVerification } from ${JSON.stringify(join(REPO, "src/verify/verification.ts"))};\n`,
  );
  await build({
    entryPoints: [entry],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    packages: "external",
    logLevel: "warning",
  });
  const { computeVerification } = await import(pathToFileURL(bundle).href);
  const trace = JSON.parse(readFileSync(traceFile, "utf8"));
  return computeVerification(
    trace.index,
    trace.requirements.map((r) => r.id),
    outcomes,
  );
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/**
 * The rows of a scaffolded list page, for a case that declares `listRows` in
 * corpus.json.
 *
 * The emitted specs only wait for a list's container, which renders whether or
 * not its read succeeds, so a list whose every read is refused passes them all.
 * This probe seeds two rows over `/api` and requires both on the page, first as
 * it opens (no column picked, so the page sends an empty sort key and
 * direction) and then in order under each direction of `sortBy`'s header.
 */
async function listRowsProbe(origin, cfg) {
  const name = `list rows probe: ${cfg.route} shows its rows unsorted and under each sort direction`;
  const why = [];
  const ids = [];
  for (const seed of cfg.seeds) {
    const res = await fetch(`${origin}${cfg.api}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(seed),
    });
    const text = await res.text();
    if (res.status >= 300) {
      return { tier: "ui-probe", name, status: "fail", error: `seed POST ${cfg.api} -> ${res.status}: ${text}` };
    }
    ids.push(JSON.parse(text).id);
  }
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  try {
    const page = await browser.newPage();
    const reads = [];
    page.on("response", (r) => {
      const u = new URL(r.url());
      if (r.request().method() === "GET" && u.pathname === cfg.api) reads.push(`${u.search} -> ${r.status()}`);
    });
    const rowSelector = `[data-testid^="${cfg.row}"]`;
    /** The seeded rows as the table shows them, top to bottom. */
    const shown = async () => {
      const testIds = await page.locator(rowSelector).evaluateAll((rows) => rows.map((r) => r.dataset.testid));
      return testIds.map((t) => ids.indexOf(t.slice(cfg.row.length))).filter((i) => i >= 0);
    };
    const expectRows = async (state, ok) => {
      const deadline = Date.now() + 15_000;
      let seen = await shown();
      while (!ok(seen) && Date.now() < deadline) {
        await page.waitForTimeout(100);
        seen = await shown();
      }
      if (ok(seen)) return true;
      const body = await page.locator("body").innerText().catch(() => "");
      why.push(`${state}: seeded rows shown ${JSON.stringify(seen)}; list reads: ${reads.join(", ") || "none"}; page text: ${JSON.stringify(body.slice(0, 300))}`);
      return false;
    };
    const inOrder = (want) => (seen) => JSON.stringify(seen) === JSON.stringify(want);
    await page.goto(`${origin}${cfg.route}`);
    if (await expectRows("as it opens", (seen) => seen.length === ids.length)) {
      const header = page.locator("thead").getByRole("button", { name: cfg.sortBy.header });
      const up = ids.map((_, i) => i).sort((a, b) => (cfg.seeds[a][cfg.sortBy.field] < cfg.seeds[b][cfg.sortBy.field] ? -1 : 1));
      await header.click();
      await expectRows(`sorted by ${cfg.sortBy.header}, ascending`, inOrder(up));
      await header.click();
      await expectRows(`sorted by ${cfg.sortBy.header}, descending`, inOrder([...up].reverse()));
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/**
 * The STATIC-PAGE text probes, for a case that declares `"textProbe"` in
 * corpus.json.  Each page computes from its own `state`, so no seed and no
 * backend read is involved — what is on trial is the frontend's emitted
 * expression.  The probe opens the page's route on the BUILT app, waits for its
 * last token, and hands the text to its judge:
 *
 *   - `money-compare` (`money-compare-ui.mjs`): one `<name>=yes|no` token per
 *     money comparison (a decimal.js `Decimal` by reference / by `valueOf()`
 *     string, an F# `decimal option` against a `decimal`);
 *   - `sort-order` (`sort-order-ui.mjs`): one `<name>=<order>` token per page
 *     `sortBy` — the one sort order, not the host comparer's;
 *   - `string-units` (`string-units-ui.mjs`): one `<name>=<value>|` token per
 *     string `.length` / `substring` / `padStart` / `padEnd` — code points,
 *     not the host's UTF-16 units.
 */
const STATIC_TEXT_PROBES = {
  "money-compare": {
    name: `money comparison probe: ${MONEY_COMPARE_ROUTE} compares money by value and an absent money? as false`,
    route: MONEY_COMPARE_ROUTE,
    done: /money-both-absent=(yes|no)/,
    judge: judgeMoneyCompare,
  },
  "sort-order": {
    name: `sort order probe: ${SORT_ORDER_ROUTE} sorts text by code point and an enum by name`,
    route: SORT_ORDER_ROUTE,
    done: /statuses-up=\S/,
    judge: judgeSortOrder,
  },
  "string-units": {
    name: `string units probe: ${STRING_UNITS_ROUTE} counts string positions in code points`,
    route: STRING_UNITS_ROUTE,
    done: /list-len=\d/,
    judge: judgeStringUnits,
  },
};

/** The probe of a case that declares `"textAfter"`, read once the emitted suite has
 *  stored its rows.  `long-route`: the page reads a `long` off its address, shows it and
 *  hands it to a read, which answers the one row past it. */
const TEXT_PROBES_AFTER = {
  "long-route": {
    name: "long route probe: a page keeps the digits of the long in its address",
    route: "/seen/9007199254740993",
    done: /Longer/,
    judge: (text) =>
      ["from 9007199254740993", "Longer"].filter((t) => !text.includes(t)).map((t) => `missing ${t}`),
  },
};

/** `textProbe: "frame"` — the frame's landmarks, active link and not-found
 *  region on the built app (`frame-ui.mjs`). */
async function frameUiProbe(origin) {
  const name = "frame probe: landmarks, the current menu link, the not-found region and gated menu links";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const errors = [];
    const open = async (principal) => {
      const context = await browser.newContext({ extraHTTPHeaders: claimsHeader(principal) });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      return page;
    };
    // The frame checks run as an admin, who passes every gate.
    const page = await open({ id: "u-admin", role: "admin" });
    why.push(...(await frameProbe(page, origin)));
    await page.context().close().catch(() => {});
    why.push(...(await navGateProbe(open, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "react-compile"` — the pages of `react-compile-ui/main.ddd` on
 *  the built app (`react-compile-ui.mjs`). */
async function reactCompileUiProbe(origin) {
  const name = "react compile probe: the pages compute what the model says";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await reactCompileProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "instance-view"` — a started workflow's `InstanceView` page on
 *  the built app (`instance-view-ui.mjs`). */
async function instanceViewUiProbe(origin) {
  const name = "instance view probe: a started workflow's page shows its state fields";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await instanceViewProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "state-types"` — typed page, component and store cells on the
 *  built app (`state-types-ui.mjs`). */
async function stateTypesUiProbe(origin) {
  const name = "state types probe: cells read empty, then filled, and a picker's label";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await stateTypesProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "history"` — the scaffolded History section on the built app
 *  (`history-ui.mjs`). */
async function historyUiProbe(origin) {
  const name = "history probe: the section steps through a trail longer than a page";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await historyProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "tenant-switch"` — the tenant switcher on the built app
 *  (`tenant-switch-ui.mjs`). */
async function orgSwitchUiProbe(origin) {
  const name = "org-switch probe: the two sections, the reason and the headers each tenant sends";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const errors = [];
    const open = async (principal) => {
      const context = await browser.newContext({ extraHTTPHeaders: claimsHeader(principal) });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      return page;
    };
    why.push(...(await orgSwitchProbe(open, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "scaffold-frame"` — the frame `scaffold` writes, on the
 *  built app (`scaffold-frame-ui.mjs`). */
async function scaffoldFrameUiProbe(origin) {
  const name = "scaffold-frame probe: the menu, its gated link and current entry, and the banner";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const errors = [];
    const open = async (principal) => {
      const context = await browser.newContext({ extraHTTPHeaders: claimsHeader(principal) });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      return page;
    };
    why.push(...(await scaffoldFrameProbe(open, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "sign-out"` — the frame banner's `signOut()` action on the
 *  built app, behind the emulated provider's login (`sign-out-ui.mjs`). */
async function signOutUiProbe(origin) {
  const name = "sign-out probe: the banner's signOut() action ends the session";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await signOutProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

async function createRowsUiProbe(origin) {
  const name = "create-rows probe: the rows left in a create form are the lines of the new record";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await createRowsProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

async function formWriteUiProbe(origin) {
  const name = "form-write probe: a form asks for its record's fields, and sends what the call gives";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await formWriteProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** The README's quick example: an order made, lined and confirmed on the pages
 *  the scaffold writes (`quickstart-ui.mjs`). */
async function quickstartUiProbe(origin) {
  const name = "quickstart probe: a line is added on the order's page, at the catalog's price";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await quickstartProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "page-macros"` — pages that hold `columns`, `fields`, `cards` and `actions`, on
 *  the built app (`page-macros-ui.mjs`). */
async function pageMacrosUiProbe(origin) {
  const name = "page-macros probe: an unfolded page shows what the model gained later";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await pageMacrosProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "form-record"` — the forms of writes to a stored record on the
 *  built app (`form-record-ui.mjs`). */
async function formRecordUiProbe(origin) {
  const name = "form-record probe: a form opens on the record the page read, and stores no blank over it";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const errors = [];
    const open = async (principal) => {
      const context = await browser.newContext({ extraHTTPHeaders: claimsHeader(principal) });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      return page;
    };
    why.push(...(await formRecordProbe(open, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "action"` — `match await` arms and a repeated click on the
 *  built app (`action-ui.mjs`). */
async function actionUiProbe(origin) {
  const name = "action probe: an arm runs only for its failure, and an awaiting action starts once";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await actionProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "shared-names"` — two contexts' types and events of one name on
 *  the built app (`shared-names-ui.mjs`). */
async function sharedNamesUiProbe(origin) {
  const name = "shared-names probe: each field, state and notice is its own context's";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await sharedNamesProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "state-now"` — what an action reads after a state changed, on
 *  the built app (`state-now-ui.mjs`). */
async function stateNowUiProbe(origin) {
  const name = "state probe: an action reads the value a state has at that moment";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await stateNowProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "exact-decimal"` — what a page sends for an exact decimal, on the
 *  built app (`exact-decimal-ui.mjs`). */
async function exactDecimalUiProbe(origin) {
  const name = "exact decimal probe: a typed amount is refused, never rounded, and a computed one is rounded";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await exactDecimalProbe(page, origin)));
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "plain-page"` — how a page written without layout looks and
 *  whether it can be operated (`plain-page-ui.mjs`). */
async function plainPageUiProbe(origin) {
  const name = "plain page probe: a page with no layout of its own looks finished and can be operated";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await plainPageProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "public-pages"` — the pages of an `auth: ui` app that show without
 *  sign-in, behind the emulated provider's login (`public-pages-ui.mjs`). */
async function publicPagesUiProbe(origin) {
  const name = "public-pages probe: public pages show to a visitor, closed ones ask for sign-in";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await publicPagesProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

async function uploadTimeUiProbe(origin) {
  const name =
    "upload-time probe: a picked file is stored and downloaded, and a typed time keeps its zone";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await uploadTimeProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "visitor"` — what a German visitor reads when a record is
 *  missing, the server is down or a write is refused (`visitor-ui.mjs`). */
async function visitorUiProbe(origin) {
  const name =
    "visitor probe: a missing record, a server that does not answer, one toaster, and every text translated";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await visitorProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "unchanged-save"` — the update form of `unchanged-save-ui.ddd`,
 *  opened on records of every field type and saved as it is. */
async function unchangedSaveUiProbe(origin) {
  const name = "unchanged-save probe: a form saved as it opened leaves the record as it was";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await unchangedSaveProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "reopened-dialog"` — the operation dialogs of
 *  `reopened-dialog-ui.ddd`, opened more than once on one page. */
async function reopenedDialogUiProbe(origin) {
  const name = "reopened-dialog probe: a dialog opens on the record as it is now";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
    cwd: HERE,
    stdio: "pipe",
  });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await reopenedDialogProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "generated-lists"`: the filters and the address of generated lists, on the pages of
 *  `generated-lists-ui.ddd`. */
async function generatedListsUiProbe(origin) {
  const name = "generated-lists probe: a list is searched, filtered and shared by its address";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await generatedListsProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "filter-bar"`: the controls of a `FilterBar`, on the pages of
 *  `filter-bar-ui/filter-bar-ui.ddd`. */
async function filterBarUiProbe(origin) {
  const name = "filter-bar probe: each control narrows the list, in one step that Back undoes";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await filterBarProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "list-filter"`: the filters of a list, on the pages of
 *  `list-filter-ui.ddd`. */
async function listFilterUiProbe(origin) {
  const name = "list-filter probe: what a page holds is what it asks for and shows";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await listFilterProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "page-per-path"`: one route opened on two records, on the pages
 *  of `page-per-path-ui.ddd`. */
async function pagePerPathUiProbe(origin) {
  const name = "page-per-path probe: what was typed for one record stays with it";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await pagePerPathProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** `textProbe: "write-draft"`: lost, late and repeated writes on the pages of
 *  `write-draft-ui.ddd`. */
async function writeDraftUiProbe(origin) {
  const name = "write-draft probe: a write reaches the server once, whatever became of its answer";
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], { cwd: HERE, stdio: "pipe" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  let why;
  try {
    why = await writeDraftProbe(browser, origin);
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

async function staticTextProbe(origin, probe) {
  const { name } = probe;
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
    cwd: HERE,
    stdio: "pipe",
  });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
  const why = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    await page.goto(`${origin}${probe.route}`);
    // Wait until the page's last token has rendered.
    let text = "";
    for (let i = 0; i < 60; i++) {
      text = await page.locator("body").innerText().catch(() => "");
      if (probe.done.test(text)) break;
      await page.waitForTimeout(500);
    }
    why.push(...probe.judge(text));
    if (why.length) why.push(`page text: ${JSON.stringify(text.slice(0, 600))}`);
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/**
 * The SCAFFOLDED-FORM probe (#5212), for a case that declares
 * `"textProbe": "form-spec"` in corpus.json.  Seeds a record of
 * `form-spec-ui.ddd`'s Policy over the api, opens its Update dialog on the built
 * app, changes one field and clears an optional one, submits, and reads the
 * record back (`form-spec-ui.mjs`): the other fields must survive and the
 * cleared one must be `null`.
 */
async function formSpecProbe(origin, themeFont) {
  const name = `form-spec probe: a create form pre-filled from the clock and the session stores what it showed, update prefill, absence as null, collections, every-row pickers, the optional group, a payload parameter as a field group, a refused action or delete as a toast, part-table columns, the event-sourced create form, an untouched create, a blank reference, a rule on a blank, and typed text sent as typed or refused${themeFont ? `, and the theme's web font ${themeFont} loaded` : ""}`;
  execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
    cwd: HERE,
    stdio: "pipe",
  });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const why = [];
  try {
    const before = await seedFormSpec(origin);
    const page = await browser.newPage({ extraHTTPHeaders: signedIn() });
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    why.push(...(await judgeCreatePrefill(browser, origin)));
    await driveUpdate(page, origin, before.id, before.lastProviderId);
    let after = before;
    for (let i = 0; i < 30; i++) {
      after = await readPolicy(origin, before.id);
      if (after.priority !== before.priority) break;
      await page.waitForTimeout(500);
    }
    why.push(...judgeFormSpec(before, after));
    why.push(...judgeStaysOnRecord(page, before.id));
    if (why.length === 0) why.push(...(await judgeAbsentShowsEmpty(page, origin, before.id)));
    if (why.length === 0) {
      await driveAddVehicle(page, origin, before.id);
      for (let i = 0; i < 30; i++) {
        after = await readPolicy(origin, before.id);
        if (after.vehicle) break;
        await page.waitForTimeout(500);
      }
      why.push(...judgeVehicleAdded(after));
    }
    if (why.length === 0) why.push(...(await judgeNoEarlyErrors(page, origin)));
    if (why.length === 0) why.push(...(await judgeWorkflowOpensResult(page, origin)));
    if (why.length === 0) why.push(...(await judgeWorkflowPayloadGroup(page, origin)));
    if (why.length === 0) why.push(...(await judgeRefusedButtons(page, origin)));
    if (why.length === 0) {
      const withVehicle = after;
      const widgetWhy = await driveAddRider(page, origin, before.id).catch(async (e) => {
        const ids = await page
          .locator('[data-testid*="riders"]')
          .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")))
          .catch(() => []);
        throw new Error(`${e.message.split("\n")[0]}; rider ids on the page: ${JSON.stringify(ids.slice(0, 12))}`);
      });
      for (let i = 0; i < 30; i++) {
        after = await readPolicy(origin, before.id);
        if ((after.riders ?? []).length > 1) break;
        await page.waitForTimeout(500);
      }
      why.push(...widgetWhy, ...judgeRiderAdded(withVehicle, after));
    }
    if (why.length === 0) why.push(...(await judgeDetailCollections(page, origin, before.id)));
    if (why.length === 0) {
      await seedCoverage(origin, before.id);
      why.push(...(await judgePartTable(page, origin, before.id)));
    }
    if (why.length === 0) why.push(...(await judgeEventSourcedCreate(page, origin)));
    if (why.length === 0) why.push(...(await judgeUntouchedCreate(page, origin)));
    if (why.length === 0) why.push(...(await judgeBlankReference(page, origin)));
    if (why.length === 0) why.push(...(await judgeBlankRule(page, origin)));
    if (why.length === 0) why.push(...(await judgeTypedText(page, origin)));
    if (why.length === 0) why.push(...(await judgeOneTypeface(page, origin)));
    if (why.length === 0) why.push(...(await judgeTransportFailure(page, origin)));
    if (why.length === 0 && themeFont) why.push(...(await judgeThemeFont(page, origin, themeFont)));
    if (why.length) {
      const text = await page.locator("body").innerText().catch(() => "");
      why.push(`page text: ${JSON.stringify(text.slice(0, 600))}`);
    }
    if (errors.length) why.push(errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close().catch(() => {});
  }
  return { tier: "ui-probe", name, status: why.length ? "fail" : "pass", error: why.join("; ") };
}

/** A loopback port nothing listens on right now. */
function freePort() {
  return new Promise((res, rej) => {
    const srv = createNetServer();
    srv.on("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-bhui-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  let server;
  let issuer;
  const savedEnv = { ...process.env };
  try {
    // A `frontend` case is one fixture built once per frontend: its
    // placeholders name its frontend (`frontend-fixture.mjs`).
    let dddPath = join(REPO, c.ddd);
    if (c.frontend) {
      dddPath = join(workDir, "case.ddd");
      writeFileSync(
        dddPath,
        // `themeFont`: the theme names that web font, and the form-spec probe
        // asserts the booted page loads it.
        ((src) => (c.themeFont ? withThemeFont(src, c.themeFont) : src))(
          applyFrontend(readFileSync(join(REPO, c.ddd), "utf8"), c.frontend),
        ),
      );
      copyLocales(localesBeside(join(REPO, c.ddd)), workDir);
    }
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", dddPath, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", dddPath, "-o", genDir], {
      stdio: "pipe",
    });
    const frontendDir = findFrontendDeployable(genDir);
    // Mutation-proof seam (CLAUDE.md → "Mutation-prove a new gate"): a module
    // named by LOOM_UI_MUTATE receives the GENERATED tree before anything is
    // built, so a proof can seed a defect into the emitted app itself — a wrong
    // wire key, a dropped list column — without touching an emitter.  Never set
    // in CI; unset, this is a no-op.
    if (process.env.LOOM_UI_MUTATE) {
      const mutate = await import(pathToFileURL(resolve(process.env.LOOM_UI_MUTATE)).href);
      await mutate.default({ genDir, frontendDir, caseName: c.name });
    }
    const e2eDir = join(frontendDir, "e2e");
    const uiSpecs = walk(e2eDir, (p) => p.endsWith(".ui.spec.ts"));
    // A probe-only case (no `test e2e … against <frontend>`) still boots: its
    // probe IS the assertion.  A `smoke` case (static pages) runs the emitted smoke
    // spec.
    if (uiSpecs.length === 0 && !c.textProbe && !c.smoke) return { skipped: "no .ui.spec.ts emitted" };
    const deplDir = findNodeDeployable(genDir);

    // 1. Build the generated frontend via ITS OWN build script (react/vue →
    //    vite→dist, svelte → vite→build, angular → ng→dist/<app>/browser,
    //    feliz → fable+vite→dist).  `npm run build` picks the right one per
    //    package.json; findDistRoot locates the emitted index.html.  The
    //    install+build pair (and its one heal for npm's optional-dependency
    //    hole) lives in ui-stack.mjs, shared with paged-ui.mjs.
    const distDir = buildFrontend(frontendDir, {
      log: (m) => process.stdout.write(`    ${m}`),
    });

    // 2. Boot ONE in-process server: built SPA + the generated Hono
    //    backend on PGlite (/api), same origin.
    //    An `oidcLogin` case runs the backend's own OIDC verifier and login
    //    handshake against the emulated provider, whose login page the
    //    emitted suite's global setup fills.  The handshake reads its redirect
    //    URIs when the bundle loads, so the port is chosen first.
    let port = 0;
    // The `localDisk` store of the upload case writes under the case's own dir.
    if (c.textProbe === "upload-time") process.env.UPLOADS_DIR = join(workDir, "uploads");
    if (c.textProbe === "form-record") process.env.SCANS_DIR = join(workDir, "uploads");
    if (c.textProbe === "react-compile") process.env.TASK_FILES_DIR = join(workDir, "uploads");
    if (c.oidcLogin) {
      issuer = await startLoginIssuer({ roles: c.loginAs });
      port = await freePort();
      Object.assign(process.env, issuer.env, {
        OIDC_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/callback`,
        OIDC_POST_LOGIN_REDIRECT: `http://127.0.0.1:${port}/`,
        // The app names the page to come back to by its full address.
        OIDC_RETURN_ORIGINS: `http://127.0.0.1:${port}`,
        // Plain-http origin: the session cookies must not be `Secure`.
        SECURE_TRANSPORT: "off",
      });
    }
    // A `signedIn` case has no login page: the browser sends a signed token
    // with every request, which picks the session principal.
    if (c.signedIn) issuer = await startMockIssuer();
    const { startServer } = await buildServerModule(deplDir, workDir, { delivers: c.delivers === true });
    server = await startServer({ distDir, port });
    process.stdout.write(`    stack on :${server.port}\n`);

    if (uiSpecs.length === 0 && !c.smoke) {
      const results = [];
      if (c.textProbe === "form-spec") {
        results.push(
          await formSpecProbe(`http://127.0.0.1:${server.port}`, c.themeFont).catch((err) => ({
            tier: "ui-probe",
            name: "form-spec probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "frame") {
        results.push(
          await frameUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "frame probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "instance-view") {
        results.push(
          await instanceViewUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "instance view probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "state-types") {
        results.push(
          await stateTypesUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "state types probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "react-compile") {
        results.push(
          await reactCompileUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "react compile probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "history") {
        results.push(
          await historyUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "history probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "org-switch") {
        results.push(
          await orgSwitchUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "org-switch probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "create-rows") {
        results.push(
          await createRowsUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "create-rows probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "form-write") {
        results.push(
          await formWriteUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "form-write probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "quickstart") {
        results.push(
          await quickstartUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "quickstart probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "page-macros") {
        results.push(
          await pageMacrosUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "page-macros probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "form-record") {
        results.push(
          await formRecordUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "form-record probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "plain-page") {
        results.push(
          await plainPageUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "plain page probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "upload-time") {
        results.push(
          await uploadTimeUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "upload-time probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "generated-lists") {
        results.push(
          await generatedListsUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "generated-lists probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "filter-bar") {
        results.push(
          await filterBarUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "filter-bar probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "list-filter") {
        results.push(
          await listFilterUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "list-filter probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "page-per-path") {
        results.push(
          await pagePerPathUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "page-per-path probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "write-draft") {
        results.push(
          await writeDraftUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "write-draft probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "unchanged-save") {
        results.push(
          await unchangedSaveUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "unchanged-save probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "reopened-dialog") {
        results.push(
          await reopenedDialogUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "reopened-dialog probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "scaffold-frame") {
        results.push(
          await scaffoldFrameUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "scaffold-frame probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "action") {
        results.push(
          await actionUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "action probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "shared-names") {
        results.push(
          await sharedNamesUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "shared-names probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "exact-decimal") {
        results.push(
          await exactDecimalUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "exact decimal probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "state-now") {
        results.push(
          await stateNowUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "state probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "visitor") {
        results.push(
          await visitorUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "visitor probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "sign-out") {
        results.push(
          await signOutUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "sign-out probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      if (c.textProbe === "public-pages") {
        results.push(
          await publicPagesUiProbe(`http://127.0.0.1:${server.port}`).catch((err) => ({
            tier: "ui-probe",
            name: "public-pages probe",
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      const staticProbe = STATIC_TEXT_PROBES[c.textProbe];
      if (staticProbe) {
        results.push(
          await staticTextProbe(`http://127.0.0.1:${server.port}`, staticProbe).catch((err) => ({
            tier: "ui-probe",
            name: staticProbe.name,
            status: "fail",
            error: String(err?.message ?? err),
          })),
        );
      }
      return { results, verification: null };
    }

    // 3. Install the e2e deps + Chromium, then run the emitted UI spec.
    //    ASYNC spawn — `spawnSync` would block the event loop and freeze
    //    the in-process server.
    execFileSync(npm, ["install", "--no-audit", "--no-fund"], { cwd: e2eDir, stdio: "pipe" });
    execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
      cwd: e2eDir,
      stdio: "pipe",
    });
    const reportFile = join(workDir, "report.json");
    await new Promise((res) => {
      const cp = spawn(npx, ["playwright", "test", ...playwrightFallbackArgs(e2eDir), "--reporter=list,json"], {
        cwd: e2eDir,
        stdio: "inherit",
        env: {
          ...process.env,
          E2E_BASE_URL: `http://127.0.0.1:${server.port}`,
          PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile,
        },
      });
      cp.on("exit", res);
    });
    if (!existsSync(reportFile)) throw new Error("Playwright produced no JSON report");
    const json = JSON.parse(readFileSync(reportFile, "utf8"));
    const results = outcomesFromPlaywrightJson(json).map((r) => ({ tier: "ui", ...r }));
    const verification = await rollup(
      genDir,
      workDir,
      results.map((r) => ({ name: r.name, status: r.status })),
    );
    // The list rows of a case that declares `listRows`,
    // after the emitted suite, on the same live stack.  Kept OUT of the rollup
    // above: it verifies no `.ddd` requirement, it is the harness's own probe
    // of a surface the emitted page objects cannot address.
    if (c.listRows) {
      results.push(
        await listRowsProbe(`http://127.0.0.1:${server.port}`, c.listRows).catch((err) => ({
          tier: "ui-probe",
          name: "list rows probe",
          status: "fail",
          error: String(err?.message ?? err),
        })),
      );
    }
    const after = TEXT_PROBES_AFTER[c.textAfter];
    if (after) {
      results.push(
        await staticTextProbe(`http://127.0.0.1:${server.port}`, after).catch((err) => ({
          tier: "ui-probe",
          name: after.name,
          status: "fail",
          error: String(err?.message ?? err),
        })),
      );
    }
    return { results, verification };
  } finally {
    if (server) await server.close().catch(() => {});
    if (issuer) {
      await issuer.stop();
      for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
      Object.assign(process.env, savedEnv);
    }
    // Rescue Playwright's evidence BEFORE the generated tree is unlinked.
    // The traces, screenshots and error-context the reporter names live under
    // <frontend>/e2e/test-results — inside the mkdtemp this `finally` deletes,
    // so on CI they were gone by the time any upload step could run and the
    // nightly leg's only failure record was the console tail.
    preserveArtifacts(genDir, workDir);
    rmSync(genDir, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
// Nightly-tier cases (non-React frontends) run only when explicitly named or
// under `--all` / LOOM_UI_ALL — so the per-PR behavioral-ui gate stays React-only
// (no extra frontend build cost per PR) while the nightly matrix covers the rest.
const allTiers = process.argv.includes("--all") || process.env.LOOM_UI_ALL === "1";
const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8")).cases.filter(
  (c) =>
    (only.length === 0 || only.includes(c.name)) &&
    c.ui !== false &&
    (only.length > 0 || allTiers || c.uiTier !== "nightly"),
);

let pass = 0;
let fail = 0;
let errored = 0;
let reqFailing = 0;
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
  if (out.skipped) {
    process.stdout.write(`  ⃠ skipped: ${out.skipped}\n`);
    continue;
  }
  for (const r of out.results) {
    const ok = r.status === "pass";
    ok ? pass++ : fail++;
    process.stdout.write(`  ${ok ? "✓" : "✗"} [${r.tier}] ${r.name}\n`);
    if (!ok && r.error)
      process.stdout.write(
        // 24 lines, not 4: the emitted fixture appends the collected browser
        // diagnostics (page errors, and the method/path/status/body of every
        // non-OK call) AFTER the assertion message, and a 4-line window cut
        // the cause off exactly when it mattered.
        `      ${String(r.error).replace(/\[[0-9;]*m/g, "").split("\n").slice(0, 24).join("\n      ")}\n`,
      );
  }
  const v = out.verification;
  if (v && v.summary.total > 0) {
    const s = v.summary;
    reqFailing += s.failing;
    process.stdout.write(
      `  ⟐ requirements: ${s.verified}/${s.total} verified` +
        `${s.failing ? `, ${s.failing} FAILING` : ""}` +
        `${s.unverified ? `, ${s.unverified} unverified` : ""}` +
        `${s.untested ? `, ${s.untested} untested` : ""}\n`,
    );
    for (const [id, r] of Object.entries(v.requirements)) {
      if (r.verdict === "FAILING")
        process.stdout.write(`      ✗ ${id} FAILING (${r.failingTestCaseIds.join(", ")})\n`);
    }
  }
}

const reqTail = reqFailing ? `, ${reqFailing} requirement(s) FAILING` : "";
process.stdout.write(
  `\n${pass} passed, ${fail} failed${reqTail}${errored ? `, ${errored} cases errored` : ""}\n`,
);
process.exit(fail > 0 || errored > 0 || reqFailing > 0 ? 1 : 0);
