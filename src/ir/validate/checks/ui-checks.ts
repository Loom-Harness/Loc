// -------------------------------------------------------------------------
// UI page-body checks — `validateUiBodies` orchestrator.  Packet 2.6
// (wave-2) split the former 3.0k-line monolith's private per-primitive
// check helpers into the per-theme leaves below (plus a small `ui-checks-
// shared.ts` hub for the handful of helpers used across more than one
// theme); every name this module exported before the split is still
// exported from here (either defined in place or re-exported), so
// `from "./checks/ui-checks.js"` call sites (validate.ts, tests) needed no
// edits.  `validateUiBodies` itself stays here — it IS the orchestrator,
// dispatching into every leaf below, the ui-theme analogue of
// `validate.ts`'s `validateLoomModel`.
// -------------------------------------------------------------------------

export {
  CONTROLLED_MODAL_OP_FORM_FRAMEWORKS,
  TABLE_FILTER_FRAMEWORKS,
} from "./ui-collection-display-checks.js";
export { validateUiPageIdentity } from "./ui-page-identity-checks.js";

import { hostReadsThroughApis } from "../../../platform/reads-through-apis.js";
import { servedPerContext } from "../../../util/builtin-aggregates.js";
import { plural, upperFirst } from "../../../util/naming.js";
import { camelId, opCreate } from "../../../util/openapi-ids.js";
import { frameworksWithScope } from "../../../util/target-capabilities.js";
import type {
  AggregateIR,
  ComponentIR,
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  FindIR,
  ProjectionIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { restCreateName } from "../../util/canonical-lifecycle.js";
import { operationIdOf } from "../../util/declared-request.js";
import { pagedFindRoutes } from "../../util/paged-find-routes.js";
import {
  groupedProjectionNames,
  projectionReadShape,
  readableProjectionNames,
  recordProjectionNames,
} from "../../util/projection-read.js";
import { routeOperationsOf } from "../../util/route-operations.js";
import { uiContextsByPrecedence } from "../../util/ui-contexts.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import {
  type BodyCheckCtx,
  checkActionBodies,
  checkBody,
  checkRecordUses,
  checkToastMessages,
} from "./ui-action-body-checks.js";
import {
  checkChartArgs,
  checkControlledModalOpForm,
  checkDataGrid,
  checkFixedSlotArity,
  checkFrontendCollectionOps,
  checkOperationFormShape,
  checkPrimitiveArgForms,
  checkPrimitiveNamedArgs,
  checkPrimitiveNamedArgValues,
  checkTableFilterSupport,
} from "./ui-collection-display-checks.js";
import { checkUserComponentSupport } from "./ui-component-deferral-checks.js";
import { checkPrimitiveNeeds } from "./ui-primitive-needs-checks.js";
import {
  checkMarkupInCollectionLambda,
  checkMoneyInTextSlot,
  type MoneySlotCtx,
} from "./ui-render-slot-checks.js";

// Re-exported so every name this file exported before the packet-2.6 split is
// still reachable at its original path — `COMPONENT_DEFERRALS` is read by
// `test/ir/user-component-deferred.test.ts`, the behavioural derivation that
// ratchets COMPONENT_FILTERING_FRAMEWORKS below.
export { COMPONENT_DEFERRALS } from "./ui-component-deferral-checks.js";

import { declaredName } from "../../util/view-names.js";
import { checkApiAnswers } from "./ui-api-answer-checks.js";
import {
  type CallableNames,
  checkAsyncEffectArgs,
  checkCreateFormOf,
  checkDestroyFormOf,
  checkInstanceEffectRouteId,
  checkOfReadBinds,
  checkOfReadResolves,
  checkOfReadRouted,
  checkOpFormRouteId,
  checkPageApiShaped,
  checkRouteIdRead,
  checkSlotOutsideComponent,
  checkSubPrimitivePlacement,
  checkThenEffects,
  checkUnknownPageElements,
  pageWhere,
  type ReadHost,
} from "./ui-page-structure-checks.js";
import { checkUnresolvedRefs } from "./ui-unresolved-ref-checks.js";

/** Frameworks whose page reads are in-process calls (no route needed). */
const IN_PROCESS_READS = frameworksWithScope("reads:in-process");
/** Frameworks whose page reads build their URL from the derived find path. */
const FIND_PATH_READS = frameworksWithScope("reads:derived-find-path");

