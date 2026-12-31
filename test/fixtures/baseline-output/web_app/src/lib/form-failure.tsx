// Auto-generated.  Do not edit by hand.
import { Link } from "react-router";
import { fieldErrorText } from "./field-error";
import { t } from "../i18n";

/** Why a form was not sent when the reason is a value it was given and does not
 *  ask for, which no field can show. */
export function givenFieldError(errors: object, given: Record<string, string>): string | undefined {
  const textOf = (error: unknown): string | undefined => {
    if (!error || typeof error !== "object") return undefined;
    const own = "message" in error ? fieldErrorText(error) : undefined;
    return own ?? Object.values(error).map(textOf).find((text) => text !== undefined);
  };
  for (const [name, label] of Object.entries(given)) {
    const text = textOf((errors as Record<string, unknown>)[name]);
    if (text) return `${label}: ${text}`;
  }
  return undefined;
}

export function FormFailure({ error, testid, href }: { error?: { message?: string }; testid: string; href?: string }) {
  if (!error?.message) return null;
  return (
    <p role="alert" data-testid={testid} style={{ color: "#c92a2a", margin: 0 }}>
      {error.message}
      {href === undefined ? null : (
        <>
          {" "}
          <Link to={href} data-testid={`${testid}-open`} style={{ textDecoration: "underline" }}>
            {t("chrome.earlierOpen", "Open")}
          </Link>
        </>
      )}
    </p>
  );
}
