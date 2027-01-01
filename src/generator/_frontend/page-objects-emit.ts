// Playwright page-object emission walked from `ui.pages`.
//
// Each scaffold page contributes to its archetype's page-object file:
//
//   aggregate-list / aggregate-new / aggregate-detail
//     → one shared `e2e/pages/<camel-agg>.ts` per aggregate
//       (covers all three classes ListPage / NewPage / DetailPage)
//   workflow-form
//     → `e2e/pages/workflows/<snake-name>.ts` per workflow
//
// Custom (walker-emitted) pages get one class per page over the testids the
// shared walker core collects while walking the page body.  The walk runs
// through the HOST's own `WalkerTarget`, passed in by the caller: page
// objects key on testids, not on the rendering framework, so this module
// stays framework-neutral and every frontend shares it.

import { createdIdOf } from "../../ir/plan/created-id.js";
import type { ComponentIR, PageApiOpIR, ParamIR, UiIR } from "../../ir/types/loom-ir.js";
import { authoredOperandOf } from "../../ir/util/api-forms.js";
import {
  classifyPage,
  type PageKind,
  type PageNameCtx,
  pageEmitName,
} from "../../ir/util/page-kind.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { emissionSink } from "../../util/emission-sink.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import type { LoadedPack } from "../_packs/loader.js";
import type { WalkerTarget } from "../_walker/target.js";
import { isWalkableLayoutBody, walkBody } from "../_walker/walker-core.js";
import type { WalkerModel } from "../_walker/walker-model.js";
import {
  type FrontendAggregate,
  type FrontendAggregateResolver,
  field,
} from "./aggregate-model.js";
import { pageFileBase } from "./page-identity.js";
import {
  buildPageObjectModule,
  type PageObjectRoutes,
  type SelectStyle,
} from "./page-objects-builder.js";
import { buildWalkerPageObject } from "./walker-page-objects.js";
import {
  buildWorkflowPageObject,
  type WorkflowPageObjectResolver,
} from "./workflow-page-object.js";

/** What page-object emission reads besides the page IR. */
export interface PageObjectEmitContext {
  /** The aggregates and workflows the frontend serves, in context order: a
   *  page's kind is classified against them. */
  pageNames: PageNameCtx;
  /** The model each scaffold page's aggregate page object renders from. */
  frontendAggregate: FrontendAggregateResolver;
  /** The model each scaffold workflow form's page object renders from. */
  workflowPageObject: WorkflowPageObjectResolver;
  /** Loaded design pack the custom-page body walk renders through. */
  pack: LoadedPack;
  /** Top-level (workspace-wide) components; a ui-scope component of the same
   *  name overrides one. */
  topLevelComponents: readonly ComponentIR[];
  /** The domain facts a custom-page body walk reads.  A host that emits no
   *  walker page objects passes the empty model. */
  walkerModel: WalkerModel;
}

export interface PageObjectEmitOptions {
  /** The host's walker target.  When set, each custom walker page gets a
   *  page object over the testids its body walk collects; absent, only the
   *  scaffold-archetype page objects emit (a host whose forms do not render
   *  through the shared pack form templates cannot walk its pages here). */
  walkerTarget?: WalkerTarget;
  /** How choice fields (`enum` / `X id`) are driven in the fill blocks.
   *  Combobox (default) for the portal-select frontends; `"native"` for
   *  frontends rendering a real `<select>` — Playwright drives those with
   *  `selectOption`, and native mode needs no per-option testids. */
  selectStyle?: SelectStyle;
  /** How a module path is spelled; as it stands when left out.  A framework
   *  with the `dashedFiles` fact passes `kebabFile`. */
  spellPath?: (path: string) => string;
  /** The host generates a page for every body, not only for a layout.  React
   *  passes it; the other hosts are frozen and keep dropping a page whose body
   *  is a bare value or a `For`. */
  everyBody?: boolean;
  /** See `buildPageObjectModule`. */
  rowLink?: "test-id" | "href";
  /** See `buildPageObjectModule`. */
  fillsOptional?: boolean;
  /** The host's router mounts a page named as a generated one at the route it
   *  declares.  React does; a frozen host's stays at the generated route. */
  ownRoutes?: boolean;
}

/** `agg` with the create its New page sends, when that is the author's command
 *  at the create's route and opens the new record. */
function withAuthoredCreate(
  agg: FrontendAggregate,
  ui: UiIR,
  ctx: PageObjectEmitContext,
): FrontendAggregate {
  const page = ui.pages.find((p) => {
    const kind = classifyPage(p, ctx.pageNames);
    return kind.kind === "aggregate-new" && kind.aggregateName === agg.name;
  });
  let form: PageApiOpIR | undefined;
  walkExprDeep(page?.body, (e) => {
    if (e.kind === "call" && e.name === "CreateForm") form ??= authoredOperandOf(e)?.pageApiOp;
  });
  const sent = form?.sent;
  const home = ctx.walkerModel.homes.find((h) => h.name === sent?.context);
  if (!form || !home || !sent?.form?.record || !createdIdOf(sent, agg.name)) return agg;
  return {
    ...agg,
    restCreate: true,
    authoredCreate: `${upperFirst(form.operationId)}Request`,
    createFields: ctx.walkerModel.requestFields(home, sent.form.record).map(field),
  };
}