/** What the bodies of one ui may name, by bare name, over `contexts` in the order of
 *  `uiContextsByPrecedence`: the last declaration of a name is the one the ui means. */
function namesFor(loom: EnrichedLoomModel, contexts: readonly EnrichedBoundedContextIR[]) {
  const aggByName = new Map<string, AggregateIR>();
  for (const c of contexts) for (const a of c.aggregates) aggByName.set(a.name, a);
  const unansweredByType = new Map<string, Map<string, "function" | "derived">>();
  for (const c of contexts)
    for (const d of [...c.aggregates, ...c.aggregates.flatMap((a) => a.parts), ...c.valueObjects]) {
      const known = unansweredByType.get(d.name) ?? new Map<string, "function" | "derived">();
      for (const f of d.functions) known.set(f.name, "function");
      if (c.valueObjects.some((v) => v === d))
        for (const x of d.derived) known.set(x.name, "derived");
      unansweredByType.set(d.name, known);
    }
  const payloads = contexts.flatMap((c) => c.payloads);
  // The api-hook detector (`tryDetectApiHook`, patterns A–G) resolves a
  // method-call receiver rooted at a declared aggregate / workflow name, or
  // the magic `Views` handle — even in a ui that names no api.  Mirror that
  // acceptance so F2 only flags receivers the walker truly can't resolve.
  const aggNames = new Set<string>();
  const workflowNames = new Set<string>();
  // The workflows that keep an instance (a correlation field names the row a
  // `<Wf>.instances` read selects); the others have no instance to read.
  const instanceWorkflowNames = new Set<string>();
  // Projection names drive F3 (`loom.ui-projection-read-unsupported`): every
  // declared projection is a candidate, and the READABLE subset (unkeyed
  // query-time — singleton or grouped) is subtracted below, leaving the
  // flavours with no frontend client (keyed, folded) to be rejected.
  const projectionNames = new Set<string>();
  for (const c of contexts) {
    for (const a of c.aggregates) aggNames.add(a.name);
    for (const w of c.workflows) {
      workflowNames.add(w.name);
      if (w.correlationField !== undefined) instanceWorkflowNames.add(w.name);
    }
    for (const p of c.projections) projectionNames.add(p.name);
  }
  const enumNames = contexts.flatMap((c) => c.enums.map(declaredName));
  const readableProjections = readableProjectionNames(contexts);
  const workflowStarts = new Map<string, string>();
  const operationCalls = new Map(
    contexts.flatMap((c) =>
      c.aggregates.flatMap((a) => [
        [`${a.name}.create`, camelId(opCreate(a.name, restCreateName(a)))] as const,
        ...a.operations.map(
          (o) => [`${a.name}.${o.name}`, camelId(operationIdOf(c.payloads, a, o.name))] as const,
        ),
      ]),
    ),
  );
  // A built-in several contexts hold is called by its holder's operations; the
  // last holder's stand in for all.
  for (const c of contexts) {
    for (const a of c.aggregates.filter(servedPerContext)) {
      const held = `${upperFirst(c.name)}${a.name}`;
      operationCalls.set(`${a.name}.all`, `list${upperFirst(c.name)}${plural(a.name)}`);
      operationCalls.set(`${a.name}.byId`, `get${held}ById`);
      for (const o of a.operations) operationCalls.set(`${a.name}.${o.name}`, `${o.name}${held}`);
    }
  }
  for (const sys of loom.systems) {
    for (const api of sys.apis) {
      for (const op of routeOperationsOf(api.routes, contexts)) {
        if (op.startsWorkflow) workflowStarts.set(op.startsWorkflow, op.id);
      }
    }
  }
  const listProjections = new Set(
    contexts
      .flatMap((c) => c.projections)
      .filter((p) => projectionReadShape(p) === "many")
      .map((p) => p.name),
  );
  // The `Chart` arg gates need the GROUPED subset plus each projection's
  // resolved row shape (`wireShape`) to validate the accessor lambdas against.
  const groupedReadable = groupedProjectionNames(contexts);
  const recordProjections = recordProjectionNames(contexts);
  const projectionsByIrName = new Map<string, ProjectionIR>();
  for (const c of contexts) {
    for (const p of c.projections) projectionsByIrName.set(p.name, p);
  }
  // aggregate → its repository's finds by name.  The Angular component gate
  // reads it to tell a REACTIVE query (a user `find`, or a paged `all`, whose
  // args the query re-reads lazily) from a plain hoisted read — the same
  // distinction `adjustFindHookArgs` makes in the walker.
  const findsByAggregate = new Map<string, Map<string, FindIR>>();
  for (const c of contexts) {
    for (const r of c.repositories) {
      const m = findsByAggregate.get(r.aggregateName) ?? new Map<string, FindIR>();
      for (const f of r.finds) m.set(f.name, f);
      findsByAggregate.set(r.aggregateName, m);
    }
  }
  return {
    aggByName,
    unansweredByType,
    payloads,
    aggNames,
    workflowNames,
    instanceWorkflowNames,
    projectionNames,
    enumNames,
    readableProjections,
    workflowStarts,
    operationCalls,
    listProjections,
    groupedReadable,
    recordProjections,
    projectionsByIrName,
    findsByAggregate,
  };
}

