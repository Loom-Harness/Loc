// Headless behavioural UI tier — the TRANSLATED-LOCALE leg for the four
// static-bundle frontends (react, vue, svelte, angular).
//
// The i18n chrome claims (the page-`requires` Forbidden view, a `money` ICU
// hole, nav labels, the ProvenanceInfo disclosure, an `Action { x.op }` label,
// a `Table { filter: … }` search box's placeholder and accessible name)
// are pinned at generator level by emitted-text tests, which cannot say the
// translated sentence reaches a screen: a `t()` call whose key the catalog
// builder does not know, a Decimal the ICU formatter rejects, or a label read
// from the wrong key all emit fine and render English or crash.  This leg
// ships a `fr` translator tree (`i18n-ui/locales/fr/`) beside the fixture,
// builds each frontend with its own toolchain, serves the bundle plus the
// generated Hono backend (PGlite, in-process) from ONE origin,
// opens it in headless Chromium with `locale: "fr-FR"`, and reads the TRANSLATED
// text off the rendered DOM.  Nothing is mocked: `/auth/me` is answered by the
// real backend for the principal its signed token names.
//
// Only React renders an api call: the other three run the static pages' probes.
//
// Usage:  npm ci (in this dir, once) ; node i18n-ui.mjs [react|vue|svelte|angular ...]
//         (default: all four)
//         LOOM_UI_MUTATE=<module.mjs> — mutation-proof seam, as in run-ui.mjs
// Exit code is non-zero if any frontend errors or any probe fails.

import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromiumLaunchOptions } from "./browser-fallback.mjs";
import { copyLocales, localesBeside } from "./case-source.mjs";
import {
  buildFrontend,
  buildServerModule,
  findFrontendDeployable,
  findNodeDeployable,
  preserveArtifacts,
} from "./ui-stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work-i18n-ui");
const FIXTURE = join(HERE, "i18n-ui", "i18n-ui.ddd");
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const PRINCIPAL = {
  admin: { id: "u-admin", role: "admin" },
  viewer: { id: "u-viewer", role: "viewer" },
};
const claimsHeader = (p) => ({
  authorization: bearer(p),
});

/** Open `path` as `principal` in `locale`; wait until `until(text)` holds (or
 *  the budget runs out) and return the rendered text, page errors and API log. */
async function visit(browser, origin, locale, principal, path, until) {
  const context = await browser.newContext({
    locale,
    extraHTTPHeaders: claimsHeader(principal),
  });
  const page = await context.newPage();
  const api = [];
  const errors = [];
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) api.push({ path: u.pathname, status: r.status() });
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`${origin}${path}`);
  const deadline = Date.now() + 30_000;
  let text = "";
  for (;;) {
    text = await page.evaluate(() => document.body.innerText ?? "");
    if (until(text) || Date.now() > deadline) break;
    await page.waitForTimeout(250);
  }
  return { page, context, text, api, errors };
}

const nbsp = (s) => s.replace(/[  ]/g, " ");

/** The members of `seen` that are not as `want` says. */
const expected = (seen, want) =>
  Object.entries(want).flatMap(([k, w]) =>
    JSON.stringify(seen[k]) === JSON.stringify(w) ? [] : [`${k}: ${JSON.stringify(seen[k])}, want ${JSON.stringify(w)}`],
  );

