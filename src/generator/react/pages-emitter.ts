// Page emitter.
//
// Walks `ui.pages` (after scaffold expansion: explicit pages + scaffold
// rewrites + shared Home / WorkflowsIndex) and emits one
// TSX file per page, dispatching by `archetype.kind` to the
// per-archetype builders.  Single entry point for page emission from
// the React index orchestrator.
//
// What this emitter does:
// - Page emission via one call to `emitPagesForUi`.
// - Dispatches to `renderListPage`, `buildNewPage`, `buildDetailPage`,
//   `buildWorkflowFormPage`, `buildWorkflowsIndexPage`, `homeTsx`.
//
// What this emitter intentionally doesn't touch:
// - Per-aggregate api modules (`src/api/<agg>.ts`) — emitted by
//   `index.ts` via the aggregate iteration.
// - Per-aggregate / per-workflow Playwright page objects
//   under `e2e/pages/` — emitted alongside, not from here.
// - Project shell (App.tsx, main.tsx, vite.config.ts, package.json,
//   theme, smoke spec) — orthogonal to the page metamodel.
//
// Hand-written (custom) pages flow through the closed-stdlib component
// emission path, not the per-archetype dispatch below.

import { navLinkGates } from "../../ir/plan/nav-link-gate.js";
import {
  frameForm,
  frameKey,
  frameOfPage,
  subframeKey,
  subframesOfPage,
} from "../../ir/plan/page-frame.js";
import type { VisitorReach } from "../../ir/plan/public-pages.js";
import type { ComponentIR, ParamIR, UiFunctionIR, UiIR } from "../../ir/types/loom-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import {
  classifyPage,
  type PageNameCtx,
  pageConstructId,
  pageEmitName,
} from "../../ir/util/page-kind.js";
import { emissionSink } from "../../util/emission-sink.js";
import { hatchStub } from "../../util/hatch.js";
import type { FrontendAggregateResolver } from "../_frontend/aggregate-model.js";
import type { PropValueObject } from "../_frontend/component-prop-type.js";
import {
  externComponentPropsPath,
  externComponentShimPath,
  externFunctionShimPath,
  externFunctionSignaturePath,
  externTsxUserFile,
} from "../_frontend/extern-shim.js";
import { pageEmitPath, pageModuleSpecifier } from "../_frontend/page-identity.js";
import type { WorkflowPageObjectResolver } from "../_frontend/workflow-page-object.js";
import type { LoadedPack } from "../_packs/loader.js";
import { isBuiltinFrozenPack } from "../_packs/pack-defects.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import { componentKeyPrefix, pageKeyPrefix } from "../_walker/i18n-extract.js";
import { type WalkerModel, walkerWorkflowsOf } from "../_walker/walker-model.js";
import { renderExternComponentStub } from "./component-stub.js";
import {
  buildExternFunctionShim,
  buildExternFunctionSignature,
} from "./extern-function-builder.js";
import { externFunctionUserFile, renderExternFunctionStub } from "./function-stub.js";
import {
  renderCustomLayoutPage,
  renderExternComponentProps,
  renderExternComponentShim,
  renderUserComponentFile,
} from "./walker/page-shell.js";

/** Inputs the page emitter needs in addition to the page IR.  Kept as
 *  a struct so additions (theme overrides, design-pack picks, sidebar
 *  spec) don't require re-threading every call site. */
