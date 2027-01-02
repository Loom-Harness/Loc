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
import { mapMarkers, ref, resolveMarkers, spelling } from "../_imports/symbol.js";
import {
  refType,
  tsDefault,
  tsImportLine,
  tsImportSlot,
  tsLocal,
  tsNamed,
} from "../_imports/ts.js";
import { ROUTER_PACKAGE } from "../_packs/stack-runtime.js";
import { clauseLocal, clauseRef, rootModule } from "../_packs/template-references.js";
import { storeHookName } from "../_walker/js-target-helpers.js";
import type { ImportMap } from "../_walker/walker-core.js";
import type { ImportVM } from "./templating/view-models.js";

const AUTH_GATE = "~/src/auth/AuthGate";
const SESSION = "~/src/auth/session";
const TOAST = "~/src/lib/toast";
const USE_ACTION = "~/src/platform/use-action";
const I18N = "~/src/i18n";
const ENUMS = "~/src/lib/enums";
const DECIMAL = "decimal.js";
const PAGE_PER_PATH = "~/src/lib/page-per-path";
const ROUTE_PARAMS = "~/src/lib/route-params";
const URL_STATE = "~/src/platform/url-state";
const USE_URL_STATE = "~/src/platform/use-url-state";
const ZUSTAND_MIDDLEWARE = "zustand/middleware";
/** The virtual module of a user component, until its file knows the module and
 *  the tag (`placeComponents`). */
const COMPONENT = "~@component/";
/** The virtual module of a routed page in `App.tsx`. */
const PAGE = "~@page/";
/** The function a page or component binds to go to another page, until its file
 *  names it. */
export const NAVIGATE = ref(tsLocal("navigate"));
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
  /** The tab title of a live page. */
  usePageTitle: named(PAGE_PER_PATH, "usePageTitle"),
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

/** What `App.tsx` mounts beside the pages. */
export const SHELL = {
  LocaleSwitcher: named("~/src/lib/locale-switcher", "LocaleSwitcher"),
  useLocale: named("~/src/lib/locale-switcher", "useLocale"),
  useTenantChoice: named("~/src/lib/tenant", "useTenantChoice"),
  Outlet: named(ROUTER_PACKAGE, "Outlet"),
  React: ref(tsDefault("react", "React")),
};

/** A reader of the route-params module, or its not-found region. */
export const routeParamRef = (name: string): string => named(ROUTE_PARAMS, name);

/** A name of the kit's address rules. */
export const urlStateRef = (name: string): string => named(URL_STATE, name);
export const useUrlStateRef: string = named(USE_URL_STATE, "useUrlState");
export const urlStateSlots = (): string[] => [tsImportSlot(URL_STATE), tsImportSlot(USE_URL_STATE)];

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

/** A routed page, where `App.tsx` binds and mounts it.  The shell decides its
 *  name (`placePages`). */
export const pageRef = (name: string): string => ref(tsDefault(`${PAGE}${name}`, name));

/** `App.tsx` with every page under its local name: its own, or `<Name>Page`
 *  where `taken` holds that one. */
export const placePages = (code: string, taken: ReadonlySet<string>): string =>
  mapMarkers(code, (sym) => {
    if (!sym.module.startsWith(PAGE)) return ref(sym);
    return taken.has(sym.alias!) ? `${sym.alias}Page` : sym.alias!;
  });

/** The names `code` refers to in other modules, as it spells them: neither its
 *  user components nor its pages. */
export const namesIn = (code: string): string[] =>
  resolveMarkers(code)
    .used.filter((s) => ![COMPONENT, PAGE].some((m) => s.module.startsWith(m)))
    .map(spelling);

/** `code` with the file's own `navigate` called `name`. */
export const placeNavigate = (code: string, name: string): string =>
  code.replaceAll(NAVIGATE, name);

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

/** The translation function's line. */
export const tSlot = (): string => tsImportSlot(I18N);

/** A line per record type, in the order given. */
export const recordSlots = (records: Iterable<string>): string[] =>
  [...records].map((name) =>
    tsImportSlot(`~/src/api/${lowerFirst(name)}`, { order: [`${name}Response`], exclusive: true }),
  );

/** `name` (or a clause, `toast as sonnerToast`) from a project module the walker
 *  names from one hop under `src/` (`../api/order`). */