export function validateUiBodies(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) {
    // Frontends whose COMPONENT emitter filters its emitted set (feliz /
    // angular), per mounted ui.  The framework is resolved per-ui —
    // `ui.framework` wins, then the deployable's platform-derived
    // `uiFramework` — because a static-bundle host serves whichever bundle the
    // ui declares (`mountedUis` in system-checks.ts uses the same resolution).
    // Deduped per framework: two deployables serving the same bundle are one
    // gap, not two diagnostics.
    const filteringHosts = new Map<string, Map<string, string>>();
    for (const d of sys.deployables) {
      for (const uiName of [d.uiName, ...(d.hostedUiNames ?? [])]) {
        if (!uiName) continue;
        const fw = sys.uis.find((u) => u.name === uiName)?.framework ?? d.uiFramework;
        if (!fw || !COMPONENT_FILTERING_FRAMEWORKS.has(fw)) continue;
        const byFw = filteringHosts.get(uiName) ?? new Map<string, string>();
        if (!byFw.has(fw)) byFw.set(fw, d.name);
        filteringHosts.set(uiName, byFw);
      }
    }
    // EVERY framework each ui is actually rendered through — the same per-ui
    // resolution as `filteringHosts`, unfiltered.  The per-target body gates
    // below (`loom.table-filter-unsupported`,
    // `loom.modal-controlled-op-form-unsupported`) need it because a
    // static-bundle host serves whichever bundle the ui declares, so the
    // framework that renders a page is not the deployable's platform.
    const renderingHosts = new Map<string, Map<string, string>>();
    for (const d of sys.deployables) {
      for (const uiName of [d.uiName, ...(d.hostedUiNames ?? [])]) {
        if (!uiName) continue;
        const fw = sys.uis.find((u) => u.name === uiName)?.framework ?? d.uiFramework;
        if (!fw) continue;
        const byFw = renderingHosts.get(uiName) ?? new Map<string, string>();
        if (!byFw.has(fw)) byFw.set(fw, d.name);
        renderingHosts.set(uiName, byFw);
      }
    }
    // (There used to be a per-ui Feliz carve-out here: `map` was ungated
    // everywhere but Feliz, because the walker had no lambda seam and emitted a
    // JS arrow into the `.fs` file.  `WalkerTarget.exprLambda` closed that, so
    // the op set below is once again uniform across every frontend — which is
    // what makes this check target-agnostic in fact and not just in intent.)
    // Per ui, every framework that renders it and the paged-find routes its
    // backend serves — what a synthesized-find read needs to be reachable.
    // LiveView reads in-process (no route needed); Feliz and Flutter build
    // their read URLs from the derived find path, so no synthesized find is
    // reachable there.
    const readHostsByUi = new Map<string, ReadHost[]>();
    for (const [uiName, byFw] of renderingHosts) {
      const hosts: ReadHost[] = [];
      for (const [framework, depName] of byFw) {
        const dep = sys.deployables.find((d) => d.name === depName);
        const backend = sys.deployables.find((d) => d.name === dep?.targetName) ?? dep;
        hosts.push({
          framework,
          deployable: depName,
          routes: IN_PROCESS_READS.has(framework)
            ? undefined
            : FIND_PATH_READS.has(framework)
              ? new Map()
              : pagedFindRoutes(sys, backend),
        });
      }
      readHostsByUi.set(uiName, hosts);
    }
    for (const ui of sys.uis) {
      const {
        aggByName,
        unansweredByType,
        payloads,
        aggNames,
        workflowNames,
        instanceWorkflowNames,
        projectionNames,
        enumNames,
        readableProjections,
        workflowStarts,
        operationCalls,
        listProjections,
        groupedReadable,
        recordProjections,
        projectionsByIrName,
        findsByAggregate,
      } = namesFor(loom, [...allContexts(loom), ...uiContextsByPrecedence(sys, ui.name)]);
      const readHosts = readHostsByUi.get(ui.name) ?? [];
      // Only the reference pair refuses a page element left incomplete: a frozen
      // target takes no new refusal of what it renders as a comment.
      const hosts = sys.deployables.filter(
        (d) => d.uiName === ui.name || (d.hostedUiNames ?? []).includes(ui.name),
      );
      const onReferencePair =
        hosts.length > 0 &&
        hosts.every((d) =>
          hostReadsThroughApis({
            platform: d.platform,
            framework: ui.framework,
            design: d.design,
          }),
        );
      const handles = new Set<string>([
        ...ui.apiParams.map((p) => p.name),
        ...aggNames,
        ...workflowNames,
        // An api declaration heads a page's operation call; `loom.api-call-*`
        // judges the operation.
        ...sys.apis.map((a) => a.name),
        "Views",
      ]);
      // UI extern-function names (`function f(…) extern from "…"`) — a bare
      // call to one in an action body lowers to a `private-operation` (no UI
      // function is in `findFunctionInEnv`), so the unresolved-action-ref check
      // must NOT flag it (extern-function-hook-escape-hatch.md).
      const functionNames = new Set<string>((ui.functions ?? []).map((f) => f.name));
      // Component name → its `action`-typed param names — the extern-component
      // Tier 2 behaviour-callback slots, exempt from the lambda-purity check.
      const componentActionParams = new Map<string, ReadonlySet<string>>();
      for (const comp of ui.components) {
        const slots = new Set<string>(
          comp.params.filter((p) => p.type.kind === "action").map((p) => p.name),
        );
        if (slots.size > 0) componentActionParams.set(comp.name, slots);
      }
      const apiParamNames = new Set(ui.apiParams.map((p) => p.name));
      // The row-type resolution the money-slot gate needs: `Item.all` /
      // `<apiHandle>.Item.all` → the aggregate whose `wireShape` types the
      // fields a `data:` / `For` lambda binding reads.
      const moneySlotCtx: MoneySlotCtx = { aggByName, apiParamNames };
      // F4 — the names a render-tree free call may carry, mirroring what the
      // walker resolves at emit time (registry primitive → user component →
      // value-object construction → extern function).
      // Components resolve from TWO scopes, and the gate must mirror both or a
      // shipped example fails on a name the walker resolves fine: the ui-local
      // `component`s, PLUS the ROOT-level ones declared outside any `ui { … }`,
      // which are ambient workspace-wide (`LoomModel.components`, the same
      // global symbol space as `rootValueObjects`).
      const callableNames: CallableNames = {
        components: new Set([...loom.components, ...ui.components].map((c) => c.name)),
        valueObjects: new Set(allContexts(loom).flatMap((c) => c.valueObjects.map(declaredName))),
        functions: new Set((ui.functions ?? []).map((f) => f.name)),
      };
      const recordTypes = { aggByName, unansweredByType };
      const storesByName = new Map(ui.stores.map((s) => [s.name, s]));
      const pageRoutes = new Map(ui.pages.map((p) => [p.name, p.route ?? ""]));
      const refHeads = new Set([...handles, ...projectionNames, ...enumNames]);
      for (const store of ui.stores) {
        checkRecordUses(store, `store '${store.name}'`, recordTypes, diags);
        checkUnresolvedRefs(store, `store '${store.name}'`, refHeads, pageRoutes, diags);
        checkApiAnswers(store, `store '${store.name}'`, diags);
      }
      for (const page of ui.pages) {
        const actionsByName = new Map(page.actions.map((a) => [a.name, a]));
        const ctx: BodyCheckCtx = {
          aggByName,
          projectionNames,
          readableProjections,
          handles,
          apiHandles: apiParamNames,
          workflowNames,
          functionNames,
          componentActionParams,
          exemptLambdas: new Set(),
          scope: new Set(),
          where: pageWhere(page),
          actionsByName,
          storesByName,
        };
        checkBody(page.body, ctx, diags);
        checkRecordUses(page, pageWhere(page), recordTypes, diags);
        checkBody(page.title, ctx, diags);
        checkBody(page.requires, ctx, diags);
        // `derived` bindings too.  They were the one expression surface these
        // checks did NOT walk, which Wave C1 packet 1d-ii found by driving
        // every body position at the F2 gate: `derived v: int = ghost.f(1)`
        // validated clean and reached the walker's unresolved-receiver
        // backstop, the one arm the emitter's own comment calls unreachable.
        for (const d of page.derived) checkBody(d.expr, ctx, diags);
        checkActionBodies(page.actions, ctx, diags);
        checkInstanceEffectRouteId(page, aggNames, apiParamNames, diags);
        checkOpFormRouteId(page, diags);
        if (onReferencePair) checkRouteIdRead(page, pageWhere(page), diags);
        checkDestroyFormOf(page, pageWhere(page), aggByName, diags);
        checkCreateFormOf(page, pageWhere(page), aggByName, payloads, diags);
        checkFrontendCollectionOps(page, pageWhere(page), diags, recordProjections);
        // Audit D3 / D4 — two shapes that validate clean and then break the
        // generated frontend's own typecheck.
        checkMarkupInCollectionLambda(page, pageWhere(page), diags);
        checkMoneyInTextSlot(page, pageWhere(page), moneySlotCtx, diags);
        checkUnknownPageElements(page, pageWhere(page), callableNames, diags);
        checkThenEffects(page, pageWhere(page), callableNames, diags);
        checkSlotOutsideComponent(page, pageWhere(page), diags);
        checkUnresolvedRefs(page, pageWhere(page), refHeads, pageRoutes, diags);
        checkApiAnswers(page, pageWhere(page), diags);
        checkFixedSlotArity(page, pageWhere(page), diags);
        checkOperationFormShape(page, pageWhere(page), diags);
        checkPrimitiveNamedArgs(page, pageWhere(page), diags);
        checkPrimitiveNamedArgValues(page, pageWhere(page), diags);
        checkPrimitiveArgForms(page, pageWhere(page), aggByName, diags);
        if (onReferencePair) checkPrimitiveNeeds(page, pageWhere(page), diags);
        checkOfReadResolves(
          page,
          pageWhere(page),
          apiParamNames,
          aggNames,
          findsByAggregate,
          diags,
        );
        checkOfReadRouted(
          page,
          pageWhere(page),
          apiParamNames,
          aggNames,
          findsByAggregate,
          readHosts,
          diags,
        );
        // Asked BEFORE the operation question above can even be meaningful:
        // does the `of:` read name anything at all?  (`#unbound`.)
        checkOfReadBinds(
          page,
          pageWhere(page),
          apiParamNames,
          aggNames,
          instanceWorkflowNames,
          projectionNames,
          diags,
          workflowNames,
        );
        checkPageApiShaped(
          page,
          pageWhere(page),
          {
            apiParamNames,
            aggNames,
            workflowNames: instanceWorkflowNames,
            projectionNames,
            listProjections,
            workflowStarts,
            operationCalls,
            allWorkflowNames: workflowNames,
          },
          diags,
        );
        checkSubPrimitivePlacement(page, pageWhere(page), diags);
        checkDataGrid(page.body, page.state, pageWhere(page), diags);
        // The `of:` receiver must be an API HANDLE — the walker's Pattern H
        // (`<apiHandle>.<Projection>`) is the only shape that hoists the
        // projection hook, so the gate accepts exactly what resolves.
        checkChartArgs(
          page.body,
          apiParamNames,
          groupedReadable,
          projectionsByIrName,
          pageWhere(page),
          diags,
        );
        checkAsyncEffectArgs(
          pageWhere(page),
          page.actions,
          aggByName,
          apiParamNames,
          aggNames,
          diags,
        );
      }
      // A frame's markup is checked like a component body: the same primitives,
      // the same argument vocabulary.
      const shells = [
        ...(ui.frames ?? []).map((f) => ({
          markup: f.markup,
          where: f.area.length === 0 ? `ui '${ui.name}' frame` : `area '${f.area.join(".")}' frame`,
        })),
        ...(ui.subframes ?? []).map((f) => ({
          markup: f.markup,
          where: `area '${f.area.join(".")}' subframe`,
        })),
      ];
      for (const shell of shells) {
        if (!shell.markup) continue;
        const host: ComponentIR = {
          name: "frame",
          params: [],
          state: [],
          derived: [],
          actions: [],
          body: shell.markup,
          extern: false,
        };
        checkUnresolvedRefs(host, shell.where, refHeads, pageRoutes, diags);
        checkPrimitiveNamedArgs(host, shell.where, diags);
        checkPrimitiveNamedArgValues(host, shell.where, diags);
        checkPrimitiveArgForms(host, shell.where, aggByName, diags);
        checkRecordUses(host, shell.where, recordTypes, diags);
        if (onReferencePair) checkPrimitiveNeeds(host, shell.where, diags);
        checkSubPrimitivePlacement(host, shell.where, diags);
      }
      for (const comp of ui.components) {
        const actionsByName = new Map(comp.actions.map((a) => [a.name, a]));
        const ctx: BodyCheckCtx = {
          aggByName,
          projectionNames,
          readableProjections,
          handles,
          apiHandles: apiParamNames,
          workflowNames,
          functionNames,
          componentActionParams,
          exemptLambdas: new Set(),
          scope: new Set(),
          where: `component '${comp.name}'`,
          actionsByName,
          storesByName,
        };
        checkBody(comp.body, ctx, diags);
        checkRecordUses(comp, `component '${comp.name}'`, recordTypes, diags);
        for (const d of comp.derived) checkBody(d.expr, ctx, diags);
        checkActionBodies(comp.actions, ctx, diags);
        checkDestroyFormOf(comp, `component '${comp.name}'`, aggByName, diags);
        checkCreateFormOf(comp, `component '${comp.name}'`, aggByName, payloads, diags);
        checkFrontendCollectionOps(comp, `component '${comp.name}'`, diags, recordProjections);
        checkMarkupInCollectionLambda(comp, `component '${comp.name}'`, diags);
        checkMoneyInTextSlot(comp, `component '${comp.name}'`, moneySlotCtx, diags);
        checkUnknownPageElements(comp, `component '${comp.name}'`, callableNames, diags);
        checkThenEffects(comp, `component '${comp.name}'`, callableNames, diags);
        checkUnresolvedRefs(comp, `component '${comp.name}'`, refHeads, pageRoutes, diags);
        checkApiAnswers(comp, `component '${comp.name}'`, diags);
        checkFixedSlotArity(comp, `component '${comp.name}'`, diags);
        checkOperationFormShape(comp, `component '${comp.name}'`, diags);
        checkOfReadResolves(
          comp,
          `component '${comp.name}'`,
          apiParamNames,
          aggNames,
          findsByAggregate,
          diags,
        );
        checkOfReadRouted(
          comp,
          `component '${comp.name}'`,
          apiParamNames,
          aggNames,
          findsByAggregate,
          readHosts,
          diags,
        );
        checkOfReadBinds(
          comp,
          `component '${comp.name}'`,
          apiParamNames,
          aggNames,
          instanceWorkflowNames,
          projectionNames,
          diags,
          workflowNames,
        );
        checkPageApiShaped(
          comp,
          `component '${comp.name}'`,
          {
            apiParamNames,
            aggNames,
            workflowNames: instanceWorkflowNames,
            projectionNames,
            listProjections,
            workflowStarts,
            operationCalls,
            allWorkflowNames: workflowNames,
          },
          diags,
        );
        checkPrimitiveNamedArgs(comp, `component '${comp.name}'`, diags);
        checkPrimitiveNamedArgValues(comp, `component '${comp.name}'`, diags);
        checkPrimitiveArgForms(comp, `component '${comp.name}'`, aggByName, diags);
        if (onReferencePair) checkPrimitiveNeeds(comp, `component '${comp.name}'`, diags);
        if (onReferencePair) checkRouteIdRead(comp, `component '${comp.name}'`, diags);
        checkSubPrimitivePlacement(comp, `component '${comp.name}'`, diags);
        checkDataGrid(comp.body, comp.state, `component '${comp.name}'`, diags);
        checkChartArgs(
          comp.body,
          apiParamNames,
          groupedReadable,
          projectionsByIrName,
          `component '${comp.name}'`,
          diags,
        );
        checkAsyncEffectArgs(
          `component '${comp.name}'`,
          comp.actions,
          aggByName,
          apiParamNames,
          aggNames,
          diags,
        );
      }
      // A `store`'s state initialisers and action bodies are the THIRD frontend
      // expression surface.  A store action is emitted by each frontend's own
      // store builder (`react`'s
      // zustand slice, `flutter/store-builder.ts`'s Riverpod notifier, the Feliz
      // Elmish `update` arm), and none of them renders a collection op either:
      // `action tidy() { tags := tags.distinct() }` CRASHES the Feliz emitter
      // (`feliz/fs-expr.ts` has no leaf for it) and emits uncompilable Dart
      // (`state.tags.distinct()`) on Flutter — from a `.ddd` that validated
      // clean.  Same vocabulary gap, same gate.
      for (const store of ui.stores) {
        checkFrontendCollectionOps(store, `store '${store.name}'`, diags, recordProjections);
        checkMarkupInCollectionLambda(store, `store '${store.name}'`, diags);
        checkPageApiShaped(
          store,
          `store '${store.name}'`,
          {
            apiParamNames,
            aggNames,
            workflowNames: instanceWorkflowNames,
            projectionNames,
            listProjections,
            workflowStarts,
            operationCalls,
            allWorkflowNames: workflowNames,
          },
          diags,
        );
        // A store action body is an action body like a page's: a bare call
        // that resolves to no sibling action, ui function or view effect is an
        // unresolved reference (`loom.unresolved-action-ref`), not a backend
        // op — every store emitter renders only those three.
        checkActionBodies(
          store.actions,
          {
            aggByName,
            projectionNames,
            readableProjections,
            handles,
            apiHandles: apiParamNames,
            workflowNames,
            functionNames,
            componentActionParams,
            exemptLambdas: new Set(),
            scope: new Set(store.state.map((s) => s.name)),
            where: `store '${store.name}'`,
            actionsByName: new Map(store.actions.map((a) => [a.name, a])),
            storesByName,
          },
          diags,
        );
      }
      // A `toast(<expr>)` outside the v1 message subset CRASHES every realtime
      // renderer (target-agnostic — the three switches are arm-for-arm equal).
      checkToastMessages(ui, diags);
      // Two per-target body shapes that render on SOME frontends and are
      // dropped on the rest.  Both are keyed on the rendering framework, so the
      // gate stops firing for a target the moment it ports.
      for (const [framework, dName] of renderingHosts.get(ui.name) ?? []) {
        for (const page of ui.pages) {
          checkTableFilterSupport(page, pageWhere(page), framework, dName, diags);
          checkControlledModalOpForm(page, pageWhere(page), framework, dName, diags);
        }
        for (const comp of ui.components) {
          const where = `component '${comp.name}'`;
          checkTableFilterSupport(comp, where, framework, dName, diags);
          checkControlledModalOpForm(comp, where, framework, dName, diags);
        }
      }
      // A user `component` whose shape the hosting frontend's component emitter
      // FILTERS OUT — the component and every call site of it vanish.
      for (const [framework, dName] of filteringHosts.get(ui.name) ?? []) {
        checkUserComponentSupport(
          ui,
          framework,
          dName,
          { aggByName, apiParamNames, aggNames, findsByAggregate },
          diags,
        );
      }
    }
  }
  // A component declared outside every `ui` reads its own parameters and state.
  const noReads: MoneySlotCtx = { aggByName: new Map(), apiParamNames: new Set() };
  const everyRecord = namesFor(loom, allContexts(loom));
  for (const comp of loom.components) {
    checkRecordUses(comp, `component '${comp.name}'`, everyRecord, diags);
    checkMoneyInTextSlot(comp, `component '${comp.name}'`, noReads, diags);
    checkPrimitiveArgForms(comp, `component '${comp.name}'`, everyRecord.aggByName, diags);
  }
}

