// Playwright e2e harness scaffolding — framework-neutral (the specs
// drive the browser through testid-keyed page objects); shared by every
// SPA frontend.

import type { UiIR } from "../../ir/types/loom-ir.js";
import type { PageNameCtx } from "../../ir/util/page-kind.js";
import { RETURN_TO_PARAM } from "../../util/return-to.js";
import { smokeSpec } from "./smoke-spec.js";

export const E2E_FIXTURES_TS = `// Auto-generated.
import { test as base, expect } from "@playwright/test";

// biome-ignore lint/suspicious/noConfusingVoidType: Playwright fixtures use \`void\` to mean "no value".
export const test = base.extend<{ _consoleCapture: void }>({
  _consoleCapture: [
    async ({ page }, use, testInfo) => {
      const lines: string[] = [];
      const bodies: Promise<void>[] = [];
      page.on("console", (msg) => lines.push(\`[\${msg.type()}] \${msg.text()}\`));
      page.on("pageerror", (err) =>
        lines.push(\`[pageerror] \${err.stack ?? err.message}\`),
      );
      // The browser's own console line for a rejected call is
      // "Failed to load resource: … status of 422" — it names neither the
      // endpoint nor the reason, so a failed write reads as a mystery timeout
      // ten seconds later.  Record method + path + status + response BODY for
      // every non-OK call instead, so the server's rejection says which field
      // it refused.
      page.on("response", (res) => {
        if (res.status() < 400) return;
        bodies.push(
          res
            .text()
            .then((body) => {
              lines.push(
                \`[http \${res.status()}] \${res.request().method()} \` +
                  \`\${new URL(res.url()).pathname} → \${body.slice(0, 800)}\`,
              );
            })
            .catch(() => {}),
        );
      });
      page.on("requestfailed", (req) =>
        lines.push(
          \`[requestfailed] \${req.method()} \${req.url()} — \` +
            \`\${req.failure()?.errorText ?? "unknown"}\`,
        ),
      );
      await use();
      await Promise.all(bodies);
      // An uncaught exception in the page is a FAILURE, not a footnote.
      // These were captured and then attached only when the test had already
      // failed for some other reason — so an app that threw on mount, rendered
      // nothing, and satisfied every (URL-shaped) assertion reported green,
      // with the stack sitting unread in \`lines\`.  Fail on it instead, and
      // only when the test would otherwise have passed so a real assertion
      // failure keeps its own message.
      const uncaught = lines.filter((l) => l.startsWith("[pageerror]"));
      if (uncaught.length > 0 && testInfo.status === testInfo.expectedStatus) {
        testInfo.status = "failed";
        testInfo.errors.push({
          message:
            \`The page threw \${uncaught.length} uncaught error(s). \` +
            \`The assertions passed, which means they did not reach what broke.\\n\\n\` +
            uncaught.slice(0, 5).join("\\n\\n"),
        });
      }
      if (testInfo.status !== testInfo.expectedStatus && lines.length > 0) {
        const detail = lines.slice(-40).join("\\n");
        await testInfo.attach("console-logs", {
          body: lines.join("\\n"),
          contentType: "text/plain",
        });
        // A diagnostic reported only on the happy path is not a diagnostic.
        // The attachment is invisible to everything that reads the JSON
        // report (every harness rollup, every CI summary), which sees only
        // the thrown error — so the collected cause rides on the error too.
        const first = testInfo.errors[0];
        if (first && !(first.message ?? "").includes("Browser diagnostics")) {
          first.message = \`\${first.message ?? ""}\\n\\nBrowser diagnostics:\\n\${detail}\`;
        }
      }
    },
    { auto: true },
  ],
});

export { expect };
`;

export const PLAYWRIGHT_CONFIG_TS = `// Auto-generated.
import { defineConfig, devices } from "@playwright/test";

// Tests target a running web_app — typically the docker-compose
// service on port 3001.  Override via E2E_BASE_URL.
export default defineConfig({
  testDir: ".",
  testMatch: /.*\\.spec\\.ts$/,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3001",
    // Keep the full trace (console + network + DOM snapshots) and a
    // screenshot on every failure so a red test is debuggable from the
    // report alone, alongside the console-logs attachment from fixtures.ts.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
});
`;