function probes(invoiceId) {
  const sawSession = (v) =>
    v.api.some((a) => a.path === "/api/auth/me" && a.status === 200)
      ? []
      : [`the app's /auth/me never answered 200 (saw: ${JSON.stringify(v.api)})`];
  return [
    {
      name: "(a) Forbidden view: a viewer on /admin reads the translated title and body",
      principal: PRINCIPAL.viewer,
      path: "/admin",
      until: (t) => /Interdit|Forbidden/.test(t),
      check: (v) => [
        ...sawSession(v),
        ...(v.text.includes("Interdit") ? [] : ["translated title 'Interdit' not rendered"]),
        ...(v.text.includes("Vous n'avez pas accès à cette page.")
          ? []
          : ["translated body not rendered"]),
        ...(/Forbidden|You do not have access/.test(v.text)
          ? ["English Forbidden chrome rendered under fr"]
          : []),
        ...(v.text.includes("Admin Area") ? ["'Admin Area' leaked to a viewer"] : []),
      ],
    },
    {
      name: "(a) control: the same viewer under en-US reads the English Forbidden view",
      locale: "en-US",
      principal: PRINCIPAL.viewer,
      path: "/admin",
      until: (t) => /Interdit|Forbidden/.test(t),
      check: (v) => [
        ...sawSession(v),
        ...(v.text.includes("Forbidden") ? [] : ["English 'Forbidden' not rendered under en-US"]),
      ],
    },
    {
      name: "(a) control: an admin on /admin sees the body, not the Forbidden view",
      principal: PRINCIPAL.admin,
      path: "/admin",
      until: (t) => /Admin Area|Interdit/.test(t),
      check: (v) => [
        ...sawSession(v),
        ...(v.text.includes("Admin Area") ? [] : ["'Admin Area' not rendered"]),
        ...(v.text.includes("Interdit") ? ["Forbidden rendered for a matching role"] : []),
      ],
    },
    {
      name: "(b) money hole: {amount, number, ::currency/EUR} renders formatted under fr, no crash",
      principal: PRINCIPAL.admin,
      path: `/invoices/${invoiceId}`,
      until: (t) => /Montant|Total/.test(t),
      check: (v) => [
        ...(/Montant total : 12,50 €/.test(nbsp(v.text))
          ? []
          : ["'Montant total : 12,50 €' not rendered"]),
        ...(/Total 12|Total :/.test(nbsp(v.text)) ? ["the English hole text rendered under fr"] : []),
        ...(/\{amount|Decimal|NaN/.test(v.text) ? ["the hole was not formatted"] : []),
      ],
    },
    {
      name: "(c) nav: the titled page's link and the untitled page's name read the fr catalog",
      principal: PRINCIPAL.admin,
      path: "/price",
      until: (t) => /Tarifs/.test(t) && /Simple/.test(t),
      links: true,
      check: (v) => [
        ...sawSession(v),
        ...(v.links.includes("Tarifs") ? [] : [`no 'Tarifs' nav link (saw ${JSON.stringify(v.links)})`]),
        ...(v.links.includes("Pricing") ? ["the English title 'Pricing' still linked"] : []),
        ...(v.links.includes("Simple")
          ? []
          : [`the untitled page's link is not its translated name 'Simple' (saw ${JSON.stringify(v.links)})`]),
        ...(v.links.includes("Plain") ? ["the English page name 'Plain' still linked"] : []),
      ],
    },
    {
      name: "(d) ProvenanceInfo + Action: the disclosure labels and the op button read the fr catalog",
      principal: PRINCIPAL.admin,
      path: `/invoices/${invoiceId}`,
      until: (t) => /recalculer|reprice/i.test(t),
      provenance: true,
      check: (v) => [
        ...sawSession(v),
        ...(/recalculer/i.test(v.text) ? [] : ["translated op button 'Recalculer' not rendered"]),
        ...(/reprice/i.test(v.text) ? ["English 'Reprice' under fr"] : []),
        ...(v.prov.summary === "Comment cette valeur a été calculée"
          ? []
          : [`provenance summary label is ${JSON.stringify(v.prov.summary)}`]),
        ...(/Règle/.test(v.prov.text) && /Valeur/.test(v.prov.text)
          ? []
          : [`provenance rows not translated: ${JSON.stringify(v.prov.text)}`]),
        ...(/Rule|Value/.test(v.prov.text) ? ["English provenance row labels under fr"] : []),
      ],
    },
    {
      name: "(f) options, chart names, the toast area, a rule and an error with data read the fr catalog",
      principal: PRINCIPAL.admin,
      path: "/invoices/desk",
      until: (t) => /Petit|Size|Taille/.test(t),
      desk: true,
      check: (v) => [
        ...sawSession(v),
        ...expected(v.desk, {
          options: ["Petit", "Grand"],
          stored: "Large",
          named: "Barres, Nombre, Étiquette",
          label: "Factures par étiquette",
          rule: "Non respecté : who given",
          error: "Il reste 2 places",
          switched: "Sold Out",
        }),
        ...(v.desk.toasts?.startsWith("Annonces") ? [] : [`the toast area is ${JSON.stringify(v.desk.toasts)}`]),
      ],
    },
    {
      name: "(e) Table filter: the search box's placeholder and accessible name read the fr catalog",
      principal: PRINCIPAL.admin,
      path: "/invoices",
      until: (t) => /Libellé|Label/.test(t),
      filter: true,
      check: (v) => [
        ...sawSession(v),
        ...(v.filter.placeholder === "Filtrer…"
          ? []
          : [`filter placeholder is ${JSON.stringify(v.filter.placeholder)}`]),
        ...(v.filter.aria === "Filtrer le tableau"
          ? []
          : [`filter aria-label is ${JSON.stringify(v.filter.aria)}`]),
      ],
    },
  ];
}

const DESIGN = { vue: "vuetify", svelte: "shadcnSvelte", angular: "angularMaterial" };

/** The fixture on a frontend that renders no api call: its framework and pack,
 *  and the pages that read the api left out. */
function staticOn(framework) {
  const swaps = [
    ["  ui WebApp {\n", `  ui WebApp {\n    framework: ${framework}\n`],
    ["design: shadcn", `design: ${DESIGN[framework]}`],
    ["ui: WebApp { BillingApi: api }", "ui: WebApp"],
    [/    page Invoice(?:\([^)]*\))? \{[\s\S]*?\n    \}\n/, ""],
    [/    page Invoices \{[\s\S]*?\n    \}\n/, ""],
    [/    page InvoiceDesk \{[\s\S]*?\n    \}\n/, ""],
  ];
  return swaps.reduce((src, [from, to]) => {
    const next = src.replace(from, to);
    if (next === src) throw new Error(`fixture: nothing to retarget at ${from}`);
    return next;
  }, readFileSync(FIXTURE, "utf8"));
}

