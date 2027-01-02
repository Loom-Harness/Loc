// `src/auth/SignIn.tsx` — what a live app shows in place of a page that needs
// sign-in: the app's name, why the reader sees it, and the button.

import type { ExprIR, UiIR } from "../../ir/types/loom-ir.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { humanize } from "../../util/naming.js";
import { sessionT } from "../_frontend/auth-ui.js";
import { frameKeyPrefix } from "../_frontend/frame-key.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { authGateMessage } from "../_walker/i18n-chrome.js";
import { messageKey } from "../_walker/i18n-extract.js";
import { namedArgValue, positionalArgs } from "../_walker/shared/args.js";
import { R, tSlot } from "./react-symbols.js";

export const SIGN_IN_PATH = "src/auth/SignIn.tsx";

/** The primitives whose first argument is a text a reader takes for the app's name,
 *  and the role its catalog key carries. */
const TEXT_ROLES: Readonly<Record<string, string>> = {
  Anchor: "anchor",
  Heading: "heading",
  Text: "text",
};

/** The app's name as its banner shows it, with the catalog key it has there: the
 *  first text at the start of the ui's own frame.  Without one, the system's name. */
export function appName(ui: UiIR, system: string): { text: string; key?: string } {
  const frame = ui.frames?.find((f) => f.area.length === 0);
  const markup = frame?.markup;
  const banner = markup?.kind === "call" ? namedArgValue(markup, "banner") : undefined;
  const start =
    banner?.kind === "object" ? banner.fields.find((f) => f.name === "start")?.value : undefined;
  let found: { text: string; key?: string } | undefined;
  walkExprDeep(start, (e: ExprIR) => {
    if (found || e.kind !== "call") return;
    const role = TEXT_ROLES[e.name];
    const text = role === undefined ? undefined : positionalArgs(e)[0];
    if (role === undefined || text?.kind !== "literal" || text.lit !== "string" || !frame) return;
    found = { text: text.value, key: messageKey(frameKeyPrefix(ui, frame), role, text.value) };
  });
  return found ?? { text: humanize(system) };
}

export function signInTsx(name: { text: string; key?: string }, i18n: boolean): string {
  const words = (chrome: string): string =>
    i18n ? sessionT(chrome, R.t) : JSON.stringify(authGateMessage(chrome));
  const app =
    i18n && name.key !== undefined
      ? `${R.t}(${JSON.stringify(name.key)}, ${JSON.stringify(name.text)})`
      : JSON.stringify(name.text);
  return finalizeFrontendModule(
    `// Auto-generated.
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
${tSlot()}
import { signIn } from "./session";

/** Asks for sign-in, in place of a page that needs it.  The identity provider has
 *  the form. */
export function SignIn({ failed }: { failed: boolean }) {
  const label = ${words("signIn")};
  useEffect(() => {
    document.title = label;
  }, [label]);
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-sm" data-testid="sign-in-page">
        <CardContent className="flex flex-col gap-6 p-8 text-center">
          <div className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{${app}}</h1>
            {failed ? (
              <p role="alert" className="text-sm text-destructive">{${words("signInFailed")}}</p>
            ) : (
              <p className="text-sm text-muted-foreground">{${words("signInPrompt")}}</p>
            )}
          </div>
          <Button type="button" className="w-full" onClick={signIn}>{label}</Button>
        </CardContent>
      </Card>
    </main>
  );
}
`,
    SIGN_IN_PATH,
  );
}