// ---------------------------------------------------------------------------
// Signed-in suites.
//
// A frontend whose routes sit behind the session guard (`auth: ui`) and whose
// backend authenticates through an OIDC provider renders only its Sign in
// screen until a session exists.  Its suite therefore signs in ONCE, in a
// Playwright global setup, and every test reuses that session through
// `storageState`.  The setup drives the real login: it reads the API origin off
// the app's own session probe (`…/auth/me`), starts the backend's `/login`
// there, fills the IdP's login form and keeps the cookies the callback sets.
// The form field ids are Keycloak's, which the generated dev realm serves and
// the playground's emulated provider serves too.
// ---------------------------------------------------------------------------

/** Whether a frontend's Playwright suite signs in before it runs: its routes
 *  are guarded (`authUi`) and the system authenticates through OIDC.  The one
 *  decision the config, the global setup and the smoke spec all follow. */
export function e2eSignsIn(authUi: boolean, sys: { readonly auth?: unknown }): boolean {
  return authUi && sys.auth !== undefined;
}

/** Where the global setup saves the signed-in session (git-ignored). */
const STORAGE_STATE = ".auth/state.json";

/** The Playwright config of a signed-in suite: the SPA config plus the global
 *  setup and the saved session every test starts from. */
const PLAYWRIGHT_CONFIG_SIGN_IN_TS = PLAYWRIGHT_CONFIG_TS.replace(
  '  reporter: [["list"]],\n',
  `  reporter: [["list"]],\n  // Signs in once through the IdP; every test reuses the saved session.\n  globalSetup: "./global-setup.ts",\n`,
).replace(
  '    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3001",\n',
  `    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3001",\n    storageState: process.env.E2E_STORAGE_STATE ?? ${JSON.stringify(STORAGE_STATE)},\n`,
);

/** `e2e/global-setup.ts` of a signed-in suite.  Credentials come only from
 *  E2E_OIDC_USERNAME / E2E_OIDC_PASSWORD — the same variables the api suite's
 *  password grant reads — defaulting to the generated dev realm's `demo` user.
 *  `E2E_SIGN_IN=off` skips the login and saves an empty session, for a run that
 *  supplies the session itself (a spec that mocks `/auth/me`, with no backend
 *  or IdP behind the app). */
const E2E_GLOBAL_SETUP_TS = `// Auto-generated.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type FullConfig, chromium } from "@playwright/test";

const ME = /\\/auth\\/me(?:\\?.*)?$/;

/** Sign in through the IdP once and save the session for every test. */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const { baseURL, storageState } = config.projects[0].use;
  if (!baseURL || typeof storageState !== "string") {
    throw new Error("playwright.config needs use.baseURL and use.storageState");
  }
  if (process.env.E2E_SIGN_IN === "off") {
    await mkdir(dirname(storageState), { recursive: true });
    await writeFile(storageState, JSON.stringify({ cookies: [], origins: [] }));
    return;
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL });
    // The app probes its session on mount; that request names the API origin
    // the backend's /login and /callback live on (it may not be baseURL's).
    const probe = page.waitForResponse((r) => ME.test(new URL(r.url()).pathname));
    await page.goto("/");
    const meUrl = (await probe).url();
    const loginUrl = meUrl.replace(ME, "/auth/login");
    await page.goto(loginUrl);
    await page
      .locator("#username")
      .waitFor({ timeout: 30_000 })
      .catch(() => {
        throw new Error(
          \`No IdP login form (#username) after \${loginUrl}; the page is \${page.url()}. \` +
            "Is the backend's OIDC handshake reachable there? A run that mocks the session " +
            "itself sets E2E_SIGN_IN=off.",
        );
      });
    await page.locator("#username").fill(process.env.E2E_OIDC_USERNAME ?? "demo");
    await page.locator("#password").fill(process.env.E2E_OIDC_PASSWORD ?? "demo");
    await page.locator("#kc-login").click();
    await page.waitForURL((u) => u.origin === new URL(baseURL).origin, { timeout: 30_000 });
    const me = await page.request.get(meUrl);
    const principal = me.ok() ? await me.json().catch(() => null) : null;
    if (principal === null) {
      throw new Error(
        \`Signing in did not establish a session: GET \${meUrl} → \${me.status()}. \` +
          "Check the IdP user (E2E_OIDC_USERNAME / E2E_OIDC_PASSWORD) and the backend's OIDC_REDIRECT_URI.",
      );
    }
    await page.context().storageState({ path: storageState });
  } finally {
    await browser.close();
  }
}
`;

