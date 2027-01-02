// Shared page-generation helpers for the ui page macros.
//
// `pages(of:)` and `home` write their pages through these.

import type { AstNode } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import { declaredShapeOf } from "../../../language/binding-layout.js";
import { projectSystemMembers } from "../../../language/composed-roots.js";
import {
  type Api,
  type EnumDecl,
  isAggregate,
  isArea,
  isBoundedContext,
  isCreate,
  isIdType,
  isPage,
  isProperty,
  isRouteProp,
  type TypeRef,
} from "../../../language/generated/ast.js";
import { restCreate } from "../../../language/served-operation.js";
import { boundDecl, isBoundDecl, tenancyDecls } from "../../../language/tenancy-scope.js";
import { uiReadsThroughApis } from "../../../language/ui-hosts.js";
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
  StateFieldSpec,
  Ui,
  Workflow,
} from "../../api/index.js";
import {
  area,
  assignStmt,
  binaryExpr,
  boolLit,
  callExpr,
  cloneTypeRef,
  idRef,
  intLit,
  modelTextExpr,
  namedType,
  nameRefExpr,
  originOf,
  page,
  param,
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
import { dashboardFieldsFor } from "./_dashboard-shared.js";
import { formGate } from "./_form-gate.js";
import {
  hasScaffoldHandler,
  instanceGetHandlerName,
  instanceListHandlerName,
  instanceReadTargets,
  isCorrelationCandidate,
  projectionGetHandlerName,
  queryProjectionReadTargets,
  replacedWrites,
} from "./_handlers-shared.js";
import { siteLinks } from "./_links.js";
import { fitsAddress, listControls } from "./_list-controls.js";
import { cloneGateInliningPolicies } from "./_policy-inline.js";
import { ownCommands } from "./_routed-commands.js";

type MacroWarn = (code: `loom.${string}`, message: string) => void;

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
  api: Api,
  /** Every api the ui's pages call: a command one of them routes to a record is
   *  offered on the record's page, whichever api the page reads. */
  apis: readonly Api[],
  facts: MacroFacts | undefined,
  warn?: MacroWarn,
): Area {
  return area(plural(agg.name), pagesForAggregate(agg, ui, api, apis, facts, warn));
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
 *     `ensureFindAll`'s own exclusions (src/ir/enrich/enrichments.ts): a
 *     relational aggregate pages; event-sourced, `shape: document` and
 *     `shape: embedded` ones keep the unbounded `T[]`, so their scaffold list
 *     stays CLIENT-paged.  So does a subtype's where a frozen backend serves
 *     the context. */
function aggregateHasPagedFindAll(agg: Aggregate, facts: MacroFacts | undefined): boolean {
  return (
    agg.persistedAs !== "eventLog" &&
    (declaredShapeOf(agg) ?? "relational") === "relational" &&
    (!agg.superType || (facts?.servedLive?.((agg.$container as BoundedContext).name) ?? true))
  );
}

/** Whether the subdomain's `tenancy using` block names `agg` the registry. */
function isTenantRegistry(agg: Aggregate): boolean {
  return tenancyDecls(projectSystemMembers(agg)).some((t) =>
    isBoundDecl(agg, boundDecl(t, "registry")),
  );
}

/** `from` is the api the pages read through (`pages(of: [SalesApi])`): the list
 *  and the record are read as that api's operations, and a write whose route its
 *  author gave to a command of their own gets no form. */
/** How a page names the aggregate `name` that `home` writes bare. */
const outside = (name: string, home: AstNode, facts: MacroFacts | undefined): string =>
  isBoundedContext(home) && !name.includes(".") && facts?.sharedName?.(name)
    ? `${home.name}.${name}`
    : name;

/** The type of a workflow's key on a page: written in `ctx`, read outside it. */
function pageKeyType(type: TypeRef, ctx: BoundedContext, facts: MacroFacts | undefined): TypeRef {
  const id = isIdType(type.base) ? type.base.target.$refText : undefined;
  const named = id && outside(id, ctx, facts);
  return named && named !== id
    ? idRef(named, { array: type.array, optional: type.optional })
    : cloneTypeRef(type);
}

/** `type`, of the enum `decl`, on a page: with the context that holds the enum, since a
 *  page stands in none, and carried to it, since the clone stands nowhere near. */
function enumType(type: TypeRef, decl: EnumDecl): TypeRef {
  const home = decl.$container;
  const name = isBoundedContext(home) ? `${home.name}.${decl.name}` : decl.name;
  const out = namedType(name, { array: type.array, optional: type.optional });
  (out.base as { target: unknown }).target = { $refText: name, ref: decl };
  return out;
}

/** Whether the author wrote the New page of `agg`: a page at its address. */
function writesNewPage(ui: Ui, agg: Aggregate): boolean {
  const route = `/${routeSegmentFor(agg.name)}/new`;
  const at = (members: readonly (Ui["members"][number] | Area["members"][number])[]): boolean =>
    members.some((m) =>
      isArea(m)
        ? at(m.members)
        : isPage(m) && !originOf(m) && m.props.some((p) => isRouteProp(p) && p.value === route),
    );
  return at(ui.members);
}

export function pagesForAggregate(
  agg: Aggregate,
  ui: Ui,
  from: Api,
  apis: readonly Api[],
  facts?: MacroFacts,
  warn?: MacroWarn,
): Page[] {
  const api = from.name;
  const replaced = replacedWrites(from, agg);
  const commands = ownCommands(apis, agg, replaced);
  // The New page sends whatever stands at the create's route.
  const create = commands.create
    ? formGate(commands.create.handler, commands.create.handler)
    : formGate(restCreate(agg), agg);
  const creates =
    !create.systemOnly &&
    (commands.create !== undefined || (!commands.taken.create && ![...replaced].some(isCreate)));
  const written = !creates && writesNewPage(ui, agg);
  if (commands.noCreate && !written) {
    warn?.(
      "loom.pages-no-new-page",
      diagMessage("loom.pages-no-new-page", {
        aggregate: agg.name,
        path: `/${routeSegmentFor(agg.name)}`,
        reason: commands.noCreate,
      }),
    );
  }
  const pagedHistory = historyPages(agg, facts?.servedLive);
  const stepHistory = (name: string, op: "+" | "-") => ({
    name,
    stmts: [
      assignStmt(HISTORY_PAGE.state, binaryExpr(nameRefExpr(HISTORY_PAGE.state), op, intLit(1))),
    ],
  });
  const links = siteLinks(ui);
  const pluralSnake = routeSegmentFor(agg.name);
  const aggName = agg.name;
  const of = outside(aggName, agg.$container, facts);
  // The `policy { read T requires … }` gate guards `GET /<aggs>` — the very
  // read this List page makes.  Same reasoning as the workflow-instance pages:
  // the nav link's visibility is rendered from the PAGE's gate, so without this
  // the entry shows for a principal the backend refuses.  A read gate is
  // `currentUser`-only by validation (`loom.policy-read-gate-not-current-user`),
  // so it ports to the client unchanged.
  const listGate = listReadGateForAggregate(agg);
  const list = listShapeForAggregate(agg);
  const ctx = agg.$container as BoundedContext;
  const controls = listControls(agg, ctx);
  const filters = (controls?.states ?? []).map(
    (f): StateFieldSpec => ({
      name: f.name,
      type: "string",
      typeRef: f.enum ? enumType(f.type, f.enum) : pageKeyType(f.type, ctx, facts),
    }),
  );
  return [
    page({
      name: "List",
      route: `/${pluralSnake}`,
      requires: listGate ? cloneGateInliningPolicies(listGate, agg) : undefined,
      // The full Breadcrumbs/Toolbar/QueryView/Table tree, emitted directly as
      // unfoldable source (no IR-phase sentinel expansion).
      body: scaffoldList(aggName, links, {
        api,
        of,
        paged: aggregateHasPagedFindAll(agg, facts),
        creates: creates || written,
        label: list.label,
        leftOut: list.leftOut,
        ...(controls ? { controls } : {}),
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
      // The address holds them, and the filters of the list: a link shows the same rows,
      // and Back undoes a change.  One the app reads itself (`lang`) stays with the page.
      urlState: [
        ...filters.filter(fitsAddress),
        "sortKey",
        "sortDir",
        { name: "pageNum", type: "int", init: 1 } as const,
      ],
      state: filters.filter((f) => !fitsAddress(f)),
      menu: {
        section: menuSection(agg),
        // The sidebar entry is the aggregate's plural NAME — a model fact, so
        // it shares the identity key every heading and breadcrumb uses.
        label: modelTextExpr("plural", [aggName]),
      },
    }),
    ...(creates
      ? [
          page({
            name: "New",
            route: `/${pluralSnake}/new`,
            requires: create.requires,
            body: scaffoldNewForm(agg, links, {
              api,
              command: commands.create,
              registry: isTenantRegistry(agg),
            }),
            menu: { hidden: boolLit(true) },
          }),
        ]
      : []),
    page({
      name: "Detail",
      route: `/${pluralSnake}/:id`,
      params: [param("id", idRef(of))],
      // `Stack { Breadcrumbs, Heading, QueryView }` — the read view's parts
      // flattened directly into the page Stack (spliced, not nested).  The
      // record's actions stand INSIDE the QueryView's `data` lambda, so each form
      // is instance-qualified against the loaded record and a `this.<field>`
      // param default seeds from it.  The
      // outer Stack testid (`<plural>-detail`) anchors the e2e page-objects.
      body: callExpr("Stack", [
        ...scaffoldDetailsParts(agg, links, {
          api,
          of,
          via: apis.map((a) => a.name),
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

/** The two read-only instance pages for an observable workflow: a list of
 *  running instances and a per-instance detail (no `New` analogue — instances
 *  are born from triggers, not a form).  Mirrors `pagesForAggregate`'s
 *  List/Detail; the bodies are built by `scaffoldInstanceList` /
 *  `scaffoldInstanceDetails` in `_body-builders.ts`. */
export function pagesForWorkflowInstances(
  wf: Workflow,
  ui: Ui,
  api: string,
  facts?: MacroFacts,
): Page[] {
  // The pages read `List<W>Instances` and `Get<W>Instance`.
  const ctx = wf.$container as BoundedContext | undefined;
  const handled =
    ctx !== undefined &&
    hasScaffoldHandler(ctx, wf.name, instanceListHandlerName(wf.name)) &&
    hasScaffoldHandler(ctx, wf.name, instanceGetHandlerName(wf.name)) &&
    instanceReadTargets(ctx).some((t) => t.workflow === wf);
  if (!handled) return [];
  // `List<W>Instances` answers a page wherever live targets alone read it.
  const paged = facts?.servedLive?.(ctx.name) ?? true;
  const slug = snake(wf.name);
  const wfName = wf.name;
  const links = siteLinks(ui);
  const key = wf.members.filter(isProperty).find(isCorrelationCandidate);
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
      body: scaffoldInstanceList(wf, links, api, paged, outside(wf.name, ctx, facts)),
      ...(paged ? { urlState: [{ name: "pageNum", type: "int", init: 1 } as const] } : {}),
      menu: {
        section: menuSection(wf),
        label: stringLit(`${humanize(wfName)} Instances`),
      },
    }),
    page({
      name: `${upperFirst(wfName)}InstanceDetail`,
      route: `/workflows/${slug}/instances/:id`,
      params: key ? [param("id", pageKeyType(key.type, ctx, facts))] : [],
      requires: gate(),
      body: scaffoldInstanceDetails(wf, links, api),
      menu: { hidden: boolLit(true) },
    }),
  ];
}

/** The page that starts `wf`, through the api's start route (`routes(of:)` writes
 *  one per workflow with a command create), named by the `record` it sends. */
export function pageForWorkflow(
  wf: Workflow,
  ui: Ui,
  api: string,
  record: string,
  requires: Expression | undefined,
): Page {
  const start = { api, call: camelId(opHandler(record)) };
  return page({
    name: `${upperFirst(wf.name)}Workflow`,
    route: `/workflows/${snake(wf.name)}`,
    requires,
    body: scaffoldWorkflowForm(wf.name, siteLinks(ui), start),
    menu: {
      section: menuSection(wf),
      label: modelTextExpr("label", [wf.name]),
    },
  });
}

export function homePage(
  counts: { aggregates: number; workflows: number },
  /** Each aggregate with a list page, and the api that page reads.  One whose
   *  context carries a dashboard projection the api routes becomes a row of KPI
   *  tiles above the summary cards. */
  listed: ReadonlyMap<Aggregate, string>,
  ui: Ui,
  facts?: MacroFacts,
): Page {
  const aggregates = [...listed.keys()];
  const kpis = [...listed].flatMap(([agg, api]) => {
    const found = dashboardFieldsFor(agg);
    const route = found && projectionRouteFor(agg, found.projection, api);
    if (!route) return [];
    const { projection, fields } = found;
    const ctx = agg.$container as BoundedContext;
    // The projection is named after the aggregate, so where its name is shared, so is this.
    const shared = facts?.sharedName?.(agg.name) || facts?.sharedName?.(projection);
    const of = shared ? `${ctx.name}.${projection}` : projection;
    return [{ aggregate: agg.name, route, of, fields }];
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
    body: scaffoldHome(counts, siteLinks(ui), kpis, {
      aggregates: aggregates
        .filter((agg) => !listReadGateForAggregate(agg))
        .map((agg) => ({ aggregate: agg.name, label: humanize(plural(agg.name)) })),
      headingLevel: uiReadsThroughApis(ui) ? 1 : 2,
    }),
    menu: { hidden: boolLit(true) },
  });
}

/** The api operation that reads an aggregate's dashboard projection, when the
 *  context has the projection's `Get<P>` read. */
function projectionRouteFor(
  agg: Aggregate,
  projection: string,
  api: string,
): { api: string; operationId: string } | undefined {
  const ctx = agg.$container as BoundedContext | undefined;
  if (!ctx || !hasScaffoldHandler(ctx, projection, projectionGetHandlerName(projection)))
    return undefined;
  const target = queryProjectionReadTargets(ctx).find(
    (t) => t.projection.name === projection && t.shape === "one" && t.params.length === 0,
  );
  return target ? { api, operationId: camelId(opHandler(target.handler)) } : undefined;
}

export function workflowsIndexPage(workflows: readonly Workflow[], ui: Ui): Page {
  return page({
    name: "WorkflowsIndex",
    route: "/workflows",
    body: scaffoldWorkflowsIndex(workflows, siteLinks(ui)),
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
