// Feliz UI auth-gate runtime smoke — drives a gated app (a page carrying
// `requires currentUser.role == "admin"`) in headless Chromium, stubbing the
// backend `/api/auth/me` session probe so BOTH gate branches run for real:
//   • admin claims  → the gated page renders its body (the `Some currentUser
//                      when <gate>` arm + the Thoth claims decode both executed)
//   • viewer claims → the gated page renders `forbiddenView` (the `| _ ->` arm)
// This is the client mirror of the backend 403, proven end-to-end (not just at
// compile time).  The menu entry of the gated page hides by the same gate, and
// an ungated page reads the claim as a value.  Pure client-side: the stub is
// Playwright request interception, no backend.
import { chromium } from "playwright";

const URL = process.env.SMOKE_URL ?? "http://localhost:4176/";
const launchOpts = process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM } : {};
// A gated element appears only after the claims probe resolves AND Fable
// re-renders.  Every `waitFor` below is gated on the concrete stubbed RESPONSE
// first (see `navAndAwait`), so the element wait is only ever the render tick;
// the generous ceiling is a backstop against a slow CI runner.
const WAIT = { timeout: 30000 };
const browser = await chromium.launch(launchOpts);
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

// Navigate, then block until the stubbed API responses that GATE the assertion
// have actually come back — the `waitForResponse` promise is armed BEFORE the
// goto that triggers it, so there is no race window.  This turns the smoke from
// "poll for the page and hope it shows up in 10s" into "wait for the exact
// network round-trips the gated UI depends on, then assert".
async function navAndAwait(path, ...responseGlobs) {
  const pending = responseGlobs.map((glob) => page.waitForResponse(glob, WAIT));
  await page.goto(`${URL}${path.replace(/^\//, "")}`, { waitUntil: "networkidle" });
  await Promise.all(pending);
}

// The session probe (`Http.get "/api/auth/me"`) — answer it with a JSON claims
// body so the Thoth decoder resolves.  `role` is swapped between the runs.
let role = "admin";
await page.route("**/api/auth/me", (route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ id: "u1", role }),
  }),
);

/** The gated page's entry in the app menu. */
const adminLink = () => page.getByRole("navigation").getByRole("link", { name: "Admin" });

async function main() {
  // 1) Admin claims → the gated page renders its real body.  The initial load
  //    fires the `/api/auth/me` claims probe; wait for it before asserting.
  role = "admin";
  await navAndAwait("/admin", "**/api/auth/me");
  await page.getByRole("heading", { name: "Admin Console" }).waitFor(WAIT);

  await adminLink().waitFor(WAIT);

  // 2) Admin claims → an ungated page reads the claim as a value.  A path nav is
  //    a full document load, so the claims probe re-fires (still admin).
  await navAndAwait("/account", "**/api/auth/me");
  await page.getByText("Role: admin").waitFor(WAIT);
  await page.getByText("may activate").waitFor(WAIT);

  // 3) Viewer claims → the SAME gated page renders the Forbidden fallback, and
  //    its menu entry is gone.  The probe re-fires with the new role, so wait for
  //    THAT response before asserting.
  role = "viewer";
  await navAndAwait("/admin", "**/api/auth/me");
  await page.getByRole("heading", { name: "Forbidden" }).waitFor(WAIT);
  if (await page.getByRole("heading", { name: "Admin Console" }).isVisible()) {
    throw new Error("viewer role should NOT see the gated Admin Console body");
  }
  await navAndAwait("/account", "**/api/auth/me");
  await page.getByText("Role: viewer").waitFor(WAIT);
  await page.getByText("may only look").waitFor(WAIT);
  if ((await adminLink().count()) > 0) {
    throw new Error("viewer role should NOT see the gated page in the menu");
  }

  if (errors.length > 0) throw new Error(`page errors:\n${errors.join("\n")}`);
  console.log(
    "AUTH-GATE SMOKE OK — admin sees the gated page + its menu entry; viewer gets forbiddenView + no entry",
  );
}

try {
  await main();
  await browser.close();
  process.exit(0);
} catch (e) {
  console.error("AUTH-GATE SMOKE FAILED:", e.message);
  // The page's own errors, which the end-of-run check never reaches when
  // the failure is a timeout — the normal shape when nothing rendered.
  if (errors.length > 0) console.error("  page errors:\n   ", errors.join("\n    "));
  await browser.close();
  process.exit(1);
}
