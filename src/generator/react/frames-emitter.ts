// The `frame:` clauses of a ui, walked into the App shell's layout routes.
//
// The ui's own frame replaces the default shell (`AppShellLayout`), so every
// page without a nearer frame — the scaffolded ones included — renders inside
// it.  An area's frame becomes its own layout route holding that area's pages;
// `frame: none` mounts the area's pages outside every frame.  Which frame wraps
// a page is `frameOfPage` (`src/ir/plan/page-frame.ts`).  An area's
// `subframe:` becomes a layout route nested inside the route of the frame that
// wraps its pages, and a nested area's sub-frame nests inside that one
// (`subframesOfPage`).

import { externFrameOwner, frameForm, frameKey, subframeKey } from "../../ir/plan/page-frame.js";
import type { VisitorReach } from "../../ir/plan/public-pages.js";
import type { ComponentIR, ExprIR, FrameIR, ParamIR, UiIR } from "../../ir/types/loom-ir.js";
import { emissionSink } from "../../util/emission-sink.js";
import { hatchStub } from "../../util/hatch.js";
import { kebabFile, snake, upperFirst } from "../../util/naming.js";
import {
  externFramePropsAlias,
  externFramePropsPath,
  externFrameUserSpecifier,
  externFrameWrapperFromPages,
  externFrameWrapperPath,
  externTsxUserFile,
} from "../_frontend/extern-shim.js";
import { frameKeyPrefix, subframeKeyPrefix } from "../_frontend/frame-key.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import type { LoadedPack } from "../_packs/loader.js";
import { clauseLocal } from "../_packs/template-references.js";
import { namedArgValue } from "../_walker/shared/args.js";
import { walkBodyToTsx } from "./body-walker.js";
import { hostKey, type SubframedRoutes } from "./pages-emitter.js";
import { currentUserBinding } from "./public-pages.js";
import { authSlot, oneHopRef, pageRef, placeNavigate, R, SHELL } from "./react-symbols.js";
import type { ImportVM } from "./templating/view-models.js";
import { renderStoreWiring, storeImports } from "./walker/page-shell.js";

interface WalkedSlot {
  jsx: string;
  imports: Map<string, Set<string>>;
  usesNavigate: boolean;
  usesRouterLink: boolean;
  /** A gated `NavLink` reads the session user the host must bind. */
  usesCurrentUser: boolean;
  usedUserComponents: Set<string>;
  /** Store members read or written, which the host binds. */
  usedStores: Map<string, Set<string>>;
}

function walkSlot(
  body: ExprIR,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  i18nPrefix: string | undefined,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  visitors = false,
): WalkedSlot {
  const {
    tsx,
    imports,
    usesNavigate,
    usesRouterLink,
    usesCurrentUser,
    usedUserComponents,
    usedStores,
  } = walkBodyToTsx(
    body,
    pack,
    new Set(),
    new Set(),
    userComponents,
    [],
    new Map(),
    undefined,
    new Map(),
    new Map(),
    new Map(),
    new Set(),
    new Set(),
    false,
    i18nPrefix,
    navGates,
    undefined,
    undefined,
    visitors,
  );
  return {
    jsx: placeNavigate(tsx, "navigate"),
    imports,
    usesNavigate,
    usesRouterLink,
    usesCurrentUser,
    usedUserComponents,
    usedStores: usedStores ?? new Map(),
  };
}

/** One walked frame: its JSX (the `Frame` call, with the routed page in its
 *  main region), its not-found route element, and what the JSX needs. */
export interface WalkedFrame {
  /** `AppShellLayout` for the ui's own frame, `<Area>FrameLayout` otherwise. */
  name: string;
  key: string;
  jsx: string;
  notFoundJsx: string;
  usesNavigate: boolean;
  /** A gated `NavLink` reads the session user the layout binds. */
  usesCurrentUser: boolean;
  /** It wraps a public page, so nobody may be signed in. */
  visitors: boolean;
  imports: Map<string, Set<string>>;
  usedUserComponents: Set<string>;
  /** The layout's store selector bindings, one `const` line each. */
  storeDecls: string;
}

