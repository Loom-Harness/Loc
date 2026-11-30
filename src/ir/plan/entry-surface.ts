// The entry surface of one deployable: every way work enters the code it
// generates.
//
// An entry is an HTTP route the deployable mounts, or a non-HTTP trigger it
// starts (a reactor or `on` body, an event-triggered workflow start, a
// projection fold, a timer, a broker consumer, the outbox relay, the inbox
// purge).  Each entry records how it is reached (method and path, or the event,
// timer or channel that fires it), the principal it runs as, its tenancy
// stance and the `requires` gates a caller must pass.
//
// Every promise the generated code makes (tenant isolation, authorization,
// validation) is a statement about every entry, so the probes that test a
// promise range over this list, and `test/system/entry-surface-census.test.ts`
// fails when a backend's generated tree mounts or starts an entry this list
// does not name.  An entry kind that is not here is an entry no promise can
// see; a new kind therefore lands here first, with its census row.
//
// The list states what every backend mounts and starts; a change to an entry
// (who it runs as, whether it is mounted) lands here and every reader follows.

import {
  API_BASE_PATH,
  AUTH_BASE_PATH,
  GATEWAY_APPS_PATH,
  GATEWAY_HEALTH_PATH,
} from "../../util/api-base.js";
import { snake } from "../../util/naming.js";
import { RUNTIME_ROUTES } from "../../util/runtime-wire-names.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  SystemIR,
  TimerCadenceIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../types/projection.js";
import { workflowEmitsCommandRoute } from "../types/queries.js";
import { type ApiOperationIR, aggregateSegment, servedOperations } from "../util/api-surface.js";
import { canonicalCreate, canonicalDestroy } from "../util/canonical-lifecycle.js";
import { realtimeEventTypes } from "../util/channels.js";
import { aggregateHasFileField } from "../util/file-field.js";
import { lifecycleGates, operationGates } from "../util/op-gates.js";
import { realtimeRoomPlan } from "../util/realtime-rooms.js";
import { classifyTenantStance, type TenantStance } from "../util/tenant-stance.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { channelPlan } from "./channel-plan.js";
import { deployableNeedsInbox } from "./consumer-inbox.js";
import { contextOperations } from "./repo-polymorphic.js";
import { resolveRoute } from "./route-handler.js";
import {
  aggregateRouteTargets,
  bodyTargets,
  type EntryRows,
  fileHolderTargets,
  projectionReadTargets,
  type RowScopeTarget,
  workflowInstanceTarget,
} from "./route-scope.js";

/** Which surface an entry belongs to.
 *
 *  - `api` — an operation an api declares or a hosted declaration derives: a
 *    call an author writes in a page may target only these.
 *  - `infrastructure` — host, health-check and platform routes: probes, the
 *    OpenAPI document, sign-in, files, the live-events stream.  Built-in ui
 *    primitives may reach these; an author's page call may not.
 *  - `internal` — a non-HTTP entry: nothing outside the deployable calls it. */
export type EntryRole = "api" | "infrastructure" | "internal";

/** Every entry kind a deployable can have, with its role, how it is reached
 *  and whether it names row-scope targets (`route-scope.ts`).  `EntryKind` is this table's key set, so a kind exists only with
 *  its row, and the census checks every row is reached: a gateway's kinds on
 *  a gateway, every other kind on every backend. */
