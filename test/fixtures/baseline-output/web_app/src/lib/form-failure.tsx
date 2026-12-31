// Auto-generated.  Do not edit by hand.
import { Link } from "react-router";
import { t } from "../i18n";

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
