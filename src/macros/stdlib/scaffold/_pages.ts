// Shared page-generation helpers for the scaffold macro family.
//
// Each `scaffold<X>` macro (scaffoldAggregate / scaffoldWorkflow /
// scaffold) reaches into these to emit canonical page
// shapes.  Keeping them in one place means the per-archetype leaf
// macros and the top-level composer share one source of truth.

import { AstUtils } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import { declaredShapeOf } from "../../../language/binding-layout.js";
import { headerCalls } from "../../../language/decl-header.js";
import {
  type Api,
  type Deployable,
  isAggregate,
  isArea,
  isDeployable,
  isPage,
  isProjection,
  isProperty,
  isRouteProp,
  isSubdomain,
  type Projection,
} from "../../../language/generated/ast.js";
import { apiContexts } from "../../../language/scaffold-api.js";
import { apisOfUi } from "../../../language/ui-apis.js";
import { hostReadsThroughApis } from "../../../platform/reads-through-apis.js";
import { isMoneyTypeRef } from "../../../util/money-algebra.js";
import { plural, snake, upperFirst } from "../../../util/naming.js";
import { camelId, opHandler } from "../../../util/openapi-ids.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import type { MacroFacts } from "../../api/define.js";
import type {
  Aggregate,
  Area,
  BoundedContext,
  Expression,
  Page,
  Ui,
  Workflow,
} from "../../api/index.js";
import {
  area,
  assignStmt,
  binaryExpr,
  boolLit,
  callExpr,
  intLit,
  modelTextExpr,
  nameRefExpr,
  originOf,
  page,
  stringLit,
} from "../../api/index.js";
import {
  HISTORY_PAGE,
  historyPages,
  listReadGateForAggregate,
  listShapeForAggregate,
  scaffoldDetailsParts,
  scaffoldHome,
  scaffoldInstanceDetails,
  scaffoldInstanceList,
  scaffoldList,
  scaffoldNewForm,
  scaffoldWorkflowForm,
  scaffoldWorkflowsIndex,
} from "./_body-builders.js";
import { dashboardFieldsFor, summableFields } from "./_dashboard-shared.js";
import {
  instanceReadTargets,
  isCorrelationCandidate,
  queryProjectionReadTargets,
  workflowStartTargets,
} from "./_handlers-shared.js";
import { cloneGateInliningPolicies } from "./_policy-inline.js";

/** The first api the ui calls or is bound to, or `undefined` when it names
 *  none — the receiver root the aggregate-shaped scaffold reads go through
 *  (`SalesApi.Order.all`) on a frozen target. */
function firstApiHandle(ui: Ui): string | undefined {
  return apisOfUi(ui)[0]?.name;
}

/** Every deployable that hosts the ui, found by name: macros run before linking. */
export function uiHosts(ui: Ui): Deployable[] {
  return AstUtils.streamAllContents(AstUtils.findRootNode(ui))
    .filter(isDeployable)
    .filter((d) =>
      [d.uiCompose?.ref, d.uiSugar?.ref, ...d.hosts].some((r) => r?.$refText === ui.name),
    )
    .toArray();
}

/** Whether the ui is rendered by the reference pair (React on the shadcn pack) in every deployable
 *  that hosts it: page calls on an api render there only, so a scaffold on any other target keeps
 *  its aggregate-shaped reads. */
export function uiReadsThroughApis(ui: Ui): boolean {
  const hosts = uiHosts(ui);
  return (
    hosts.length > 0 &&
    hosts.every((d) =>
      hostReadsThroughApis({
        platform: d.platform ?? "",
        framework: ui.framework,
        design: d.design,
      }),
    )
  );
}

/** The api a `scaffold(...)` reads through: the one it names (`api: SalesApi`), on the reference
 *  pair (React on the shadcn pack).  Another target takes the argument and keeps its
 *  aggregate-shaped reads.  On the reference pair a missing `api:` is refused through `error`
 *  (when given), which only the top-level `scaffold` passes, so the refusal is raised once. */
