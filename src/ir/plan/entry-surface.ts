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
  FILES_PATH,
  GATEWAY_APPS_PATH,
  GATEWAY_HEALTH_PATH,
  ROOT_FILES_PATH,
} from "../../util/api-base.js";
import { storedEventField } from "../../util/builtin-aggregates.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { eventStreamUnionName } from "../../util/event-stream.js";
import { snake } from "../../util/naming.js";
import {
  HANDSHAKE_PATHS,
  OPERATIONS_PATHS,
  REALTIME_EVENTS_PATH,
  SESSION_PATH,
} from "../../util/platform-paths.js";
import { RUNTIME_ROUTES } from "../../util/runtime-wire-names.js";
import { isLivePlatform, withReadsBeforeWrites } from "../enrich/builtin-hosting.js";
import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
} from "../enrich/version-check.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  DeployableIR,
  ExprIR,
  ObserveEventIR,
  ProjectionIR,
  QueryHandlerIR,
  ReadEventIR,
  RouteIR,
  SystemIR,
  TimerCadenceIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../types/projection.js";
import { type ApiOperationIR, aggregateSegment } from "../util/api-surface.js";
import { canonicalCreate, canonicalDestroy } from "../util/canonical-lifecycle.js";
import { realtimeEventTypes } from "../util/channels.js";
import { commandedOperation, type HandlerAction, handlerAction } from "../util/handler-action.js";
import { letterEvents } from "../util/letter-events.js";
import { lifecycleGates, operationGates, type RequiresStmtIR } from "../util/op-gates.js";
import { byIdRouteFind } from "../util/read-gates.js";
import { realtimeRoomPlan } from "../util/realtime-rooms.js";
import { callerStatements, walkStmtsRunAsDeep } from "../util/run-as.js";
import { classifyTenantStance, type TenantStance } from "../util/tenant-stance.js";
import { declaredEvent } from "../util/view-names.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { commandStarts, workflowRunPath } from "../util/workflow-command-route.js";
import { admitsAnonymous } from "./anonymous-gates.js";
import { withoutBaseReadRoutes } from "./base-reads.js";
import { channelPlan } from "./channel-plan.js";
import { deployableNeedsInbox } from "./consumer-inbox.js";
import { aggregateAt } from "./declaration-home.js";
import { mountedSurfaceView } from "./derived-surface.js";
import { servesFiles } from "./file-columns.js";
import {
  addressedReadGate,
  bodyLadder,
  type CallDoor,
  callGates,
  canOpLadder,
  createLadder,
  destroyLadder,
  type EntryRung,
  entryRungs,
  findLadder,
  instanceLadder,
  type LadderCheck,
  type LadderKind,
  ladderPredicates,
  operationLadder,
  projectionLadder,
  routedGates,
} from "./gate-ladder.js";
import type { EntryMasks, MaskPoint } from "./mask-points.js";
import { announcedReadModels } from "./read-model-notices.js";
import { mountedOperations } from "./repo-polymorphic.js";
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
import { usesTestClock } from "./test-clock.js";
import { usesSendFaults, usesSettle } from "./test-delivery.js";
import { servesSeatMember } from "./test-members.js";
import { recordsUploads } from "./upload-records.js";
import { visitorsReadFiles } from "./visitor-files.js";
import { visitorStreamTypes } from "./visitor-stream.js";
import { sentHandlers } from "./workflow-route-status.js";

/** Which surface an entry belongs to.
 *
 *  - `api` — an operation an api declares or a hosted declaration derives: a
 *    call an author writes in a page may target only these.
 *  - `infrastructure` — host, health-check and platform routes: probes, the
 *    OpenAPI document, sign-in, files, the live-events stream.  Built-in ui
 *    primitives may reach these; an author's page call may not.
 *  - `internal` — a non-HTTP entry: nothing outside the deployable calls it. */
export type EntryRole = "api" | "infrastructure" | "internal";

/** The write join points an entry fires (`observe`, `src/ir/plan/observers.ts`):
 *  a fixed list for a lifecycle route, `body` when its body decides (any of
 *  them, through the repository save and delete), `none` when it writes no
 *  aggregate row.  The test reset empties the tables wholesale; it is test
 *  infrastructure and fires no observer. */
export type EntryWrites = "none" | "body" | readonly ObserveEventIR[];

/** The read join points an entry fires (`src/ir/plan/read-observers.ts`): a
 *  fixed list for a route that answers rows, `body` when what its body returns
 *  decides, `none` when it answers no row of the model.  A kind that answers
 *  rows and fires nothing says why. */
export type EntryReads = "none" | "body" | readonly ReadEventIR[] | { readonly none: string };

/** Every entry kind a deployable can have, with its role, how it is reached,
 *  whether it names row-scope targets (`route-scope.ts`), which gate ladder it
 *  renders (`gate-ladder.ts`), whether it answers with values that can
 *  carry a mask (`mask-points.ts`) and which write and read join points it fires.  `EntryKind` is this table's key set, so a kind exists only with
 *  its row, and the census checks every row is reached: a gateway's kinds on
 *  a gateway, every other kind on every backend. */
