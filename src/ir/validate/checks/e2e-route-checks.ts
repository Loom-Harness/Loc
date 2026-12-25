// -------------------------------------------------------------------------
// E2E ROUTE-CONTRACT check — does the verb an e2e body calls resolve to a
// route THIS SAME COMPILATION emits?
//
// Its sibling `test-checks.ts` (`checkMagicCall`) answers a different, weaker
// question: does the verb NAME resolve to something in the model — an
// aggregate verb, a public operation, a declared find?  Every one of its arms
// is a lookup against the DECLARATION, and for the two lifecycle verbs it does
// not even do that:
//
//     if (method === "create" || method === "getById") return;
//
// So `api.products.create({…})` validated clean on an aggregate that declares
// no `create` and no `crud` — and the backends, which gate the POST route
// on `emitsRestCreate`, mounted nothing.  One `generate system` run emitted a
// backend whose whole route list is
//
//     GET /api/products   GET /api/products/{id}   …
//
// and, from the same IR, an e2e suite that opens with
// `__post(`${base}/api/products`, …)`.  3 failed / 3 against the booted stack,
// `405 Method Not Allowed`, with `0 error(s), 0 warning(s)` at compile time —
// the "no drift between layers" claim failing INSIDE a single compilation.
//
// This check asks the routing question instead, and asks it of the one thing
// that knows the answer: `deriveAggregateOperations` (`src/ir/util/api-surface.ts`),
// the derivation all five backend route builders RENDER FROM.  A verb passes
// only when the derivation actually lists the route it lowers to, so the gate
// cannot drift from the emitters — if a backend stops mounting a route, the
// derivation stops listing it and this check starts refusing the call.
//
// The arms below mirror `renderApiCall` / `renderAggregateCall`
// (`src/system/e2e-render.ts`, `src/system/ui-e2e-render.ts`) IN ORDER, because
// what matters is the route the RENDERER will emit, not the most charitable
// route the model could serve.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { nearestName } from "../../../util/edit-distance.js";
import { lowerFirst, plural, snake } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { buildCreateInput, isRequiredCreateInput } from "../../enrich/wire-projection.js";
import { derivedSurfaceOf } from "../../plan/derived-surface.js";
import { inputOnlyCreateParams } from "../../plan/input-only-create.js";
import { polymorphicReadOperations } from "../../plan/repo-polymorphic.js";
import { workflowRequestParams } from "../../plan/workflow-request.js";
import { PAGED_QUERY_PARAMS } from "../../stdlib/generics.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  ExprIR,
  LiteralKind,
  ProjectionIR,
  RepositoryIR,
  SubdomainIR,
  TestE2EIR,
  TestStmtIR,
  TypeIR,
  WorkflowIR,
} from "../../types/loom-ir.js";
import { loweredProjection } from "../../types/lowered.js";
import { type ApiOperationIR, apiStatusContext } from "../../util/api-surface.js";
import { canonicalDestroy } from "../../util/canonical-lifecycle.js";
import { declaredResponseFor } from "../../util/declared-response.js";
import { deriveAggregateOperations } from "../../util/derived-operations.js";
import {
  e2eDestroyIfMatchApplies,
  e2eIfMatchApplies,
  readE2eCallOptions,
} from "../../util/e2e-call-options.js";
import { findWorkflowBySlug } from "../../util/e2e-workflow-accessor.js";
import { isRequestRecordType, requestRecordFor } from "../../util/handler-contracts.js";
import { isMergePatchUpdate } from "../../util/merge-patch.js";
import { responseWireFor } from "../../util/response-wire.js";
import {
  apisServedBy,
  type RoutedHandlerTarget,
  resolveRoutedHandler,
} from "../../util/routed-handler.js";
import { walkTestStmtExprsDeep } from "../../util/walk.js";
import { emitsCommandRoute, workflowRunPath } from "../../util/workflow-command-route.js";
import { emitsInstanceRoutes } from "../../util/workflow-instances.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** One `<magicId>.<slug>.<verb>(…)` call found in an e2e body. */
export interface MagicCall {
  slug: string;
  verb: string;
  /** The call's arguments, in source order — the PAYLOAD half of this file
   *  judges them against the create-input / parameter contract. */
  args: readonly ExprIR[];
}

export function validateE2ERouteContract(
  test: TestE2EIR,
  sys: DeclaredSystemIR,
  modulesByName: Map<string, SubdomainIR>,
  diags: LoomDiagnostic[],
): void {
  const target = sys.deployables.find((d) => d.name === test.deployableName);
  // An unresolved target is the cross-reference validator's problem (layer ④);
  // `test-checks.ts` skips it the same way rather than crashing here.
  if (!target) return;
  const contexts = collectContexts(target, modulesByName);
  // Explicit `route … -> <Ctx>.<Handler>` bindings live on the apis the target
  // deployable `serves:`, not on any aggregate — so they are the one route
  // class whose ground truth is the `ApiIR`, not `deriveAggregateOperations`.
  const apis = apisServedBy(target, sys.apis);
  const source = `${sys.name}/${test.name}`;
  // A ui-kind test binds BOTH magic receivers — its kind comes from the target
  // deployable's platform, not from what the body spells — so an api-shaped
  // body aimed at a UI-mounting deployable legitimately writes `api.…` and its
  // calls must be routed-checked too.
  // The PAYLOAD half runs only on a verb that ROUTES.  A body aimed at a route
  // that does not exist has no contract to be measured against, and a second
  // complaint about an already-refused call is the double-report this packet
  // exists to remove, not to add to.  The same gate covers the RESPONSE half:
  // a call with no route has no response body either.
  const { statements } = test;
  warnFrozenHistoryRead(statements, target, contexts, source, diags);
  const routed = new Set<string>();
  for (const call of collectMagicCalls(statements, "api")) {
    if (!checkApiVerb(call, contexts, apis, source, diags)) continue;
    routed.add(`${call.slug}.${call.verb}`);
    // A projection read — the renderer's first arm for `byKey` / `list`.
    const proj = projectionBySlug(call.slug, contexts);
    if (proj && (call.verb === "byKey" || call.verb === "list")) {
      checkProjectionReadArgs(call, proj, source, diags);
      continue;
    }
    const resolved = resolveAggregate(call.slug, contexts);
    if (resolved) {
      // A bare `all()` is the list read even beside an `operation all()`.
      const listRead =
        call.verb === "all" &&
        (call.args.length === 0 || !resolved.agg.operations.some((o) => o.name === "all"));
      if (listRead) checkListQuery(call, resolved.agg, source, diags);
      else checkApiPayload(call, resolved.agg, contexts, source, diags);
      continue;
    }
    // The WORKFLOW accessor's body half — `api.<wf>.run({…})`.  Aggregate
    // first, the same precedence every other arm in this file uses.
    const wf = findWorkflowBySlug(call.slug, contexts);
    if (!wf) continue;
    // The suite calls a workflow at its default path, which the server has only
    // where the target mounts it.
    if (!servesWorkflowPath(call, wf, target, sys, contexts)) {
      routed.delete(`${call.slug}.${call.verb}`);
      diags.push({
        severity: "error",
        code: "loom.e2e-unrouted-verb",
        source,
        message: diagMessage("loom.e2e-unrouted-verb#workflow-unserved", {
          slug: call.slug,
          verb: call.verb,
          workflow: wf.name,
          deployable: target.name,
          route: `${call.verb === "run" ? "POST" : "GET"} ${API_BASE_PATH}${workflowVerbPath(wf, call.verb)}`,
        }),
      });
      continue;
    }
    checkWorkflowPayload(call, wf, contexts, source, diags);
  }
  checkResponseFields(test, contexts, routed, source, diags);
  // The `ui.` half is scoped to a ui-kind test, mirroring `test-checks.ts`'s
  // single-`magicId` walk: only there does the body actually lower to page
  // objects, so only there is "drives no page object" the right complaint.
  if (test.kind === "ui") {
    for (const call of collectMagicCalls(statements, "ui")) {
      checkUiVerb(call, contexts, source, diags);
    }
  }
}

