// The React pieces of a ui with public pages (`src/ir/plan/public-pages.ts`):
//
//   - `src/auth/AuthGate.tsx`  asks for sign-in before a closed page only, and
//                              keeps a public page up for a visitor;
//   - the `currentUser` binding of a file a visitor can have on screen, which is
//     null while nobody is signed in;
//   - `src/api/client.ts`      the kit client, which goes on reading as a visitor
//                              once the session is over (`withVisitorReads`).
//
// A ui without a public page has none of them: its gate stands around the app.

import { SIGN_IN_FAILED_PARAM } from "../../util/return-to.js";
import { sessionT, sessionTexts } from "../_frontend/auth-ui.js";
import { authGateMessage } from "../_walker/i18n-chrome.js";

/** The hook a file reads the session through, and its `currentUser` line: the
 *  signed-in user, or null in a file a visitor can have on screen.  The claims
 *  are typed loosely, so chained access stays type-clean. */
export function currentUserBinding(visitors: boolean): { hook: string; line: string } {
  return visitors
    ? {
        hook: "useOptionalSession",
        line: "  const currentUser = (useOptionalSession()?.user ?? null) as Record<string, any> | null;\n",
      }
    : {
        hook: "useSession",
        line: "  const currentUser = useSession().user as Record<string, any>;\n",
      };
}

/** `src/auth/AuthGate.tsx` of a ui with public pages.  `pages` is every routed
 *  page, the closed ones first (`pageAccess`). */
export function publicPagesAuthGateTsx(
  pages: readonly { readonly route: string; readonly open: boolean }[],
  opts: { i18n: boolean; tenantSwitch: boolean; routerPackage: string },
): string {
  const text = sessionTexts(opts.i18n, (call) => `{${call}}`);
  const failed = opts.i18n ? `{${sessionT("signInFailed")}}` : authGateMessage("signInFailed");
  const table = pages
    .map((p) => `  { path: ${JSON.stringify(p.route)}, open: ${p.open} },`)
    .join("\n");
  return `// Auto-generated.
import { type CSSProperties, type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { matchRoutes, useLocation } from "${opts.routerPackage}";
import { onSessionEnd } from "../api/client";
import { type SessionUser, fetchSession, signIn, signOut } from "./session";
${opts.i18n ? 'import { t } from "../i18n";\n' : ""}${opts.tenantSwitch ? 'import { keepTenantFor } from "../lib/tenant";\n' : ""}
interface Session {
  user: SessionUser;
  signOut: () => void;
}

const SessionContext = createContext<Session | null>(null);

/** The session, or null while nobody is signed in: for what a public page
 *  shows. */
export function useOptionalSession(): Session | null {
  return useContext(SessionContext);
}

/** The session of a page behind sign-in. */
export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used on a page behind sign-in");
  return ctx;
}

/** Every page of the app, and whether it shows without sign-in.  Of two that
 *  match an address equally well the first wins, so the closed ones stand first. */
const PAGES = [
${table}
];

/** Does the page at \`pathname\` show without sign-in?  The router's own ranking
 *  answers, so \`/notices/new\` is not taken for \`/notices/:id\`.  An address no
 *  page has needs sign-in. */
function isOpen(pathname: string): boolean {
  return matchRoutes(PAGES, pathname)?.at(-1)?.route.open === true;
}

type State =
  | { kind: "loading" }
  | { kind: "anon" }
  | { kind: "authed"; user: SessionUser };

/** Did the last sign-in fail?  The backend says so in the query of the page it
 *  comes back to; the mark is taken off the address, so a reload or the next
 *  sign-in does not carry it. */
function takeSignInFailure(): boolean {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(${JSON.stringify(SIGN_IN_FAILED_PARAM)})) return false;
  url.searchParams.delete(${JSON.stringify(SIGN_IN_FAILED_PARAM)});
  window.history.replaceState(window.history.state, "", url);
  return true;
}
const signInFailed = takeSignInFailure();

/** Asks for sign-in before a page that needs it, in place of the page and its
 *  frame, on the page's own address: signing in comes back to it.  A public page
 *  shows either way, once it is known whether somebody is signed in. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const { pathname } = useLocation();
  const queryClient = useQueryClient();

  useEffect(() => onSessionEnd(() => setState({ kind: "anon" })), []);

  useEffect(() => {
    let active = true;
    fetchSession()
      .then((user) => {${
        opts.tenantSwitch
          ? `
        if (user) keepTenantFor(String(user.id ?? ""));`
          : ""
      }
        if (active) setState(user ? { kind: "authed", user } : { kind: "anon" });
      })
      .catch(() => {
        if (active) setState({ kind: "anon" });
      });
    return () => {
      active = false;
    };
  }, []);

  // A public page outlives the session: what was read for the user who had it is
  // dropped, and what is on screen is read again for a visitor.
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (state.kind === "anon" && wasSignedIn.current) void queryClient.resetQueries();
    wasSignedIn.current = state.kind === "authed";
  }, [state, queryClient]);

  if (state.kind === "loading") {
    return <div style={centered}>${text.loading}</div>;
  }
  if (state.kind === "anon" && !isOpen(pathname)) {
    return (
      <div style={centered}>
        <div style={{ textAlign: "center" }}>
          <h1 style={{ marginBottom: 16 }}>${text.signIn}</h1>
          {signInFailed ? <p role="alert" style={{ marginBottom: 16 }}>${failed}</p> : null}
          <button type="button" style={primaryButton} onClick={signIn}>
            ${text.signIn}
          </button>
        </div>
      </div>
    );
  }
  return (
    <SessionContext.Provider value={state.kind === "authed" ? { user: state.user, signOut } : null}>
      {children}
    </SessionContext.Provider>
  );
}

const centered: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: "100vh",
};
const primaryButton: CSSProperties = {
  padding: "8px 20px",
  fontSize: 16,
  cursor: "pointer",
};
`;
}

