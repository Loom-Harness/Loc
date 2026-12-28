// ---------------------------------------------------------------------------
// The importable symbols a React page, component or store file names, as
// `ref()` markers: `finalizeFrontendModule` spells them and derives their
// imports.  A project module is named from the project root, wherever the file
// that uses it lives.
// ---------------------------------------------------------------------------

import { kebabFile, snake } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { ROUTER_PACKAGE } from "../_packs/stack-runtime.js";
import { storeHookName } from "../_walker/js-target-helpers.js";
import type { ImportMap } from "../_walker/walker-core.js";

const AUTH_GATE = "~/src/auth/AuthGate";
const PAGE_PER_PATH = "~/src/lib/page-per-path";
const ROUTE_PARAMS = "~/src/lib/route-params";
const ZUSTAND_MIDDLEWARE = "zustand/middleware";
const SHELL_HOOKS = ["useState", "useEffect", "useMemo"] as const;

const named = (module: string, name: string): string => ref(tsNamed(module, name));

export const R = {
  useState: named("react", "useState"),
  useEffect: named("react", "useEffect"),
  useMemo: named("react", "useMemo"),
  ReactNode: refType(tsNamed("react", "ReactNode")),
  useParams: named(ROUTER_PACKAGE, "useParams"),
  /** The router's own `useNavigate`, which a frozen pack's page calls. */
  useRouterNavigate: named(ROUTER_PACKAGE, "useNavigate"),
  /** The `useNavigate` of a live page: it ends with the user's visit. */
  useVisitNavigate: named(PAGE_PER_PATH, "useNavigate"),
  useSession: named(AUTH_GATE, "useSession"),
  useOptionalSession: named(AUTH_GATE, "useOptionalSession"),
  create: named("zustand", "create"),
  persist: named(ZUSTAND_MIDDLEWARE, "persist"),
  createJSONStorage: named(ZUSTAND_MIDDLEWARE, "createJSONStorage"),
};

/** A reader of the route-params module, or its not-found region. */
export const routeParamRef = (name: string): string => named(ROUTE_PARAMS, name);

/** `name` from a project module the walker names from one hop under `src/`
 *  (`../api/order`). */
export const oneHopRef = (from: string, name: string): string => named(rootModule(from), name);

/** A store's hook. */
export const storeHookRef = (store: string): string =>
  oneHopRef(`../stores/${kebabFile(snake(store))}`, storeHookName(store));

const rootModule = (from: string): string =>
  from.startsWith("../") ? `~/src/${from.slice(3)}` : from;

/** A store module's own lines: zustand's `create`, then its middleware. */
export const zustandSlots = (): string[] => [
  tsImportSlot("zustand"),
  tsImportSlot(ZUSTAND_MIDDLEWARE, { order: ["persist"] }),
];
export const authSlot = (): string => tsImportSlot(AUTH_GATE);
/** The session effects an `action` body calls (`signOut()`, `signIn()`), which
 *  its statements spell as bare calls. */
export const sessionSlot = (called: Iterable<string>): string => {
  const plain = [...called].sort();
  return tsImportSlot("~/src/auth/session", { order: plain, plain });
};
export const visitSlot = (): string => tsImportSlot(PAGE_PER_PATH);
export const routeParamsSlot = (): string =>
  tsImportSlot(ROUTE_PARAMS, { order: ["RouteNotFound"] });
export const reactTypeSlot = (): string =>
  tsImportSlot("react", { order: ["ReactNode"], exclusive: true });

export const routerSlot = (linked: boolean): string =>
  tsImportSlot(ROUTER_PACKAGE, {
    order: ["useParams", "useNavigate", "Link"],
    plain: linked ? ["Link as RouterLink"] : [],
  });

/** The react line: the hooks `text` calls by reference, then `plain`, the ones
 *  its templates spell. */
export function reactSlot(text: string, fragment: boolean, plain: readonly string[]): string {
  const called = SHELL_HOOKS.filter((h) => text.includes(R[h]));
  const own = [...(fragment ? ["Fragment"] : []), ...called];
  return tsImportSlot("react", {
    order: [...own, ...[...plain].sort()],
    plain: [...(fragment ? ["Fragment"] : []), ...plain],
  });
}

/** The exported name an import clause brings (`type Row`, `Link as RouterLink`). */
const clauseName = (clause: string): string => clause.replace(/^type /, "").replace(/ as .*$/, "");

/** One slot per module of `imports`, whose names a template spells as plain
 *  text. */
export function plainSlots(imports: ImportMap): string[] {
  return [...imports]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([from, names]) => {
      const plain = [...names].sort();
      return tsImportSlot(rootModule(from), {
        order: plain.map(clauseName),
        exclusive: true,
        inlineType: true,
        plain,
      });
    });
}

/** One slot per module of `uses`, in the order given: each name is referenced
 *  where the file calls it, or a `plain` import clause. */
export function hookSlots(
  uses: Iterable<{ from: string; name: string; plain?: boolean }>,
): string[] {
  const byModule = new Map<string, Map<string, boolean>>();
  for (const { from, name, plain = false } of uses) {
    const names = byModule.get(from) ?? new Map<string, boolean>();
    byModule.set(from, names.set(name, plain));
  }
  return [...byModule].map(([from, names]) =>
    tsImportSlot(rootModule(from), {
      order: [...names.keys()].sort().map(clauseName),
      exclusive: true,
      inlineType: true,
      plain: [...names].filter(([, plain]) => plain).map(([name]) => name),
    }),
  );
}