/** `loom.e2e-frozen-history-list`: the test reads a row's history as the page a
 *  handler answers, and its target is a frozen backend, which answers the whole
 *  trail as a list.  Only a read whose answer the test uses is meant: a
 *  refusal (`toThrow(403)`) has no body to differ in. */
function warnFrozenHistoryRead(
  statements: readonly TestStmtIR[],
  target: DeployableIR,
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (factsFor(target.platform)?.frozen !== true) return;
  const answered = statements.filter((s) => s.kind !== "expect-throws");
  for (const call of collectMagicCalls(answered, "api")) {
    if (call.verb !== "history") continue;
    const found = resolveAggregate(call.slug, contexts);
    // Without a handler the read types as the list the backend answers.
    if (!found?.ctx.queryHandlers.some((h) => h.name === `Get${found.agg.name}History`)) continue;
    diags.push({
      severity: "warning",
      code: "loom.e2e-frozen-history-list",
      source,
      message: diagMessage("loom.e2e-frozen-history-list", {
        slug: call.slug,
        deployable: target.name,
        platform: target.platform,
      }),
    });
    return;
  }
}

// ---------------------------------------------------------------------------
// The api surface — `api.<agg>.<verb>(…)` → an HTTP route
// ---------------------------------------------------------------------------

/** The route contract's verdict on one call: which complaint it has, and the
 *  derivation inputs that complaint needs — or `null` when it has none (the
 *  verb routes, or the call is outside this check's ground truth).
 *
 *  Computed ONCE and read by two consumers — the reporter below and
 *  {@link routeContractWillReport}, which `test-checks.ts` consults so that one
 *  mistake yields one diagnostic.  A second copy of this DECISION is exactly
 *  the drift that would let both checks answer a call, or neither.
 *
 *  It carries a TAG rather than a rendered message on purpose: two ratchets
 *  read the push sites textually — `diagnostic-catalog.test.ts` requires a
 *  literal `diagMessage("…")` as the `message:` expression, and
 *  `diagnostic-codes-completeness.test.ts` a literal `code:` property — so the
 *  rendering has to stay inline at each push, even though the decision does
 *  not. */
type VerbVerdict =
  | { readonly tag: "create"; readonly aggregate: string }
  | { readonly tag: "destroy"; readonly aggregate: string }
  | { readonly tag: "history"; readonly aggregate: string }
  | { readonly tag: "find"; readonly aggregate: string }
  | { readonly tag: "verb"; readonly aggregate: string; readonly routed: string }
  | { readonly tag: "workflow-run"; readonly workflow: string }
  | { readonly tag: "workflow-instance"; readonly workflow: string }
  | {
      readonly tag: "routed-record-arg";
      readonly param: string;
      readonly record: string;
      readonly fields: string;
    }
  | {
      readonly tag: "routed-arity";
      readonly expected: number;
      readonly got: number;
      readonly params: string;
      readonly method: string;
      readonly path: string;
    }
  | { readonly tag: "ui-create"; readonly aggregate: string }
  | { readonly tag: "ui-verb"; readonly known: string };

/** Does this call's verb resolve to a route THIS compilation emits?
 *  `null` ⇒ nothing to say. */
function apiVerbVerdict(
  call: MagicCall,
  contexts: BoundedContextIR[],
  apis: readonly ApiIR[],
): VerbVerdict | null {
  // `api.<projection>.{byKey,list}` routes outside `deriveAggregateOperations`
  // (it is in the derivation's documented `notLifted` set), so this check has
  // no ground truth for it — `test-checks.ts` resolves it by name and is the
  // whole story there.
  //
  // The reserved `workflows` slug used to be skipped here too.  It is `ui`-only
  // now (see `test-checks.ts`): on the api side `api.workflows.<name>` resolves
  // to nothing and is refused as an unknown aggregate, so there is no api call
  // left for a `workflows` guard to let through.
  if (findProjectionBySlug(call.slug, contexts)) return null;
  const resolved = resolveAggregate(call.slug, contexts);
  if (!resolved) {
    // The WORKFLOW accessor — `api.<wf>.run(…)` / `.instances()` /
    // `.instance(key)`.  Consulted AFTER the aggregate, the same precedence
    // `test-checks.ts` and `renderApiCall` use, because what matters here is
    // the route the RENDERER will emit.
    //
    // A projection read is skipped above because BOTH its verbs are
    // unconditional once the projection exists.  A workflow's three routes are
    // not: the command POST rides the facade's trigger kind and the two
    // instance reads ride the correlation field, so the route-contract question
    // is real here and is answered against the same two predicates every
    // backend gates its own emission on.
    const wf = findWorkflowBySlug(call.slug, contexts);
    if (wf) return workflowVerbVerdict(call, wf);
    // An explicit `route … -> <Ctx>.<Handler>` binding, addressed as
    // `api.<contextSlug>.<handlerName>(…)`.  Its ground truth is the api's own
    // `routes` list rather than `deriveAggregateOperations` (which covers
    // aggregate verbs only), so the contract question here is a different one:
    // the route EXISTS by construction, and what is asked is whether the CALL
    // matches the request shape every backend emits for it.
    const routed = resolveRoutedHandler(call.slug, call.verb, contexts, apis);
    if (routed) return routedHandlerVerdict(call, routed);
    // Otherwise an unresolved slug already raises `loom.e2e-unknown-aggregate`;
    // a second diagnostic for the same call would just be noise.
    return null;
  }
  const { agg, repo, ctx } = resolved;
  // An abstract base has no route builder of its own: what it serves is its
  // polymorphic read, when that is routed.
  const ops = agg.isAbstract
    ? polymorphicReadOperations(agg, ctx)
    : deriveAggregateOperations(agg, repo, apiStatusContext(ctx));
  if (apiRouteExists(call.verb, agg, repo, ops)) return null;
  // Same fallback order as the renderer: every aggregate verb wins first, and
  // only then may a routed handler whose context slugs like the aggregate
  // (`context Sales` + `aggregate Sale`) answer the call.
  const routedFallback = resolveRoutedHandler(call.slug, call.verb, contexts, apis);
  if (routedFallback) return routedHandlerVerdict(call, routedFallback);
  if (call.verb === "create") return { tag: "create", aggregate: agg.name };
  if (call.verb === "destroy") return { tag: "destroy", aggregate: agg.name };
  if (call.verb === "history") return { tag: "history", aggregate: agg.name };
  // A find the repository DECLARES but the derivation does not list is a
  // compiler-synthesized retrieval — a different fix from "no such verb", so a
  // different message.
  if ((repo?.finds ?? []).some((f) => f.name === call.verb)) {
    return { tag: "find", aggregate: agg.name };
  }
  return {
    tag: "verb",
    aggregate: agg.name,
    routed: routedVerbs(agg, repo, ops).join(", ") || "(none)",
  };
}

/** The default path a workflow verb is called at, under the api base. */
function workflowVerbPath(wf: WorkflowIR, verb: string): string {
  if (verb === "run") return workflowRunPath(wf);
  const list = `/workflows/${snake(wf.name)}/instances`;
  return verb === "instance" ? `${list}/{id}` : list;
}