export interface PageEmitContext {
  /** The aggregates and workflows the frontend serves, in context order: a
   *  page's kind is classified against them. */
  pageNames: PageNameCtx;
  /** Declared value objects by name — a `valueobject`-typed prop or extern
   *  signature is spelled structurally from its fields. */
  valueObjects: ReadonlyMap<string, PropValueObject>;
  /** The model each scaffold workflow form's page object renders from. */
  workflowPageObject: WorkflowPageObjectResolver;
  /** Loaded design pack.  Used by the list-page renderer; other
   *  archetypes use the procedural per-archetype builders. */
  pack: LoadedPack;
  /** Top-level (workspace-wide) components from `LoomModel.components`.
   *  Merged into the per-ui name→params map at emission so a page
   *  body can invoke them by bare name; their emitted file lands at
   *  `src/components/<Name>.tsx` alongside ui-scope components.  A
   *  ui-scope component with the same name overrides the top-level
   *  one (the ui-scope iteration runs second and wins). */
  topLevelComponents: readonly ComponentIR[];
  /** True when this frontend opts into `auth: ui` against an `auth: required`
   *  backend — `useSession()` + the verified claims are then available, so a
   *  page's `requires` gate renders a client-side `<Forbidden/>` guard.
   *  Optional: only the React generator wires the page gate from this field
   *  (Vue/Svelte reuse this context and do not read it), so absent means
   *  "ungated". */
  authUi?: boolean;
  /** What a visitor who is not signed in can have on screen (`visitorReach`):
   *  there `currentUser` may be null.  Absent on a ui with no public page. */
  visitors?: VisitorReach;
  /** Generate-time source-map recorder (`--sourcemap`) — see
   *  `PlatformSurface.emitProject`'s doc comment.  Absent means "record
   *  nothing" (the default, flag-off shape). */
  sourcemap?: SourceMapRecorder;
  /** True when this UI has extractable user-visible strings and should emit
   *  translation calls (M-T1.11 React runtime).  When set, each page/component
   *  body walks with an `i18nPrefix` (`page.<Name>` / `component.<Name>`) so a
   *  literal text slot emits `{t("<key>", "<default>")}` against the generated
   *  `src/i18n.ts` shim; absent → raw text (byte-identical to pre-i18n). */
  i18nEnabled?: boolean;
  /** The domain facts a page / component body walk reads, built from the
   *  Frontend Contract.  A host that emits no walker page objects passes the
   *  empty model. */
  walkerModel: WalkerModel;
  /** Where each page and component was declared, by construct id, for the
   *  `--sourcemap` file regions (the Frontend Contract carries no source
   *  origins: they name local files). */
  sourceOrigins?: ReadonlyMap<string, OriginRef>;
  /** The model each scaffold page's aggregate page object renders from. */
  frontendAggregate: FrontendAggregateResolver;
}

/** Compute the relative-path prefix from a page's emit
 *  path back to the `src/` root.  Used by the walker shell to
 *  rewrite per-pack `../api/X` and `../lib/format` imports so they
 *  resolve correctly regardless of how deep the page lives.
 *
 *    src/pages/x.tsx                 → "../"
 *    src/pages/orders/list.tsx       → "../../"
 *    src/pages/workflows/fulfill_order/x → "../../../"
 *
 *  Strips a leading `src/` segment before counting, since some call
 *  sites pass paths rooted at the project root rather than `src/`. */
function computeSrcImportPrefix(emitPath: string): string {
  let path = emitPath;
  if (path.startsWith("src/")) path = path.slice(4);
  // Count directory hops from `src/` (root) to the file's parent.
  // `pages/x.tsx` has one segment of directories (`pages/`) → 1 hop.
  // `pages/orders/list.tsx` has two (`pages/orders/`) → 2 hops.
  const dirCount = path.split("/").length - 1;
  return "../".repeat(Math.max(dirCount, 1));
}

/** Where construct `id` was declared: the caller's source origin, else the
 *  one the node carries. */
function originOf(
  ctx: PageEmitContext,
  id: string,
  own: OriginRef | undefined,
): OriginRef | undefined {
  return ctx.sourceOrigins?.get(id) ?? own;
}

export interface SubframedRoutes {
  /** The frame the sub-frames sit in: the default shell or the ui's frame
   *  (`shell`), an area's frame, or no frame at all (`outOfShell`). */
  host: { kind: "shell" } | { kind: "outOfShell" } | { kind: "areaFrame"; key: string };
  /** The `subframeKey`s wrapping these routes, outermost first. */
  chain: string[];
  routes: import("./templating/preparers/app-shell.js").ExtraPageRoute[];
}

export function hostKey(host: SubframedRoutes["host"]): string {
  return host.kind === "areaFrame" ? `area:${host.key}` : host.kind;
}

/** Collect the AppShell `extraRoutes` for non-conventional explicit pages,
 *  partitioned by the frame that wraps them.  Channels:
 *    - `inShell`: no nearer frame — mounted inside the AppShell layout-route
 *      alongside conventional scaffold routes.
 *    - `outOfShell`: under `frame: none` — mounted as sibling routes OUTSIDE
 *      every layout wrapper, getting no chrome at all.
 *    - `areaFrames`: under an area's own `frame:`, keyed by `frameKey`. */