export function scaffoldApiOf(
  ui: Ui,
  apis: readonly Api[],
  ctx?: BoundedContext,
  error?: (code: `loom.${string}`, message: string) => void,
  /** The aggregate asking, named in the refusal when no listed api routes its context. */
  subject?: string,
  unrouted?: (code: `loom.${string}`, message: string) => void,
  /** What the refusal tells the author to write (`apiSuggestion`). */
  hint = "",
): string | undefined {
  if (!uiReadsThroughApis(ui)) return undefined;
  if (apis.length === 0) {
    error?.(
      "loom.scaffold-api-required",
      diagMessage("loom.scaffold-api-required", { ui: ui.name, hint }),
    );
    return undefined;
  }
  const routing = ctx ? apis.find((a) => apiContexts(a).includes(ctx))?.name : undefined;
  if (ctx && routing === undefined) {
    unrouted?.(
      "loom.scaffold-api-unrouted",
      diagMessage("loom.scaffold-api-unrouted", { ui: ui.name, name: subject ?? ctx.name, hint }),
    );
  }
  return routing;
}

/** Group an aggregate's List/New/Detail pages under a per-aggregate `area`
 *  named after its plural (`area Orders { … }` → `src/pages/orders/…`).  The
 *  scaffold returns this instead of loose pages so the generated page tree
 *  groups by aggregate.  The pages are named by *role* (`List`/`New`/`Detail`),
 *  scoped to the area, and the `area` is authoritative for `emitPath`
 *  (`src/pages/orders/list.tsx`).  The emitted component / module identifiers
 *  are the aggregate-qualified `OrderList` form via `pageEmitName`.  See
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/unfoldable-page-scaffolding.md. */
export function areaForAggregate(
  agg: Aggregate,
  ui: Ui,
  api: string | undefined,
  facts: MacroFacts | undefined,
): Area {
  return area(plural(agg.name), pagesForAggregate(agg, ui, api, facts));
}

/** Whether the aggregate's `all` read is the paged `Paged<T>` findAll (M-T2.6)
 *  rather than a bare `T[]` — the fact the whole scaffolded list body hangs
 *  off: a server-paged list calls `all(pageNum, 10, sortKey, sortDir)` and
 *  unwraps `.items`, a client-paged one calls a bare `all` over an array.
 *
 *  Two cases, and the ORDER matters:
 *
 *  1. The author DECLARED `find all` on the aggregate's repository.  Then the
 *     enrichment's `ensureFindAll` leaves it alone and the shape is whatever
 *     was written, so the only honest answer is that find's own return type —
 *     read here exactly the way the backends read it (`pagedReturn`, i.e. the
 *     outermost `paged` carrier).  Guessing instead is what emitted a
 *     `list_<agg>s(page, size, sort, dir)` call against the bare 0-arity
 *     `defdelegate list_<agg>s()` the declared `T[]` find produces — a project
 *     that fails `mix compile` (M-T6.40), with the same shape on the JSX
 *     frontends (`useAllOrders()` called with four arguments).
 *  2. No declared `all` — the read is the SYNTHESISED findAll, so mirror
 *     `ensureFindAll`'s own exclusions (src/ir/enrich/enrichments.ts): only a
 *     plain single-table relational aggregate pages; event-sourced,
 *     `shape: document` / `shape: embedded`, and inheritance-subtype
 *     (`extends`) aggregates keep the unbounded `T[]` (their read path can't be
 *     a plain SQL `LIMIT/OFFSET` page), so their scaffold list stays
 *     CLIENT-paged. */
function aggregateHasPagedFindAll(agg: Aggregate): boolean {
  return (
    agg.persistedAs !== "eventLog" &&
    (declaredShapeOf(agg) ?? "relational") === "relational" &&
    !agg.superType
  );
}

/** Whether the subdomain's `tenancy using` block names `agg` the registry. */
function isTenantRegistry(agg: Aggregate): boolean {
  const subdomain = agg.$container.$container;
  if (!isSubdomain(subdomain)) return false;
  return subdomain.tenancies.some((t) => t.registry.$refText === agg.name);
}

/** `api`, when set, is the api the pages read through (`pages(of: [SalesApi])`):
 *  the list and the record are read as that api's operations. */
