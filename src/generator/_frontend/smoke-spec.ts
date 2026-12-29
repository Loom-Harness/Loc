// Route-driven Playwright smoke spec — framework-neutral (navigates
// param-less page routes and asserts the URL); shared by the React,
// Svelte, and Vue frontends.  Extracted from src/generator/react/index.ts.

import type { UiIR } from "../../ir/types/loom-ir.js";
import { type PageNameCtx, pageEmitName } from "../../ir/util/page-kind.js";
import { refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { finalizeFrontendModule } from "./ts-frontend-symbols.js";

/** The spec's own helper of a suite that watches the calls of a page.  Only an
 *  answer of the backend itself counts (its errors are JSON): a preview server
 *  with no backend behind it answers a page of its own.  A 403 may be right for
 *  the user of the suite, and an open event stream never ends. */
const FAILED_CALLS = `
/** Reads the api calls of the page that were refused as signed out or failed,
 *  once none is under way. */
function failedCalls(page: ${refType(tsNamed("@playwright/test", "Page"))}): () => Promise<string[]> {
  const failed: string[] = [];
  let open = 0;
  const counts = (r: ${refType(tsNamed("@playwright/test", "Request"))}) =>
    r.resourceType() !== "eventsource" && /\\/api\\/(?!auth\\/)/.test(new URL(r.url()).pathname);
  page.on("request", (r) => {
    if (counts(r)) open += 1;
  });
  page.on("requestfailed", (r) => {
    if (counts(r)) open -= 1;
  });
  page.on("requestfinished", (r) => {
    if (counts(r)) open -= 1;
  });
  page.on("response", (r) => {
    const refused = r.status() === 401 || r.status() >= 500;
    const own = (r.headers()["content-type"] ?? "").includes("json");
    if (refused && own && counts(r.request()))
      failed.push(\`\${r.status()} \${r.request().method()} \${new URL(r.url()).pathname}\`);
  });
  return async () => {
    await expect.poll(() => open).toBe(0);
    return failed;
  };
}
`;

/** Auto-generated minimal Playwright smoke: every param-less page this
 *  ui declares navigates and loads.  Driven by route (not by importing
 *  the page objects) so it stays correct regardless of how the ui's
 *  pages map onto page-object files.  Richer per-page scenarios live
 *  in the page objects under e2e/pages/ and the generated
 *  `*.ui.spec.ts`.
 *
 *  WHAT "LOADS" HAS TO MEAN.  `toHaveURL(<the route it just navigated to>)`
 *  alone restates `page.goto`'s own input and cannot fail on anything the app
 *  did, up to and including rendering nothing.  A pack whose shell throws on
 *  mount (e.g. a CJS default import handed to React as a module object) ships
 *  a blank error boundary through that check, through `tsc --noEmit`, and
 *  through `vite build`.
 *
 *  So each case also asserts the app did not crash into its own error
 *  boundary.  `app-error` is the testid every JSX/SFC pack's app-shell puts on
 *  that boundary, which makes it a hook the generator already owns rather than
 *  a new convention.  `toHaveCount(0)` is deliberately a no-op on a target
 *  whose shell has no such boundary (Feliz / Flutter / HEEx) — the uncaught-
 *  error trap in `fixtures.ts` is what covers those.
 *
 *  Routed pages are lazy chunks, so before the error-boundary check each case
 *  first waits for the `route-loading` Suspense fallback (the React shells'
 *  testid) to be gone — otherwise the check would run against the loader,
 *  before the page module had even executed.  On a target that renders no such
 *  fallback (vue-router and Angular resolve the chunk before rendering the
 *  route) the wait is a no-op.
 *
 *  A signed-in suite (`signIn`, see `e2eSignsIn`) renders every route behind
 *  the session guard, whose Sign in screen is neither the error boundary nor a
 *  loader — so without more, each case would pass on the Sign in screen.  Each
 *  case then also asserts the app's own session probe (`…/auth/me`) answered a
 *  principal, which holds only when the saved session reached the backend. */
export function smokeSpec(
  ui: UiIR,
  nameCtx: PageNameCtx,
  signIn = false,
  /** Each case also fails on an api call of its page that the backend refused as
   *  signed out or failed on: the error is on the page, not in the boundary. */
  watchesCalls = false,
): string {
  const session = signIn
    ? {
        before:
          "  // The app's session probe answers a principal: the suite is signed in.\n" +
          "  const me = page.waitForResponse((r) => /\\/auth\\/me(?:\\?.*)?$/.test(new URL(r.url()).pathname));\n",
        after:
          "  expect((await me).status()).toBe(200);\n" +
          "  expect(await (await me).json()).not.toBeNull();\n",
      }
    : { before: "", after: "" };
  const calls = watchesCalls
    ? {
        helper: FAILED_CALLS,
        before: "  const failed = failedCalls(page);\n",
        after:
          "  // The backend answered every call of the page.\n" +
          "  expect(await failed()).toEqual([]);\n",
      }
    : { helper: "", before: "", after: "" };
  // Auto-generated minimal Playwright smoke: every param-less page this
  // ui declares navigates and loads.  Driven by route (not by importing
  // the page objects) so it stays correct regardless of how the ui's
  // pages map onto page-object files — a custom-page ui emits
  // `pages/<page>.ts` (class `<Page>Page`), a scaffold ui emits
  // `pages/<aggregate>.ts` (class `<Agg>ListPage`), and a ui covers only
  // the aggregates it actually shows.  A per-served-aggregate
  // `import { <Agg>ListPage } from "./pages/<agg>"` assumes the scaffold shape
  // for every served aggregate and breaks (module-not-found → Playwright "No
  // tests found" → non-zero exit) on any ui with custom or partial pages.
  // Richer per-page scenarios live in the page objects
  // under e2e/pages/ and the generated `*.ui.spec.ts`.
  const cases: string[] = [];
  for (const page of ui.pages) {
    // Parameterised routes (`/x/:id`) need a seeded entity — out of scope
    // for a smoke; they're exercised by the per-page specs.
    if (page.params.length > 0) continue;
    const route = page.route;
    if (!route || route.includes(":")) continue;
    const routeRe = `${route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    cases.push(
      // Title uses the aggregate-qualified emit name (`OrderList`), not the
      // scaffold's role-scoped page name (`List`) — stable + unique.
      `test(${JSON.stringify(`${pageEmitName(page, nameCtx)} loads`)}, async ({ page }) => {\n` +
        session.before +
        calls.before +
        `  await page.goto(${JSON.stringify(route)});\n` +
        session.after +
        `  await expect(page).toHaveURL(new RegExp(${JSON.stringify(routeRe)}));\n` +
        `  // The route's lazy page chunk has loaded (its Suspense fallback is gone).\n` +
        `  await expect(page.getByTestId("route-loading")).toHaveCount(0);\n` +
        `  // The app mounted rather than crashing into its root error boundary.\n` +
        `  await expect(page.getByTestId("app-error")).toHaveCount(0);\n` +
        calls.after +
        `});`,
    );
  }
  // A ui made up entirely of parameterised pages would otherwise produce a
  // spec with zero tests — which Playwright reports as "No tests found"
  // and exits non-zero.  Fall back to loading the SPA root.
  if (cases.length === 0) {
    cases.push(
      `test("app root loads", async ({ page }) => {\n` +
        session.before +
        calls.before +
        `  await page.goto("/");\n` +
        session.after +
        `  await expect(page.locator("body")).toBeVisible();\n` +
        `  await expect(page.getByTestId("route-loading")).toHaveCount(0);\n` +
        `  await expect(page.getByTestId("app-error")).toHaveCount(0);\n` +
        calls.after +
        `});`,
    );
  }
  return finalizeFrontendModule(
    `// Auto-generated smoke spec.
${tsImportSlot("@playwright/test")}
import { test, expect } from "./fixtures";
${calls.helper}
${cases.join("\n\n")}
`,
    "e2e/smoke.spec.ts",
  );
}