/** …with ONE framework carved out.  The walker has no `exprLambda` seam: a
 *  `.map(λ)` falls through to `<recv>.map(<args>)` with a hardcoded JS arrow
 *  (`(x) => …`).  That is real code on React/Vue/Svelte/Angular, valid Dart on
 *  Flutter, and HEEx renders it through its own expression renderer — but on FELIZ it emits
 *  verbatim JS into an F# file, which `dotnet fable` rejects.  So `map` keeps
 *  its exemption everywhere except Feliz, where it joins the gated ops rather
 *  than shipping unbuildable output.  Delete this carve-out when the walker
 *  grows a lambda seam and `feliz-target.ts` renders `List.map`. */

// (The `MAP_UNRENDERED_FRAMEWORK = "feliz"` constant this comment used to
//  introduce is gone.  #2729 rendered `map` on all seven emitters and deleted
//  every USE of it — satisfying the "delete this carve-out when feliz-target.ts
//  renders map" condition stated above — but left the declaration behind, where
//  it sat unreferenced until Wave CR1's lint ratchet made a warning fail.)

// -------------------------------------------------------------------------
// `loom.user-component-deferred-target` — a user `component` whose SHAPE the
// Feliz / Angular / Flutter component emitter defers.
//
// THE SILENT VANISH.  All three emitters build their emitted set by FILTERING:
// `emitFelizUserComponents` / `emitAngularUserComponents` /
// `emittableComponentParams` keep only the components whose walked shape their
// shell can assemble, and a filtered component is not merely degraded — it is
// not emitted AT ALL.  Its name never enters the walker's `userComponents` map
// either, so every call site falls through to `walk()`'s give-up comment
// (`(* unknown layout component: X *)` / `<!-- unknown layout component: X -->`
// / `const SizedBox.shrink() /* unknown layout component: X */`).  Declaration
// and use disappear together: `ddd parse` clean, codegen clean, `dotnet fable` /
// `ng build` / `flutter analyze` clean, and the component is simply not in the
// app.
//
// The three emitters gate their OWN async-effect shape honestly already
// (`loom.feliz-async-effect-unsupported`, `loom.flutter-async-effect-
// unsupported` for the Flutter twin) — every other filtered shape was silent.
//
// FLUTTER JOINED LATE, AND THAT IS THE LESSON.  This gate shipped covering two
// frameworks while `src/generator/flutter/component-emit.ts` was already
// filtering four shapes of its own — because the set below was a hand-written
// literal and the completeness test derived its scope from a hand-written union
// type, so nothing independent re-derived which emitters actually filter.  The
// test now runs a probe battery through EVERY frontend and fails when a
// framework drops one without appearing here.
//
// EACH ARM MIRRORS A FILTER, and says which.  The arms below were not read off
// the emitter source alone: every one was MEASURED on this HEAD by generating
// the shape and confirming the `unknown layout component` sentinel appears (and
// the companion negative shapes confirming it does not) — see
// `test/ir/user-component-deferred.test.ts`, which re-asserts both halves so an
// arm cannot outlive the filter it mirrors.
//
// NOT mirrored, deliberately:
//   • `component-emit.ts`'s `derivedNeedsPageScope` `currentUser` leg and its
//     `emittedRecords` param check.  The first does not reproduce (a `derived`
//     reading `currentUser` emits fine today, measured); the second is a
//     function of which wire RECORDS App.fs happens to emit — a generator-side
//     fact the IR cannot derive without re-running the read collector.
//   • the Feliz `needsMvuScope` backstop (a surviving bare `model`/`dispatch`
//     in the rendered F#).  It is a scan of GENERATED text, not a shape.
//   • an async-effect action on either frontend — already gated (see above).
// -------------------------------------------------------------------------

/** Frameworks whose component emitter FILTERS its emitted set.  Keyed by the
 *  resolved ui framework, which is what actually renders (`ui.framework` wins
 *  over the deployable's platform-derived default — a `platform: web` host
 *  serves whichever bundle the ui declares).
 *
 *  THIS LITERAL CANNOT BE DERIVED HERE.  `src/ir/` may not import
 *  `src/generator/` (the one-directional pipeline; `pipeline-layering.test.ts`
 *  fails on the edge), so the set of filtering emitters cannot be read off the
 *  emitters at validation time.  What ratchets it instead is a BEHAVIOURAL
 *  derivation in the test: `user-component-deferred.test.ts` renders one probe
 *  battery through EVERY frontend and asserts that a framework which drops a
 *  probe (the walker's `unknown layout component:` give-up comment) appears
 *  here.  That is the check this literal was missing when Flutter grew a
 *  component filter without joining the set — a gate whose scope is a hand-kept
 *  list only ratchets if something independent re-derives the list. */

export const COMPONENT_FILTERING_FRAMEWORKS: ReadonlySet<string> = frameworksWithScope(
  "components:deferral-filtered",
);