export function walkFrames(
  ui: UiIR,
  pack: LoadedPack,
  topLevelComponents: readonly ComponentIR[],
  i18nEnabled: boolean,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  reach?: VisitorReach,
): WalkedFrame[] {
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  const walked: WalkedFrame[] = [];
  for (const frame of ui.frames ?? []) {
    const form = frameForm(frame);
    if (form === "markup") {
      const prefix = i18nEnabled ? frameKeyPrefix(ui, frame) : undefined;
      walked.push(
        walkMarkup(
          frameKey(frame),
          frame.markup!,
          pack,
          userComponents,
          prefix,
          "Frame",
          navGates,
          reach?.frames.has(frameKey(frame)) ?? false,
        ),
      );
    } else if (form === "extern") {
      walked.push(externFrameLayout(frame));
    }
  }
  return walked;
}

function layoutName(key: string, kind: "Frame" | "Subframe" = "Frame"): string {
  return key === "" ? "AppShellLayout" : `${key.split("_").map(upperFirst).join("")}${kind}Layout`;
}

/** The wrapper component's name for an extern frame. */
function externWrapperName(frame: FrameIR): string {
  const key = frameKey(frame);
  return key === ""
    ? "AppShellExternFrame"
    : `${key.split("_").map(upperFirst).join("")}ExternFrame`;
}

/** An extern frame as a layout route: the machine-owned wrapper hands the
 *  hand-written frame its session, locale and path, and the routed page sits
 *  inside the generated crash boundary, exactly as under a markup frame. */
function externFrameLayout(frame: FrameIR): WalkedFrame {
  const wrapper = externWrapperName(frame);
  const key = frameKey(frame);
  const tag = oneHopRef(externFrameWrapperFromPages(wrapper), wrapper);
  return {
    name: layoutName(key),
    key,
    jsx: [
      `<${tag}>`,
      "      <AppErrorBoundary>",
      `        <${SHELL.React}.Suspense fallback={<RouteLoading />}>`,
      `          <${SHELL.Outlet} />`,
      `        </${SHELL.React}.Suspense>`,
      "      </AppErrorBoundary>",
      `    </${tag}>`,
    ].join("\n"),
    notFoundJsx: "",
    usesNavigate: false,
    // The wrapper reads the session itself and hands it over as a prop.
    usesCurrentUser: false,
    visitors: false,
    imports: new Map([[externFrameWrapperFromPages(wrapper), new Set([wrapper])]]),
    usedUserComponents: new Set(),
    storeDecls: "",
  };
}

/** The files an extern frame needs: the shared props contract and one wrapper
 *  per frame (machine-owned, rewritten every run), plus the stub of the
 *  hand-written module (a hatch: `ddd scaffold` writes it once). */
export function emitExternFrames(
  ui: UiIR,
  opts: {
    authUi: boolean;
    i18nEnabled: boolean;
    sourceLocale: string;
    routerPackage: string;
    reach?: VisitorReach;
  },
): Map<string, string> {
  const out = emissionSink("generator/react/frames-emitter");
  const externs = (ui.frames ?? []).filter((f) => frameForm(f) === "extern");
  if (externs.length === 0) return out;
  out.set(externFramePropsPath(), renderFrameProps(opts.authUi));
  for (const frame of externs) {
    out.set(
      externFrameWrapperPath(externWrapperName(frame)),
      renderFrameWrapper(frame, {
        ...opts,
        visitors: opts.reach?.frames.has(frameKey(frame)) ?? false,
      }),
    );
    out.set(
      externTsxUserFile(frame.externPath!),
      hatchStub(renderFrameStub(frame.externPath!), externFrameOwner(ui, frame)),
    );
  }
  return out;
}

function renderFrameProps(authUi: boolean): string {
  const session = authUi
    ? `
/** The signed-in session: the verified user claims and the sign-out action. */
export interface FrameSession {
  user: ${refType(tsNamed("~/src/auth/session", "SessionUser"))};
  signOut: () => void;
}
`
    : "";
  return finalizeFrontendModule(
    `// Auto-generated — the props of a hand-written \`frame: extern from\` module.
// Do not edit; overwritten on every generate.
import type { ReactNode } from "react";
${tsImportSlot("~/src/auth/session")}
${session}
export interface FrameProps {
  /** The routed page, inside the generated crash boundary. */
  children: ReactNode;
  /** ${authUi ? "The signed-in session, or null when there is none." : "Always null: the ui has no sign-in."} */
  session: ${authUi ? "FrameSession | null" : "null"};
  /** The active locale tag. */
  locale: string;
  /** The current path, as the router reports it. */
  path: string;
}
`,
    externFramePropsPath(),
  );
}