export function pagesForAggregate(
  agg: Aggregate,
  ui: Ui,
  routed?: string,
  facts?: MacroFacts,
): Page[] {
  const api = routed;
  const pagedHistory = historyPages(agg, api, facts?.servedLive);
  const stepHistory = (name: string, op: "+" | "-") => ({
    name,
    stmts: [
      assignStmt(HISTORY_PAGE.state, binaryExpr(nameRefExpr(HISTORY_PAGE.state), op, intLit(1))),
    ],
  });
  const pluralSnake = routeSegmentFor(agg.name);
  const aggName = agg.name;
  const apiHandle = api ? undefined : firstApiHandle(ui);
  // The `policy { read T requires … }` gate guards `GET /<aggs>` — the very
  // read this List page makes.  Same reasoning as the workflow-instance pages:
  // the nav link's visibility is rendered from the PAGE's gate, so without this
  // the entry shows for a principal the backend refuses.  A read gate is
  // `currentUser`-only by validation (`loom.policy-read-gate-not-current-user`),
  // so it ports to the client unchanged.
  const listGate = listReadGateForAggregate(agg);
  const list = listShapeForAggregate(agg, api !== undefined);
  return [
    page({
      name: "List",
      route: `/${pluralSnake}`,
      requires: listGate ? cloneGateInliningPolicies(listGate, agg) : undefined,
      // The full Breadcrumbs/Toolbar/QueryView/Table tree, emitted directly as
      // unfoldable source (no IR-phase sentinel expansion).
      body: scaffoldList(aggName, list.columns, {
        apiHandle,
        api,
        paged: aggregateHasPagedFindAll(agg),
        label: list.label,
      }),
      // The interactive-table sort/page state (M-T1.1):
      // `sortKey`/`sortDir` (string-init "", unsorted) drive column sort;
      // `pageNum` (1-based int) drives the client-side pager.  Consumed on the
      // JSX frontends; Feliz/HEEx ignore the Table's sort/page args (plain
      // table).  Named `pageNum` for readability beside `pageSize`, not out of
      // necessity: `page` is a soft keyword in every identifier position now
      // (M-T1.3 Defect B), so a `page` state field parses and round-trips
      // through `unfold`.  Left as `pageNum` because renaming it is emitted-
      // output churn across six frontends for no behavioural gain.
      state: ["sortKey", "sortDir", { name: "pageNum", type: "int", init: 1 } as const],
      menu: {
        section: menuSection(agg),
        // The sidebar entry is the aggregate's plural NAME — a model fact, so
        // it shares the identity key every heading and breadcrumb uses.
        label: modelTextExpr("plural", [aggName]),
      },
    }),
    page({
      name: "New",
      route: `/${pluralSnake}/new`,
      body: scaffoldNewForm(aggName, {
        api,
        registry: isTenantRegistry(agg),
        returnsToList: uiReadsThroughApis(ui),
      }),
      menu: { hidden: boolLit(true) },
    }),
    page({
      name: "Detail",
      route: `/${pluralSnake}/:id`,
      // `Stack { Breadcrumbs, Heading, QueryView }` — the read view's parts
      // flattened directly into the page Stack (spliced, not nested).  The
      // per-operation modals are auto-fanned INSIDE the QueryView's `data`
      // lambda (`withOperations`), so each op form is instance-qualified against
      // the loaded record and a `this.<field>` param default seeds from it.  The
      // outer Stack testid (`<plural>-detail`) anchors the e2e page-objects.
      body: callExpr("Stack", [
        ...scaffoldDetailsParts(agg, {
          apiHandle,
          api,
          withOperations: true,
          withDelete: uiReadsThroughApis(ui),
          pagedHistory,
        }),
        { name: "testid", value: stringLit(`${pluralSnake}-detail`) },
      ]),
      ...(pagedHistory
        ? {
            state: [{ name: HISTORY_PAGE.state, type: "int", init: 1 } as const],
            actions: [stepHistory(HISTORY_PAGE.back, "-"), stepHistory(HISTORY_PAGE.next, "+")],
          }
        : {}),
      menu: { hidden: boolLit(true) },
    }),
  ];
}

