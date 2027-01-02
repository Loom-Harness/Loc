// Auto-generated.  Do not edit by hand.
import { t } from "../i18n";
import { classifySubmitFailure } from "./apply-server-errors";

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
