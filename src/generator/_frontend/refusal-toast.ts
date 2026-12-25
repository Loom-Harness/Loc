// The runtime half of the refused-button rule (`submit-failure.ts`): the
// `lib/refusal-toast.ts` module every web frontend ships.  A delete or an action
// button has no form to hold a refusal's message, so the page calls
// `showRefusalToast(error)` from the rejection handler of its mutation.
//
// The toast is plain DOM appended to `document.body`, not a framework component
// or a design-pack widget: every pack on every framework shows the same visible
// element (`role="alert"`, test id `refusal-toast`), and no page needs a host
// element mounted for it.  Its text is the form message the framework's own
// `classifySubmitFailure` decides; a 422 that carries field errors has no form
// to place them on, so the body's `detail` / `title` (else its first error) is
// the text.

import { REFUSAL_TOAST_TESTID } from "./submit-failure.js";

/** Where a web frontend emits the module, relative to its source root. */
export const REFUSAL_TOAST_PATH = "src/lib/refusal-toast.ts";

/** `lib/refusal-toast.ts`.  `classifierModule` is the sibling module that
 *  exports the framework's `classifySubmitFailure` (`./apply-server-errors`,
 *  `./form`, `./forms.svelte`, `./server-errors`). */
export function refusalToastTs(classifierModule: string): string {
  return `// Auto-generated.  Do not edit by hand.
import { classifySubmitFailure } from ${JSON.stringify(classifierModule)};

const TOAST_MS = 6000;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

/** The text of a refusal that carries field errors: a button has no field to
 *  place them on, so the body's own sentence is shown. */
function bodyMessage(error: unknown): string {
  const failure = (error && typeof error === "object" ? error : {}) as { body?: unknown; error?: unknown };
  const answer = failure.body !== undefined ? failure.body : failure.error;
  const problem = (answer && typeof answer === "object" ? answer : {}) as {
    detail?: unknown;
    title?: unknown;
    errors?: { message?: unknown }[];
  };
  if (typeof problem.detail === "string" && problem.detail) return problem.detail;
  if (typeof problem.title === "string" && problem.title) return problem.title;
  const first = Array.isArray(problem.errors) ? problem.errors[0]?.message : undefined;
  return typeof first === "string" ? first : "";
}

/** Show a refused delete / action button's message in a toast.  The page stays
 *  as it was; the rejection is handled here, so it never reaches the app-wide
 *  crash banner. */
export function showRefusalToast(error: unknown): void {
  if (typeof document === "undefined") return;
  const failure = classifySubmitFailure(error);
  const message = failure.kind === "form" ? failure.message : bodyMessage(error);
  for (const stale of Array.from(document.querySelectorAll(${JSON.stringify(`[data-testid="${REFUSAL_TOAST_TESTID}"]`)}))) stale.remove();
  clearTimeout(hideTimer);
  const toast = document.createElement("div");
  toast.setAttribute("role", "alert");
  toast.setAttribute("data-testid", ${JSON.stringify(REFUSAL_TOAST_TESTID)});
  toast.textContent = message;
  Object.assign(toast.style, {
    position: "fixed",
    right: "16px",
    bottom: "16px",
    zIndex: "2147483647",
    maxWidth: "min(420px, calc(100vw - 32px))",
    padding: "10px 14px",
    borderRadius: "6px",
    background: "#c92a2a",
    color: "#fff",
    font: "14px/1.4 system-ui, sans-serif",
    boxShadow: "0 4px 12px rgba(0,0,0,0.25)",
  });
  document.body.appendChild(toast);
  hideTimer = setTimeout(() => toast.remove(), TOAST_MS);
}
`;
}
