// Auto-generated.  Do not edit by hand.
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { t } from "../i18n";

export function FormFailure({ error, testid, href }: { error?: { message?: string; say?: () => string }; testid: string; href?: string }) {
  const shown = useRef<HTMLParagraphElement>(null);
  // The submit button is disabled while the form is sent and loses the focus.  It
  // goes to the reason, inside the form; an input that kept it keeps it.
  useEffect(() => {
    const { activeElement, body } = document;
    if (error?.message && (activeElement === null || activeElement === body)) shown.current?.focus();
  }, [error?.message]);
  if (!error?.message) return null;
  return (
    <p ref={shown} tabIndex={-1} role="alert" data-testid={testid} style={{ color: "#c92a2a", margin: 0, outline: "none" }}>
      {error.say?.() ?? error.message}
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