/** Whether the server behind `target` answers the default path of `call`: it
 *  mounts the derived routes of the workflow's context, or a served api writes
 *  a route there. */
function servesWorkflowPath(
  call: MagicCall,
  wf: WorkflowIR,
  target: DeployableIR,
  sys: DeclaredSystemIR,
  contexts: BoundedContextIR[],
): boolean {
  const server = sys.deployables.find((d) => d.name === target.targetName) ?? target;
  const owner = contexts.find((c) => c.workflows.some((w) => w.name === wf.name));
  if (!owner || derivedSurfaceOf(server, sys, owner.name, contexts).mounted) return true;
  const method = call.verb === "run" ? "POST" : "GET";
  const path = workflowVerbPath(wf, call.verb);
  return apisServedBy(server, sys.apis).some((api) =>
    api.routes.some((r) => r.method.toUpperCase() === method && r.path === path),
  );
}

/** The three workflow verbs against the two conditions the backends mount a
 *  workflow's routes on.  An UNKNOWN verb answers `null` on purpose:
 *  `test-checks.ts` owns that complaint (`loom.e2e-unknown-method#workflow`),
 *  and the one-mistake-one-diagnostic rule below reads this verdict to decide
 *  whether to stay out of the way. */
function workflowVerbVerdict(call: MagicCall, wf: WorkflowIR): VerbVerdict | null {
  // An EVENT-triggered facade is a reactor the in-process dispatcher starts;
  // every backend's workflow emitter skips the POST for it, so `.run()` would
  // emit a request nothing answers.
  if (call.verb === "run") {
    return emitsCommandRoute(wf) ? null : { tag: "workflow-run", workflow: wf.name };
  }
  if (call.verb === "instances" || call.verb === "instance") {
    return emitsInstanceRoutes(wf) ? null : { tag: "workflow-instance", workflow: wf.name };
  }
  return null;
}

/**
 * The route-contract question for an explicit `route … -> <Ctx>.<Handler>`
 * binding.  The route EXISTS by construction — the resolver found it in the
 * api's own list, and `loom.route-handler-unresolved` already gates a route
 * whose target does not resolve — so what is left to ask is whether the CALL
 * matches the request the backends emit for it:
 *
 *   • ARITY — arguments bind POSITIONALLY to the declared params.  A wrong
 *     count shifts every later argument into the wrong slot, and on a
 *     path-param route that renders a URL with a literal `undefined` segment.
 *   • A RECORD AS AN OBJECT — a `command` / `query` record param binds field
 *     by field, so its argument must be an object literal of those fields; a
 *     bare value would ride under the param's own name and reach nothing.
 *   • A SENDABLE BODY — a `GET`/`DELETE` route whose handler declares a param
 *     that is not a `{token}` in the path.  Every backend reads that param
 *     from a request BODY; `fetch` cannot send one on those methods, so the
 *     call is not expressible and the argument would silently vanish.
 *
 * `null` ⇒ the call is well-formed and the route is real.
 */
function routedHandlerVerdict(call: MagicCall, t: RoutedHandlerTarget): VerbVerdict | null {
  if (call.args.length !== t.bindings.length) {
    return {
      tag: "routed-arity",
      expected: t.bindings.length,
      got: call.args.length,
      params: t.bindings.map((b) => b.param.name).join(", ") || "(none)",
      method: t.route.method,
      path: t.route.path,
    };
  }
  for (const [i, b] of t.bindings.entries()) {
    if (!isRequestRecordType(b.param.type) || call.args[i]?.kind === "object") continue;
    const rec = requestRecordFor(b.param.type, t.context);
    return {
      tag: "routed-record-arg",
      param: b.param.name,
      record: rec?.name ?? b.param.name,
      fields: rec?.fields.map((f) => f.name).join(", ") || "(none)",
    };
  }
  return null;
}

/** Does `ui.<slug>.<verb>(…)` drive a page object the harness emits? */
function uiVerbVerdict(call: MagicCall, contexts: BoundedContextIR[]): VerbVerdict | null {
  if (call.slug === "workflows") return null;
  const resolved = resolveAggregate(call.slug, contexts);
  if (!resolved) return null;
  const { agg, repo, ctx } = resolved;
  const ops = deriveAggregateOperations(agg, repo, apiStatusContext(ctx));
  // `renderAggregateCall` (ui-e2e-render.ts) addresses exactly three shapes:
  // the New-page create flow, the Detail-page goto, and a public operation's
  // detail-page button.  `create` is gated on the same `emitsRestCreate` the
  // scaffold's `dropNonConstructibleNewPages` pass uses, so a non-constructible
  // aggregate has no New page for the flow to drive — and no POST behind it.
  if (call.verb === "create") {
    if (ops.some((o) => o.kind === "create")) return null;
    return { tag: "ui-create", aggregate: agg.name };
  }
  if (call.verb === "getById") return null;
  if (ops.some((o) => o.kind === "operation" && o.operation?.name === call.verb)) return null;
  return {
    tag: "ui-verb",
    known: [
      ...(ops.some((o) => o.kind === "create") ? ["create"] : []),
      "getById",
      ...ops.flatMap((o) => (o.kind === "operation" && o.operation ? [o.operation.name] : [])),
    ].join(", "),
  };
}

/** ONE MISTAKE, ONE DIAGNOSTIC.
 *
 *  `test-checks.ts` (`checkMagicCall`) and this file ask two different
 *  questions of the same call — does the verb NAME resolve to something in the
 *  model, and does it resolve to a ROUTE — and for a verb that is neither, both
 *  used to answer:
 *
 *      api.widgets.noSuchOperation(w)
 *      → loom.e2e-unknown-method   "unknown method … Available: …"
 *      → loom.e2e-unrouted-verb    "resolves to no route … Routed verbs: …"
 *
 *  Two errors, one typo, two near-identical lists to read.  The routing answer
 *  is the one that survives, because it is the one that names the FIX: for
 *  `destroy` on an aggregate with no canonical destroy it says *add
 *  `has crud`, or an unnamed `destroy { }` — a NAMED destroy is a domain
 *  command and gets no DELETE route*, where "unknown method" only lists what
 *  else exists.  So `test-checks.ts` consults this predicate before adding its
 *  own complaint, and reports only when this check will stay silent.
 *
 *  Deliberately a call INTO the decision (`apiVerbComplaint`/`uiVerbComplaint`),
 *  not a re-derivation of it: a second copy of the routing rule would drift and
 *  leave a call with either two diagnostics again or none at all. */
export function routeContractWillReport(
  magicId: "api" | "ui",
  call: { slug: string; verb: string; args?: readonly ExprIR[] },
  contexts: BoundedContextIR[],
  apis: readonly ApiIR[] = [],
): boolean {
  const shaped: MagicCall = { slug: call.slug, verb: call.verb, args: call.args ?? [] };
  return (
    (magicId === "api"
      ? apiVerbVerdict(shaped, contexts, apis)
      : uiVerbVerdict(shaped, contexts)) !== null
  );
}

// One `diags.push` per catalog key rather than one push over a
// message-picking helper, and each object spelled out in full rather than
// spread from a shared `common`.  TWO ratchets read these sites TEXTUALLY:
// `diagnostic-catalog.test.ts` requires a literal `diagMessage("…")` as the
// `message:` expression (a helper returning the rendered string reads as
// inline wording), and `diagnostic-codes-completeness.test.ts` requires a
// literal `code:` property on the pushed object (a `...common` spread hides
// it).  The repetition above is the price of both staying checkable — which is
// why `VerbComplaint` carries an already-rendered `message` built at a literal
// `diagMessage("…")` site, and the two pushes below are the only `code:`
// bearers.

