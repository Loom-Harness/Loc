// The generated Playwright suite of a signed-in app, when several frontends
// share one backend.  Compose then sets no OIDC_POST_LOGIN_REDIRECT, so the
// login has to name the app it returns to, and each suite has to open its own
// app.  The generated setup runs here against a stub browser, and the login it
// opens is read by the backend's own rule over the generated compose file.  The
// real login runs in `test/e2e/e2e.test.ts`, which no pull request runs.

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  isAcceptableReturnTo,
  parseReturnOrigins,
  RETURN_ORIGINS_ENV,
  RETURN_TO_PARAM,
} from "../../../src/util/return-to.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SHOWCASE = path.resolve(__dirname, "../../../examples/showcase.ddd");

/** The showcase's frontends, all on one api, and the ports they publish. */
const PORTS = { "console-web": 3001, "ops-web": 3002, "admin-web": 3003 };

/** The exports of a generated e2e module, with `@playwright/test` stubbed. */
function load(source: string, playwright: object): Record<string, unknown> {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports: Record<string, unknown> = {};
  const require = (name: string): unknown =>
    name === "@playwright/test" ? playwright : process.getBuiltinModule(name);
  new Function("exports", "require", "process", outputText)(exports, require, { env: {} });
  return exports;
}

/** The addresses the setup opens, on an app whose api answers at `api`. */
async function openedBy(setup: string, baseURL: string, api: string): Promise<string[]> {
  const opened: string[] = [];
  const field = { waitFor: async () => {}, fill: async () => {}, click: async () => {} };
  const page = {
    waitForResponse: async () => ({ url: () => `${api}/auth/me` }),
    goto: async (url: string) => void opened.push(url),
    locator: () => field,
    url: () => baseURL,
    waitForURL: async () => {},
    request: { get: async () => ({ ok: () => true, json: async () => ({ id: "demo" }) }) },
    context: () => ({ storageState: async () => {} }),
  };
  const chromium = { launch: async () => ({ newPage: async () => page, close: async () => {} }) };
  const run = load(setup, { chromium }).default as (config: unknown) => Promise<void>;
  await run({ projects: [{ use: { baseURL, storageState: "state.json" } }] });
  return opened;
}

describe("the generated Playwright suites of frontends that share a backend", () => {
  it("open their own app and return to it from the login", async () => {
    const files = await generateSystemFiles(fs.readFileSync(SHOWCASE, "utf8"));
    const compose = files.get("docker-compose.yml")!;
    const origins = new RegExp(`${RETURN_ORIGINS_ENV}: "([^"]*)"`).exec(compose)?.[1];
    // The case under test: no single app to return to by default.
    expect(/^\s*OIDC_POST_LOGIN_REDIRECT:/m.test(compose)).toBe(false);

    for (const [slug, port] of Object.entries(PORTS)) {
      const config = load(files.get(`${slug}/e2e/playwright.config.ts`)!, {
        defineConfig: (c: unknown) => c,
        devices: {},
      }).default as { use: { baseURL: string } };
      const { baseURL } = config.use;
      expect(baseURL, slug).toBe(`http://localhost:${port}`);

      const setup = files.get(`${slug}/e2e/global-setup.ts`)!;
      const login = new URL((await openedBy(setup, baseURL, "http://localhost:3000/api"))[1]!);
      expect(login.origin + login.pathname, slug).toBe("http://localhost:3000/api/auth/login");
      const returnTo = login.searchParams.get(RETURN_TO_PARAM) ?? "";
      expect(returnTo, slug).toBe(`${baseURL}/`);
      expect(isAcceptableReturnTo(returnTo, parseReturnOrigins(origins)), slug).toBe(true);
    }
  });
});