/** What /invoices/desk shows and says, form refusals included. */
async function deskTexts(page) {
  const aria = (id) => page.getByTestId(id).getAttribute("aria-label", { timeout: 15_000 });
  const out = { named: await aria("chart-named"), label: await aria("chart-label") };
  out.toasts = await page.locator("section[aria-label]").first().getAttribute("aria-label");
  await page.locator("button[role=combobox]").first().click();
  out.options = await page.getByRole("option").allInnerTexts();
  await page.getByRole("option").last().click();
  out.stored = await page.getByTestId("size-stored").innerText();
  const send = async (who) => {
    await page.getByTestId("workflow-reserve-input-who").fill(who);
    await page.getByTestId("workflow-reserve-input-seats").fill("3");
    await page.getByTestId("workflow-reserve-submit").click();
    const said = page.locator("form [role=alert], form p[id$=-message]").first();
    await said.waitFor({ timeout: 15_000 });
    return (await said.innerText()).trim();
  };
  out.rule = await send("nobody");
  out.error = await send("a@b.c");
  // A refusal on screen follows the switch of the language.
  await page.getByTestId("locale-switcher").selectOption("en");
  out.switched = (await page.locator("form [role=alert]").first().innerText()).trim();
  return out;
}

async function runFrontend(framework) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-i18nui-${framework}-`));
  const workDir = join(WORK, framework);
  mkdirSync(workDir, { recursive: true });
  let server;
  let browser;
  const results = [];
  try {
    const src = framework === "react" ? readFileSync(FIXTURE, "utf8") : staticOn(framework);
    const ddd = join(genDir, "i18n-ui.ddd");
    writeFileSync(ddd, src);
    copyLocales(localesBeside(FIXTURE), genDir);
    const out = join(genDir, "out");
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", ddd, "-o", out], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", ddd, "-o", out], {
      stdio: "pipe",
    });
    const frontendDir = findFrontendDeployable(out);
    if (process.env.LOOM_UI_MUTATE) {
      const mutate = await import(pathToFileURL(resolve(process.env.LOOM_UI_MUTATE)).href);
      await mutate.default({ genDir: out, frontendDir, caseName: framework });
    }
    const distDir = buildFrontend(frontendDir, { log: (m) => process.stdout.write(`    ${m}`) });
    const { startServer } = await buildServerModule(findNodeDeployable(out), workDir);
    server = await startServer({ distDir });
    const origin = `http://127.0.0.1:${server.port}`;
    process.stdout.write(`    stack on :${server.port}\n`);

    // An invoice whose `total` carries lineage: create, then run the op that
    // writes the provenanced field.
    const post = async (path, body) => {
      const res = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...claimsHeader(PRINCIPAL.admin) },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      if (res.status >= 300) throw new Error(`seed POST ${path} -> ${res.status}: ${text}`);
      return text ? JSON.parse(text) : {};
    };
    const invoice = await post("/api/invoices", { label: "INV-1", amount: "12.50", total: 0 });
    await post(`/api/invoices/${invoice.id}/reprice`, {});

    execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
      cwd: HERE,
      stdio: "pipe",
    });
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ ...chromiumLaunchOptions(chromium.executablePath()) });
    for (const p of probes(invoice.id).filter((q) => framework === "react" || !q.path.startsWith("/invoices"))) {
      let v;
      try {
        v = await visit(browser, origin, p.locale ?? "fr-FR", p.principal, p.path, p.until);
        if (p.links) {
          v.links = await v.page.evaluate(() =>
            [...document.querySelectorAll("a, [role=link]")].map((e) =>
              (e.getAttribute("aria-label") || e.textContent || "").trim(),
            ),
          );
        }
        if (p.filter) {
          const box = v.page.locator('[data-testid="table-filter"]').first();
          await box.waitFor({ timeout: 15_000 });
          v.filter = {
            placeholder: await box.getAttribute("placeholder"),
            aria: await box.getAttribute("aria-label"),
          };
        }
        if (p.desk) v.desk = await deskTexts(v.page);
        if (p.provenance) {
          const details = v.page.locator("details").first();
          await details.waitFor({ timeout: 15_000 });
          v.prov = {
            summary: await details.locator("summary").first().getAttribute("aria-label"),
            text: (await details.textContent()) ?? "",
          };
        }
        const why = [...p.check(v), ...v.errors.slice(0, 3)];
        results.push({
          name: p.name,
          status: why.length ? "fail" : "pass",
          error: why.length ? `${why.join("; ")} — page text ${JSON.stringify(v.text.slice(0, 240))}` : "",
        });
      } catch (err) {
        results.push({ name: p.name, status: "fail", error: String(err?.message ?? err) });
      } finally {
        await v?.context.close().catch(() => {});
      }
    }
    return { results };
  } finally {
    preserveArtifacts(genDir, workDir);
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    rmSync(genDir, { recursive: true, force: true });
  }
}

const ALL = ["react", "vue", "svelte", "angular"];
const asked = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const frontends = asked.length ? asked : ALL;
for (const fw of frontends) {
  if (!ALL.includes(fw)) {
    process.stdout.write(`unknown frontend '${fw}' (${ALL.join(" | ")})\n`);
    process.exit(1);
  }
}

let pass = 0;
let fail = 0;
let errored = 0;
await startMockIssuer();
for (const fw of frontends) {
  process.stdout.write(`\n▶ i18n-ui on ${fw}  (${FIXTURE.slice(REPO.length + 1)})\n`);
  let out;
  try {
    out = await runFrontend(fw);
  } catch (err) {
    errored++;
    process.stdout.write(`  ERROR: ${err?.message ?? err}\n`);
    continue;
  }
  for (const r of out.results) {
    const ok = r.status === "pass";
    ok ? pass++ : fail++;
    process.stdout.write(`  ${ok ? "✓" : "✗"} [i18n-ui ${fw}] ${r.name}\n`);
    if (!ok && r.error) process.stdout.write(`      ${r.error}\n`);
  }
}
process.stdout.write(`\n${pass} passed, ${fail} failed, ${errored} errored\n`);
process.exit(fail || errored ? 1 : 0);
