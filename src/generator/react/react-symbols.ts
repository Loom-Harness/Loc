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
const I18N = "~/src/i18n";
const ENUMS = "~/src/lib/enums";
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
  useAction: named(USE_ACTION, "useAction"),
  useActionRun: named(USE_ACTION, "useActionRun"),
  ActionHandler: refType(tsNamed(USE_ACTION, "ActionHandler")),
  t: named(I18N, "t"),
  ariaSort: named("~/src/lib/sort-header", "ariaSort"),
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

/** {@link oneHopRef} for a type. */
export const oneHopTypeRef = (from: string, name: string): string =>
  refType(tsNamed(rootModule(from), name));

/** The enum label functions `code` calls. */
export const enumLabelsIn = (code: string): string[] =>
  resolveMarkers(code)
    .used.filter((s) => s.module === ENUMS && s.name!.endsWith("Label"))
    .map((s) => s.name!);
export const enumLabelRef = (name: string): string => named(ENUMS, name);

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

/** The react line of a file: the hooks its component `body` calls, then `names`, the
 *  ones a primitive or a template brings, in `code`. */
export function reactSlot(body: string, names: readonly string[], code: string): string {
  const called = SHELL_HOOKS.filter((h) => body.includes(R[h]));
  const brought = [...names].sort();
  return tsImportSlot("react", {
    order: [...called, ...brought],
    plain: brought.filter((n) => !code.includes(named("react", n))),
  });
}

/** An import clause's exported name (`type Row`, `Link as RouterLink`). */
const clauseName = (clause: string): string => clause.replace(/^type /, "").replace(/ as .*$/, "");

/** One slot per module of `imports`, the names a view's walk registered: `code`
 *  holds a reference to a name, or a template spells it as plain text.  A pack
 *  declares the imports of a primitive as a whole (every part of a `Card`), and
 *  one use may write only some of them: unless `whole`, a name `code` neither
 *  references nor says is left out.  A name in a comment or a text counts as
 *  said, so an import a page needs is never dropped. */
export function viewSlots(imports: ImportMap, code: string, whole: boolean): string[] {
  const { used } = resolveMarkers(code);
  const referenced = new Set(used.map((s) => `${s.module}|${s.name}`));
  const said = new Set(mapMarkers(code, () => " ").match(/[\w$]+/g));
  return [...imports]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([from, names]) => {
      const module = rootModule(from);
      const clauses = [...names].sort();
      return tsImportSlot(module, {
        order: clauses.map(clauseName),
        exclusive: true,
        inlineType: true,
        plain: clauses.filter(
          (c) => !referenced.has(`${module}|${clauseName(c)}`) && (whole || said.has(localName(c))),
        ),
      });
    });
}

/** The name an import clause binds in the file. */
const localName = (clause: string): string => clause.replace(/^type /, "").replace(/^.* as /, "");

/** One slot per module of `uses`, in the order given. */
export function hookSlots(uses: Iterable<{ from: string; name: string }>): string[] {
  const byModule = new Map<string, Set<string>>();
  for (const { from, name } of uses) {
    byModule.set(from, (byModule.get(from) ?? new Set()).add(name));
  }
  return [...byModule].map(([from, names]) =>
    tsImportSlot(rootModule(from), {
      order: [...names].sort().map(clauseName),
      exclusive: true,
      inlineType: true,
    }),
  );
}