function renderFrameWrapper(
  frame: FrameIR,
  opts: {
    authUi: boolean;
    i18nEnabled: boolean;
    sourceLocale: string;
    routerPackage: string;
    visitors: boolean;
  },
): string {
  const { hook } = currentUserBinding(opts.visitors);
  const wrapper = externWrapperName(frame);
  const imports = [
    `import type { ReactNode } from "react";`,
    `import { useLocation } from "${opts.routerPackage}";`,
    authSlot(),
    tsImportSlot("~/src/lib/locale-switcher"),
    `import UserFrame from "${externFrameUserSpecifier(frame.externPath!)}";`,
  ];
  const body = [
    "  const { pathname } = useLocation();",
    ...(opts.authUi ? [`  const session = ${R[hook]}();`] : []),
    `  const locale = ${opts.i18nEnabled ? `${SHELL.useLocale}()` : JSON.stringify(opts.sourceLocale)};`,
  ];
  return finalizeFrontendModule(
    `// Auto-generated — hands the hand-written frame of \`frame: extern from "${frame.externPath}"\`
// its session, locale and path.  Do not edit; overwritten on every generate.
${imports.join("\n")}

export function ${wrapper}({ children }: { children: ReactNode }) {
${body.join("\n")}
  return (
    <UserFrame session={${opts.authUi ? "session" : "null"}} locale={locale} path={pathname}>
      {children}
    </UserFrame>
  );
}
`,
    externFrameWrapperPath(wrapper),
  );
}

function renderFrameStub(externPath: string): string {
  return `// This file is yours: it is written only when it is missing, and Loom never
// changes it afterwards.  It is the frame of \`frame: extern from "${externPath}"\`.
//
// Props (see \`${externFramePropsAlias()}\`):
//   children  the routed page, inside the generated crash boundary
//   session   the signed-in session, or null
//   locale    the active locale tag
//   path      the current path
import type { FrameProps } from "${externFramePropsAlias()}";

export default function Frame({ children }: FrameProps) {
  return <>{children}</>;
}
`;
}

/** The ui's `subframe:` clauses, walked: each is a layout component of
 *  `App.tsx`, named `<Area>SubframeLayout`. */
export function walkSubframes(
  ui: UiIR,
  pack: LoadedPack,
  topLevelComponents: readonly ComponentIR[],
  i18nEnabled: boolean,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  reach?: VisitorReach,
): WalkedFrame[] {
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  return (ui.subframes ?? []).map((sub) =>
    walkMarkup(
      subframeKey(sub),
      sub.markup,
      pack,
      userComponents,
      i18nEnabled ? subframeKeyPrefix(ui, sub) : undefined,
      "Subframe",
      navGates,
      reach?.subframes.has(subframeKey(sub)) ?? false,
    ),
  );
}

function walkMarkup(
  key: string,
  markup: ExprIR,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  prefix: string | undefined,
  kind: "Frame" | "Subframe",
  navGates: ReadonlyMap<string, ExprIR>,
  visitors: boolean,
): WalkedFrame {
  const body = walkSlot(markup, pack, userComponents, prefix, navGates, visitors);
  const notFound = markup.kind === "call" ? namedArgValue(markup, "notFound") : undefined;
  const notFoundSlot = notFound
    ? walkSlot(notFound, pack, userComponents, prefix, navGates, visitors)
    : undefined;
  const imports = new Map(body.imports);
  const usedUserComponents = new Set(body.usedUserComponents);
  for (const [from, symbols] of notFoundSlot?.imports ?? []) {
    imports.set(from, new Set([...(imports.get(from) ?? []), ...symbols]));
  }
  for (const name of notFoundSlot?.usedUserComponents ?? []) usedUserComponents.add(name);
  // A store a region reads is bound by the layout; the walker names the local
  // and leaves the selector to its host.
  const stores = renderStoreWiring(body.usedStores);
  for (const [storeName, members] of body.usedStores) {
    imports.set(
      `../stores/${kebabFile(snake(storeName))}`,
      new Set(storeImports(storeName, members)),
    );
  }
  return {
    name: layoutName(key, kind),
    key,
    jsx: body.jsx,
    notFoundJsx: notFoundSlot?.jsx ?? "",
    usesNavigate: body.usesNavigate || (notFoundSlot?.usesNavigate ?? false),
    // The not-found element mounts in `App`, outside the layout that binds the
    // session, so it renders ungated.
    usesCurrentUser: body.usesCurrentUser,
    visitors,
    imports,
    usedUserComponents,
    storeDecls: stores.decls,
  };
}