/** Reports the api verb's complaint, if any.  Returns true when the verb
 *  ROUTES — the precondition the payload half needs, since a body has no
 *  contract to be measured against until its route exists. */
function checkApiVerb(
  call: MagicCall,
  contexts: BoundedContextIR[],
  apis: readonly ApiIR[],
  source: string,
  diags: LoomDiagnostic[],
): boolean {
  const verdict = apiVerbVerdict(call, contexts, apis);
  if (!verdict) return true;
  if (verdict.tag === "create") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#create", {
        magicId: "api",
        slug: call.slug,
        aggregate: verdict.aggregate,
      }),
    });
    return false;
  }
  if (verdict.tag === "destroy") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#destroy", {
        slug: call.slug,
        aggregate: verdict.aggregate,
      }),
    });
    return false;
  }
  if (verdict.tag === "history") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#history", {
        slug: call.slug,
        aggregate: verdict.aggregate,
      }),
    });
    return false;
  }
  // A find the repository DECLARES but the derivation does not list is a
  // compiler-synthesized retrieval — a different fix from "no such verb", so a
  // different message.
  if (verdict.tag === "find") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#find", {
        slug: call.slug,
        verb: call.verb,
        aggregate: verdict.aggregate,
      }),
    });
    return false;
  }
  if (verdict.tag === "workflow-run") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#workflow-run", {
        slug: call.slug,
        workflow: verdict.workflow,
      }),
    });
    return false;
  }
  if (verdict.tag === "workflow-instance") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#workflow-instance", {
        slug: call.slug,
        verb: call.verb,
        workflow: verdict.workflow,
      }),
    });
    return false;
  }
  if (verdict.tag === "routed-record-arg") {
    diags.push({
      severity: "error",
      code: "loom.e2e-routed-handler-arity",
      source,
      message: diagMessage("loom.e2e-routed-handler-arity#record", {
        slug: call.slug,
        verb: call.verb,
        param: verdict.param,
        record: verdict.record,
        fields: verdict.fields,
      }),
    });
    return false;
  }
  if (verdict.tag === "routed-arity") {
    diags.push({
      severity: "error",
      code: "loom.e2e-routed-handler-arity",
      source,
      message: diagMessage("loom.e2e-routed-handler-arity", {
        slug: call.slug,
        verb: call.verb,
        expected: verdict.expected,
        got: verdict.got,
        params: verdict.params,
        method: verdict.method,
        path: verdict.path,
      }),
    });
    return false;
  }
  if (verdict.tag === "verb") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#verb", {
        slug: call.slug,
        verb: call.verb,
        aggregate: verdict.aggregate,
        routed: verdict.routed,
      }),
    });
  }
  return false;
}

/** Does the route `renderApiCall` will emit for `verb` exist in the derivation?
 *  The arms are in the RENDERER's resolution order, not in a more charitable
 *  one — `create` is routed to `POST /<aggs>` before any operation lookup, so a
 *  hypothetical non-canonical operation named `create` must not rescue it. */
function apiRouteExists(
  verb: string,
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ops: readonly ApiOperationIR[],
): boolean {
  if (verb === "create") return ops.some((o) => o.kind === "create");
  if (verb === "getById") return ops.some((o) => o.kind === "getById");
  // `GET /<aggs>/{id}/history` is in `apiSurfaceCoverage.notLifted` — the
  // derived history read deliberately sits beside `finds` on
  // `RepositoryIR.historyFind` — so it is checked against that field, exactly
  // as the renderer gates it.
  // A declared `operation history()` wins over the derived read, as it does
  // in the renderer.
  const declared = ops.some((o) => o.kind === "operation" && o.operation?.name === verb);
  if (verb === "history") return declared || repo?.historyFind != null;
  // The canonical destroy only: a NAMED `destroy archive { }` has no DELETE
  // route, and the renderer lets it fall through to the operation arm.
  if (verb === "destroy" && canonicalDestroy(agg)) return ops.some((o) => o.kind === "destroy");
  if (declared) return true;
  // A find must be one the derivation LISTS.  `findRepoQuery` in the renderer
  // matches any `repo.finds` entry by name, including a `synthesized: true`
  // retrieval (the criterion-backed reads enrichment materialises for
  // `domainService` bodies) — and the derivation skips exactly those, so
  // calling one emitted a GET no backend mounts.
  return ops.some((o) => o.kind === "find" && o.find?.name === verb);
}

// ---------------------------------------------------------------------------
// The ui surface — `ui.<agg>.<verb>(…)` → a Playwright page object
// ---------------------------------------------------------------------------

function checkUiVerb(
  call: MagicCall,
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  const verdict = uiVerbVerdict(call, contexts);
  if (!verdict) return;
  if (verdict.tag === "ui-create") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      message: diagMessage("loom.e2e-unrouted-verb#create", {
        magicId: "ui",
        slug: call.slug,
        aggregate: verdict.aggregate,
      }),
      source,
    });
    return;
  }
  if (verdict.tag === "ui-verb") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      message: diagMessage("loom.e2e-unrouted-verb#ui-verb", {
        slug: call.slug,
        verb: call.verb,
        known: verdict.known,
      }),
      source,
    });
  }
}

// ---------------------------------------------------------------------------
// Message inputs
// ---------------------------------------------------------------------------

/** Every verb the derivation says this aggregate actually serves — the
 *  "available" list the diagnostic offers, built from the ROUTES rather than
 *  from the declarations, so it can never suggest a verb that would trip this
 *  same check. */
function routedVerbs(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ops: readonly ApiOperationIR[],
): string[] {
  const out: string[] = [];
  if (ops.some((o) => o.kind === "create")) out.push("create");
  if (ops.some((o) => o.kind === "getById")) out.push("getById");
  if (canonicalDestroy(agg) && ops.some((o) => o.kind === "destroy")) out.push("destroy");
  if (repo?.historyFind) out.push("history");
  for (const o of ops) if (o.kind === "operation" && o.operation) out.push(o.operation.name);
  for (const o of ops) if (o.kind === "find" && o.find) out.push(o.find.name);
  return out;
}

// ---------------------------------------------------------------------------
// Collection + resolution helpers
// ---------------------------------------------------------------------------

/** Every `<magicId>.<slug>.<verb>(…)` call an e2e body makes.  Rides
 *  `src/ir/util/walk.ts` (CLAUDE.md "No hand-rolled IR walks") so a call
 *  hidden in a `match` arm, a `list` literal or a block-body lambda is seen —
 *  the same class of miss the `ir-walk-census` ratchet exists to prevent. */
function collectMagicCalls(statements: readonly TestStmtIR[], magicId: "api" | "ui"): MagicCall[] {
  const out: MagicCall[] = [];
  const visit = (e: ExprIR): void => {
    const c = matchMagicCall(e, magicId);
    if (c) out.push(c);
  };
  for (const s of statements) {
    walkTestStmtExprsDeep(s, visit);
  }
  return out;
}

export function matchMagicCall(e: ExprIR, magicId: "api" | "ui"): MagicCall | null {
  if (e.kind !== "method-call") return null;
  if (e.receiver.kind !== "member") return null;
  const r = e.receiver;
  if (r.receiver.kind !== "ref" || r.receiver.name !== magicId) return null;
  return { slug: r.member, verb: e.member, args: e.args };
}

/** The aggregate a slug names, with the repository serving it and the context
 *  it lives in — the three inputs `deriveAggregateOperations` needs.  Slug
 *  spellings mirror `findAggregateBySlug` in both renderers. */