export const ENTRY_KINDS = {
  // HTTP — the api surface.
  create: { role: "api", via: "http", rows: "always" },
  getById: { role: "api", via: "http", rows: "always" },
  destroy: { role: "api", via: "http", rows: "always" },
  operation: { role: "api", via: "http", rows: "always" },
  gateProbe: { role: "api", via: "http", rows: "always" },
  find: { role: "api", via: "http", rows: "always" },
  history: { role: "api", via: "http", rows: "always" },
  workflowStart: { role: "api", via: "http", rows: "body" },
  workflowInstances: { role: "api", via: "http", rows: "always" },
  workflowInstance: { role: "api", via: "http", rows: "always" },
  projectionList: { role: "api", via: "http", rows: "always" },
  projectionGet: { role: "api", via: "http", rows: "always" },
  queryProjection: { role: "api", via: "http", rows: "always" },
  explicitRoute: { role: "api", via: "http", rows: "body" },
  // HTTP — infrastructure.
  health: { role: "infrastructure", via: "http", rows: "none" },
  ready: { role: "infrastructure", via: "http", rows: "none" },
  metrics: { role: "infrastructure", via: "http", rows: "none" },
  openapi: { role: "infrastructure", via: "http", rows: "none" },
  testReset: { role: "infrastructure", via: "http", rows: "none" },
  authMe: { role: "infrastructure", via: "http", rows: "none" },
  authLogin: { role: "infrastructure", via: "http", rows: "none" },
  authCallback: { role: "infrastructure", via: "http", rows: "none" },
  authRefresh: { role: "infrastructure", via: "http", rows: "none" },
  authLogout: { role: "infrastructure", via: "http", rows: "none" },
  fileUpload: { role: "infrastructure", via: "http", rows: "none" },
  fileDownload: { role: "infrastructure", via: "http", rows: "always" },
  realtimeEvents: { role: "infrastructure", via: "http", rows: "none" },
  uiHost: { role: "infrastructure", via: "http", rows: "none" },
  // HTTP — a gateway's own, under its reserved prefix.
  gatewayHealth: { role: "infrastructure", via: "http", rows: "none" },
  gatewayApps: { role: "infrastructure", via: "http", rows: "none" },
  // Non-HTTP.
  reactor: { role: "internal", via: "event", rows: "body" },
  workflowEventStart: { role: "internal", via: "event", rows: "body" },
  projectionFold: { role: "internal", via: "event", rows: "none" },
  timer: { role: "internal", via: "schedule", rows: "none" },
  brokerConsumer: { role: "internal", via: "channel", rows: "none" },
  outboxRelay: { role: "internal", via: "boot", rows: "none" },
  inboxPurge: { role: "internal", via: "boot", rows: "none" },
} as const satisfies Record<string, { role: EntryRole; via: EntryTrigger["via"]; rows: EntryRows }>;

export type EntryKind = keyof typeof ENTRY_KINDS;

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

/** How an entry is reached. */
export type EntryTrigger =
  /** `path` is absolute (it includes `API_BASE_PATH` where the route sits
   *  under it), with `{name}` path parameters — what a caller sends. */
  | {
      readonly via: "http";
      readonly method: HttpMethod;
      readonly path: string;
      /** The entry answers every path under `path` the other entries leave
       *  (a bound ui's pages and assets), each backend spelling its own
       *  routes for them. */
      readonly subtree?: true;
    }
  | { readonly via: "event"; readonly event: string }
  | { readonly via: "schedule"; readonly timer: string; readonly cadence: TimerCadenceIR }
  | { readonly via: "channel"; readonly channel: string }
  /** Started once when the service boots and runs for its lifetime. */
  | { readonly via: "boot" };

/** Who the entry's code runs as.
 *
 *  - `caller` — the signed-in principal of the request (the deployable
 *    requires sign-in, and the route is not one of the sign-in-free ones).
 *  - `anonymous` — no principal: the deployable does not require sign-in, or
 *    the route answers before sign-in (health, the OIDC handshake).
 *  - `system` — the system principal: a non-HTTP entry. */
export type EntryPrincipal = "caller" | "anonymous" | "system";

/** The tenant frame an entry's reads and writes run in.
 *
 *  - an aggregate's own `TenantStance` — the entry reads or writes that one
 *    aggregate, scoped by its stance under the caller's tenant claim;
 *  - `callerTenant` — the entry runs in the caller's tenant frame and every
 *    aggregate it touches applies its own stance (handlers, workflows,
 *    projections, a tenant-scoped live stream);
 *  - `eventTenant` — a non-HTTP entry runs in the tenant the triggering event
 *    carries;
 *  - `none` — no tenant frame: the system declares no tenancy, or the entry
 *    reads no tenant-owned data on its own terms (probes, sign-in, timers,
 *    the relay, files). */
export type EntryTenancy = TenantStance | "callerTenant" | "eventTenant" | "none";

/** Which declarations an entry belongs to. */
export interface EntryOwner {
  readonly context?: string;
  readonly aggregate?: string;
  readonly workflow?: string;
  readonly projection?: string;
  readonly api?: string;
  readonly handler?: string;
}

export interface Entry {
  readonly kind: EntryKind;
  readonly role: EntryRole;
  readonly trigger: EntryTrigger;
  readonly principal: EntryPrincipal;
  readonly tenancy: EntryTenancy;
  /** The `requires` predicates the entry evaluates before it does its work, in
   *  source order.  Empty for an ungated entry. */
  readonly gates: readonly ExprIR[];
  readonly owner: EntryOwner;
  /** The rows the entry reads or writes, each the target of one `rowScope`
   *  call; empty for a kind whose `rows` is `none`. */
  readonly rowScopes: readonly RowScopeTarget[];
}

export interface EntrySurface {
  readonly deployable: string;
  readonly entries: readonly Entry[];
}

/** What `entrySurface` is asked about: the arguments a backend's
 *  `emitProject` receives. */
