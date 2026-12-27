// Auto-generated.  Do not edit by hand.
import { t } from "../i18n";
import { classifySubmitFailure } from "./apply-server-errors";

/** The HTTP status a failed call carries; none when it got no answer. */
function statusOf(error: unknown): number | undefined {
  const status = error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" && status !== 0 ? status : undefined;
}

/** The server did not do its part: no answer at all, or a 5xx, its own or a
 *  proxy's.  A 4xx is an answer about the request. */
export function isServerFailure(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500;
}

/** The sentence for a failed read: a refused submit's, by the same rule. */
function readFailureText(error: unknown): string {
  const failure = classifySubmitFailure(error);
  return failure.kind === "form" ? failure.message : t("chrome.unreachable", "Could not reach the server. Try again.");
}

/** A failed read, said in words, with a way to ask again. */
export function ReadFailure({ error, onRetry, className, testid }: {
  error: unknown;
  onRetry: () => void;
  className?: string;
  testid?: string;
}) {
  return (
    <p role="alert" className={className} data-testid={testid}>
      {readFailureText(error)}{" "}
      <button type="button" style={{ textDecoration: "underline", cursor: "pointer" }} onClick={onRetry}>
        {t("chrome.tryAgain", "Try again")}
      </button>
    </p>
  );
}