export function resolveAggregate(
  slug: string,
  contexts: BoundedContextIR[],
): { agg: AggregateIR; repo: RepositoryIR | undefined; ctx: BoundedContextIR } | undefined {
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (
        lowerFirst(agg.name) === slug ||
        routeSegmentFor(agg.name) === slug ||
        lowerFirst(plural(agg.name)) === slug
      ) {
        const repo = contexts
          .flatMap((c) => c.repositories)
          .find((r) => r.aggregateName === agg.name);
        return { agg, repo, ctx };
      }
    }
  }
  return undefined;
}

function findProjectionBySlug(slug: string, contexts: BoundedContextIR[]): boolean {
  return projectionBySlug(slug, contexts) !== undefined;
}

function projectionBySlug(slug: string, contexts: BoundedContextIR[]): ProjectionIR | undefined {
  for (const c of contexts) {
    const p = c.projections.find((x) => lowerFirst(x.name) === slug || snake(x.name) === slug);
    if (p) return p;
  }
  return undefined;
}

export function collectContexts(
  d: { contextNames: string[] },
  modulesByName: Map<string, SubdomainIR>,
): BoundedContextIR[] {
  const want = new Set(d.contextNames);
  const out: BoundedContextIR[] = [];
  for (const m of modulesByName.values()) {
    for (const c of m.contexts) if (want.has(c.name)) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The PAYLOAD contract — what the body SENDS and what it READS BACK
//
// The arms above answer "does this verb route anywhere".  A verb that routes
// can still carry a body the route will refuse, and the compiler derives
// everything needed to say so: `createInput` (the reified create contract,
// enrichment phase ⑥), the operation's declared parameter list, and
// the declared response record (the read contract every backend serves).
//
// The cost of not checking is not merely the round trip to find out.  A
// NEGATIVE test passes for the WRONG REASON:
//
//     expect(api.widgets.create({ kode: "A" })).toThrow(422)
//
// is green because of the typo, not because of the domain rule it names.  This
// is not hypothetical — a `schedule(techId: …)` called with `{ technicianId: … }`
// generated, ran, and 422'd on an unknown field, with `0 error(s)` at compile
// time.
//
// WIRE, NOT DOMAIN.  An e2e body drives the deployable over HTTP: it sends
// JSON and reads JSON.  So every judgement here is against the WIRE form —
// keys as the wire spells them, an enum as its serialized member string
// (`"Placed"`, not `Placed`; the bare form is already
// `loom.e2e-unresolved-ref`'s business and is not re-reported here), a
// `datetime` as an ISO-8601 string, a `money` as its string wire form.
//
// WHAT IS DELIBERATELY NOT CHECKED, and why — a gate that guesses is worse
// than no gate, because a false positive turns a valid model red:
//
//   - the VALUES of a list read's query.  `all({…})` is checked for its KEYS
//     only (`checkListQuery`: the pagination set `page`/`pageSize`/`sort`/
//     `dir` is its whole vocabulary — a repository declares no finds), and a
//     projection read for its ARITY (`checkProjectionReadArgs`).  Which column
//     a `sort:` names, and the list RESPONSE (a paged envelope or a bare array,
//     per persistence shape), are not judged.
//   - a non-literal value.  A member read (`cust.id`), a nested `{…}` for a
//     value object, a `[…]`, a bare `ref` and a conversion call (`decimal(x)`)
//     are all admissible wire values whose type this layer cannot decide; only
//     a LITERAL is judged, and only against a SCALAR declared type.  Note that
//     `money("5.00")` IS a literal — lowering gives it `lit: "money"`, not a
//     call — so it is judged, and accepted.
//   - an explicit `null`.  Nullability is not decidable from `TypeIR` alone
//     here; see the note on the `null` arm below.
//   - a payload that is not an object literal at all (a bare `ref`).
//   - the `ui.` surface.  A `ui` body fills a FORM; its field vocabulary is the
//     page object's, not the wire's.
//
// Each is a named limitation, not an oversight: the sweep behind this gate
// enumerated all 1001 magic-call sites across the tracked `.ddd` corpus, and
// these are the shapes whose contract is not decidable here.
// ---------------------------------------------------------------------------

/** `api.<agg>.all({…})` — the object literal is rendered as the QUERY STRING
 *  of `GET /api/<aggs>`, and the pagination set is everything that route
 *  reads.  An unknown key (`pgae`) is not refused by any backend — it is
 *  silently ignored — so the test runs against the default page and an
 *  assertion about the page it asked for passes or fails for the wrong reason. */
function checkListQuery(
  call: MagicCall,
  agg: AggregateIR,
  source: string,
  diags: LoomDiagnostic[],
): void {
  const query = call.args[0];
  if (query?.kind !== "object") return;
  for (const entry of query.fields) {
    if (PAGED_QUERY_PARAMS.includes(entry.name)) continue;
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-query-key",
      source,
      message: diagMessage("loom.e2e-unknown-query-key", {
        slug: call.slug,
        key: entry.name,
        aggregate: agg.name,
        known: PAGED_QUERY_PARAMS.join(", "),
        suggestion: nearestName(entry.name, PAGED_QUERY_PARAMS),
      }),
    });
  }
}

/** `api.<proj>.byKey(k)` / `.list(a, b, …)` — `GET /projections/<proj>[/{key}]`.
 *  `byKey` reads exactly one path key (with none, `renderProjectionRead`
 *  throws at generate time); `list` takes the projection's declared
 *  parameters, positionally in declared order, as the query string — a
 *  parameterless projection takes none.  Any other count would send a request
 *  the test did not write. */
function checkProjectionReadArgs(
  call: MagicCall,
  proj: ProjectionIR,
  source: string,
  diags: LoomDiagnostic[],
): void {
  const expected = call.verb === "byKey" ? 1 : loweredProjection(proj).params.length;
  if (call.args.length === expected) return;
  diags.push({
    severity: "error",
    code: "loom.e2e-projection-read-arity",
    source,
    message: diagMessage("loom.e2e-projection-read-arity", {
      slug: call.slug,
      verb: call.verb,
      projection: proj.name,
      got: call.args.length,
      expected,
    }),
  });
}

/** The create-input contract as the WIRE carries it: the reified
 *  `createInput` and the create's input-only params for a state-backed
 *  aggregate, or the create action's params for an event-sourced one — the
 *  exact split every backend's create-request schema makes
 *  (`routes-builder.ts`'s `esCreate` fork). */
function createBodyContract(agg: AggregateIR): { name: string; type: TypeIR; required: boolean }[] {
  if (agg.persistedAs === "eventLog") {
    const create = agg.creates?.[0];
    if (!create) return [];
    return create.params.map((p) => ({
      name: p.name,
      type: p.type,
      required: isRequiredCreateInput(p),
    }));
  }
  return [
    ...buildCreateInput(agg).map((c) => ({
      name: c.field.name,
      type: c.field.type,
      required: c.requiredInput,
    })),
    ...inputOnlyCreateParams(agg).map((p) => ({
      name: p.name,
      type: p.type,
      required: isRequiredCreateInput(p),
    })),
  ];
}