export interface EntrySurfaceArgs {
  readonly deployable: DeployableIR;
  /** The contexts the deployable hosts. */
  readonly contexts: readonly BoundedContextIR[];
  readonly sys: SystemIR;
}

/** The deployable requires sign-in: every backend installs its authentication
 *  middleware exactly when it is `auth: required` and the system declares a
 *  `user`. */
export function requiresSignIn(d: DeployableIR, sys: Pick<SystemIR, "user">): boolean {
  return !!(d.auth?.required && sys.user);
}

/** Every entry `args.deployable` mounts or starts. */
export function entrySurface(args: EntrySurfaceArgs): EntrySurface {
  const { deployable: d, contexts, sys } = args;
  if (d.gathers !== undefined) return gatewaySurface(d);
  const signIn = requiresSignIn(d, sys);
  const caller: EntryPrincipal = signIn ? "caller" : "anonymous";
  const tenancyOn = !!sys.tenancy;
  const callerTenant: EntryTenancy = tenancyOn ? "callerTenant" : "none";
  const entries: Entry[] = [];
  const http = (
    kind: EntryKind,
    method: HttpMethod,
    path: string,
    rest: Partial<Pick<Entry, "principal" | "tenancy" | "gates" | "owner" | "rowScopes">> = {},
  ): void => {
    entries.push({
      kind,
      role: ENTRY_KINDS[kind].role,
      trigger: { via: "http", method, path },
      principal: rest.principal ?? caller,
      tenancy: rest.tenancy ?? "none",
      gates: rest.gates ?? [],
      owner: rest.owner ?? {},
      rowScopes: rest.rowScopes ?? [],
    });
  };

  // Infrastructure: the probes, metrics, the OpenAPI document and the test
  // reset answer before sign-in on every backend.
  http("health", "get", "/health", { principal: "anonymous" });
  http("ready", "get", "/ready", { principal: "anonymous" });
  http("metrics", "get", "/metrics", { principal: "anonymous" });
  http("openapi", "get", "/openapi.json", { principal: "anonymous" });
  http("testReset", "post", RUNTIME_ROUTES.testReset, { principal: "anonymous" });

  if (signIn) {
    http("authMe", "get", `${AUTH_BASE_PATH}/me`);
    if (sys.auth?.oidc) {
      http("authLogin", "get", `${AUTH_BASE_PATH}/login`, { principal: "anonymous" });
      http("authCallback", "get", `${AUTH_BASE_PATH}/callback`, { principal: "anonymous" });
      http("authRefresh", "post", `${AUTH_BASE_PATH}/refresh`, { principal: "anonymous" });
      http("authLogout", "get", `${AUTH_BASE_PATH}/logout`, { principal: "anonymous" });
    }
  }

  // The bound ui: an embedded bundle or server-rendered pages, served under
  // the deployable's root and reading data only through the entries above.
  if (d.uiName || d.hostedUiNames.length > 0) {
    entries.push({
      kind: "uiHost",
      role: ENTRY_KINDS.uiHost.role,
      trigger: { via: "http", method: "get", path: "/", subtree: true },
      principal: caller,
      tenancy: "none",
      gates: [],
      owner: {},
      rowScopes: [],
    });
  }

  // File routes: a hosted File-bearing aggregate over an objectStore the
  // deployable binds.  They sit at the root, outside the api base.
  if (servesFiles(d, contexts, sys)) {
    http("fileUpload", "post", "/files");
    http("fileDownload", "get", "/files/{key}", { rowScopes: fileHolderTargets(contexts) });
  }

  for (const ctx of contexts) {
    const context = ctx.name;
    // Aggregate routes: every hosted context mounts its derived operations.
    for (const op of servedOperations(contextOperations(ctx))) {
      const agg = ctx.aggregates.find((a) => a.name === op.aggregate);
      http(op.kind, op.method, op.path, {
        tenancy: agg && tenancyOn ? classifyTenantStance(agg, sys) : "none",
        gates: operationEntryGates(op, agg),
        owner: { context, aggregate: op.aggregate },
        rowScopes: aggregateRouteTargets(context, op.aggregate, routeShape(op.kind)),
      });
    }
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
      if (!repo?.historyFind) continue;
      http("history", "get", `${API_BASE_PATH}/${aggregateSegment(agg.name)}/{id}/history`, {
        tenancy: tenancyOn ? classifyTenantStance(agg, sys) : "none",
        gates: repo.historyFind.requires ? [repo.historyFind.requires] : [],
        owner: { context, aggregate: agg.name },
        rowScopes: aggregateRouteTargets(context, agg.name, "read"),
      });
    }

    for (const wf of ctx.workflows) {
      const base = `${API_BASE_PATH}/workflows/${snake(wf.name)}`;
      const owner = { context, workflow: wf.name };
      if (workflowEmitsCommandRoute(wf)) {
        http("workflowStart", "post", base, {
          tenancy: callerTenant,
          gates: workflowGates(wf.statements),
          owner,
          rowScopes: bodyTargets(
            ctx,
            contexts,
            commandCreates(wf).map((c) => c.statements),
            commandCreates(wf).flatMap((c) => c.savesAtExit),
          ),
        });
      }
      if (wf.instanceWireShape) {
        const gates = wf.instanceReadGate ? [wf.instanceReadGate] : [];
        const rowScopes = [workflowInstanceTarget(context, wf.name)];
        http("workflowInstances", "get", `${base}/instances`, {
          tenancy: callerTenant,
          gates,
          owner,
          rowScopes,
        });
        http("workflowInstance", "get", `${base}/instances/{id}`, {
          tenancy: callerTenant,
          gates,
          owner,
          rowScopes,
        });
      }
    }

    for (const p of ctx.projections ?? []) {
      const base = `${API_BASE_PATH}/projections/${snake(p.name)}`;
      const owner = { context, projection: p.name };
      const gates = p.query?.requires ? [p.query.requires] : [];
      const read = {
        tenancy: callerTenant,
        gates,
        owner,
        rowScopes: projectionReadTargets(p, ctx, contexts),
      };
      if (isMaterializedProjection(p)) {
        http("projectionList", "get", base, read);
        http("projectionGet", "get", `${base}/{key}`, read);
      } else if (isQueryTimeProjection(p)) {
        http("queryProjection", "get", base, read);
      }
    }

    if (realtimeEventTypes(ctx).size > 0) {
      http("realtimeEvents", "get", `${API_BASE_PATH}/realtime/events`, {
        tenancy: tenancyOn && realtimeRoomPlan(ctx, sys).tenantScoped ? "callerTenant" : "none",
        owner: { context },
      });
    }
  }

  // Explicit routes: every api the deployable serves, routed to a handler a
  // hosted context declares.
  for (const api of servedApis(d, sys.apis ?? [])) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      const ctx = resolved.context;
      const handler = resolved.routed.handler;
      http(
        "explicitRoute",
        route.method.toLowerCase() as HttpMethod,
        `${API_BASE_PATH}${route.path}`,
        {
          tenancy: callerTenant,
          gates: workflowGates(handler.statements),
          owner: { context: ctx.name, api: api.name, handler: handler.name },
          rowScopes: bodyTargets(ctx, contexts, [handler.statements]),
        },
      );
    }
  }

  // Non-HTTP entries: the system principal, in the triggering event's tenant.
  const plan = channelPlan(contexts, { deployable: d, sys });
  const eventTenant: EntryTenancy = tenancyOn ? "eventTenant" : "none";
  const internal = (
    kind: EntryKind,
    trigger: EntryTrigger,
    owner: EntryOwner,
    tenancy = eventTenant,
    rowScopes: readonly RowScopeTarget[] = [],
  ) =>
    entries.push({
      kind,
      role: ENTRY_KINDS[kind].role,
      trigger,
      principal: "system",
      tenancy,
      gates: [],
      owner,
      rowScopes,
    });
  for (const sub of plan.subscriptions) {
    const ctx = contexts.find(
      (c) =>
        c.workflows.some((w) => w.name === sub.workflow) ||
        (c.projections ?? []).some((p) => p.name === sub.workflow),
    );
    const trigger: EntryTrigger = { via: "event", event: sub.event };
    if (sub.projection) {
      internal("projectionFold", trigger, { context: ctx?.name, projection: sub.projection });
    } else {
      const wf = ctx?.workflows.find((w) => w.name === sub.workflow);
      const reactor = sub.trigger === "on";
      const bodies = !wf
        ? []
        : reactor
          ? wf.subscriptions.filter((o) => o.event === sub.event)
          : wf.creates.filter((c) => c.triggerKind === "event" && c.eventRef === sub.event);
      internal(
        reactor ? "reactor" : "workflowEventStart",
        trigger,
        { context: ctx?.name, workflow: sub.workflow },
        eventTenant,
        ctx
          ? bodyTargets(
              ctx,
              contexts,
              bodies.map((b) => b.statements),
              bodies.flatMap((b) => b.savesAtExit),
            )
          : [],
      );
    }
  }
  for (const timer of ownedTimers(d, sys)) {
    internal(
      "timer",
      { via: "schedule", timer: timer.name, cadence: timer.cadence },
      { context: timer.context },
      "none",
    );
  }
  if (plan.consumesFromBroker) {
    for (const b of plan.uniqueBindings) {
      if (!b.events.some((e) => plan.brokerConsumedEvents.has(e))) continue;
      internal("brokerConsumer", { via: "channel", channel: b.channelName }, {});
    }
  }
  if (plan.hasOutbox) internal("outboxRelay", { via: "boot" }, {}, "none");
  if (deployableNeedsInbox(contexts, plan)) internal("inboxPurge", { via: "boot" }, {}, "none");

  return { deployable: d.name, entries };
}

