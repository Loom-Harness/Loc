// The React tenant switcher (`OrgSwitch {}`), emitted when the ui places one:
//
//   - `src/lib/tenant.ts`          the tab's chosen tenant (sessionStorage, so
//                                  it dies with the tab) and the headers the api
//                                  client adds for it;
//   - `src/components/OrgSwitch.tsx`  the switcher, over the two route hooks
//                                  `src/api/routes.ts` carries;
//   - `src/api/client.ts`          the kit client with those headers added to
//                                  every request (`withTenantHeaders`).
//
// The plan (which routes, which fields) is `src/ir/plan/tenant-switch.ts`, carried
// by the frontend contract.  Pack-independent: the controls are native ones.

import type { OrgSwitchFacts } from "../../ir/plan/org-switch.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import {
  ACCESS_REASON_HEADER,
  CURRENT_TENANT_HEADER,
  LINK_TENANT_PARAM,
} from "../../util/principal.js";
import { routeHookName } from "../_frontend/routes-module.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { tsImportSlot } from "../_imports/ts.js";
import { authSlot, oneHopRef, R, tSlot } from "./react-symbols.js";

export const REACT_TENANT_LIB_PATH = "src/lib/tenant.ts";
export const REACT_ORG_SWITCH_PATH = "src/components/OrgSwitch.tsx";

export function renderTenantModule(facts: OrgSwitchFacts): string {
  const tenantless = facts.tenantlessPaths.map((p) =>
    p.startsWith(API_BASE_PATH) ? p.slice(API_BASE_PATH.length) : p,
  );
  return `// Auto-generated.  Do not edit by hand.
import { useSyncExternalStore } from "react";

/** The tenant this tab works in; \`reason\` is set only for a tenant entered
 *  without a membership (support access). */
export interface TenantChoice {
  tenant: string;
  label: string;
  reason?: string;
}

// Per tab: sessionStorage is not shared between tabs and ends with the tab.
const KEY = "tab-tenant";
const USER_KEY = "tab-tenant-user";

function read(): TenantChoice | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as TenantChoice) : null;
  } catch {
    return null;
  }
}

let current: TenantChoice | null = read();
const listeners = new Set<() => void>();

export function chooseTenant(choice: TenantChoice | null): void {
  current = choice;
  try {
    if (choice) sessionStorage.setItem(KEY, JSON.stringify(choice));
    else sessionStorage.removeItem(KEY);
  } catch {
    // A browser that refuses storage keeps the choice for this page load.
  }
  for (const l of listeners) l();
}

/** Drop the choice when someone else signed in on this tab.  A signed-out tab
 *  keeps it, so the same person comes back to the tenant they left. */
export function keepTenantFor(user: string): void {
  try {
    const before = sessionStorage.getItem(USER_KEY);
    sessionStorage.setItem(USER_KEY, user);
    if (before !== null && before !== user) chooseTenant(null);
  } catch {
    // Without storage the choice did not outlive the page load.
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTenantChoice(): TenantChoice | null {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

// Requests that name no tenant: the sign-in routes and the switcher's sources.
const TENANTLESS: readonly string[] = ${JSON.stringify(tenantless)};

/** A link to a route a browser follows with no header of ours: the tab's
 *  tenant rides in the query string. */
export function tenantHref(url: string): string {
  if (!current) return url;
  const sep = url.includes("?") ? "&" : "?";
  return \`\${url}\${sep}${LINK_TENANT_PARAM}=\${encodeURIComponent(current.tenant)}\`;
}

/** The headers a request to \`path\` carries for the tab's tenant. */
export function tenantHeaders(path: string): Record<string, string> {
  const bare = path.split("?")[0] ?? path;
  if (!current || bare.startsWith("/auth/") || TENANTLESS.includes(bare)) return {};
  return {
    ${JSON.stringify(CURRENT_TENANT_HEADER)}: current.tenant,
    ...(current.reason ? { ${JSON.stringify(ACCESS_REASON_HEADER)}: current.reason } : {}),
  };
}
`;
}

/** The kit client with the tab's tenant headers on every request.  Each anchor
 *  must be present: a kit edit that moves one fails generation here rather than
 *  dropping the header silently. */
export function withTenantHeaders(client: string): string {
  const insert = (src: string, anchor: string, text: string): string => {
    if (!src.includes(anchor)) {
      throw new Error(`internal: the api client kit lost its anchor ${JSON.stringify(anchor)}`);
    }
    return src.replace(anchor, text);
  };
  const json = "      ...(init?.headers ?? {}),\n";
  let out = insert(client, json, `      ...tenantHeaders(path),\n${json}`);
  const upload = '      ...(localeHeader ? { "accept-language": localeHeader() } : {}),\n    },\n';
  out = insert(
    out,
    upload,
    '      ...(localeHeader ? { "accept-language": localeHeader() } : {}),\n      ...tenantHeaders(path),\n    },\n',
  );
  return `import { tenantHeaders } from "../lib/tenant";\n${out}`;
}

/** `visitors`: the ui has public pages, so the switcher can be on screen with
 *  nobody signed in; it then renders nothing and reads nothing. */