function checkApiPayload(
  call: MagicCall,
  agg: AggregateIR,
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (call.verb === "create") {
    // The create body is argument 0 (`renderApiCall`: `args[0] ?? "{}"`).
    checkBody(call, call.args[0], createBodyContract(agg), contexts, source, diags, {
      kind: "create",
      aggregate: agg.name,
    });
    return;
  }
  const op = agg.operations.find((o) => o.visibility === "public" && o.name === call.verb);
  // An operation body is argument 1 — argument 0 is the id
  // (`renderOperationCall`: `args[1] ?? "{}"`).  A zero-param operation
  // legitimately passes no body at all.
  if (op) {
    // A merge-patch `update` takes every key as optional on the wire.
    const patch = isMergePatchUpdate(op);
    checkBody(
      call,
      call.args[1],
      op.params.map((p) => ({
        name: p.name,
        type: p.type,
        required: !patch && p.type.kind !== "optional",
      })),
      contexts,
      source,
      diags,
      { kind: "operation" },
    );
    checkCallOptions(call, agg, 2, e2eIfMatchApplies(agg, op.name), source, diags);
  }
  // The canonical destroy takes the options as its second argument.
  if (call.verb === "destroy" && canonicalDestroy(agg)) {
    checkCallOptions(call, agg, 1, e2eDestroyIfMatchApplies(agg), source, diags);
  }
}

/** The optional THIRD argument of an operation call — `{ ifMatch: <version> }`,
 *  rendered as the `If-Match` header (`e2e-call-options.ts`).  Any other shape,
 *  a fourth argument, or an `ifMatch` on a route not every backend reads it on
 *  is refused: the renderer used to drop a third argument without a word, so a
 *  test that MEANT to send a stale precondition silently sent none. */
function checkCallOptions(
  call: MagicCall,
  agg: AggregateIR,
  /** The index of the options argument: 2 after an operation's body, 1 after
   *  a destroy's id. */
  at: number,
  /** Whether the call's route reads `If-Match`. */
  applies: boolean,
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (call.args.length <= at) return;
  const options = readE2eCallOptions(call.args[at]);
  if (call.args.length > at + 1 || options === "malformed") {
    diags.push({
      severity: "error",
      code: "loom.e2e-call-options",
      source,
      message: diagMessage("loom.e2e-call-options#shape", { slug: call.slug, verb: call.verb }),
    });
    return;
  }
  if (options && !applies) {
    diags.push({
      severity: "error",
      code: "loom.e2e-call-options",
      source,
      message: diagMessage("loom.e2e-call-options#if-match-scope", {
        slug: call.slug,
        verb: call.verb,
        aggregate: agg.name,
      }),
    });
  }
}

/** `api.<wf>.run({…})` against the workflow facade's declared parameters.
 *
 *  `workflowRequestParams` is READ HERE because it is what the emitters read:
 *  the node route builds `<Wf>Request` from exactly that list, as does the
 *  OpenAPI reference document.  Taking the facade create's params by a second
 *  route would be a copy of the rule that could drift.
 *
 *  Only `run` has a body; `instances()` takes none and `instance(key)` takes a
 *  path segment, not a body. */
function checkWorkflowPayload(
  call: MagicCall,
  wf: WorkflowIR,
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (call.verb !== "run") return;
  // The optional SECOND argument — `{ ifMatch: <version> }` — sends the header
  // the workflow's own saves must ignore (a body is not a request about one row).
  if (call.args.length > 1) {
    const options = readE2eCallOptions(call.args[1]);
    if (call.args.length > 2 || options === "malformed") {
      diags.push({
        severity: "error",
        code: "loom.e2e-call-options",
        source,
        message: diagMessage("loom.e2e-call-options#workflow-shape", { slug: call.slug }),
      });
    }
  }
  checkBody(
    call,
    // The command body is argument 0 — `renderWorkflowCall`: `args[0] ?? "{}"`.
    call.args[0],
    workflowRequestParams(wf, contexts.find((c) => c.workflows.includes(wf)) ?? {}).map((p) => ({
      name: p.name,
      type: p.type,
      // Required unless the TYPE is optional.  An `= default` does NOT relax
      // it — see the note in `checkBody`'s omission arm.
      required: p.type.kind !== "optional",
    })),
    contexts,
    source,
    diags,
    { kind: "workflow-run", workflow: wf.name },
  );
}

/** One object-literal body against one declared field/param contract. */
function checkBody(
  call: MagicCall,
  body: ExprIR | undefined,
  contract: { name: string; type: TypeIR; required: boolean }[],
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
  site: { kind: "create" | "operation" | "workflow-run"; aggregate?: string; workflow?: string },
): void {
  // Only an object literal is a body this layer can read.  A bare `ref`
  // (`api.orders.confirm(id, payload)`) carries a shape from somewhere else.
  // No argument at all is sent as `{}`.
  if (body && body.kind !== "object") return;
  const byName = new Map(contract.map((c) => [c.name, c]));
  const seen = new Set<string>();
  let sawUnknownKey = false;
  for (const entry of body?.fields ?? []) {
    seen.add(entry.name);
    const declared = byName.get(entry.name);
    if (!declared) {
      sawUnknownKey = true;
      // ONE mistake, ONE diagnostic: an unknown key says nothing about the
      // value it carries, so the type arm below is not also run for it.
      if (site.kind === "workflow-run") {
        diags.push({
          severity: "error",
          code: "loom.e2e-unknown-body-key",
          source,
          message: diagMessage("loom.e2e-unknown-body-key#workflow-run", {
            slug: call.slug,
            key: entry.name,
            workflow: site.workflow ?? "",
            known: contract.map((c) => c.name).join(", ") || "(none)",
            suggestion: nearestName(entry.name, byName.keys()),
          }),
        });
      } else if (site.kind === "create") {
        diags.push({
          severity: "error",
          code: "loom.e2e-unknown-body-key",
          source,
          message: diagMessage("loom.e2e-unknown-body-key#create", {
            slug: call.slug,
            key: entry.name,
            aggregate: site.aggregate ?? "",
            known: contract.map((c) => c.name).join(", ") || "(none)",
            suggestion: nearestName(entry.name, byName.keys()),
          }),
        });
      } else {
        diags.push({
          severity: "error",
          code: "loom.e2e-unknown-body-key",
          source,
          message: diagMessage("loom.e2e-unknown-body-key#operation", {
            slug: call.slug,
            verb: call.verb,
            key: entry.name,
            known: contract.map((c) => c.name).join(", ") || "(none)",
            suggestion: nearestName(entry.name, byName.keys()),
          }),
        });
      }
      continue;
    }
    checkLiteralAgainstType(call, entry.name, entry.value, declared.type, contexts, source, diags);
  }
  // Missing required input.  Every backend builds its request schema from the
  // declared list, so a non-optional field or parameter is required on the wire
  // even when it carries an `= default` — the default is applied in the body,
  // after the schema has already rejected the request.
  // ONE MISTAKE, ONE DIAGNOSTIC, again: a misspelled key makes the field it
  // meant to spell "missing" too, and `{ kode: "A" }` reporting both an unknown
  // `kode` AND an absent `code` is one typo described twice.  The unknown key
  // is the actionable half — fixing it resolves the other — so the absence arm
  // speaks only for a body whose every key was recognised.
  if (sawUnknownKey) return;
  const missing = contract.filter((c) => c.required && !seen.has(c.name)).map((c) => c.name);
  if (missing.length === 0) return;
  if (site.kind === "workflow-run") {
    diags.push({
      severity: "error",
      code: "loom.e2e-missing-required-field",
      source,
      message: diagMessage("loom.e2e-missing-required-field#workflow-run", {
        slug: call.slug,
        workflow: site.workflow ?? "",
        missing: missing.map((m) => `'${m}'`).join(", "),
        known:
          contract
            .filter((c) => c.required)
            .map((c) => c.name)
            .join(", ") || "(none)",
      }),
    });
    return;
  }
  if (site.kind === "operation") {
    diags.push({
      severity: "error",
      code: "loom.e2e-missing-required-field",
      source,
      message: diagMessage("loom.e2e-missing-required-field#operation", {
        slug: call.slug,
        verb: call.verb,
        missing: missing.map((m) => `'${m}'`).join(", "),
      }),
    });
    return;
  }
  diags.push({
    severity: "error",
    code: "loom.e2e-missing-required-field",
    source,
    message: diagMessage("loom.e2e-missing-required-field", {
      slug: call.slug,
      aggregate: site.aggregate ?? "",
      missing: missing.map((m) => `'${m}'`).join(", "),
      known:
        contract
          .filter((c) => c.required)
          .map((c) => c.name)
          .join(", ") || "(none)",
    }),
  });
}