/** A gateway's own entries: the deployable that `gathers` parts answers only
 *  under its reserved `/_gateway/` prefix, before any sign-in and outside any
 *  tenant frame.  Its probe is always there; its apps list only when it
 *  declares one.  Every other path it serves belongs to a part it gathers (or
 *  their backend) and is that deployable's entry, not the gateway's. */
function gatewaySurface(d: DeployableIR): EntrySurface {
  const entry = (kind: "gatewayHealth" | "gatewayApps", path: string): Entry => ({
    kind,
    role: ENTRY_KINDS[kind].role,
    trigger: { via: "http", method: "get", path },
    principal: "anonymous",
    tenancy: "none",
    gates: [],
    owner: {},
    rowScopes: [],
  });
  const entries = [entry("gatewayHealth", GATEWAY_HEALTH_PATH)];
  if (d.apps !== undefined) entries.push(entry("gatewayApps", GATEWAY_APPS_PATH));
  return { deployable: d.name, entries };
}

/** The entries reached over HTTP, with their method and path. */
export function httpEntries(
  surface: EntrySurface,
): (Entry & { readonly trigger: Extract<EntryTrigger, { via: "http" }> })[] {
  return surface.entries.filter(
    (e): e is Entry & { readonly trigger: Extract<EntryTrigger, { via: "http" }> } =>
      e.trigger.via === "http",
  );
}