/** The kit client of a ui with public pages: a read the api refused because the
 *  session is over is made once more, now by a visitor, and the api decides
 *  whether a visitor may.  A write is not: its caller meant it as the user who
 *  was signed in.  Each anchor must be present: a kit edit that moves one fails
 *  generation here. */
export function withVisitorReads(client: string): string {
  const edits: ReadonlyArray<readonly [string, string]> = [
    [
      '    ...(HAS_AUTH_UI ? { credentials: "include" as const } : {}),\n    headers: {\n      "content-type"',
      '    credentials: init?.credentials ?? "include",\n    headers: {\n      "content-type"',
    ],
    [
      "let refreshInFlight: Promise<boolean> | null = null;\n",
      "let refreshInFlight: Promise<boolean> | null = null;\n// The last renewal was refused, so the browser holds no session any more.\nlet sessionOver = false;\n",
    ],
    [
      "      .then(() => true)\n",
      "      .then(() => {\n        sessionOver = false;\n        return true;\n      })\n",
    ],
    [
      "        if (err instanceof ApiError && err.status === 401) for (const l of endListeners) l();\n",
      "        sessionOver = err instanceof ApiError && err.status === 401;\n        if (sessionOver) for (const l of endListeners) l();\n",
    ],
    [
      `      path !== "/auth/refresh" &&
      (await refreshSession())
    ) {
      return rawFetch(path, init);
    }
`,
      `      path !== "/auth/refresh"
    ) {
      if (await refreshSession()) return rawFetch(path, init);
      // A public page reads on as a visitor.  A write is not repeated: it was
      // meant as the user who was signed in.
      const reads = (init?.method ?? "GET") === "GET";
      if (sessionOver && reads && path !== "/auth/me") {
        return rawFetch(path, { ...init, credentials: "omit" });
      }
    }
`,
    ],
  ];
  let out = client;
  for (const [anchor, text] of edits) {
    if (!out.includes(anchor)) {
      throw new Error(`internal: the api client kit lost its anchor ${JSON.stringify(anchor)}`);
    }
    out = out.replace(anchor, () => text);
  }
  return out;
}