export const oneHopRef = clauseRef;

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

/** A store module's own lines: zustand's `create`, then its middleware. */
export const zustandSlots = (): string[] => [
  tsImportSlot("zustand"),
  tsImportSlot(ZUSTAND_MIDDLEWARE, { order: ["persist"] }),
];
/** decimal.js's line, written out where a template spells the class as plain
 *  text. */
export const decimalSlot = (plain = false): string =>
  plain ? tsImportLine(DECIMAL, "Decimal") : tsImportSlot(DECIMAL);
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

const ROUTER_LINK = "Link as RouterLink";

/** The router's line.  `linked`: something on the page renders a `RouterLink`. */
export function routerSlot(linked: boolean, code: string): string {
  const order = ["useParams", "useNavigate"];
  if (!linked || code.includes(clauseRef(ROUTER_PACKAGE, ROUTER_LINK)))
    return tsImportSlot(ROUTER_PACKAGE, { order: [...order, "Link"] });
  const named_ = order.filter((n) => code.includes(named(ROUTER_PACKAGE, n)));
  return importLine(ROUTER_PACKAGE, [...named_, ROUTER_LINK], code);
}

/** The react line of a file: the hooks its component `body` calls, then `names`, the
 *  ones a primitive or a template brings, in `code`. */
export function reactSlot(body: string, names: readonly string[], code: string): string {
  const order = [...SHELL_HOOKS.filter((h) => body.includes(R[h])), ...[...names].sort()];
  return names.every((n) => code.includes(named("react", n)))
    ? tsImportSlot("react", { order })
    : importLine("react", order, code);
}

/** An import clause's exported name (`type Row`, `Link as RouterLink`). */
const clauseName = (clause: string): string => clause.replace(/^type /, "").replace(/ as .*$/, "");

/** The import statement of `clauses` from `module`, written out for the templates
 *  that spell a name as plain text.  A name `code` references under another one
 *  is bound under that. */
function importLine(module: string, clauses: readonly string[], code: string): string {
  const { used } = resolveMarkers(code);
  const names = [...new Set(clauses)].map((clause) => {
    const alias = used.find((s) => s.module === module && s.name === clause)?.alias;
    return alias === undefined ? clause : `${clause} as ${alias}`;
  });
  return tsImportLine(module, names);
}

/** A line per module of `imports`, the names a view's walk registered: its place
 *  and the order of its names.
 *
 *  Where the pack's templates hold references (`references`) the names follow from
 *  `code`.  Any other pack spells names as plain text, so the line is written out:
 *  whole for a frozen pack (`whole`), and without the names `code` neither
 *  references nor says for a user's own.  A name in a comment or a text counts as
 *  said, so an import a page needs is never dropped. */
export function viewSlots(
  imports: ImportMap,
  code: string,
  { references = false, whole }: { references?: boolean; whole: boolean },
): string[] {
  const { used } = resolveMarkers(code);
  const referenced = new Set(used.map((s) => `${s.module}|${s.name}`));
  const said = new Set(mapMarkers(code, () => " ").match(/[\w$]+/g));
  return [...imports]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([from, names]) => {
      const module = rootModule(from);
      const clauses = [...names].sort();
      if (references)
        return tsImportSlot(module, {
          order: clauses.map(clauseName),
          exclusive: true,
          inlineType: true,
        });
      const written = clauses.filter(
        (c) => whole || referenced.has(`${module}|${clauseName(c)}`) || said.has(clauseLocal(c)),
      );
      return written.length === 0 ? "" : importLine(module, written, code);
    })
    .filter((line) => line !== "");
}

/** An import of the app shell, whose modules are named from `src/`: written out for a
 *  shell template that spells names as plain text. */
export const importLineOf = ({ specifier, from }: ImportVM): string =>
  `import ${specifier} from "${from}";`;

/** {@link importLineOf} as the slot its references fill. */
export const importSlotOf = ({ specifier, from }: ImportVM): string => {
  const names = /^\{ (.*) \}$/.exec(specifier)?.[1]?.split(", ");
  return tsImportSlot(from.replace(/^\.\//, "~/src/"), {
    order: names?.map(clauseName) ?? ["default"],
    exclusive: true,
    inlineType: true,
  });
};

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
