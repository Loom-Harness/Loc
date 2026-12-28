// ---------------------------------------------------------------------------
// The importable symbols a React page, component or store file names, as
// `ref()` markers: `finalizeFrontendModule` spells them and derives their
// imports.  A project module is named from the project root, wherever the file
// that uses it lives.
// ---------------------------------------------------------------------------

import { kebabFile, lowerFirst, snake } from "../../util/naming.js";
import type { PropNames } from "../_frontend/component-prop-type.js";
import {
  componentImportSpecifier,
  externFunctionImportSpecifier,
} from "../_frontend/extern-shim.js";
import { mapMarkers, ref, resolveMarkers } from "../_imports/symbol.js";
import { refType, tsDefault, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { ROUTER_PACKAGE } from "../_packs/stack-runtime.js";
import { storeHookName } from "../_walker/js-target-helpers.js";
import type { ImportMap } from "../_walker/walker-core.js";

const AUTH_GATE = "~/src/auth/AuthGate";
const SESSION = "~/src/auth/session";
const TOAST = "~/src/lib/toast";
const USE_ACTION = "~/src/platform/use-action";
const DECIMAL = "decimal.js";
const PAGE_PER_PATH = "~/src/lib/page-per-path";
const ROUTE_PARAMS = "~/src/lib/route-params";
const ZUSTAND_MIDDLEWARE = "zustand/middleware";
/** The virtual module of a user component, until its file knows the module and
 *  the tag (`placeComponents`). */
const COMPONENT = "~@component/";
const SHELL_HOOKS = ["Fragment", "useState", "useEffect", "useMemo"] as const;

const named = (module: string, name: string): string => ref(tsNamed(module, name));

export const R = {
  Fragment: named("react", "Fragment"),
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
  toast: named(TOAST, "toast"),
  signOut: named(SESSION, "signOut"),
  signIn: named(SESSION, "signIn"),
  /** decimal.js's class.  A file imports it as a value, also where only a type
   *  names it. */
  Decimal: ref(tsDefault(DECIMAL, "Decimal")),
  ActionHandler: refType(tsNamed(USE_ACTION, "ActionHandler")),
  useOptionalSession: named(AUTH_GATE, "useOptionalSession"),
  create: named("zustand", "create"),
  persist: named(ZUSTAND_MIDDLEWARE, "persist"),
  createJSONStorage: named(ZUSTAND_MIDDLEWARE, "createJSONStorage"),
};

/** A reader of the route-params module, or its not-found region. */
export const routeParamRef = (name: string): string => named(ROUTE_PARAMS, name);

/** The function `name` the ui declares `extern`, from its shim. */
export const externFunctionRef = (name: string): string =>
  named(externFunctionImportSpecifier("~/src/lib/", name), name);

/** The slot of each extern function `code` calls. */
export const externFunctionSlots = (code: string): string[] =>
  resolveMarkers(code)
    .used.filter((s) => s.module.startsWith(externFunctionImportSpecifier("~/src/lib/", "")))
    .map((s) => s.module)
    .sort()
    .map((module) => tsImportSlot(module));

/** The tag of a user component. */
export const componentRef = (name: string): string => ref(tsDefault(`${COMPONENT}${name}`, name));

/** The user components `code` holds a tag of. */
export const componentsIn = (code: string): string[] =>
  resolveMarkers(code)
    .used.filter((s) => s.module.startsWith(COMPONENT))
    .map((s) => s.alias!);

const componentModule = (name: string, externs: ReadonlySet<string>): string =>
  componentImportSpecifier("~/src/components/", name, externs.has(name));

export const componentSlot = (name: string, externs: ReadonlySet<string>): string =>
  tsImportSlot(componentModule(name, externs));

/** `code` with every component tag of `tags` naming its module under the tag's
 *  local name; a component `tags` leaves out loses its tag. */
export function placeComponents(
  code: string,
  tags: ReadonlyMap<string, string>,
  externs: ReadonlySet<string>,
): string {
  return mapMarkers(code, (sym) => {
    if (!sym.module.startsWith(COMPONENT)) return ref(sym);
    const tag = tags.get(sym.alias!);
    return tag === undefined ? "" : ref(tsDefault(componentModule(sym.alias!, externs), tag));
  });
}

/** `code` with its references spelled, and the names they need from each module
 *  as the walker names it (`../api/order`), for a host that writes its own
 *  import lines.  A user component is the host's to import. */
export function spelledWithImports(code: string): { code: string; imports: ImportMap } {
  const { text, used } = resolveMarkers(code);
  const imports: ImportMap = new Map();
  for (const s of used) {
    if (s.module.startsWith(COMPONENT)) continue;
    const from = s.module.replace(/^~\/src\//, "../");
    const clause = s.alias === undefined ? s.name! : `${s.name} as ${s.alias}`;
    imports.set(from, (imports.get(from) ?? new Set()).add(clause));
  }
  return { code: text, imports };
}

/** A record's wire type, from the api module that declares it. */
const recordRef = (name: string): string =>
  refType(tsNamed(`~/src/api/${lowerFirst(name)}`, `${name}Response`));

/** The records and money a file spells in the types of its props, cells and
 *  payloads. */
export class RecordTypes implements PropNames {
  readonly records = new Set<string>();

  record(name: string): string {
    this.records.add(name);
    return recordRef(name);
  }

  money(): string {
    return R.Decimal;
  }
}

/** A line per record type, in the order given. */
export const recordSlots = (records: Iterable<string>): string[] =>
  [...records].map((name) =>
    tsImportSlot(`~/src/api/${lowerFirst(name)}`, { order: [`${name}Response`], exclusive: true }),
  );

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
/** decimal.js's line.  `plain` where a design pack's template spells the class. */
export const decimalSlot = (plain = false): string =>
  tsImportSlot(DECIMAL, { plain: plain ? ["default as Decimal"] : [] });
/** The lines of the effects a view calls. */
export const effectSlots = (): string[] => [
  tsImportSlot(TOAST),
  tsImportSlot(SESSION, { order: ["signIn", "signOut"] }),
];
export const actionTypeSlot = (): string =>
  tsImportSlot(USE_ACTION, { order: ["ActionHandler"], exclusive: true });
export const authSlot = (): string => tsImportSlot(AUTH_GATE);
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
export function reactSlot(text: string, plain: readonly string[]): string {
  const called = SHELL_HOOKS.filter((h) => text.includes(R[h]));
  return tsImportSlot("react", { order: [...called, ...[...plain].sort()], plain });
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