/** The routes the ui's List / New / Detail pages of `aggregate` declare. */
function routesOf(aggregate: string, ui: UiIR, pageNames: PageNameCtx): PageObjectRoutes {
  const routeOf = (kind: PageKind["kind"]): string | undefined =>
    ui.pages.find((p) => {
      const k = classifyPage(p, pageNames);
      return k.kind === kind && "aggregateName" in k && k.aggregateName === aggregate;
    })?.route;
  const detail = routeOf("aggregate-detail");
  return {
    list: routeOf("aggregate-list"),
    new: routeOf("aggregate-new"),
    detail: detail?.split(":").length === 2 ? detail : undefined,
  };
}

/** `agg` with what the ui has a page or a form for: no create without a New page, and
 *  no operations in a ui that holds no `OperationForm`. */
function onItsPages(agg: FrontendAggregate, ui: UiIR, pageNames: PageNameCtx): FrontendAggregate {
  const hasNew = routesOf(agg.name, ui, pageNames).new !== undefined;
  let hasForm = false;
  for (const { body } of [...ui.pages, ...ui.components])
    if (body)
      walkExprDeep(body, (e) => {
        if (e.kind === "call" && e.name === "OperationForm") hasForm = true;
      });
  return {
    ...agg,
    restCreate: agg.restCreate && hasNew,
    operations: hasForm ? agg.operations : [],
  };
}

export function emitPageObjectsForUi(
  ui: UiIR,
  ctx: PageObjectEmitContext,
  options: PageObjectEmitOptions = {},
): Map<string, string> {
  const selectStyle = options.selectStyle ?? "combobox";
  const spellPath = options.spellPath ?? ((path: string) => path);
  const out = emissionSink("generator/_frontend/page-objects-emit");
  const pageCtx = ctx.pageNames;
  const seenAggregates = new Set<string>();
  const seenWorkflows = new Set<string>();

  for (const page of ui.pages) {
    // Only scaffold pages dispatch to the per-aggregate / per-workflow
    // builders; custom pages get the walker-side page object below.
    const origin = classifyPage(page, pageCtx);
    if (origin.kind === "custom") continue;
    switch (origin.kind) {
      case "aggregate-list":
      case "aggregate-new":
      case "aggregate-detail": {
        // One file per aggregate, regardless of how many of its archetypes
        // appear — `buildPageObjectModule` covers all three classes.
        if (seenAggregates.has(origin.aggregateName)) break;
        seenAggregates.add(origin.aggregateName);
        const served = ctx.frontendAggregate(origin.aggregateName, origin.contextName);
        if (!served) break;
        const created = options.fillsOptional ? withAuthoredCreate(served, ui, ctx) : served;
        const model = options.ownRoutes ? onItsPages(created, ui, pageCtx) : created;
        out.set(
          `e2e/pages/${lowerFirst(model.name)}.ts`,
          buildPageObjectModule(
            model,
            undefined,
            selectStyle,
            options.rowLink,
            options.fillsOptional,
            options.ownRoutes ? routesOf(model.name, ui, pageCtx) : undefined,
          ),
        );
        break;
      }
      case "workflow-form": {
        if (seenWorkflows.has(origin.workflowName)) break;
        seenWorkflows.add(origin.workflowName);
        const wf = ctx.workflowPageObject(origin.workflowName, origin.contextName);
        if (!wf) break;
        out.set(
          spellPath(`e2e/pages/workflows/${snake(wf.name)}.ts`),
          buildWorkflowPageObject(
            wf,
            undefined,
            selectStyle,
            options.fillsOptional,
            options.ownRoutes ? page.route : undefined,
          ),
        );
        break;
      }
      // Index pages and Home have no testable form or table: the index
      // pages are tested via their child links, Home via its summary cards.
      case "workflows-index":
      case "home":
        break;
    }
  }

  // Path-collision contract: scaffold-archetype pages own
  // `e2e/pages/<aggregate-camel>.ts`; walker pages emit at
  // `e2e/pages/<page-file-base>.ts`.  An explicit page named identically to a
  // scaffold-aggregate fragment is skipped rather than overwriting it.
  const target = options.walkerTarget;
  if (!target) return out;
  const userComponents = userComponentsMap(ui, ctx.topLevelComponents);
  for (const page of ui.pages) {
    if (classifyPage(page, pageCtx).kind !== "custom") continue;
    if (!page.body) continue;
    if (!options.everyBody && !isWalkableLayoutBody(page.body, userComponents)) continue;
    const paramNames = new Set(page.params.map((p) => p.name));
    const stateNames = new Set(page.state.map((s) => s.name));
    const { collectedTestids } = walkBody(
      page.body,
      target,
      ctx.pack,
      paramNames,
      stateNames,
      userComponents,
      ui.apiParams,
      new Map(),
      ctx.walkerModel,
    );
    // Keyed on the page's emit identity, not its bare name: two custom pages
    // sharing a name across areas must not collapse onto one file.
    const path = spellPath(`e2e/pages/${pageFileBase(page, pageCtx)}.ts`);
    if (out.has(path)) continue;
    out.set(
      path,
      buildWalkerPageObject({
        pageName: pageEmitName(page, pageCtx),
        params: page.params,
        route: page.route ?? "",
        testids: collectedTestids,
      }),
    );
  }
  return out;
}

/** The ui's component-name → params map: top-level components seed it,
 *  ui-scope entries override on collision. */
function userComponentsMap(
  ui: UiIR,
  topLevelComponents: readonly ComponentIR[],
): Map<string, readonly ParamIR[]> {
  const map = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) map.set(c.name, c.params);
  for (const c of ui.components) map.set(c.name, c.params);
  return map;
}