export function deriveExtraRoutesFromUi(
  ui: UiIR,
  topLevelComponents: readonly ComponentIR[] = [],
  nameCtx: PageNameCtx = { aggregateNames: [], workflowNames: [] },
): {
  inShell: import("./templating/preparers/app-shell.js").ExtraPageRoute[];
  outOfShell: import("./templating/preparers/app-shell.js").ExtraPageRoute[];
  /** Routes under an area's `frame:`, keyed by `frameKey`. */
  areaFrames: Map<string, import("./templating/preparers/app-shell.js").ExtraPageRoute[]>;
  /** Routes of pages inside an area's `subframe:`, grouped by the frame that
   *  wraps them and the sub-frame chain (outermost first). */
  subframed: SubframedRoutes[];
} {
  const subframed: SubframedRoutes[] = [];
  const areaFrames = new Map<
    string,
    import("./templating/preparers/app-shell.js").ExtraPageRoute[]
  >();
  const inShell: import("./templating/preparers/app-shell.js").ExtraPageRoute[] = [];
  const outOfShell: import("./templating/preparers/app-shell.js").ExtraPageRoute[] = [];
  // Same name→params map the page emitter builds, so
  // route derivation recognises pages whose body is a user-component
  // invocation.  Top-level components seed the map first; ui-scope
  // entries override on collision.
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  for (const page of ui.pages) {
    if (!page.route) continue;
    if (classifyPage(page, nameCtx).kind !== "custom") continue;
    if (page.body) {
      const route: import("./templating/preparers/app-shell.js").ExtraPageRoute = {
        // Both halves come from the page's emit identity, NOT from `page.name`.
        // The component name must match what `emitPagesForUi` writes into the
        // module (`pageEmitName`), and the import must name the path the same
        // pass wrote it to (`page.emitPath`).  Reconstructing either by
        // convention diverged the router from the emitter the moment an
        // `area { … }` existed: the file landed at `src/pages/ops/dashboard.tsx`
        // while the router imported `./pages/dashboard` (TS2307), and two
        // same-named pages in different areas imported one identifier twice.
        componentName: pageEmitName(page, nameCtx),
        importFrom: pageModuleSpecifier(page),
        route: page.route,
      };
      const frame = frameOfPage(ui, page);
      const chain = subframesOfPage(ui, page).map(subframeKey);
      if (chain.length > 0) {
        const host: SubframedRoutes["host"] =
          frame && frameForm(frame) === "none"
            ? { kind: "outOfShell" }
            : frame && frame.area.length > 0
              ? { kind: "areaFrame", key: frameKey(frame) }
              : { kind: "shell" };
        const group = subframed.find(
          (g) => hostKey(g.host) === hostKey(host) && g.chain.join("/") === chain.join("/"),
        );
        if (group) group.routes.push(route);
        else subframed.push({ host, chain, routes: [route] });
      } else if (frame && frameForm(frame) === "none") {
        outOfShell.push(route);
      } else if (frame && frame.area.length > 0) {
        const key = frameKey(frame);
        areaFrames.set(key, [...(areaFrames.get(key) ?? []), route]);
      } else {
        inShell.push(route);
      }
    }
  }
  return { inShell, outOfShell, areaFrames, subframed };
}