export function renderOrgSwitchModule(
  facts: OrgSwitchFacts,
  i18nEnabled: boolean,
  visitors = false,
): string {
  const text = (name: string, english: string): string =>
    i18nEnabled ? `{${R.t}("chrome.${name}", ${JSON.stringify(english)})}` : english;
  const attr = (name: string, english: string): string =>
    i18nEnabled
      ? `{${R.t}("chrome.${name}", ${JSON.stringify(english)})}`
      : JSON.stringify(english);
  const mine = oneHopRef("../api/routes", routeHookName(facts.mine));
  const others = oneHopRef("../api/routes", routeHookName(facts.others));
  const label = facts.registryLabelField;
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
${tSlot()}
${tsImportSlot("~/src/api/routes")}
import { chooseTenant, type TenantChoice, useTenantChoice } from "../lib/tenant";
${authSlot()}

const BUTTON = "block w-full rounded px-2 py-1 text-left hover:bg-accent";

${
  visitors
    ? `/** Nobody signed in has no tenant to switch. */
export function OrgSwitch() {
  return ${R.useOptionalSession}() ? <SignedInOrgSwitch /> : null;
}

`
    : ""
}/** The tenant switcher.  "Your tenants" enters with no reason; "Support access"
 *  lists tenants the caller can read but holds no membership in, asks why, and
 *  the reason is sent with every request until the tab leaves that tenant.
 *  Renders nothing for a caller with one tenant and no other to enter. */
${visitors ? "function SignedInOrgSwitch" : "export function OrgSwitch"}() {
  const choice = useTenantChoice();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState<{ tenant: string; label: string } | null>(null);
  const [reason, setReason] = useState("");
  const memberships = ${mine}();
  const everyone = ${others}();
  const found = ${others}(search || undefined);
  const rows = memberships.data ?? [];
  const mineIds = new Set(rows.map((m) => String(m.tenant)));
  const support = (found.data?.items ?? []).filter((o) => !mineIds.has(String(o.id)));
  // A tenant outside \`mine\`: the registry answers more rows than memberships.
  const hasSupport = (everyone.data?.total ?? 0) > mineIds.size;
  if (mineIds.size < 2 && !hasSupport && !choice) return null;

  function enter(next: TenantChoice) {
    chooseTenant(next);
    setOpen(false);
    setAsking(null);
    setReason("");
    setSearch("");
    // Every live view was read in the tenant left behind.
    void queryClient.resetQueries();
  }

  return (
    <div className="app-org-switch relative text-sm" data-testid="org-switch">
      <button
        type="button"
        className="rounded border px-2 py-1"
        data-testid="org-switch-current"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {choice ? choice.label : ${i18nEnabled ? `${R.t}("chrome.switchTenant", "Switch tenant")` : `"Switch tenant"`}}
        {choice?.reason ? <span data-testid="org-switch-reason-shown"> ({choice.reason})</span> : null}
      </button>
      {open ? (
        <div
          className="absolute right-0 z-50 mt-1 w-72 rounded border bg-background p-2 shadow"
          data-testid="org-switch-panel"
        >
          <p className="font-medium">${text("yourTenants", "Your tenants")}</p>
          {rows.map((m) => (
            <button
              key={String(m.tenant)}
              type="button"
              className={BUTTON}
              data-testid="org-switch-mine"
              aria-current={choice?.tenant === String(m.tenant) ? "true" : undefined}
              onClick={() => enter({ tenant: String(m.tenant), label: m.name ?? String(m.tenant) })}
            >
              {m.name ?? String(m.tenant)} <span className="opacity-60">{m.role}</span>
            </button>
          ))}
          {hasSupport ? (
            <div data-testid="org-switch-support">
              <p className="mt-2 font-medium">${text("supportAccess", "Support access")}</p>
              <input
                className="w-full rounded border px-2 py-1"
                data-testid="org-switch-search"
                aria-label=${attr("searchTenants", "Search tenants")}
                placeholder=${attr("searchTenants", "Search tenants")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {support.map((o) => (
                <button
                  key={String(o.id)}
                  type="button"
                  className={BUTTON}
                  data-testid="org-switch-other"
                  onClick={() => setAsking({ tenant: String(o.id), label: String(o.${label} ?? o.id) })}
                >
                  {String(o.${label} ?? o.id)}
                </button>
              ))}
            </div>
          ) : null}
          {asking ? (
            <form
              className="mt-2 space-y-1"
              onSubmit={(e) => {
                e.preventDefault();
                const why = reason.trim();
                if (why) enter({ ...asking, reason: why });
              }}
            >
              <label className="block">
                <span>{asking.label}</span>
                <input
                  className="w-full rounded border px-2 py-1"
                  data-testid="org-switch-reason"
                  aria-label=${attr("accessReason", "Access reason")}
                  placeholder=${attr("accessReason", "Access reason")}
                  value={reason}
                  // The reason travels in a header: printable ASCII only.
                  onChange={(e) => setReason(e.target.value.replace(/[^\\x20-\\x7e]/g, ""))}
                  maxLength={200}
                  required
                />
              </label>
              <button type="submit" className="rounded border px-2 py-1" data-testid="org-switch-enter">
                ${text("enterTenant", "Enter")}
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
`,
    "src/components/OrgSwitch.tsx",
  );
}