export const ENTRY_KINDS = {
  // HTTP — the api surface.
  create: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "create",
    masks: "none",
    writes: ["create"],
    reads: "none",
  },
  getById: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "read",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  destroy: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "destroy",
    masks: "none",
    writes: ["delete"],
    reads: "none",
  },
  operation: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "operation",
    masks: "body",
    writes: ["update"],
    reads: "body",
  },
  gateProbe: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "probe",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  find: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "read",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  history: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "read",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  workflowStart: {
    role: "api",
    via: "http",
    rows: "body",
    ladder: "body",
    masks: "body",
    writes: "body",
    reads: "body",
  },
  workflowInstances: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "instance",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  workflowInstance: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "instance",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  projectionList: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "projection",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  projectionGet: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "projection",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  queryProjection: {
    role: "api",
    via: "http",
    rows: "always",
    ladder: "projection",
    masks: "always",
    writes: "none",
    reads: ["read", "disclose"],
  },
  explicitRoute: {
    role: "api",
    via: "http",
    rows: "body",
    ladder: "body",
    masks: "body",
    writes: "body",
    reads: "body",
  },
  // HTTP — infrastructure.
  health: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  ready: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  metrics: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  openapi: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  info: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  testReset: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  testSettle: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  testFailSend: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  testMember: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  testClock: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  authMe: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  authLogin: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  authCallback: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  authRefresh: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  authLogout: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  fileUpload: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  fileDownload: {
    role: "infrastructure",
    via: "http",
    rows: "always",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: { none: "the read that served the file's key disclosed it" },
  },
  realtimeEvents: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    // Its event frames; a stream of completion notices alone carries only keys.
    masks: "body",
    writes: "none",
    reads: { none: "a push leaves tagged fields out, and the listener refetches" },
  },
  uiHost: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  // HTTP — a gateway's own, under its reserved prefix.
  gatewayHealth: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  gatewayApps: {
    role: "infrastructure",
    via: "http",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  // Non-HTTP.
  reactor: {
    role: "internal",
    via: "event",
    rows: "body",
    ladder: "body",
    masks: "none",
    writes: "body",
    reads: "none",
  },
  workflowEventStart: {
    role: "internal",
    via: "event",
    rows: "body",
    ladder: "body",
    masks: "none",
    writes: "body",
    reads: "none",
  },
  projectionFold: {
    role: "internal",
    via: "event",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  timer: {
    role: "internal",
    via: "schedule",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "body",
    reads: "none",
  },
  brokerConsumer: {
    role: "internal",
    via: "channel",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  outboxRelay: {
    role: "internal",
    via: "boot",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  inboxPurge: {
    role: "internal",
    via: "boot",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
  uploadCleanup: {
    role: "internal",
    via: "boot",
    rows: "none",
    ladder: "none",
    masks: "none",
    writes: "none",
    reads: "none",
  },
} as const satisfies Record<
  string,
  {
    role: EntryRole;
    via: EntryTrigger["via"];
    rows: EntryRows;
    ladder: LadderKind;
    masks: EntryMasks;
    writes: EntryWrites;
    reads: EntryReads;
  }
>;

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
 *  - `anonymous` — no principal: the deployable does not require sign-in, the
 *    route answers before sign-in (health, the OIDC handshake), or every gate
 *    the route has is `requires true` (`admitsAnonymous`).
 *  - `scrape` — no principal, but the request carries the scrape token: the
 *    operations surfaces (`SCRAPE_PATHS`) on a live backend.
 *  - `system` — the system principal: a non-HTTP entry. */
export type EntryPrincipal = "caller" | "anonymous" | "scrape" | "system";

/** The operations surfaces a live backend answers only with the scrape token
 *  (`SCRAPE_TOKEN`): the metrics exposition, the OpenAPI document and the
 *  build report (`INFO_PATH`). */
export const SCRAPE_PATHS = [
  OPERATIONS_PATHS.metrics,
  OPERATIONS_PATHS.openapi,
  OPERATIONS_PATHS.info,
] as const;

/** The route reporting which model and toolchain generated the deployable. */
export const INFO_PATH = SCRAPE_PATHS[2];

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
  /** The aggregate operation an `operation` or `gateProbe` entry runs. */
  readonly operation?: string;
  readonly workflow?: string;
  readonly projection?: string;
  readonly api?: string;
  readonly handler?: string;
  /** The operation whose command a handler runs in (`commandedOperation`). */
  readonly commandOperation?: string;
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
  /** The checks the entry runs before its work, in `GATE_ORDER`: the ladder
   *  its kind names in `ENTRY_KINDS`. */
  readonly ladder: readonly EntryRung[];
  /** The places a value the entry answers with leaves the service; empty for
   *  a kind whose `masks` is `none`. */
  readonly maskPoints: readonly MaskPoint[];
  /** The route's handler judges the request itself: it binds the raw body, which
   *  a signature covers. */
  readonly ownCredential?: true;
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

/** Does the route hand its handler the raw body, which a signature covers?  Its
 *  sender signs in to nothing here (a webhook), so a credential on the request is
 *  the handler's to judge.  A route cannot bind the `Authorization` or `Cookie`
 *  header (`loom.route-send-binding`), and any other bound header says nothing
 *  about who is calling. */
function bindsCredential(route: RouteIR): boolean {
  return route.binding.kind === "send" && route.binding.binds.some((b) => b.source === "raw-body");
}

/** The deployable requires sign-in: every backend installs its authentication
 *  middleware exactly when it is `auth: required` and the system declares a
 *  `user`. */
export function requiresSignIn(d: DeployableIR, sys: Pick<SystemIR, "user">): boolean {
  return !!(d.auth?.required && sys.user);
}

/** The command an entry runs its writes in: what an `observe` body reads as
 *  `command` (`src/util/observe-ambient.ts`).  Every invocation of the entry
 *  is one command with a fresh id; `isPublic` is true for every entry, since
 *  every entry has a caller (a request's principal, or the system principal
 *  an event or a timer runs as).  A write no entry makes — a first-boot seed
 *  — runs in no command and reads `isPublic` false. */
export interface EntryCommand {
  /** The entry invoked: the handler a route names, else the lifecycle verb
   *  (`create`, `destroy`), the operation, the workflow, or
   *  `<Workflow>.<Event>` for a reactor. */
  readonly name: string;
  readonly isPublic: true;
}

/** The command `entry` runs in, or undefined when it writes no row. */
export function entryCommand(
  entry: Pick<Entry, "kind" | "owner" | "trigger">,
): EntryCommand | undefined {
  if (ENTRY_KINDS[entry.kind].writes === "none") return undefined;
  const name = commandName(entry);
  return name === undefined ? undefined : { name, isPublic: true };
}

function commandName({ kind, owner, trigger }: Pick<Entry, "kind" | "owner" | "trigger">) {
  // A handler that is one aggregate action runs in the action's own command
  // (`create`, `destroy`, the operation's name), as the derived route does.
  switch (kind) {
    case "create":
    case "destroy":
      return kind;
    case "operation":
      if (owner.operation) return owner.operation;
  }
  if (owner.commandOperation) return owner.commandOperation;
  if (owner.handler) return owner.handler;
  switch (kind) {
    case "workflowStart":
    case "workflowEventStart":
      return owner.workflow;
    case "reactor":
      return trigger.via === "event" ? `${owner.workflow}.${trigger.event}` : undefined;
    // A timer writes through its tick event: each reactor and workflow the
    // tick starts is an entry with a command of its own.
    default:
      return undefined;
  }
}

/** Every entry `args.deployable` mounts or starts. */
export function entrySurface(args: EntrySurfaceArgs): EntrySurface {
  const { deployable: d, sys } = args;
  const live = isLivePlatform(d.platform);
  // The derived surface a deployable mounts is the one its served apis cover,
  // in the order its backend runs a write that addresses a row.
  const contexts = mountedSurfaceView(d, sys, args.contexts).map((c) =>
    withReadsBeforeWrites(c, live),
  );
  if (d.gathers !== undefined) return gatewaySurface(d);
  const signIn = requiresSignIn(d, sys);
  const caller: EntryPrincipal = signIn ? "caller" : "anonymous";
  // A frozen backend still signs the caller in on a `requires true` route (a
  // known difference that fails closed) and leaves its operations surfaces
  // open, so only a live one opens the one and gates the other.
  const tenancyOn = !!sys.tenancy;
  const callerTenant: EntryTenancy = tenancyOn ? "callerTenant" : "none";
  const plan = channelPlan(contexts, { deployable: d, sys });
  const parked = new Set([...plan.outboxEvents, ...plan.queuedFromBroker]);
  const entries: Entry[] = [];
  const http = (
    kind: EntryKind,
    method: HttpMethod,
    path: string,
    rest: Partial<
      Pick<
        Entry,
        "principal" | "tenancy" | "gates" | "owner" | "rowScopes" | "maskPoints" | "ownCredential"
      >
    > & { checks?: readonly LadderCheck[] } = {},
  ): void => {
    const gates = rest.gates ?? [];
    const principal = rest.principal ?? (live && admitsAnonymous(gates) ? "anonymous" : caller);
    entries.push({
      kind,
      role: ENTRY_KINDS[kind].role,
      trigger: { via: "http", method, path },
      principal,
      tenancy: rest.tenancy ?? "none",
      gates,
      owner: rest.owner ?? {},
      rowScopes: rest.rowScopes ?? [],
      ladder: entryRungs(rest.checks ?? [], { authn: principal === "caller" }),
      maskPoints: rest.maskPoints ?? [],
      ...(rest.ownCredential ? { ownCredential: true } : {}),
    });
  };

  // Infrastructure: the probes, metrics, the OpenAPI document and the test
  // reset answer before sign-in on every backend.
  http("health", "get", OPERATIONS_PATHS.health, { principal: "anonymous" });
  http("ready", "get", OPERATIONS_PATHS.ready, { principal: "anonymous" });
  const scrape = live ? "scrape" : "anonymous";
  http("metrics", "get", SCRAPE_PATHS[0], { principal: scrape });
  http("openapi", "get", SCRAPE_PATHS[1], { principal: scrape });
  // Only a live backend serves the build report.
  if (live) http("info", "get", INFO_PATH, { principal: scrape });
  http("testReset", "post", RUNTIME_ROUTES.testReset, { principal: "anonymous" });
  // Only a live backend carries the test clock, and only for a model whose
  // tests move time.
  if (live && usesTestClock(sys)) {
    http("testClock", "post", RUNTIME_ROUTES.testClock, { principal: "anonymous" });
  }
  if (live && usesSettle(sys)) {
    http("testSettle", "post", RUNTIME_ROUTES.testSettle, { principal: "anonymous" });
  }
  if (live && usesSendFaults(sys)) {
    http("testFailSend", "post", RUNTIME_ROUTES.testFailSend, { principal: "anonymous" });
  }
  if (live && signIn && servesSeatMember(sys, d.contextNames)) {
    http("testMember", "post", RUNTIME_ROUTES.testMember, { principal: "anonymous" });
  }

  if (signIn) {
    http("authMe", "get", SESSION_PATH);
    if (sys.auth?.oidc) {
      http("authLogin", "get", HANDSHAKE_PATHS.login, { principal: "anonymous" });
      http("authCallback", "get", HANDSHAKE_PATHS.callback, { principal: "anonymous" });
      http("authRefresh", "post", HANDSHAKE_PATHS.refresh, { principal: "anonymous" });
      http("authLogout", "get", HANDSHAKE_PATHS.logout, { principal: "anonymous" });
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
      ladder: entryRungs([], { authn: caller === "caller" }),
      maskPoints: [],
    });
  }

  // File routes: a hosted File-bearing aggregate over an objectStore the
  // deployable binds.  A live backend serves them under the api base like every
  // other domain route.
  if (servesFiles(d, contexts, sys)) {
    const filesPath = live ? FILES_PATH : ROOT_FILES_PATH;
    http("fileUpload", "post", filesPath);
    // A visitor opens the files of a row he may read; a token he presents is still read.
    const visitors = live && signIn && visitorsReadFiles(contexts, sys);
    http("fileDownload", "get", `${filesPath}/{key}`, {
      ...(visitors ? { principal: "anonymous" as const } : {}),
      rowScopes: fileHolderTargets(contexts),
      checks: [{ step: "load" }],
    });
  }

  for (const ctx of contexts) {
    const context = ctx.name;
    // A context no served api covers mounts none of its derived workflow,
    // history and projection routes; a frozen backend mounts them wherever it
    // hosts the context.  Where an explicit route owns a derived slot the entry
    // stays: the slot is served, and its masks and row scopes are still owed.
    const mounted = !live || ctx.derivedSurface !== "unmounted";
    // Aggregate routes: every hosted context mounts its derived operations.
    for (const op of mountedOperations(ctx)) {
      const agg = ctx.aggregates.find((a) => a.name === op.aggregate);
      http(op.kind, op.method, op.path, {
        tenancy: agg && tenancyOn ? classifyTenantStance(agg, ctx.name, sys) : "none",
        gates: operationEntryGates(op, agg, ctx),
        owner: {
          context,
          aggregate: op.aggregate,
          ...(op.operation ? { operation: op.operation.name } : {}),
        },
        rowScopes: aggregateRouteTargets(context, op.aggregate, routeShape(op.kind)),
        checks: agg ? operationEntryLadder(op, agg, ctx) : [],
        // A create answers `201 { id }`, whatever type it declares.
        maskPoints:
          op.kind === "create" ? [] : responsePoints(op.responseType, ctx, contexts, parked),
      });
    }
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
      if (!repo?.historyFind || !mounted) continue;
      http("history", "get", `${API_BASE_PATH}/${aggregateSegment(agg.name)}/{id}/history`, {
        tenancy: tenancyOn ? classifyTenantStance(agg, ctx.name, sys) : "none",
        gates: ladderPredicates(findLadder(repo.historyFind)),
        owner: { context, aggregate: agg.name },
        rowScopes: aggregateRouteTargets(context, agg.name, "read"),
        checks: findLadder(repo.historyFind),
        maskPoints: [{ kind: "history", context, aggregate: agg.name }],
      });
    }

    for (const wf of ctx.workflows) {
      const base = `${API_BASE_PATH}/workflows/${snake(wf.name)}`;
      const owner = { context, workflow: wf.name };
      for (const { wf: start } of mounted ? commandStarts(wf) : []) {
        http("workflowStart", "post", `${API_BASE_PATH}${workflowRunPath(start)}`, {
          tenancy: callerTenant,
          gates: workflowGates(start.statements, ctx, "start"),
          owner,
          // The gates of a handler the body sends to refuse this route's
          // caller, so the ladder names them; the route's own gates alone say
          // whether it is open to a caller who is not signed in.
          checks: bodyLadder([
            ...workflowGates(start.statements, ctx, "start"),
            ...sentHandlers({ statements: callerStatements(start.statements) }, contexts).flatMap(
              (s) => routedGates(s.routed, s.context).map((g) => g.expr),
            ),
          ]),
          maskPoints: responsePoints(start.returnType, ctx, contexts, parked),
          rowScopes: bodyTargets(
            ctx,
            contexts,
            commandCreates(start).map((c) => c.statements),
            commandCreates(start).flatMap((c) => c.savesAtExit),
          ),
        });
      }
      if (wf.instanceWireShape && mounted) {
        const gates = ladderPredicates(instanceLadder(wf));
        const rowScopes = [workflowInstanceTarget(context, wf.name)];
        const checks = instanceLadder(wf);
        const maskPoints: MaskPoint[] = [{ kind: "workflowInstance", context, workflow: wf.name }];
        http("workflowInstances", "get", `${base}/instances`, {
          tenancy: callerTenant,
          gates,
          owner,
          rowScopes,
          checks,
          maskPoints,
        });
        http("workflowInstance", "get", `${base}/instances/{id}`, {
          tenancy: callerTenant,
          gates,
          owner,
          rowScopes,
          checks,
          maskPoints,
        });
      }
    }

    for (const p of mounted ? (ctx.projections ?? []) : []) {
      const base = `${API_BASE_PATH}/projections/${snake(p.name)}`;
      const owner = { context, projection: p.name };
      const gates = ladderPredicates(projectionLadder(p));
      const read = {
        tenancy: callerTenant,
        gates,
        owner,
        rowScopes: projectionReadTargets(p, ctx, contexts),
        checks: projectionLadder(p),
        maskPoints: projectionPoints(p, ctx, contexts),
      };
      if (isMaterializedProjection(p)) {
        http("projectionList", "get", base, read);
        http("projectionGet", "get", `${base}/{key}`, read);
      } else if (isQueryTimeProjection(p)) {
        http("queryProjection", "get", base, read);
      }
    }

    // Completion notices mount the stream too.
    if (realtimeEventTypes(ctx).size > 0 || announcedReadModels(ctx, sys).length > 0) {
      // A visitor opens it where some of what it carries is public
      // (`visitorStreamTypes`); a token it presents is still read.
      const visitors = live && signIn && visitorStreamTypes(ctx, sys).size > 0;
      http("realtimeEvents", "get", REALTIME_EVENTS_PATH, {
        ...(visitors ? { principal: "anonymous" as const } : {}),
        tenancy: tenancyOn && realtimeRoomPlan(ctx, sys).tenantScoped ? "callerTenant" : "none",
        owner: { context },
        maskPoints: [...realtimeEventTypes(ctx)].map((event) => ({
          kind: "eventFrame" as const,
          context,
          event,
        })),
      });
    }
  }

  // Explicit routes: every api the deployable serves, routed to a handler a
  // hosted context declares.
  for (const written of servedApis(d, sys.apis ?? [])) {
    // A base read's route is the base reader's, listed with the derived reads.
    const api = withoutBaseReadRoutes(written, contexts);
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      const ctx = resolved.context;
      const handler = resolved.routed.handler;
      const method = route.method.toLowerCase() as HttpMethod;
      const path = `${API_BASE_PATH}${route.path}`;
      // A handler whose body is one aggregate action is that action's route:
      // the same gates, tenancy stance, ladder and row scope.
      const action = handlerAction(handler, ctx);
      if (action) {
        const agg = action.aggregate;
        const ref = actionRef(action, ctx);
        // A permission probe's body passes the read gate enrichment put in front
        // of it before it loads the row, so a `requires true` operation alone does
        // not open it.  It refuses with 403, unlike the operation's own gates,
        // which fold into the answer.
        const probeReadGates =
          action.kind === "gateProbe"
            ? handler.statements.flatMap((s) => (s.kind === "requires" && s.readGateOf ? [s] : []))
            : [];
        http(action.kind, method, path, {
          tenancy: tenancyOn ? classifyTenantStance(agg, ctx.name, sys) : "none",
          gates: [...probeReadGates.map((g) => g.expr), ...operationEntryGates(ref, agg, ctx)],
          owner: {
            context: ctx.name,
            aggregate: agg.name,
            ...("operation" in action ? { operation: action.operation.name } : {}),
            api: api.name,
            handler: handler.name,
          },
          rowScopes: aggregateRouteTargets(ctx.name, agg.name, routeShape(action.kind)),
          checks: readFirst(probeReadGates, operationEntryLadder(ref, agg, ctx)),
          maskPoints:
            action.kind === "create"
              ? []
              : responsePoints(actionAnswer(action), ctx, contexts, parked),
        });
        continue;
      }
      // Every gate the route refuses with 403 — the body's own `requires`,
      // its call-site gates and, on a query, its by-id read deny — on the
      // `domain` rung, the same list its declared statuses read.
      const gates = routedGates(resolved.routed, ctx).map((g) => g.expr);
      const commandOperation = commandedOperation(handler, ctx);
      http("explicitRoute", method, path, {
        tenancy: callerTenant,
        gates,
        owner: {
          context: ctx.name,
          api: api.name,
          handler: handler.name,
          ...(commandOperation ? { commandOperation } : {}),
        },
        rowScopes: bodyTargets(ctx, contexts, [handler.statements]),
        ...(bindsCredential(route) ? { ownCredential: true } : {}),
        checks: bodyLadder(gates),
        maskPoints: [
          ...responsePoints(handler.returnType, ctx, contexts, parked),
          ...readPoints(handler, ctx, contexts, parked),
        ],
      });
    }
  }

  // Non-HTTP entries: the system principal, in the triggering event's tenant.
  const eventTenant: EntryTenancy = tenancyOn ? "eventTenant" : "none";
  const internal = (
    kind: EntryKind,
    trigger: EntryTrigger,
    owner: EntryOwner,
    tenancy = eventTenant,
    rowScopes: readonly RowScopeTarget[] = [],
    checks: readonly LadderCheck[] = [],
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
      ladder: entryRungs(checks, { authn: false }),
      maskPoints: [],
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
      const bodyGates = ctx
        ? workflowGates(
            bodies.flatMap((b) => b.statements),
            ctx,
          )
        : [];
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
        bodyLadder(bodyGates),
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
  if (plan.runsBrokerConsumer) {
    for (const b of plan.uniqueBindings) {
      const consumed = (e: string): boolean =>
        plan.brokerConsumedEvents.has(e) || plan.streamedFromBroker.has(e);
      if (!b.events.some(consumed)) continue;
      internal("brokerConsumer", { via: "channel", channel: b.channelName }, {});
    }
  }
  if (plan.hasOutbox) internal("outboxRelay", { via: "boot" }, {}, "none");
  if (deployableNeedsInbox(contexts, plan)) internal("inboxPurge", { via: "boot" }, {}, "none");
  if (recordsUploads(d, sys)) internal("uploadCleanup", { via: "boot" }, {}, "none");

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
    ladder: [],
    maskPoints: [],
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
function operationEntryGates(
  op: ActionRef,
  agg: AggregateIR | undefined,
  ctx: BoundedContextIR,
): ExprIR[] {
  const read = addressedWriteReadGate(op, agg, ctx);
  const readGates = read ? [read.expr] : [];
  if (op.operation) return [...readGates, ...operationGates(op.operation).map((g) => g.expr)];
  if (op.kind === "create" && agg) return lifecycleGates(canonicalCreate(agg)).map((g) => g.expr);
  if (op.kind === "destroy" && agg) {
    return [...readGates, ...lifecycleGates(canonicalDestroy(agg)).map((g) => g.expr)];
  }
  const [findGate] = ladderPredicates(findLadder(op.find));
  if (findGate) return [findGate];
  return [];
}

/** What the gates and ladder of an aggregate route read: its kind and the
 *  operation or find behind it. */
type ActionRef = Pick<ApiOperationIR, "kind" | "operation" | "find">;

/** The {@link ActionRef} of a handler's aggregate action: the by-id read of a
 *  `getById` carries the repository's by-id read gate, as the derived route's
 *  does. */
function actionRef(action: HandlerAction, ctx: BoundedContextIR): ActionRef {
  switch (action.kind) {
    case "operation":
    case "gateProbe":
      return { kind: action.kind, operation: action.operation };
    case "find":
      return { kind: "find", find: action.find };
    case "getById": {
      const repo = ctx.repositories.find((r) => r.aggregateName === action.aggregate.name);
      const find = byIdRouteFind(repo);
      return find ? { kind: "getById", find } : { kind: "getById" };
    }
    case "create":
    case "destroy":
      return { kind: action.kind };
    default: {
      const never: never = action;
      return never;
    }
  }
}

/** What the aggregate's own route for `action` answers: the row for a read
 *  by id, the find's rows, the operation's declared result. */
function actionAnswer(action: HandlerAction): TypeIR | undefined {
  switch (action.kind) {
    case "getById":
      return { kind: "entity", name: action.aggregate.name, declKind: "aggregate" };
    case "find":
      return action.find.returnType;
    case "operation":
      return action.operation.returnType;
    case "create":
    case "destroy":
    case "gateProbe":
      return undefined;
    default: {
      const never: never = action;
      return never;
    }
  }
}

/** The read gate a write that addresses a row of `agg` passes first on a
 *  backend that orders reads before writes: an operation (the generic update
 *  included) or a destroy. */
function addressedWriteReadGate(
  op: ActionRef,
  agg: AggregateIR | undefined,
  ctx: BoundedContextIR,
): RequiresStmtIR | undefined {
  if (!agg || (op.kind !== "operation" && op.kind !== "destroy")) return undefined;
  return addressedReadGate(ctx, agg.name);
}

/** `checks` behind the read gates of the row they are about: the gates, the load, then
 *  the rest (`READ_FIRST_GATE_ORDER`). */
function readFirst(
  gates: readonly RequiresStmtIR[],
  checks: readonly LadderCheck[],
): readonly LadderCheck[] {
  if (gates.length === 0) return checks;
  return [
    ...gates.map((gate): LadderCheck => ({ step: "read", gate })),
    ...checks.filter((c) => c.step === "load"),
    ...checks.filter((c) => c.step !== "load"),
  ];
}

/** The ladder a derived aggregate route renders, by its kind. */
function operationEntryLadder(
  op: ActionRef,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): LadderCheck[] {
  const readGate = addressedWriteReadGate(op, agg, ctx);
  switch (op.kind) {
    case "create":
      return createLadder(canonicalCreate(agg));
    case "destroy":
      return destroyLadder(canonicalDestroy(agg), {
        readsIfMatch: readsIfMatch(destroyVersionCheck(agg)),
        readGate,
      });
    case "operation":
      return op.operation
        ? operationLadder(op.operation, {
            readsIfMatch: readsIfMatch(operationVersionCheck(agg, op.operation)),
            readGate,
          })
        : [];
    case "gateProbe":
      return op.operation ? canOpLadder(op.operation) : [];
    case "getById":
    case "find":
      return findLadder(op.find);
    default: {
      const never: never = op.kind;
      return never;
    }
  }
}

/** The events whose stored wire a dead letter of `ctx` can hold: those its
 *  letters are of (`letterEvents`) that the deployable's outbox delivers. */
function deadLetterPoints(ctx: BoundedContextIR, parked: ReadonlySet<string>): MaskPoint[] {
  return letterEvents(ctx)
    .filter((e) => parked.has(e.name) || parked.has(declaredEvent(e.name)))
    .map((e) => ({ kind: "deadLetter", context: ctx.name, event: e.name }));
}

/** The `response` points of a route answering `t`: every hosted aggregate the
 *  type names, through arrays, optionals, carriers and union arms, and what a
 *  stored event one of them holds adds. */
function responsePoints(
  t: TypeIR | undefined,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  parked: ReadonlySet<string>,
): MaskPoint[] {
  const out: MaskPoint[] = [];
  const seen = new Set<string>();
  const visit = (u: TypeIR | undefined): void => {
    if (!u) return;
    switch (u.kind) {
      case "entity": {
        const found = aggregateAt(u, host, contexts);
        const home = found?.home;
        const key = `${home?.name}.${u.name}`;
        if (home && !seen.has(key)) {
          seen.add(key);
          out.push({ kind: "response", context: home.name, aggregate: u.name });
          if (storedEventField(found.agg)) out.push(...deadLetterPoints(home, parked));
        }
        return;
      }
      case "array":
        visit(u.element);
        return;
      case "optional":
        visit(u.inner);
        return;
      case "genericInstance":
        visit(u.arg);
        return;
      case "union":
        for (const v of u.variants) visit(v);
        return;
      default:
        return;
    }
  };
  visit(t);
  return out;
}

/** The points of the rows `handler` answers that are no aggregate's response: a
 *  projection's, a workflow's instances, a row's history or stored events.
 *  Each is a read of its own in the body, answered when the result type names
 *  the rows it binds, so a body that only counts a history answers none. */
function readPoints(
  handler: Pick<CommandHandlerIR | QueryHandlerIR, "statements" | "returnType" | "returnValue">,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  parked: ReadonlySet<string>,
): MaskPoint[] {
  const answered = new Set<string>();
  const name = (t: TypeIR | undefined): void => {
    if (!t) return;
    if (t.kind === "entity" || (t.kind === "primitive" && t.name === AUDIT_ENTRY_AGGREGATE))
      answered.add(t.name);
    else if (t.kind === "array") name(t.element);
    else if (t.kind === "optional") name(t.inner);
    else if (t.kind === "genericInstance") name(t.arg);
    else if (t.kind === "union") t.variants.forEach(name);
  };
  name(handler.returnType);
  // An instance read is answered as a record its handler names freely.
  const record = host.payloads.some((p) => p.kind !== "event" && answered.has(p.name));
  const out = new Map<string, MaskPoint>();
  const add = (p: MaskPoint): void => {
    out.set(JSON.stringify(p), p);
  };
  const visit = (s: WorkflowStmtIR): void => {
    switch (s.kind) {
      case "projection-let": {
        const p = (host.projections ?? []).find((x) => x.name === s.projectionName);
        if (p && answered.has(p.name)) projectionPoints(p, host, contexts).forEach(add);
        return;
      }
      case "instance-let":
        if (record) add({ kind: "workflowInstance", context: host.name, workflow: s.workflowName });
        return;
      case "history-let":
        if (answered.has(AUDIT_ENTRY_AGGREGATE))
          add({ kind: "history", context: host.name, aggregate: s.aggName });
        return;
      case "event-stream-let":
        if (answered.has(eventStreamUnionName(s.aggName)))
          add({ kind: "eventStream", context: host.name, aggregate: s.aggName });
        return;
      // Aggregate rows are the response record's own point, and the rest
      // read no rows; a nested body is walked by the caller.
      case "precondition":
      case "requires":
      case "emit":
      case "factory-let":
      case "repo-let":
      case "expr-let":
      case "assign":
      case "repo-run":
      case "op-call":
      case "repo-delete":
      case "resource-call":
      case "domain-service-call":
      case "fail":
      case "not-found":
      case "send":
      case "for-each":
      case "if-let":
      case "if":
      case "variant-match":
      case "with-user":
      case "with-tenant":
        return;
      default: {
        const never: never = s;
        void never;
      }
    }
  };
  for (const s of handler.statements) walkWorkflowStmtsDeep(s, visit);
  // A stored event taken off its row is answered under any type: `json`, or a
  // field of a record.
  const takesStoredEvent = (e: ExprIR): void => {
    if (e.kind !== "member" || e.receiverType.kind !== "entity") return;
    const owner = e.receiverType.name;
    const agg = host.aggregates.find((a) => a.name === owner);
    if (agg && storedEventField(agg) === e.member) deadLetterPoints(host, parked).forEach(add);
  };
  if (handler.returnType) {
    for (const s of handler.statements) walkWorkflowStmtExprsDeep(s, takesStoredEvent);
    walkExprDeep(handler.returnValue, takesStoredEvent);
  }
  return [...out.values()];
}

/** The points a read of projection `p` answers through. */
function projectionPoints(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): MaskPoint[] {
  const through = p.query ? { through: { context: host.name, projection: p.name } } : {};
  return projectionReadTargets(p, host, contexts).map((t) => ({
    ...projectionMaskPoint(t),
    ...through,
  }));
}

/** The mask point of one row a projection read goes through. */
function projectionMaskPoint(t: RowScopeTarget): MaskPoint {
  if (t.kind === "aggregate") {
    return {
      kind: t.via === "projectionJoin" ? "projectionJoin" : "projectionSource",
      context: t.context,
      aggregate: t.aggregate,
    };
  }
  if (t.kind === "projectionRows") return t;
  return { kind: "workflowInstance", context: t.context, workflow: t.workflow };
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

const LIFECYCLE_CALLS: ReadonlySet<WorkflowStmtIR["kind"]> = new Set([
  "repo-delete",
  "factory-let",
]);

/** Every `requires` a workflow body evaluates for its own caller at `door`, in source
 *  order: its own `requires` statements and the lifecycle gates of each row it creates
 *  (`start` only) or removes.  One inside a block that runs as a service principal is
 *  judged for that principal, where it stands. */
function workflowGates(
  statements: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "aggregates">,
  door: CallDoor = "in-process",
): ExprIR[] {
  const out: ExprIR[] = [];
  walkStmtsRunAsDeep(statements, (s, service) => {
    if (service !== undefined) return;
    if (s.kind === "requires") out.push(s.expr);
    else if (LIFECYCLE_CALLS.has(s.kind)) out.push(...callGates(s, ctx, door).map((g) => g.expr));
  });
  return out;
}

/** The `METHOD path` of every HTTP entry `surface` answers without sign-in, in
 *  surface order: the probes, the operations surfaces (which check the scrape
 *  token instead), the sign-in handshake, the test reset and every route
 *  `admitsAnonymous` opens.  A backend's authentication middleware lets
 *  exactly these through and its served OpenAPI marks no security on them;
 *  `path` is the OpenAPI spelling (`/api/orders/{id}`). */
export function anonymousRoutes(surface: EntrySurface): string[] {
  const out: string[] = [];
  for (const e of surface.entries) {
    if (e.principal === "caller" || e.principal === "system") continue;
    if (e.trigger.via !== "http" || e.trigger.subtree) continue;
    const key = `${e.trigger.method.toUpperCase()} ${e.trigger.path}`;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** The `METHOD path` of every `requires true` route that knows a caller who
 *  presents a token: it answers without one, and with one its body, its masks and
 *  its stamps read `currentUser`.  A live stream open to visitors is one too, and so
 *  is the file download where a visitor may read a row that holds one.  The
 *  other infrastructure routes among
 *  {@link anonymousRoutes} (the probes, the sign-in handshake) never read a token,
 *  so an expired one cannot stand in the way of signing in again, and neither does
 *  a route that hands its handler the credential itself (`ownCredential`). */
export function optionalSignInRoutes(surface: EntrySurface): string[] {
  const open = new Set(anonymousRoutes(surface));
  const out = new Set<string>();
  const own = new Set<string>();
  for (const e of surface.entries) {
    if (e.role !== "api" && e.kind !== "realtimeEvents" && e.kind !== "fileDownload") continue;
    if (e.trigger.via !== "http") continue;
    const key = `${e.trigger.method.toUpperCase()} ${e.trigger.path}`;
    if (!open.has(key)) continue;
    (e.ownCredential ? own : out).add(key);
  }
  return [...out].filter((key) => !own.has(key));
}
