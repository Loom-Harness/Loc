// Auto-generated.  Do not edit by hand.
import { classifySubmitFailure } from "./apply-server-errors";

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
  for (const stale of Array.from(document.querySelectorAll("[data-testid=\"refusal-toast\"]"))) stale.remove();
  clearTimeout(hideTimer);
  const toast = document.createElement("div");
  toast.setAttribute("role", "alert");
  toast.setAttribute("data-testid", "refusal-toast");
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