/** The deployable mounts the file routes: it hosts an aggregate with a `File`
 *  field and binds an objectStore for its bytes. */
function servesFiles(
  d: DeployableIR,
  contexts: readonly BoundedContextIR[],
  sys: SystemIR,
): boolean {
  if (!contexts.some((c) => c.aggregates.some(aggregateHasFileField))) return false;
  const wired = new Set(d.dataSourceNames);
  const store = sys.dataSources.find((r) => wired.has(r.name) && r.kind === "objectStore");
  return !!store && sys.storages.some((s) => s.name === store.storageName);
}

/** The apis a backend deployable serves, in declaration order. */
function servedApis(d: DeployableIR, apis: readonly ApiIR[]): ApiIR[] {
  const want = new Set(d.serves ?? []);
  return apis.filter((a) => want.has(a.name));
}

/** The timers whose context's subdomain this deployable owns the database of:
 *  the single place a timer fires, so two replicas never both tick it. */
function ownedTimers(d: DeployableIR, sys: SystemIR) {
  return (sys.timerSources ?? []).filter((ts) => {
    const sub = sys.subdomains.find((s) => s.contexts.some((c) => c.name === ts.context));
    return sub?.migrationsOwner === d.name;
  });
}

/** The gates a derived aggregate operation evaluates: the operation's own
 *  `requires`, the canonical lifecycle action's on create / destroy, the read
 *  gate on a read. */
function operationEntryGates(op: ApiOperationIR, agg: AggregateIR | undefined): ExprIR[] {
  if (op.operation) return operationGates(op.operation).map((g) => g.expr);
  if (op.kind === "create" && agg) return lifecycleGates(canonicalCreate(agg)).map((g) => g.expr);
  if (op.kind === "destroy" && agg) return lifecycleGates(canonicalDestroy(agg)).map((g) => g.expr);
  if (op.find?.requires) return [op.find.requires];
  return [];
}

/** The row-scope shape of a derived aggregate route. */
function routeShape(kind: ApiOperationIR["kind"]): "read" | "create" | "mutation" {
  if (kind === "create") return "create";
  return kind === "operation" || kind === "destroy" || kind === "gateProbe" ? "mutation" : "read";
}

/** A workflow's command-triggered starts: the bodies its start route runs. */
function commandCreates(wf: WorkflowIR) {
  return wf.creates.filter((c) => c.triggerKind === "command");
}

/** Every `requires` a handler or workflow body evaluates, in source order. */
function workflowGates(statements: readonly WorkflowStmtIR[]): ExprIR[] {
  const out: ExprIR[] = [];
  for (const top of statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "requires") out.push(s.expr);
    });
  }
  return out;
}
