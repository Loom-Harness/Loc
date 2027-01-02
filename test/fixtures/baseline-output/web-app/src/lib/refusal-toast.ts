// Auto-generated.  Do not edit by hand.
import { createElement } from "react";
import { toast as sonnerToast } from "sonner";
import { classifySubmitFailure } from "./apply-server-errors";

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
  const failure = classifySubmitFailure(error);
  const message = failure.kind === "form" ? failure.message : bodyMessage(error);
  sonnerToast.error(createElement("span", { role: "alert", "data-testid": "refusal-toast" }, message), { id: "refusal", duration: 6000 });
}
