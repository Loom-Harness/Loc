// `src/lib/read-failure.tsx` — what a read shows when it fails and no page arm
// covers it: the session probe behind the sign-in gate, and the options of an
// `X id` picker.  Both would otherwise pass a failure off as an answer (nobody
// is signed in, there is nothing to pick).
//
// Inline styles only, so the one file works under any design pack; a caller
// hands in the pack's classes.

import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { sourceText } from "../_i18n/source-text.js";
import { chromeKey, chromeMessage } from "../_walker/i18n-chrome.js";
import { R, tSlot } from "./react-symbols.js";

/** Where the module is emitted, and the component a page imports from it. */
export const READ_FAILURE_PATH = "src/lib/read-failure.tsx";

const chromeText = (name: string, i18n: boolean): string => {
  const text = JSON.stringify(sourceText(chromeKey(name), chromeMessage(name)));
  return i18n ? `${R.t}(${JSON.stringify(chromeKey(name))}, ${text})` : text;
};

export function reactLibReadFailureTsx(i18n: boolean): string {
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
${tSlot()}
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
  return failure.kind === "form" ? failure.message : ${chromeText("unreachable", i18n)};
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
        {${chromeText("tryAgain", i18n)}}
      </button>
    </p>
  );
}
`,
    "src/lib/read-failure.tsx",
  );
}