/** An event-triggered-only workflow (every `create` carries a `by`
 *  correlation clause — a reactor / saga started by an event, never an
 *  inbound call) has no command surface: the backends emit no `run/2` /
 *  HTTP route for it (see `workflowEmitsCommandRoute`), so the scaffold
 *  must not synthesise a form page (it would `phx-submit` / POST to a
 *  route that doesn't exist).  AST mirror of the lowered predicate: the
 *  facade create is the unnamed command create, else the first create;
 *  event-triggered iff that facade has a `by` clause.  A workflow with no
 *  `create` and at least one `on` has no command surface either. */
export function workflowIsEventTriggeredOnly(wf: Workflow): boolean {
  const creates = wf.members.filter(
    (m): m is Extract<Workflow["members"][number], { $type: "WorkflowCreateDecl" }> =>
      m.$type === "WorkflowCreateDecl",
  );
  // No starter at all: a workflow of only `on` reactors (a stateless reaction)
  // answers no call, so it has no form either.
  if (creates.length === 0) return wf.members.some((m) => m.$type === "OnDecl");
  const facade = creates.find((c) => !c.name && !c.correlation) ?? creates[0]!;
  return !!facade.correlation;
}

/** Whether a workflow exposes an observable instance read model
 *  (workflow-instance-visibility.md).  AST mirror of the IR rule
 *  (`lower-workflow.ts` / `enrichWorkflowInstanceShape`): a single id-shaped
 *  `Property` state field is the correlation field that keys the instance read
 *  surface.  This holds for BOTH state-table sagas (list a `<Wf>State` row) and
 *  event-sourced workflows (group-fold the `<wf>_events` stream per
 *  correlation) — both now carry `instanceWireShape` and expose
 *  `GET /workflows/<wf>/instances[/{id}]`.  Two id fields (ambiguous) or zero
 *  (no correlation) ⇒ no instance surface, matching the IR's
 *  `instanceWireShape` gate, so the scaffolded pages never reference hooks
 *  that weren't emitted. */
export function workflowIsObservable(wf: Workflow): boolean {
  const props = wf.members.filter(
    (m): m is Extract<Workflow["members"][number], { $type: "Property" }> => m.$type === "Property",
  );
  const idProps = props.filter(isCorrelationCandidate);
  return idProps.length === 1;
}

/** The pages of one workflow: the form that starts it, unless only an event
 *  does, and the list and detail of its instances when it has any to show
 *  (workflow-instance-visibility.md).  `routed` is the api they read and write
 *  through. */
export function pagesForWorkflow(wf: Workflow, routed?: string, facts?: MacroFacts): Page[] {
  return [
    // An event-triggered-only workflow runs in the in-process dispatch
    // handlers, not on a request: it has no form to submit.
    ...(workflowIsEventTriggeredOnly(wf) ? [] : [pageForWorkflow(wf, routed)]),
    ...(workflowIsObservable(wf) ? pagesForWorkflowInstances(wf, routed, facts) : []),
  ];
}

/** The two read-only instance pages for an observable workflow: a list of
 *  running instances and a per-instance detail (no `New` analogue — instances
 *  are born from triggers, not a form).  Mirrors `pagesForAggregate`'s
 *  List/Detail; the bodies are built by `scaffoldInstanceList` /
 *  `scaffoldInstanceDetails` in `_body-builders.ts`. */