/** A literal in a body position, against the WIRE form of its declared type.
 *  Silent for every non-literal value and for every non-scalar target — see
 *  the header's list of deliberate non-checks. */
function checkLiteralAgainstType(
  call: MagicCall,
  key: string,
  value: ExprIR,
  declaredType: TypeIR,
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (value.kind !== "literal") return;
  const t = declaredType.kind === "optional" ? declaredType.inner : declaredType;
  // `null` returns before the kind table below, and the return is load-bearing:
  // without it every legitimately-null value would fall through to "no accepted
  // literal kind matched" and be reported as a type mismatch.
  //
  // Judging it properly would need to know whether the field is nullable, and
  // that is NOT decidable from `TypeIR` alone here — a `f: T?` carries its
  // optionality on the `FieldIR` flag, which does not always reach the type
  // (see `isNullable` in `wire-projection.ts`, which has to consult both).  So
  // an explicit `null` is admitted everywhere rather than guessed at.
  if (value.lit === "null") return;
  const accepted = acceptedLiteralKinds(t, contexts);
  if (!accepted) return; // not a scalar target — nothing decidable here
  if (accepted.has(value.lit)) {
    // The enum MEMBERSHIP arm: an enum crosses the wire as the member name,
    // so a string that is not a member is the same 422 by another route.
    if (t.kind === "enum") {
      const members = enumMembers(t.name, contexts);
      if (members && !members.includes(value.value)) {
        diags.push({
          severity: "error",
          code: "loom.e2e-body-type-mismatch",
          source,
          message: diagMessage("loom.e2e-body-type-mismatch#enum", {
            slug: call.slug,
            verb: call.verb,
            key,
            declared: t.name,
            got: `the string "${value.value}"`,
            members: members.join(", ") || "(none)",
          }),
        });
      }
    }
    return;
  }
  const declared = describeType(t);
  const got = describeLiteral(value.lit, value.value);
  diags.push({
    severity: "error",
    code: "loom.e2e-body-type-mismatch",
    source,
    message:
      t.kind === "primitive" && t.name === "money"
        ? diagMessage("loom.e2e-body-type-mismatch#money", {
            slug: call.slug,
            verb: call.verb,
            key,
            got,
            digits: value.value,
          })
        : diagMessage("loom.e2e-body-type-mismatch", {
            slug: call.slug,
            verb: call.verb,
            key,
            declared,
            got,
          }),
  });
}

/** The literal kinds the WIRE form of a scalar type admits, or `undefined`
 *  when the target is not a scalar (a value object, an entity, a containment,
 *  an array, `json`, a `File`) and a literal there says nothing decidable.
 *
 *  Deliberately GENEROUS on `decimal`, which reaches the wire as a JSON number
 *  but whose READ values `e2e-render.ts` funnels through `__num`, so both
 *  spellings are admissible there.  `money` is not: it is the fixed-scale
 *  string on every backend and its ingress accepts no JSON number, so only its
 *  string forms are.  Otherwise only a categorically wrong literal — a string
 *  for an `int`, an int for a `bool` — is refused. */
function acceptedLiteralKinds(
  t: TypeIR,
  contexts: BoundedContextIR[],
): Set<LiteralKind> | undefined {
  if (t.kind === "id") return new Set(["string"]);
  if (t.kind === "enum") {
    // An enum whose declaration is not in the deployable's contexts (a root
    // enum) still serializes as a string; only the membership arm needs the
    // declaration, and it checks for itself.
    void enumMembers(t.name, contexts);
    return new Set(["string"]);
  }
  if (t.kind !== "primitive") return undefined;
  switch (t.name) {
    case "string":
      return new Set(["string"]);
    case "int":
    case "long":
      return new Set(["int", "long"]);
    case "decimal":
      return new Set(["int", "long", "decimal", "money", "string"]);
    // `money` is a fixed-scale STRING on every backend's wire, and no backend
    // coerces a JSON number to it — a bare `2.50` is sent as a number and
    // refused, so the body spells it `"2.50"` or `money("2.50")`.
    case "money":
      return new Set(["money", "string"]);
    case "bool":
      return new Set(["bool"]);
    case "datetime":
      return new Set(["string", "now"]);
    case "guid":
      return new Set(["string"]);
    // `json` is an opaque blob and `File` a fixed wire object — neither has a
    // literal form this layer can judge.
    default:
      return undefined;
  }
}

function enumMembers(name: string, contexts: BoundedContextIR[]): string[] | undefined {
  for (const c of contexts) {
    const e = c.enums.find((x) => x.name === name);
    if (e) return e.values;
  }
  return undefined;
}

function describeType(t: TypeIR): string {
  if (t.kind === "primitive") return t.name;
  if (t.kind === "enum") return t.name;
  if (t.kind === "id") return `${t.targetName} id`;
  return t.kind;
}

function describeLiteral(lit: LiteralKind, value: string): string {
  if (lit === "string") return `the string "${value}"`;
  if (lit === "bool") return `the bool ${value}`;
  if (lit === "now") return "now()";
  return `the ${lit} ${value}`;
}

// ---------------------------------------------------------------------------
// Response-field reads — `let x = api.<agg>.getById(…)` then `x.<field>`
// ---------------------------------------------------------------------------

/** The verbs whose response body this layer knows exactly: `getById` serves
 *  the api-read wire shape, `create` answers the id envelope
 *  {@link CREATE_RESPONSE_FIELDS}, and a workflow's `instance` answers its
 *  persisted instance row.  Every other verb is skipped — its body is either
 *  not derived here (a find's paged-vs-row split) or not a row at all. */
const SHAPED_RESPONSE_VERBS = new Set(["getById", "create", "instance", "byKey"]);

/** The WHOLE body of a `201` create on every backend — and nothing wider:
 *  Hono `c.json({ id }, 201)`, FastAPI `Create<Agg>Response { id }`, Spring
 *  `record Create<Agg>Response(id)`, ASP.NET `Create<Agg>Response(Id)`, Phoenix
 *  `json(%{"id" => record.id})` — for state-backed, document and event-sourced
 *  aggregates alike, and every `201` in the wire goldens is exactly `{id}`.
 *  Judging a create result against the entity's read shape would accept
 *  `w.code` (always `undefined`) and let `expect(w.note).toBeAbsent()` pass
 *  against an envelope that has no `note` key at all, where the RS-35
 *  explicit-null contract it claims to check is only observable on a
 *  `getById` read.  Independent of the aggregate's fields, so an `extends`
 *  subtype is judged here too. */
const CREATE_RESPONSE_FIELDS: readonly string[] = ["id"];

/** `.instance(key)` is in the set above; `.instances()` deliberately is NOT.
 *  The list read answers a JSON ARRAY, so a member on its binding is an array
 *  member (`running.length`) and not an instance field at all — judging it
 *  against the row shape would reject the one read such a binding exists for.
 *  Exactly why `all` is absent for aggregates (its paged envelope, same
 *  reason), and the element shape is only reachable through a collection op
 *  this layer does not follow. */