export function emitPagesForUi(ui: UiIR, ctx: PageEmitContext): Map<string, string> {
  const out = emissionSink("generator/react/pages-emitter");
  const pageCtx = ctx.pageNames;
  const walkerModel = ctx.walkerModel;

  // Build the per-ui name→params map the walker uses to resolve
  // cross-component invocations.  Top-level components seed the map
  // first; ui-scope entries override on collision so a ui can shadow
  // a workspace-wide name when needed.
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of ctx.topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  // Page name → declared route, so an `Action`'s `then: navigate(<Page>)`
  // targets the page's real path (only routable pages are included).
  const pageRoutes = new Map<string, string>();
  for (const page of ui.pages) {
    if (!page.route) continue;
    pageRoutes.set(page.name, page.route);
    // Also under the route: generated pages of several areas share a name
    // (`Detail`), and a form asks whether a route exists.
    pageRoutes.set(page.route, page.route);
  }
  // Menu links to a gated page render behind that page's gate.
  const navGates = navLinkGates(ui, ctx.authUi ?? false);
  // Extern frontend functions (extern-function-hook-escape-hatch.md §3):
  // emit the typed signature + conformance shim per declaration; body
  // calls register through `externFunctionNames` and the page /
  // component shells import each used shim.
  const externFunctionNames = new Set<string>();
  // Declared value objects, for a `valueobject`-typed signature/prop — spelled
  // structurally by the shared prop layer, which needs the VO's fields.
  const valueObjects = ctx.valueObjects;
  for (const fn of ui.functions ?? []) {
    externFunctionNames.add(fn.name);
    out.set(
      externFunctionSignaturePath(fn.name),
      buildExternFunctionSignature(fn, undefined, valueObjects),
    );
    out.set(externFunctionShimPath(fn.name), buildExternFunctionShim(fn));
  }
  // Merge top-level + ui-scope components, ui-scope last so it wins
  // by overwriting the earlier entry under the same name.  Both
  // flavours emit identical `src/components/<Name>.tsx` files.
  const emittedComponents = new Map<string, ComponentIR>();
  for (const c of ctx.topLevelComponents) emittedComponents.set(c.name, c);
  for (const c of ui.components) emittedComponents.set(c.name, c);
  // Call sites import an extern component from its shim, not the component
  // directory, so every page and component file needs the extern names.
  const externComponentNames = new Set(
    [...emittedComponents.values()].filter((c) => c.extern).map((c) => c.name),
  );
  for (const c of emittedComponents.values()) {
    const componentConstruct = `${ui.name}.${c.name}`;
    // Extern component: Loom owns a re-export shim plus a typed
    // `<Name>.props.ts` in the machine-owned extern directory; the user owns
    // the hand-written module at the `from` path, which may sit in
    // `src/components/` itself.  No body is walked.
    if (c.extern) {
      const shimPath = externComponentShimPath("react", c.name, ".tsx");
      const shimContent = renderExternComponentShim(c.name, c.externPath ?? "");
      out.set(shimPath, shimContent);
      ctx.sourcemap?.file(
        shimPath,
        shimContent,
        originOf(ctx, componentConstruct, c.origin),
        componentConstruct,
      );
      const propsPath = externComponentPropsPath("react", c.name);
      const propsContent = renderExternComponentProps(
        c.name,
        c.params,
        new Set(ctx.pageNames.aggregateNames),
        valueObjects,
        !isBuiltinFrozenPack(ctx.pack.manifest.name),
      );
      out.set(propsPath, propsContent);
      ctx.sourcemap?.file(
        propsPath,
        propsContent,
        originOf(ctx, componentConstruct, c.origin),
        componentConstruct,
      );
      // The hand-written module itself, on a live pack: written by `ddd
      // scaffold`, and missing it refuses generation.
      if (!isBuiltinFrozenPack(ctx.pack.manifest.name)) {
        out.set(
          externTsxUserFile(c.externPath ?? ""),
          hatchStub(
            renderExternComponentStub(c.name, c.externPath ?? "", c.params),
            componentConstruct,
          ),
        );
      }
      continue;
    }
    const componentPath = `src/components/${c.name}.tsx`;
    const componentContent = renderUserComponentFile(
      c.name,
      c.params,
      c.state,
      c.body!,
      ctx.pack,
      userComponents,
      // The ui's api handles — the SAME list the page shell below gets.  A
      // component body reads (`QueryView { of: Sales.Order.all }`) exactly as
      // a page body does; handed `[]` the handle resolved to nothing and the
      // walk emitted `/* unresolved: Sales */ undefined.Order.all…`.
      ui.apiParams,
      new Set(ctx.pageNames.aggregateNames),
      valueObjects,
      walkerModel,
      pageRoutes,
      externFunctionNames,
      c.derived,
      // `auth: ui` enables currentUser-only operation `requires` gating on
      // `Action(...)` buttons in this component.
      ctx.authUi,
      // Named, typed component event handlers (Proposal A Stage 1).
      c.actions,
      // i18n key prefix — `component.<Name>` matches the catalog.
      ctx.i18nEnabled ? componentKeyPrefix(ui, c) : undefined,
      externComponentNames,
      navGates,
      ctx.visitors?.components.has(c.name) ?? false,
    );
    out.set(componentPath, componentContent);
    ctx.sourcemap?.file(
      componentPath,
      componentContent,
      originOf(ctx, componentConstruct, c.origin),
      componentConstruct,
    );
  }

  // The hand-written modules of the extern functions, on a live pack: written
  // by `ddd scaffold`, and a missing one refuses generation.  Functions that
  // share a `from` path share its module.
  if (!isBuiltinFrozenPack(ctx.pack.manifest.name)) {
    const byModule = new Map<string, UiFunctionIR[]>();
    for (const fn of ui.functions ?? []) {
      const file = externFunctionUserFile(fn.externPath);
      byModule.set(file, [...(byModule.get(file) ?? []), fn]);
    }
    for (const [file, fns] of byModule) {
      out.set(file, hatchStub(renderExternFunctionStub(fns), `${ui.name}.${fns[0]!.name}`));
    }
  }

  for (const page of ui.pages) {
    // Every page (scaffold OR explicit) routes through the walker.  Scaffold
    // pages carry their full body tree directly from the macro's
    // `_body-builders.ts` scaffolders, so by the time we're here the body is
    // always walker-eligible.  `classifyPage` distinguishes scaffold pages (the
    // per-aggregate page-object emitter above handles those) from `custom` ones
    // (which get the walker-side per-page page-object).
    if (page.body) {
      // `page.emitPath` overrides the default
      // `src/pages/<page-snake>.tsx` location.  Set by lowering from the
      // `area` containment path, or by the scaffold expander to land
      // rewritten pages at their conventional archetype path
      // (`src/pages/<plural>/<arch>.tsx`) so URL/file shape stays stable.
      // Goes through the SHARED derivation so the router's import
      // (`pageModuleSpecifier`, same helper) can never name a different
      // module than the one written here.
      const emitPath = pageEmitPath(page);
      // Relative-path prefix from the emitted TSX back
      // to `src/`.  Default-located walker pages (`src/pages/<x>.tsx`)
      // need 1 hop (`"../"`); scaffold-expanded pages at
      // `src/pages/<plural>/<arch>.tsx` need 2 hops (`"../../"`).
      // Computed from the depth difference between emitPath and
      // `src/`.
      const srcImportPrefix = computeSrcImportPrefix(emitPath);
      const pageContent = renderCustomLayoutPage(
        // Component function name stays the aggregate-qualified `OrderList`
        // form even though the scaffold names the page by role (`List`) — see
        // `pageEmitName`.  Matches the origin-bound router import.
        pageEmitName(page, pageCtx),
        page.body!,
        ctx.pack,
        page.params,
        page.state,
        page.title,
        userComponents,
        ui.apiParams,
        new Set(ctx.pageNames.aggregateNames),
        walkerModel,
        srcImportPrefix,
        walkerWorkflowsOf(ctx.walkerModel),
        pageRoutes,
        externFunctionNames,
        page.derived,
        // `page { requires <expr> }` UI gate — only meaningful when the
        // frontend has a verified session to evaluate it against.
        // A public page has none: everybody passes.
        ctx.authUi && !ctx.visitors?.pages.has(page) ? page.requires : undefined,
        // `auth: ui` also enables currentUser-only operation `requires`
        // gating on `Action(...)` buttons inside the body.
        ctx.authUi,
        // Named, typed page event handlers — hoisted as `const <name> = …`
        // and bound by bare `onSubmit: <name>` references.
        page.actions,
        // i18n key prefix — `page.<Name>` matches the catalog (the scaffold's
        // role-scoped `page.name`, e.g. `List`, not the emit name `OrderList`).
        ctx.i18nEnabled ? pageKeyPrefix(ui, page) : undefined,
        externComponentNames,
        navGates,
        valueObjects,
        ctx.visitors?.pages.has(page) ?? false,
      );
      out.set(emitPath, pageContent);
      const pageConstruct = pageConstructId(ui.name, page);
      ctx.sourcemap?.file(
        emitPath,
        pageContent,
        originOf(ctx, pageConstruct, page.origin),
        pageConstruct,
      );
    }
    // Bodies the v0 dispatcher doesn't recognise are silently
    // skipped (e.g. user-defined components composed of stdlib
    // bits).  A future change expands the walker's component table.
  }
  return out;
}