export function pagesForWorkflowInstances(
  wf: Workflow,
  routed?: string,
  facts?: MacroFacts,
): Page[] {
  // `has handlers` writes `List<W>Instances` / `Get<W>Instance`; the pages read them as the api's
  // routes when a routing api exists.
  const ctx = wf.$container as BoundedContext | undefined;
  const handled =
    ctx !== undefined &&
    headerCalls(ctx.header).some((c) => c.name === "handlers") &&
    instanceReadTargets(ctx).some((t) => t.workflow === wf);
  const api = handled ? routed : undefined;
  // `List<W>Instances` answers a page wherever live targets alone read it.
  const paged = api !== undefined && (facts?.servedLive?.(ctx?.name ?? "") ?? true);
  const slug = snake(wf.name);
  const wfName = wf.name;
  // The workflow's HEADER gate guards `GET /workflows/<wf>/instances[/{id}]`
  // (M-T3.15 §A2) — the exact two routes these pages read.  Propagate it, or
  // the scaffold emits a visible nav entry that 403s on click: `menu-emitter`
  // renders a link's visibility from the PAGE's own `requires`, and knows
  // nothing about the route's.  Cloned per page — an AST node has one
  // `$container`, so sharing would move the gate off the workflow.
  //
  // Sound because a workflow header gate is `currentUser`-only by validation
  // (`loom.workflow-gate-not-current-user`), which is precisely the subset a
  // page gate can evaluate client-side.
  // A named `policy` reference in the header is inlined at the copy: the page
  // lives outside the context, so it could not resolve the name (D9).
  const gate = (): Expression | undefined =>
    wf.gate ? cloneGateInliningPolicies(wf.gate, wf) : undefined;
  return [
    page({
      name: `${upperFirst(wfName)}InstancesList`,
      route: `/workflows/${slug}/instances`,
      requires: gate(),
      body: scaffoldInstanceList(wf, api, paged),
      ...(paged ? { state: [{ name: "pageNum", type: "int", init: 1 } as const] } : {}),
      menu: {
        section: menuSection(wf),
        label: stringLit(`${humanize(wfName)} Instances`),
      },
    }),
    page({
      name: `${upperFirst(wfName)}InstanceDetail`,
      route: `/workflows/${slug}/instances/:id`,
      requires: gate(),
      body: scaffoldInstanceDetails(wf, api),
      menu: { hidden: boolLit(true) },
    }),
  ];
}

export function pageForWorkflow(wf: Workflow, routed?: string): Page {
  // The form writes through the api's start route (`routes(of:)` writes one per
  // workflow with a command create), named by the record it sends.
  const ctx = wf.$container as BoundedContext | undefined;
  const record = ctx && workflowStartTargets(ctx).find((t) => t.workflow === wf)?.record;
  const start = routed && record ? { api: routed, call: camelId(opHandler(record)) } : undefined;
  return page({
    name: `${upperFirst(wf.name)}Workflow`,
    route: `/workflows/${snake(wf.name)}`,
    body: scaffoldWorkflowForm(wf.name, start),
    menu: {
      section: menuSection(wf),
      label: modelTextExpr("label", [wf.name]),
    },
  });
}

export function homePage(
  counts: { aggregates: number; workflows: number },
  /** Aggregates whose context carries a dashboard projection.  Each becomes a
   *  row of KPI tiles above the summary cards; an empty list leaves the welcome
   *  page byte-identical. */
  aggregates: readonly Aggregate[] = [],
  ui?: Ui,
  /** The api each aggregate's pages read through (`pages(of: [SalesApi])`). */
  apiFor?: (agg: Aggregate) => string | undefined,
): Page {
  const apiHandle = ui ? firstApiHandle(ui) : undefined;
  const kpis = aggregates.flatMap((agg) => {
    const found = dashboardFieldsFor(agg);
    if (!found) return [];
    // A `<field>Sum` tile is money iff the SOURCE field is — the projection row
    // carries no type the walker can read, so the aggregate decides.
    const route = projectionRouteFor(agg, found.projection, apiFor?.(agg));
    // On a page that reads through an api, a hand-written projection's own
    // money fields are too, under any name.
    const moneyFields = [
      ...summableFields(agg)
        .filter((f) => f.primitive === "money")
        .map((f) => `${f.name}Sum`),
      ...(route ? declaredMoneyFields(agg, found.projection) : []),
    ];
    return [{ aggregate: agg.name, apiHandle, ...(route ? { route } : {}), ...found, moneyFields }];
  });
  return page({
    name: "Home",
    route: "/",
    // The launcher cards mirror the sidebar the app-shell renders: one per
    // scaffolded aggregate (its List route, under the label the sidebar uses),
    // plus the workflows index when there is one (finding C4).
    //
    // A card links only to a List page every signed-in principal may open.
    // The sidebar hides a gated List per principal by evaluating the page's
    // `requires`; Home is a static body that cannot evaluate it, so a card for
    // a gated List would offer a link that lands on "Forbidden".  Those lists
    // stay one click away in the sidebar, which shows them to exactly the
    // principals the gate admits.
    body: scaffoldHome(counts, kpis, {
      aggregates: aggregates
        .filter((agg) => !listReadGateForAggregate(agg))
        .map((agg) => ({
          aggregate: agg.name,
          label: humanize(plural(agg.name)),
          route: `/${routeSegmentFor(agg.name)}`,
        })),
    }),
    menu: { hidden: boolLit(true) },
  });
}