/** The App shell's own imports, which a frame's JSX must not import again. */
function shellSymbols(defaultShell: boolean): ReadonlyMap<string, readonly string[]> {
  return new Map<string, readonly string[]>([
    ["@/components/ui/button", ["Button"]],
    ["@/components/ui/alert", ["Alert", "AlertDescription", "AlertTitle"]],
    ["lucide-react", defaultShell ? ["Loader2", "Menu"] : ["Loader2"]],
    ["react", ["React"]],
  ]);
}

/** The import lines App.tsx needs for the frames' JSX: the walker writes them
 *  relative to `src/pages/`, the frames render in `src/App.tsx`. */
export function frameImports(
  frames: readonly WalkedFrame[],
  externComponents: ReadonlySet<string>,
  defaultShell: boolean,
  componentImportSpecifier: (dir: string, name: string, extern: boolean) => string,
): ImportVM[] {
  const merged = new Map<string, Set<string>>();
  const components = new Set<string>();
  for (const f of frames) {
    for (const [from, symbols] of f.imports) {
      merged.set(from, new Set([...(merged.get(from) ?? []), ...symbols]));
    }
    for (const name of f.usedUserComponents) components.add(name);
  }
  const taken = shellSymbols(defaultShell);
  const out: ImportVM[] = [];
  for (const [from, symbols] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
    if (from === "react-router" || from === "react-router-dom") continue;
    if (from === "../i18n") {
      if (symbols.has("tRich")) out.push({ specifier: "{ tRich }", from: "./i18n" });
      continue;
    }
    const left = [...symbols]
      .filter((s) => !(taken.get(from) ?? []).includes(clauseLocal(s)))
      .sort();
    if (left.length === 0) continue;
    const fromShell = from.startsWith("../") ? `./${from.slice(3)}` : from;
    out.push({ specifier: `{ ${left.join(", ")} }`, from: fromShell });
  }
  for (const name of [...components].sort()) {
    out.push({
      specifier: name,
      from: componentImportSpecifier("./components/", name, externComponents.has(name)),
    });
  }
  return out;
}

/** The `<Route>` tree of the sub-framed pages that sit in `host`, one layout route
 *  per sub-frame and nested for a chain, at `indent` spaces.  Each line ends in a
 *  newline; empty when no page of the host is sub-framed. */
export function subframeRoutesJsx(
  groups: readonly SubframedRoutes[],
  host: SubframedRoutes["host"],
  indent: number,
): string {
  const mine = groups.filter((g) => hostKey(g.host) === hostKey(host));
  const render = (chains: readonly SubframedRoutes[], depth: number, pad: string): string => {
    let out = "";
    for (const g of chains.filter((c) => c.chain.length === depth)) {
      for (const r of g.routes) {
        out += `${pad}<Route path="${r.route}" element={<${pageRef(r.componentName)} />} />\n`;
      }
    }
    const next = [
      ...new Set(chains.filter((c) => c.chain.length > depth).map((c) => c.chain[depth]!)),
    ];
    for (const key of next) {
      const inner = chains.filter((c) => c.chain.length > depth && c.chain[depth] === key);
      out += `${pad}<Route element={<${subframeLayoutName(key)} />}>\n`;
      out += render(inner, depth + 1, `${pad}  `);
      out += `${pad}</Route>\n`;
    }
    return out;
  };
  return render(mine, 0, " ".repeat(indent));
}

function subframeLayoutName(key: string): string {
  return `${key.split("_").map(upperFirst).join("")}SubframeLayout`;
}