/** The live target's setup: the login names the app it returns to, as the app's
 *  own Sign in link does.  Several frontends can share one backend, whose
 *  `OIDC_POST_LOGIN_REDIRECT` can name only one of them. */
const E2E_GLOBAL_SETUP_RETURNING_TS = E2E_GLOBAL_SETUP_TS.replace(
  '    const loginUrl = meUrl.replace(ME, "/auth/login");\n',
  () =>
    "    // Ask to come back to this app: other frontends may share the backend.\n" +
    '    const returnTo = encodeURIComponent(new URL("/", baseURL).href);\n' +
    `    const loginUrl = \`\${meUrl.replace(ME, "/auth/login")}?${RETURN_TO_PARAM}=\${returnTo}\`;\n`,
);

/** `config` opening the deployable's own port unless E2E_BASE_URL names another. */
function onPort(config: string, port: number): string {
  return config
    .replace("on port 3001.", () => `on port ${port}.`)
    .replace("http://localhost:3001", () => `http://localhost:${port}`);
}

/** `e2e/.gitignore` of a signed-in suite: the saved session holds live tokens. */
const E2E_SIGN_IN_GITIGNORE = `${STORAGE_STATE.split("/")[0]}/\n`;

/** The Playwright harness files every SPA frontend emits under `e2e/`, minus
 *  its package manifest: the smoke spec, the fixtures, the config, and — for a
 *  signed-in suite — the global setup and the ignore file for its session. */
export function e2eHarnessFiles(
  ui: UiIR,
  nameCtx: PageNameCtx,
  signIn: boolean,
  /** The live target: its smoke spec watches the api calls (see `smokeSpec`),
   *  its config opens the deployable's own port and its login returns to the
   *  app.  A frozen target keeps the harness it was frozen with. */
  live?: { readonly port: number },
): [path: string, content: string][] {
  const config = signIn ? PLAYWRIGHT_CONFIG_SIGN_IN_TS : PLAYWRIGHT_CONFIG_TS;
  const files: [string, string][] = [
    ["e2e/smoke.spec.ts", smokeSpec(ui, nameCtx, signIn, live !== undefined)],
    ["e2e/fixtures.ts", E2E_FIXTURES_TS],
    ["e2e/playwright.config.ts", live ? onPort(config, live.port) : config],
  ];
  if (signIn) {
    files.push(["e2e/global-setup.ts", live ? E2E_GLOBAL_SETUP_RETURNING_TS : E2E_GLOBAL_SETUP_TS]);
    files.push(["e2e/.gitignore", E2E_SIGN_IN_GITIGNORE]);
  }
  return files;
}

// The Playwright suite has its own package.json so the runtime image
// builds fast (no @playwright/test in the production install).  Run
// it from inside ./e2e with `npm install && npx playwright test`.  Every
// frontend shares the manifest; only the package name differs
// (`e2ePackageName`, `<system>-<deployable>-e2e`).
export function e2ePackageJson(packageName: string): string {
  return (
    JSON.stringify(
      {
        name: packageName,
        version: "0.0.0",
        type: "module",
        private: true,
        scripts: {
          test: "playwright test",
          "test:install": "playwright install --with-deps chromium",
        },
        devDependencies: {
          "@playwright/test": "1.64.1",
          "@types/node": "22.20.5",
          typescript: "6.0.3",
        },
      },
      null,
      2,
    ) + "\n"
  );
}

/** Phoenix/LiveView Playwright config — identical to the SPA harness
 *  except the default baseURL targets the Phoenix server (port 4000, the
 *  `elixir` platform's `defaultPort`) rather than the vite preview port.
 *  Still overridable via E2E_BASE_URL (the compose/CI port). */
export const PLAYWRIGHT_CONFIG_TS_PHOENIX = PLAYWRIGHT_CONFIG_TS.replace(
  "// Tests target a running web_app — typically the docker-compose\n// service on port 3001.  Override via E2E_BASE_URL.",
  "// Tests target a running Phoenix/LiveView server — typically the\n// docker-compose service on port 4000.  Override via E2E_BASE_URL.",
).replace('"http://localhost:3001"', '"http://localhost:4000"');

export const E2E_TSCONFIG_JSON =
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        types: ["node"],
      },
      include: ["**/*.ts", "../src/api/**/*.ts"],
    },
    null,
    2,
  ) + "\n";