const WORKFLOW_ROW_RESPONSE_VERB = "instance";

/** One `<field>` read off a shaped response, in either spelling the body can
 *  write it: through a binding (`let w = api.widgets.create(…)` then `w.code`)
 *  or straight off the call (`api.widgets.create(…).code`).  Both lower to the
 *  same `member` node over the same response, so both are judged — a gate that
 *  read only the bound form would leave the inline twin of every refused read
 *  passing for the wrong reason. */
interface ResponseRead {
  readonly call: MagicCall;
  readonly field: string;
  /** What the body wrote, for the message: `w.code` / `api.widgets.create(…).code`. */
  readonly read: string;
  /** What names the response: the binding, or the call itself when inline. */
  readonly handle: string;
}

/** One read off a workflow instance row.
 *
 *  Split out rather than inlined because the aggregate arm's two escape hatches
 *  do not apply and saying so is the point: a workflow has no `extends`, so
 *  there is no inherited-field case to be undecidable about, and
 *  `instanceWireShape` is the WHOLE row (correlation token + state fields) with
 *  no read-masking projection over it — `forApiRead` has nothing to drop. */
function checkWorkflowInstanceRead(
  r: ResponseRead,
  wf: WorkflowIR,
  seen: Set<string>,
  source: string,
  diags: LoomDiagnostic[],
): void {
  // Absent only for a stateless workflow — which has no instance route either,
  // so `checkApiVerb` has already refused the call and this is unreachable
  // through it.  Guarded anyway: this reads enriched state, and a caller
  // reaching it another way should get silence, not a bogus "readable: none".
  const shape = wf.instanceWireShape;
  if (!shape) return;
  const readable = shape.map((w) => w.name);
  if (readable.includes(r.field)) return;
  // One read, one diagnostic, however many times the body repeats it.
  if (seen.has(r.read)) return;
  seen.add(r.read);
  diags.push({
    severity: "error",
    code: "loom.e2e-unknown-response-field",
    source,
    message: diagMessage("loom.e2e-unknown-response-field#workflow-instance", {
      read: r.read,
      slug: r.call.slug,
      workflow: wf.name,
      known: readable.join(", ") || "(none)",
      suggestion: nearestName(r.field, readable),
    }),
  });
}

/** One read off a projection's `byKey(k)` row, against its `wireShape`.  No
 *  `extends` / masking escape applies: a projection row has neither. */
function checkProjectionRowRead(
  r: ResponseRead,
  proj: ProjectionIR,
  seen: Set<string>,
  source: string,
  diags: LoomDiagnostic[],
): void {
  // Populated by enrichment; absent only on an un-enriched model, which has
  // nothing to judge against.
  const shape = proj.wireShape;
  if (!shape) return;
  const readable = shape.map((w) => w.name);
  if (readable.includes(r.field)) return;
  if (seen.has(r.read)) return;
  seen.add(r.read);
  diags.push({
    severity: "error",
    code: "loom.e2e-unknown-response-field",
    source,
    message: diagMessage("loom.e2e-unknown-response-field#projection", {
      read: r.read,
      slug: r.call.slug,
      projection: proj.name,
      known: readable.join(", ") || "(none)",
      suggestion: nearestName(r.field, readable),
    }),
  });
}

function checkResponseFields(
  test: TestE2EIR,
  contexts: BoundedContextIR[],
  routed: ReadonlySet<string>,
  source: string,
  diags: LoomDiagnostic[],
): void {
  const shaped = (c: MagicCall | null): c is MagicCall =>
    c !== null && SHAPED_RESPONSE_VERBS.has(c.verb) && routed.has(`${c.slug}.${c.verb}`);
  // `let <name> = api.<slug>.<verb>(…)` — the binding form.  A rebinding (two
  // `let`s of the same name) is not legal in a test body, so a flat map is
  // enough.
  const bound = new Map<string, MagicCall>();
  for (const s of test.statements) {
    if (s.kind !== "let") continue;
    const c = matchMagicCall(s.expr, "api");
    if (shaped(c)) bound.set(s.name, c);
  }
  const readOf = (e: ExprIR): ResponseRead | undefined => {
    if (e.kind !== "member") return undefined;
    if (e.receiver.kind === "ref") {
      const call = bound.get(e.receiver.name);
      if (!call) return undefined;
      const handle = e.receiver.name;
      return { call, field: e.member, read: `${handle}.${e.member}`, handle };
    }
    const call = matchMagicCall(e.receiver, "api");
    if (!shaped(call)) return undefined;
    const handle = `api.${call.slug}.${call.verb}(…)`;
    return { call, field: e.member, read: `${handle}.${e.member}`, handle };
  };
  const seen = new Set<string>();
  const visit = (e: ExprIR): void => {
    const r = readOf(e);
    if (!r) return;
    const { call } = r;
    // A projection's `byKey(k)` answers one read-model ROW — its `wireShape`
    // (correlation token, then the state fields), the list every backend
    // builds the projection's response DTO from.  Resolved before the
    // aggregate, the precedence `test-checks.ts` and the renderer use for the
    // projection read verbs.
    const proj = call.verb === "byKey" ? projectionBySlug(call.slug, contexts) : undefined;
    if (proj) {
      checkProjectionRowRead(r, proj, seen, source, diags);
      return;
    }
    const resolved = resolveAggregate(call.slug, contexts);
    if (!resolved) {
      // The WORKFLOW accessor's read half — `let one = api.<wf>.instance(k)`.
      // Its response is the persisted instance row, whose shape enrichment has
      // already derived as `instanceWireShape`; that is the same list every
      // backend builds `<Wf>InstanceResponse` from, so this judges the read
      // against the emitted DTO rather than against a second opinion of it.
      const wf = findWorkflowBySlug(call.slug, contexts);
      if (wf && call.verb === WORKFLOW_ROW_RESPONSE_VERB) {
        checkWorkflowInstanceRead(r, wf, seen, source, diags);
      }
      return;
    }
    if (call.verb === "create") {
      if (CREATE_RESPONSE_FIELDS.includes(r.field)) return;
      if (seen.has(r.read)) return;
      seen.add(r.read);
      diags.push({
        severity: "error",
        code: "loom.e2e-unknown-response-field",
        source,
        message: diagMessage("loom.e2e-unknown-response-field#create", {
          read: r.read,
          handle: r.handle,
          field: r.field,
          slug: call.slug,
          aggregate: resolved.agg.name,
        }),
      });
      return;
    }
    // The aggregate's declared response record is what its getById serves
    // (an `extends` subtype's record carries every inherited field).  A
    // context no deployable hosts has no record and no route to read.
    if (!declaredResponseFor(resolved.ctx.payloads, resolved.agg)) return;
    const readable = responseWireFor(resolved.ctx.payloads, resolved.agg).map((w) => w.name);
    if (readable.includes(r.field)) return;
    // One read, one diagnostic, however many times the body repeats it.
    if (seen.has(r.read)) return;
    seen.add(r.read);
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-response-field",
      source,
      message: diagMessage("loom.e2e-unknown-response-field", {
        read: r.read,
        slug: call.slug,
        verb: call.verb,
        aggregate: resolved.agg.name,
        known: readable.join(", ") || "(none)",
        suggestion: nearestName(r.field, readable),
      }),
    });
  };
  for (const s of test.statements) {
    walkTestStmtExprsDeep(s, visit);
  }
}