/** The `money` and built-in `Money` fields the projection `name` declares, when
 *  the author wrote it. */
function declaredMoneyFields(agg: Aggregate, name: string): string[] {
  const ctx = agg.$container as BoundedContext;
  const declared = ctx.members.find((m): m is Projection => isProjection(m) && m.name === name);
  return (declared?.members ?? []).filter(isProperty).flatMap((p) => {
    const base = p.type.base;
    const amount = !p.type.array && base.$type === "PrimitiveType" && base.name === "money";
    return amount || isMoneyTypeRef(p.type) ? [p.name] : [];
  });
}

/** The api operation that reads an aggregate's dashboard projection, when the page reads
 *  through an api and the context's `has handlers` writes the projection's `Get<P>` read. */
function projectionRouteFor(
  agg: Aggregate,
  projection: string,
  api: string | undefined,
): { api: string; operationId: string } | undefined {
  const ctx = agg.$container as BoundedContext | undefined;
  if (!api || !ctx || !headerCalls(ctx.header).some((c) => c.name === "handlers")) return undefined;
  const target = queryProjectionReadTargets(ctx).find(
    (t) => t.projection.name === projection && t.shape === "one" && t.params.length === 0,
  );
  return target ? { api, operationId: camelId(opHandler(target.handler)) } : undefined;
}

export function workflowsIndexPage(workflows: readonly Workflow[]): Page {
  return page({
    name: "WorkflowsIndex",
    route: "/workflows",
    body: scaffoldWorkflowsIndex(workflows),
    menu: {
      // The index is one context's page only when every workflow is that
      // context's; across several it heads its own section.
      section:
        new Set(workflows.map((w) => contextHeading(w))).size === 1
          ? menuSection(workflows[0]!)
          : stringLit("Workflows"),
      label: stringLit("All workflows"),
    },
  });
}

/** The sidebar heading a scaffolded page stands under: the name of the context
 *  its construct is declared in. */
export function contextHeading(node: Aggregate | Workflow): string {
  return humanize((node.$container as BoundedContext).name);
}

/** {@link contextHeading} as an expression.  A context named like one of its
 *  aggregates' plurals (`Projects` holding `Project`) shows that model fact, so
 *  the word has one catalog key; any other heading is its own text. */
export function menuSection(node: Aggregate | Workflow): Expression {
  const heading = contextHeading(node);
  const namesake = (node.$container as BoundedContext).members.find(
    (m): m is Aggregate => isAggregate(m) && humanize(plural(m.name)) === heading,
  );
  return namesake ? modelTextExpr("plural", [namesake.name]) : stringLit(heading);
}

// Naming utilities — `plural`/`snake`/`upperFirst` come from `util/naming` (the
// single source of truth `classifyPage` also consumes, so scaffolded `area`
// names match the classifier for irregular plurals).  `humanize` stays
// module-local (display labels only).

function humanize(s: string): string {
  const parts = s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

/** True when a user-declared page (top level or inside any `area`) routes at
 *  `/`.  Routes are absolute, so an area does not re-prefix them.  A
 *  macro-synthesised page (it carries an origin token — e.g. this macro's own
 *  `Home`, already spliced in by an earlier expansion pass) is not a user
 *  declaration and never suppresses the landing page. */
export function declaresRootPage(
  members: readonly (Ui["members"][number] | Area["members"][number])[],
): boolean {
  return members.some((m) => {
    if (isArea(m)) return declaresRootPage(m.members);
    if (!isPage(m) || originOf(m)) return false;
    return m.props.some((p) => isRouteProp(p) && (p.value === "/" || p.value === ""));
  });
}
