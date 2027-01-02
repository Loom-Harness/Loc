// The Frontend Contract: the reduced, serializable view of an enriched system
// that a frontend target emits from on its own — the resolved UI plus the wire
// surface the generated client sees, and nothing of the domain behind it.
//
// Two halves.  The UI half is the system's `ui`s and root components,
// copied through the allowlist in `ui-spec.ts`.  The wire half is the exposed
// API: the operations of every context the system serves (`exposedContexts`),
// the response record of each exposed aggregate and part, the declared
// command / query / error / payload records, the events a UI notification
// names, and the value objects and enums those reach.  Response records are
// the declared records, read through `declaredResponseFor` by
// `contractResponsesFor` (`src/ir/util/declared-response.ts`); the derived wire
// shape is never read.  A masked field ships as a `maskable` flag; its
// predicate stays on the server.
//
// Request shapes are the declared `command` / `query` records; no derived
// create-input or operation-input shape is shipped.  An aggregate whose
// context declares no response record is not exposed over a declared contract
// and is absent.  The build is an allowlist (`allowlist.ts`): every value in
// the result was copied on purpose, so the result is JSON-exact — it equals
// its own `JSON.parse(JSON.stringify(…))`.

import { servedPerContext } from "../../util/builtin-aggregates.js";
import { isBuiltinShared } from "../../util/builtin-type-names.js";
import { inLanguageOf, snake } from "../../util/naming.js";
import { PRINCIPAL_ROLE } from "../../util/principal.js";
import { awaitedWriteOf } from "../plan/awaited-result.js";
import { createRequestRecord } from "../plan/create-request.js";
import type { E2eOperation } from "../plan/e2e-calls.js";
import { formWriteOf } from "../plan/form-write.js";
import { instanceReadsOf } from "../plan/instance-view.js";
import { linkOnlyRoutes } from "../plan/link-tenant.js";
import { projectionRowMasks } from "../plan/mask-points.js";
import { membershipRole } from "../plan/membership-role.js";
import { type OrgSwitchFacts, orgSwitchCallsOf, orgSwitchFacts } from "../plan/org-switch.js";
import { type StoredParamFacts, storedParamFacts } from "../plan/stored-params.js";
import { createWireInvariants, operationWireInvariants } from "../plan/wire-invariants.js";
import { workflowRequestParams } from "../plan/workflow-request.js";
import { pagedReturn, pagedSortDefault } from "../stdlib/generics.js";
import type {
  AggregateIR,
  ApiIR,
  ComponentIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  EnrichedSystemIR,
  EnumIR,
  ExprIR,
  MessageIR,
  PageApiForm,
  PageApiSent,
  PayloadIR,
  RouteBindingIR,
  RouteIR,
  TypeIR,
  UiIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import type { LoweredEventIR, LoweredFieldIR, LoweredPayloadIR } from "../types/lowered.js";
import { formOperandOf } from "../util/api-forms.js";
import {
  type ApiOperationIR,
  type ApiOperationParamIR,
  operationCallName,
} from "../util/api-surface.js";
import { asVariant } from "../util/as-variant.js";
import {
  awaitedCallsOf,
  awaitingHosts,
  awaitingStoreActions,
  type PageApiCallExpr,
} from "../util/awaited-calls.js";
import { allUiBodies } from "../util/bodies.js";
import { canonicalDestroy, factoryCreate } from "../util/canonical-lifecycle.js";
import {
  type ContractResponse,
  type ContractResponseField,
  contractResponsesFor,
} from "../util/declared-response.js";
import { eventKey } from "../util/event-key.js";
import { exposedContexts } from "../util/exposed-contexts.js";
import { classifyForWire } from "../util/invariant-classify.js";
import { nullableSelectFields } from "../util/join-read.js";
import { forEachUiExpr } from "../util/model-exprs.js";
import {
  clientActionGates,
  maskedPatchParams,
  maskedWrites,
  personActionGates,
} from "../util/op-gates.js";
import { pagedFindRoutes } from "../util/paged-find-routes.js";
import { isFrontendReadableProjection, projectionReadShape } from "../util/projection-read.js";
import { requestNamesForContexts } from "../util/request-names.js";
import { resolvedRouteOperations } from "../util/route-operations.js";
import { routedApiOperations } from "../util/routed-api-operations.js";
import { sortableFields } from "../util/sortable-fields.js";
import { urlState } from "../util/url-state.js";
import { aggregateIsVersioned } from "../util/versioned-capability.js";
import { walkExprDeep, walkStmtsDeep } from "../util/walk.js";
import { forApiRead } from "../util/wire-access.js";
import {
  emitsCommandRoute,
  workflowResultSegment,
  workflowRunPath,
} from "../util/workflow-command-route.js";
import { commandCreateKeyParam } from "../util/workflow-own-state.js";
import { drop, keep, list, type Rule, record, union } from "./allowlist.js";
import {
  componentRule,
  exprRule,
  messageRule,
  pageApiSentRule,
  typeRule,
  uiRule,
} from "./ui-spec.js";

/** Bumped on any change a consumer must react to. */
const FRONTEND_CONTRACT_VERSION = 1;

export interface FrontendContract {
  contractVersion: number;
  system: string;
  ui: {
    uis: UiIR[];
    /** Root-level components, visible to every ui. */
    components: ComponentIR[];
    /** The `currentUser` claim shape page expressions read. */
    user?: { fields: ContractField[]; registry?: string };
    /** The tenant switchers the uis place (`OrgSwitch`), one per ui. */
    orgSwitches?: OrgSwitchFacts[];
  };
  wire: {
    apis: ApiIR[];
    operations: ContractOperation[];
    /** Every aggregate the exposed contexts serve, with the read surface beside
     *  its operations. */
    aggregates: ContractAggregate[];
    /** Every repository find of an exposed aggregate a client may call. */
    finds: ContractFind[];
    responses: ContractResponse[];
    /** Declared `command` / `query` / `error` / `payload` records, plus any
     *  `response` record no aggregate claims, and the paged / union carriers. */
    records: ContractRecord[];
    /** Every declared `error`, under each context that can answer it: a
     *  root-level one is carried once in `records`, and answered by several. */
    errors: { context: string; name: string }[];
    /** Every event an exposed context declares, and every event a UI
     *  notification subscribes to, each with the context that declares it. */
    events: ContractRecord[];
    /** Every workflow of an exposed context a client starts or observes, by
     *  name. */
    workflows: ContractWorkflow[];
    /** Every projection of an exposed context a client reads, in declaration
     *  order. */
    projections: ContractProjection[];
    /** Every folded projection of an exposed context: a client has no hook for
     *  one, but reads its rows through a route.  Absent with none. */
    foldedProjections?: ContractProjection[];
    valueObjects: ContractValueObject[];
    enums: ContractEnum[];
  };
}

export interface ContractEnum {
  name: string;
  /** The name in the model, where the served contract gives it another
   *  (`src/ir/plan/shared-names.ts`): its message ids are made of this one. */
  declaredAs?: string;
  values: string[];
  /** The bounded context that declares it; absent when it is declared at
   *  system level or is a built-in. */
  context?: string;
  /** A built-in (`Money`, `Currency`): the contexts that carry a copy of it. */
  carriers?: string[];
}

export interface ContractAggregate {
  name: string;
  /** The bounded context that owns it. */
  context: string;
  /** The aggregate serves its entity-history trail (`GET /<tag>/{id}/history`). */
  history?: true;
  /** Its entity parts, by name. */
  parts?: string[];
  /** The declared command record its create request is (`createRequestRecord`),
   *  whether or not an api serves the create. */
  createRequest?: string;
  /** It declares a `derived display`, which its response serves as the
   *  `display` field a reference picker labels its options with. */
  display?: true;
}

/** A repository find, as a client calls it.  The auto-`all` is always served;
 *  every other find is synthesized and reachable only through an explicit api
 *  route, so it carries the routes that serve it — a client keeps the first one
 *  on an api its target backend serves. */
export interface ContractFind {
  aggregate: string;
  name: string;
  params: ContractParam[];
  returnType: TypeIR;
  /** A paged find's `sort` default: empty when the find declares its own
   *  order, else `id`. */
  sortDefault?: string;
  routes?: { api: string; path: string }[];
}

/** A workflow, as a client starts or observes it.  A stateless reaction has
 *  neither surface: it is listed by name and context only, so the frontend
 *  resolves its model text under the same owner as the enriched model. */
export interface ContractWorkflow {
  name: string;
  /** The bounded context that owns it. */
  context: string;
  /** The body params of its `POST /workflows/<wf>` start route; absent on a
   *  workflow no command starts (`emitsCommandRoute`). */
  params?: ContractParam[];
  /** The route segment of the aggregate a successful start created, when the
   *  start route answers with its id. */
  resultSegment?: string;
  /** The body param that keys the started instance, on a startable workflow with
   *  an instance surface. */
  instanceKey?: string;
  /** The start route's path below the api base, on a start served by a named
   *  `create` (`/workflows/<wf>/<name>`); absent when it is `/workflows/<wf>`. */
  runPath?: string;
  /** The identifier base of its client surface (`<base>Request`,
   *  `use<base>Workflow`), on a workflow a command starts: its name, unless an
   *  aggregate's create or operation request already spells that
   *  (`frontendRequestNames`). */
  requestBase?: string;
  /** The instance row of an observable workflow
   *  (`GET /workflows/<wf>/instances`). */
  instance?: ContractInstanceField[];
  /** The query handlers that answer one of its instances (`instanceReadOf`):
   *  the operation a page calls once an api routes it, and the record it
   *  answers. */
  instanceReads?: { operation: string; record: string }[];
}

export interface ContractInstanceField {
  name: string;
  type: TypeIR;
  optional: boolean;
  /** The correlation id token: a string on the wire. */
  id?: true;
}

/** A projection, as a client reads it (`GET /projections/<proj>`). */
export interface ContractProjection {
  name: string;
  /** The bounded context that owns it. */
  context: string;
  /** The read answers a list of rows rather than one (`projectionReadShape`). */
  many?: true;
  fields: ContractField[];
}

export interface ContractParam {
  name: string;
  type: TypeIR;
}

export interface ContractField {
  name: string;
  type: TypeIR;
  optional: boolean;
  /** A request field's default, which the server applies when the field is
   *  absent and a create form seeds. */
  default?: ExprIR;
}

export interface ContractRecord {
  name: string;
  /** The bounded context that declares it, on a declared record. */
  context?: string;
  kind: string;
  fields: ContractField[];
  variants?: TypeIR[];
  generic?: { ctor: string; arg: TypeIR };
}

export interface ContractValueObject {
  name: string;
  /** See {@link ContractEnum.declaredAs}. */
  declaredAs?: string;
  /** The bounded context that declares it; absent when it is declared at
   *  system level or is a built-in. */
  context?: string;
  /** A built-in (`Money`, `Currency`): the contexts that carry a copy of it. */
  carriers?: string[];
  /** An `internal` field is not here.  `writeOnly`: a `secret` field, which a
   *  client sends and no read answers. */
  fields: (ContractField & { writeOnly?: true })[];
  derived: ContractField[];
  /** The invariants a client validates before sending (`classifyForWire`). */
  invariants: { expr: ExprIR; guard?: ExprIR; message?: MessageIR }[];
}

/** One operation the exposed api serves, with the facts a client needs about
 *  its domain operation decided here rather than re-derived from it. */
export type ContractOperation = Omit<ApiOperationIR, "find" | "operation"> & OperationFacts;

interface OperationFacts extends StoredParamFacts {
  /** The domain operation's name, on an `operation` / `gateProbe` entry. */
  opName?: string;
  /** The client sends the `If-Match` precondition: the backend guards this
   *  write on the row version. */
  ifMatch?: true;
  /** Body params a merge-patch form may leave out: a masked field the caller
   *  may not read is written only when sent. */
  optionalParams?: string[];
  /** The rules a client validates its request against before sending: the
   *  aggregate's invariants and the operation's preconditions that read only
   *  the request body (`classifyForWire`), in that order. */
  invariants?: ContractInvariant[];
  /** On a `create`: the declared command record its body is, when the context
   *  declares one (`createRequestRecord`). */
  request?: string;
  /** On an `operation` or `destroy`: its action gates, when every one reads only
   *  `currentUser` and constants (`clientActionGates`) — a frontend with a
   *  verified session hides the trigger of a caller they refuse. */
  clientGates?: ExprIR[];
  /** In place of `clientGates`, where a gate reads `currentUser.isSystem`: what a
   *  person meets of the gates (`personActionGates`). */
  personGates?: ExprIR[];
  /** On an `operation`: the masked fields it always writes (`maskedWrites`).  A
   *  record that answers one of them `null` was loaded by a caller who always
   *  gets 403 for it, so a frontend hides the trigger. */
  maskedWrites?: string[];
  /** On an `operation`: the declared defaults of its params, which seed the
   *  form's initial values (`this.<field>` reads the loaded record). */
  paramDefaults?: { name: string; value: ExprIR }[];
}

export interface ContractInvariant {
  expr: ExprIR;
  guard?: ExprIR;
  message?: MessageIR;
}

/** In a ui with a tenant switcher, a link to a link-only route carries the
 *  tab's tenant.  Marked on the contract's copy of the call. */
const uiSwitchesTenant = (ui: UiIR): boolean => orgSwitchCallsOf(ui).length > 0;

function markTenantLinks(sys: EnrichedSystemIR, uis: readonly UiIR[]): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const linkOnly = new Set(
    linkOnlyRoutes(sys.apis, contexts, sys.subdomains).map((r) => `${r.api}.${r.operationId}`),
  );
  for (const ui of uis) {
    if (!uiSwitchesTenant(ui)) continue;
    forEachUiExpr(ui, ({ expr }) =>
      walkExprDeep(expr, (e) => {
        if (e.kind !== "call" || e.callKind !== "page-api-op") return;
        const op = e.pageApiOp;
        if (linkOnly.has(`${op.apiName}.${op.operationId}`)) op.tenantLink = true;
      }),
    );
  }
}

/** Put the columns a paged read sorts by on the contract's copy of a call whose
 *  `sortKey:` is a state the page's address holds: an address may name any. */
function markSortColumns(sys: EnrichedSystemIR, uis: readonly UiIR[]): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  /** The context that answers each route, by its api, method and path: another may hold an
   *  aggregate of the same name, and another api may route the same path. */
  const homes = new Map(
    sys.apis.flatMap((api) =>
      resolvedRouteOperations(api.routes, contexts).map(
        (r) => [`${api.name} ${r.operation.method} ${r.operation.path}`, r.context] as const,
      ),
    ),
  );
  for (const page of uis.flatMap((ui) => ui.pages)) {
    const held = new Set(urlState(page.state).map((f) => f.name));
    if (held.size === 0) continue;
    walkExprDeep(page.body, (e) => {
      if (e.kind !== "call" || e.callKind !== "page-api-op") return;
      const key = e.args[(e.argNames ?? []).indexOf("sortKey")];
      if (key?.kind !== "ref" || !held.has(key.name)) return;
      const op = e.pageApiOp;
      const rows = op.responseType && pagedReturn(op.responseType)?.arg;
      const name = rows && "name" in rows ? rows.name : op.aggregate;
      const home = homes.get(`${op.apiName} ${op.method.toUpperCase()} ${op.path}`);
      const columns = (home?.aggregates ?? [])
        .filter((a) => a.name === name)
        .flatMap(sortableFields);
      if (columns.length > 0) op.sortColumns = [...new Set(columns)];
    });
  }
}

/** A routed write's request and answer, as a client sends and reads them. */
function sentOf(write: E2eOperation, form?: PageApiForm): PageApiSent {
  const { type, body } = write.answer;
  return {
    context: write.context.name,
    params: write.params.flatMap((p) =>
      p.source === "path" || p.source === "query" || p.source === "body"
        ? [{ name: p.name, location: p.source, type: p.type, wire: p.wire }]
        : [],
    ),
    ...(type && body !== "none" ? { answer: type } : {}),
    ...(body === "id-object" ? { idObject: true as const } : {}),
    ...(write.readsIfMatch ? { ifMatch: true as const } : {}),
    ...(form ? { form } : {}),
  };
}

const markSent = (sys: EnrichedSystemIR, call: PageApiCallExpr, sent: PageApiSent): void => {
  const op = call.pageApiOp;
  call.args = call.args.map((arg, i) => {
    const name = call.argNames?.[i];
    return asVariant(arg, sent.params.find((p) => p.name === name)?.type);
  });
  op.sent = as<PageApiSent>(pageApiSentRule, sent, `${sys.name}.${op.apiName}.${op.operationId}`);
};

/** Put the request and the answer of every write a page action awaits on the
 *  contract's copy of the call. */
function markAwaitedWrites(
  sys: EnrichedSystemIR,
  hosts: readonly Pick<ComponentIR, "actions">[],
): void {
  for (const call of awaitedCallsOf(hosts)) {
    const write = awaitedWriteOf(sys, call.pageApiOp);
    if (write) markSent(sys, call, sentOf(write));
  }
}

/** The same for the write a form sends, with what the form does with its fields.
 *  An operation the aggregate's module has a hook for is read off that module. */
function markFormWrites(sys: EnrichedSystemIR, hosts: readonly { readonly body?: ExprIR }[]): void {
  for (const { body } of hosts) {
    if (!body) continue;
    walkExprDeep(body, (e) => {
      const call = formOperandOf(e);
      if (!call || call.pageApiOp.kind === "operation") return;
      const form = formWriteOf(sys, call.pageApiOp);
      if (!form) return;
      markSent(
        sys,
        call,
        sentOf(form.write, {
          ...(form.record ? { record: form.record } : {}),
          subjects: form.subjects,
          stored: form.stored,
        }),
      );
    });
  }
}

/** Mark, on the contract's copy, every use of a store action that awaits. */
function markStoreHooks(uis: readonly UiIR[]): void {
  for (const ui of uis) {
    const awaiting = awaitingStoreActions(ui);
    if (awaiting.size === 0) continue;
    forEachUiExpr(ui, ({ expr: e }) => {
      if (e.kind === "action-ref" && awaiting.has(`${e.storeName}.${e.actionName}`))
        e.awaits = true;
      if (e.kind === "call" && e.callKind === "store-action") {
        const { store, action } = e.storeAction;
        if (awaiting.has(`${store}.${action}`)) e.storeAction.awaits = true;
      }
    });
    allUiBodies(ui, (b) => {
      if (b.form !== "stmts") return;
      for (const top of b.stmts)
        walkStmtsDeep(top, (s) => {
          if (s.kind === "call" && s.target === "store-action")
            if (awaiting.has(`${s.store}.${s.name}`)) s.awaits = true;
        });
    });
  }
}

const orgSwitchRule = record<OrgSwitchFacts>("OrgSwitchFacts", {
  ui: keep,
  mine: keep,
  others: keep,
  registryLabelField: keep,
  searchParam: keep,
  tenantlessPaths: list(keep),
});

function orgSwitchesOf(sys: EnrichedSystemIR): { orgSwitches?: OrgSwitchFacts[] } {
  const found = sys.uis
    .flatMap((ui) => orgSwitchFacts(sys, ui) ?? [])
    .map((f) => as<OrgSwitchFacts>(orgSwitchRule, f, `${sys.name}.ui ${f.ui}.orgSwitch`));
  return found.length > 0 ? { orgSwitches: found } : {};
}

const field = record<ContractField>("ContractField", {
  name: keep,
  type: typeRule,
  optional: keep,
  default: exprRule,
});
const fieldIR = record<LoweredFieldIR>("FieldIR", {
  name: keep,
  type: typeRule,
  optional: keep,
  provenanced: drop,
  sensitivity: drop,
  access: drop,
  accessSource: drop,
  default: exprRule,
  maskUnless: drop,
  origin: drop,
});

const operationRule = record<ApiOperationIR & OperationFacts>("ContractOperation", {
  idTokens: keep,
  id: keep,
  // The source spelling; a page's call is already resolved to `id`.
  callName: drop,
  method: keep,
  path: keep,
  aggregate: keep,
  kind: keep,
  params: list(
    record<ApiOperationParamIR>("ApiOperationParamIR", {
      name: keep,
      type: typeRule,
      location: keep,
    }),
  ),
  responseType: typeRule,
  errorStatuses: keep,
  find: drop,
  operation: drop,
  claimedByExplicitRoute: keep,
  polymorphicBase: drop,
  opName: keep,
  ifMatch: keep,
  optionalParams: keep,
  storedParams: keep,
  keptParams: keep,
  request: keep,
  clientGates: list(exprRule),
  personGates: list(exprRule),
  maskedWrites: keep,
  paramDefaults: list(
    record<{ name: string; value: ExprIR }>("ContractParamDefault", {
      name: keep,
      value: exprRule,
    }),
  ),
  invariants: list(
    record<ContractInvariant>("ContractInvariant", {
      expr: exprRule,
      guard: exprRule,
      message: messageRule,
    }),
  ),
});

const aggregateRule = record<ContractAggregate>("ContractAggregate", {
  name: keep,
  context: keep,
  history: keep,
  parts: keep,
  createRequest: keep,
  display: keep,
});

const enumRule = record<ContractEnum>("ContractEnum", {
  name: keep,
  declaredAs: keep,
  values: keep,
  context: keep,
  carriers: keep,
});

const paramRule = record<ContractParam>("ContractParam", { name: keep, type: typeRule });

const findRule = record<ContractFind>("ContractFind", {
  aggregate: keep,
  name: keep,
  params: list(paramRule),
  returnType: typeRule,
  sortDefault: keep,
  routes: list(
    record<{ api: string; path: string }>("ContractFindRoute", { api: keep, path: keep }),
  ),
});

const workflowRule = record<ContractWorkflow>("ContractWorkflow", {
  name: keep,
  context: keep,
  params: list(paramRule),
  resultSegment: keep,
  instanceKey: keep,
  runPath: keep,
  requestBase: keep,
  instance: list(
    record<ContractInstanceField>("ContractInstanceField", {
      name: keep,
      type: typeRule,
      optional: keep,
      id: keep,
    }),
  ),
  instanceReads: list(
    record<{ operation: string; record: string }>("ContractInstanceRead", {
      operation: keep,
      record: keep,
    }),
  ),
});

const projectionRule = record<ContractProjection>("ContractProjection", {
  name: keep,
  context: keep,
  many: keep,
  fields: list(field),
});

const apiRule = record<ApiIR>("ApiIR", {
  name: keep,
  sourceModule: keep,
  errorStatuses: (v) => ({ ...(v as Record<string, number>) }),
  routeStatuses: drop,
  baseReads: drop,
  routes: list(
    record<RouteIR>("RouteIR", {
      origin: drop,
      method: keep,
      path: keep,
      binding: union<RouteBindingIR>("RouteBindingIR", {
        // How the server binds the request into the record is not a
        // frontend's concern.
        send: { context: keep, record: keep, binds: drop, reply: drop },
        handler: { context: keep, handler: keep },
      }),
    }),
  ),
});

const responseRule = record<ContractResponse>("ContractResponse", {
  name: keep,
  entity: keep,
  fields: list(
    record<ContractResponseField>("ContractResponseField", {
      name: keep,
      type: typeRule,
      optional: keep,
      maskable: keep,
      provenanced: keep,
      derived: keep,
    }),
  ),
});

const payloadRule = record<LoweredPayloadIR>("PayloadIR", {
  name: keep,
  kind: keep,
  fields: list(fieldIR),
  variants: list(typeRule),
  synthesized: drop,
  declaredPublished: drop,
  systemLevel: drop,
  builtin: drop,
  generic: record<NonNullable<PayloadIR["generic"]>>("PayloadGeneric", {
    ctor: keep,
    arg: typeRule,
  }),
});

const eventRule = record<LoweredEventIR>("EventIR", {
  name: keep,
  fields: list(fieldIR),
  origin: drop,
  capabilities: drop,
  declaredPublished: drop,
});

function createRequestOf(
  ctx: EnrichedBoundedContextIR,
  agg: AggregateIR,
): { createRequest?: string } {
  const record = createRequestRecord(ctx.payloads, agg);
  return record ? { createRequest: record.name } : {};
}

function as<T>(rule: Rule, value: unknown, at: string): T {
  return rule(value, at) as T;
}

/** A synthesized `<Agg>Wire` record restates the derived wire shape; the paged
 *  and union carriers it sits beside are declared shapes and ship. */
function isDerivedWireRecord(p: PayloadIR): boolean {
  return p.synthesized && p.generic === undefined && p.variants === undefined;
}

/** `contexts` as a client of `reads` sees them.  The contract's aggregate,
 *  response, operation, find and request-record entries resolve by name alone,
 *  so a context the client does not read contributes nothing that a read one
 *  also names — a `DeadLetter` store each producing backend hosts, or two
 *  backends' own `Note`.  Without a clash every context is returned as is. */
function unshadowed(
  contexts: readonly EnrichedBoundedContextIR[],
  reads: ReadonlySet<string>,
): EnrichedBoundedContextIR[] {
  const rowTypes = (a: EnrichedAggregateIR) => [a.name, ...a.parts.map((p) => p.name)];
  const read = contexts.filter((c) => reads.has(c.name));
  const readTypes = new Set(read.flatMap((c) => c.aggregates.flatMap(rowTypes)));
  const readPayloads = new Set(read.flatMap((c) => c.payloads.map((p) => p.name)));
  return contexts.map((c) => {
    if (reads.has(c.name)) return c;
    const shadowed = new Set(
      c.aggregates.filter((a) => rowTypes(a).some((n) => readTypes.has(n))).map((a) => a.name),
    );
    const payloads = c.payloads.filter((p) => !readPayloads.has(p.name));
    if (shadowed.size === 0 && payloads.length === c.payloads.length) return c;
    return {
      ...c,
      aggregates: c.aggregates.filter((a) => !shadowed.has(a.name)),
      repositories: c.repositories.filter((r) => !shadowed.has(r.aggregateName)),
      payloads,
    };
  });
}

/** The contract of `sys`.  `reads` names the contexts one client reaches, when
 *  the contract is built for a deployable: a same-named declaration of a
 *  context outside them is left out. */
export function buildFrontendContract(
  model: EnrichedLoomModel,
  sys: EnrichedSystemIR,
  reads?: ReadonlySet<string>,
  /** The aggregate operations of a context; by default the ones the written
   *  routes serve.  A frozen frontend's caller hands the list its output is
   *  locked to. */
  operationsOf: (ctx: EnrichedBoundedContextIR) => readonly ApiOperationIR[] = (ctx) =>
    routedApiOperations(
      sys.apis.flatMap((a) => a.routes),
      ctx,
    ),
): FrontendContract {
  return inLanguageOf(model, () => buildFrontendContractIn(model, sys, reads, operationsOf));
}

function buildFrontendContractIn(
  model: EnrichedLoomModel,
  sys: EnrichedSystemIR,
  reads: ReadonlySet<string> | undefined,
  operationsOf: (ctx: EnrichedBoundedContextIR) => readonly ApiOperationIR[],
): FrontendContract {
  const at = `system ${sys.name}`;
  const served = exposedContexts(sys);
  const contexts = reads ? unshadowed(served, reads) : served;
  // A membership role is not a session claim: the session probe never carries
  // it unless the `user { }` block declares `role`, so a gate reading it is the
  // server's to decide.
  const serverOnlyRole =
    membershipRole(sys) !== undefined && !sys.user?.fields.some((f) => f.name === PRINCIPAL_ROLE);

  const responses: ContractResponse[] = [];
  const claimed = new Set<string>();
  const operations: ContractOperation[] = [];
  const aggregates: ContractAggregate[] = [];
  const finds: ContractFind[] = [];
  const findRoutesByApi = sys.apis.map((api) => ({
    api: api.name,
    routes: pagedFindRoutes(sys, { serves: [api.name] }),
  }));
  const records: ContractRecord[] = [];
  const recordNames = new Set<string>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      // An abstract base serves no rows of its own, except the polymorphic
      // read home (`ownTable`), whose list and by-id reads answer with its
      // declared response.
      if (agg.isAbstract && agg.inheritanceUsing !== "ownTable") continue;
      for (const r of contractResponsesFor(ctx.payloads, agg) ?? []) {
        claimed.add(r.name);
        responses.push(as(responseRule, r, `${at}.responses.${r.name}`));
      }
    }
    operations.push(...contractOperations(ctx, operationsOf(ctx), at, serverOnlyRole));
    for (const agg of ctx.aggregates) {
      const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
      const perContext = servedPerContext(agg);
      // One shared declaration, so one client module whichever contexts hold it.
      if (perContext && aggregates.some((a) => a.name === agg.name)) continue;
      aggregates.push(
        as(
          aggregateRule,
          {
            name: agg.name,
            context: ctx.name,
            ...(repo?.historyFind ? { history: true as const } : {}),
            ...(agg.parts.length > 0 ? { parts: agg.parts.map((p) => p.name) } : {}),
            ...(agg.displayDerived ? { display: true as const } : {}),
            ...createRequestOf(ctx, agg),
          },
          `${at}.aggregates.${agg.name}`,
        ),
      );
      // Read through its own context's operations; the aggregate has no address.
      if (perContext) continue;
      for (const find of repo?.finds ?? []) {
        const routes = findRoutesByApi.flatMap(({ api, routes: byAgg }) => {
          const route = byAgg.get(agg.name)?.get(find.name);
          return route ? [{ api, path: route.path }] : [];
        });
        if (find.name !== "all" && routes.length === 0) continue;
        finds.push(
          as(
            findRule,
            {
              aggregate: agg.name,
              name: find.name,
              params: find.params.map((p) => ({ name: p.name, type: p.type })),
              returnType: find.returnType,
              ...(pagedReturn(find.returnType) ? { sortDefault: pagedSortDefault(find) } : {}),
              ...(routes.length > 0 ? { routes } : {}),
            },
            `${at}.finds.${agg.name}.${find.name}`,
          ),
        );
      }
    }
  }
  for (const ctx of contexts) {
    for (const p of ctx.payloads) {
      if (p.kind === "event" || claimed.has(p.name) || recordNames.has(p.name)) continue;
      if (isDerivedWireRecord(p)) continue;
      recordNames.add(p.name);
      records.push({
        ...as<ContractRecord>(payloadRule, p, `${at}.records.${p.name}`),
        context: ctx.name,
      });
    }
  }

  const errors = contexts.flatMap((ctx) =>
    ctx.payloads
      .filter((p) => p.kind === "error" && !p.builtin && !p.synthesized)
      .map((p) => ({ context: ctx.name, name: p.name })),
  );

  const workflows: ContractWorkflow[] = [];
  const projections: ContractProjection[] = [];
  const foldedProjections: ContractProjection[] = [];
  const requestNames = requestNamesForContexts(contexts);
  for (const ctx of contexts) {
    for (const wf of ctx.workflows) {
      const command = emitsCommandRoute(wf);
      const resultSegment = command ? workflowResultSegment(wf) : undefined;
      const runPath = command ? workflowRunPath(wf) : undefined;
      const instanceKey =
        command && wf.instanceWireShape ? commandCreateKeyParam(wf)?.name : undefined;
      const instanceReads = instanceReadsOf(ctx, wf.name);
      workflows.push(
        as(
          workflowRule,
          {
            name: wf.name,
            context: ctx.name,
            ...(command
              ? {
                  params: workflowRequestParams(wf, ctx).map((p) => ({
                    name: p.name,
                    type: p.type,
                  })),
                }
              : {}),
            ...(resultSegment !== undefined ? { resultSegment } : {}),
            ...(instanceKey !== undefined ? { instanceKey } : {}),
            ...(runPath !== undefined && runPath !== `/workflows/${snake(wf.name)}`
              ? { runPath }
              : {}),
            ...(command ? { requestBase: requestNames.workflow(wf.name) } : {}),
            ...(wf.instanceWireShape
              ? {
                  instance: wf.instanceWireShape.map((f) => ({
                    name: f.name,
                    type: f.type,
                    optional: f.optional,
                    ...(f.source === "id" ? { id: true as const } : {}),
                  })),
                }
              : {}),
            ...(instanceReads.length > 0 ? { instanceReads } : {}),
          },
          `${at}.workflows.${wf.name}`,
        ),
      );
    }
    for (const proj of ctx.projections ?? []) {
      if (isMaterializedProjection(proj)) {
        // The server answers null for a masked field to whoever may not see it.
        const masked = new Set(projectionRowMasks(proj).map((m) => m.name));
        foldedProjections.push(
          as(
            projectionRule,
            {
              name: proj.name,
              context: ctx.name,
              fields: (proj.wireShape ?? []).map((f) => ({
                name: f.name,
                type: f.type,
                optional: !!f.optional || masked.has(f.name),
              })),
            },
            `${at}.projections.${proj.name}`,
          ),
        );
      }
      if (!isFrontendReadableProjection(proj)) continue;
      const joined = nullableSelectFields(proj);
      projections.push(
        as(
          projectionRule,
          {
            name: proj.name,
            context: ctx.name,
            ...(projectionReadShape(proj) === "many" ? { many: true as const } : {}),
            fields: (proj.wireShape ?? []).map((f) => ({
              name: f.name,
              type: f.type,
              optional: !!f.optional || joined.has(f.name),
            })),
          },
          `${at}.projections.${proj.name}`,
        ),
      );
    }
  }
  workflows.sort((a, b) => a.name.localeCompare(b.name));

  const uis = sys.uis.map((u) => as<UiIR>(uiRule, u, `${at}.ui ${u.name}`));
  markTenantLinks(sys, uis);
  markSortColumns(sys, uis);
  const rootComponents = model.components.map((c) =>
    as<ComponentIR>(componentRule, c, `${at}.component ${c.name}`),
  );
  markStoreHooks(uis);
  markAwaitedWrites(sys, [...uis.flatMap(awaitingHosts), ...rootComponents]);
  markFormWrites(sys, [...uis.flatMap((u) => [...u.pages, ...u.components]), ...rootComponents]);
  const heard = new Set(
    sys.uis.flatMap((u) => u.notifications.map((n) => eventKey(n.contextName, n.eventType))),
  );
  // A client decodes the events its contexts declare (Flutter's wire models)
  // as well as the ones a notification names.
  const exposed = new Set(contexts.map((c) => c.name));
  const events: ContractRecord[] = [];
  for (const ctx of sys.subdomains.flatMap((sd) => sd.contexts)) {
    for (const ev of ctx.events) {
      if (!exposed.has(ctx.name) && !heard.has(eventKey(ctx.name, ev.name))) continue;
      // Two contexts may expose a name; the one a notification names answers.
      const held = events.findIndex((e) => e.name === ev.name);
      if (held >= 0 && !heard.has(eventKey(ctx.name, ev.name))) continue;
      events.splice(held < 0 ? events.length : held, held < 0 ? 0 : 1, {
        ...as<ContractRecord>(
          eventRule,
          { ...ev, fields: forApiRead(ev.fields) },
          `${at}.events.${ev.name}`,
        ),
        context: ctx.name,
      });
    }
  }

  const contract: FrontendContract = {
    contractVersion: FRONTEND_CONTRACT_VERSION,
    system: sys.name,
    ui: {
      uis,
      components: rootComponents,
      ...(sys.user
        ? {
            user: {
              fields: sys.user.fields.map((f) =>
                as<ContractField>(fieldIR, f, `${at}.user.${f.name}`),
              ),
              ...(sys.user.registry ? { registry: sys.user.registry } : {}),
            },
          }
        : {}),
      ...orgSwitchesOf(sys),
    },
    wire: {
      apis: sys.apis.map((a) => as<ApiIR>(apiRule, a, `${at}.api ${a.name}`)),
      operations,
      aggregates,
      finds,
      responses,
      records,
      errors,
      events,
      workflows,
      projections,
      ...(foldedProjections.length > 0 ? { foldedProjections } : {}),
      valueObjects: [],
      enums: [],
    },
  };
  closeOverNamedTypes(model, sys, contract, reads);
  return contract;
}

/** Add the value objects and enums the contract names, to a fixpoint: a value
 *  object's own fields can name more.  Of two contexts declaring one name, the
 *  one the client `reads` gives it, else one of a context this system serves. */
function closeOverNamedTypes(
  model: EnrichedLoomModel,
  sys: EnrichedSystemIR,
  contract: FrontendContract,
  reads: ReadonlySet<string> | undefined,
): void {
  const allContexts = [...sys.subdomains.flatMap((sd) => sd.contexts), ...model.contexts];
  const byPrecedence = [
    ...new Set([
      ...allContexts.filter((c) => reads?.has(c.name)),
      ...exposedContexts(sys),
      ...allContexts,
    ]),
  ];
  const vos = new Map<string, ValueObjectIR>();
  const enums = new Map<string, EnumIR>();
  // The context that declares each name: a system-level declaration is folded
  // into every context, so only a context's own one names it.  The built-in
  // `Money` / `Currency` are lowered into every context that names them, so no
  // one context owns them either.
  const owner = new Map<string, string>();
  const carriers = new Map<string, string[]>();
  const carry = (key: string, ctx: string): void => {
    const list = carriers.get(key) ?? [];
    if (!list.includes(ctx)) list.push(ctx);
    carriers.set(key, list);
  };
  // Declaration order: system order of contexts, then each context's own.
  const ordinal = new Map<string, number>();
  const declared = (key: string): void => {
    if (!ordinal.has(key)) ordinal.set(key, ordinal.size);
  };
  for (const ctx of allContexts) {
    for (const vo of ctx.valueObjects) {
      declared(`vo:${vo.name}`);
      if (!vo.systemLevel && isBuiltinShared(vo.name)) carry(`vo:${vo.name}`, ctx.name);
    }
    for (const en of ctx.enums) {
      declared(`enum:${en.name}`);
      if (!en.systemLevel && isBuiltinShared(en.name)) carry(`enum:${en.name}`, ctx.name);
    }
  }
  for (const ctx of byPrecedence) {
    for (const vo of ctx.valueObjects) {
      if (vos.has(vo.name)) continue;
      vos.set(vo.name, vo);
      if (!vo.systemLevel && !isBuiltinShared(vo.name)) owner.set(`vo:${vo.name}`, ctx.name);
    }
    for (const en of ctx.enums) {
      if (enums.has(en.name)) continue;
      enums.set(en.name, en);
      if (!en.systemLevel && !isBuiltinShared(en.name)) owner.set(`enum:${en.name}`, ctx.name);
    }
  }
  for (const vo of model.rootValueObjects) {
    declared(`vo:${vo.name}`);
    if (!vos.has(vo.name)) vos.set(vo.name, vo);
  }
  for (const en of model.rootEnums) {
    declared(`enum:${en.name}`);
    if (!enums.has(en.name)) enums.set(en.name, en);
  }
  const seenVo = new Set<string>();
  const seenEnum = new Set<string>();
  const pushEnum = (name: string): void => {
    const en = enums.get(name);
    if (!en || seenEnum.has(name)) return;
    seenEnum.add(name);
    const enCtx = owner.get(`enum:${name}`);
    const enCarriers = carriers.get(`enum:${name}`);
    contract.wire.enums.push(
      as<ContractEnum>(
        enumRule,
        {
          name: en.name,
          ...(en.declaredAs !== undefined ? { declaredAs: en.declaredAs } : {}),
          values: [...en.values],
          ...(enCtx !== undefined ? { context: enCtx } : {}),
          ...(enCarriers !== undefined ? { carriers: [...enCarriers] } : {}),
        },
        `system ${sys.name}.enum ${name}`,
      ),
    );
  };
  /** Add value object `name`; returns its projection when newly added. */
  const pushVo = (name: string): ContractValueObject | undefined => {
    const vo = vos.get(name);
    if (!vo || seenVo.has(name)) return undefined;
    seenVo.add(name);
    const projected = valueObjectContract(
      vo,
      owner.get(`vo:${name}`),
      `system ${sys.name}.valueObject ${name}`,
      carriers.get(`vo:${name}`),
    );
    contract.wire.valueObjects.push(projected);
    return projected;
  };
  const closeOver = (roots: readonly unknown[]): void => {
    let frontier: unknown[] = [...roots];
    while (frontier.length > 0) {
      const named = namedTypes(frontier);
      frontier = [];
      for (const name of named.enums) pushEnum(name);
      for (const name of named.valueObjects) {
        const projected = pushVo(name);
        if (projected) frontier.push(projected);
      }
    }
  };
  closeOver([contract.ui, contract.wire]);
  // Every enum an exposed context declares, system-level ones included, rides
  // the contract even when no wire type names it: a ui that renders an
  // `EnumBadge` catalogues the value text of each enum in its contexts' scope.
  // Every value object does too: a client emits a wire model per value object
  // of its contexts (Flutter's `models.dart`).
  for (const ctx of exposedContexts(sys)) {
    for (const en of ctx.enums) pushEnum(en.name);
    for (const vo of ctx.valueObjects) pushVo(vo.name);
  }
  // A value object's fields can name more enums and value objects.
  closeOver(contract.wire.valueObjects);
  const rank = (key: string): number => ordinal.get(key) ?? Number.MAX_SAFE_INTEGER;
  contract.wire.enums.sort((a, b) => rank(`enum:${a.name}`) - rank(`enum:${b.name}`));
  contract.wire.valueObjects.sort((a, b) => rank(`vo:${a.name}`) - rank(`vo:${b.name}`));
}

function valueObjectContract(
  vo: ValueObjectIR,
  context: string | undefined,
  at: string,
  carriers?: readonly string[],
): ContractValueObject {
  const fields = vo.fields.filter((f) => f.access !== "internal");
  const available = new Set(fields.map((f) => f.name));
  return {
    name: vo.name,
    ...(vo.declaredAs !== undefined ? { declaredAs: vo.declaredAs } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(carriers !== undefined ? { carriers: [...carriers] } : {}),
    fields: fields.map((f) => ({
      ...as<ContractField>(fieldIR, f, `${at}.${f.name}`),
      ...(f.access === "secret" ? { writeOnly: true as const } : {}),
    })),
    derived: vo.derived.map((d) =>
      as<ContractField>(
        field,
        { name: d.name, type: d.type, optional: d.type.kind === "optional" },
        `${at}.${d.name}`,
      ),
    ),
    invariants: vo.invariants
      .filter((inv) => classifyForWire(inv, { available }))
      .map((inv, i) => ({
        expr: as<ExprIR>(exprRule, inv.expr, `${at}.invariant[${i}]`),
        ...(inv.guard
          ? { guard: as<ExprIR>(exprRule, inv.guard, `${at}.invariant[${i}].guard`) }
          : {}),
        ...(inv.message ? { message: { key: inv.message.key, text: inv.message.text } } : {}),
      })),
  };
}

/** The value-object and enum names a projected subtree mentions — read off its
 *  `TypeIR` nodes and enum-value refs. */
function namedTypes(roots: readonly unknown[]): { valueObjects: string[]; enums: string[] } {
  const valueObjects = new Set<string>();
  const enums = new Set<string>();
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) visit(x);
      return;
    }
    if (v === null || typeof v !== "object") return;
    const node = v as Record<string, unknown>;
    if (node.kind === "valueobject" && typeof node.name === "string") valueObjects.add(node.name);
    if (node.kind === "enum" && typeof node.name === "string") enums.add(node.name);
    if (node.refKind === "enum-value" && typeof node.enumName === "string")
      enums.add(node.enumName);
    for (const x of Object.values(node)) visit(x);
  };
  for (const r of roots) visit(r);
  return { valueObjects: [...valueObjects], enums: [...enums] };
}

/** The contract as the bytes `ddd emit-frontend-contract` writes. */
export function renderFrontendContract(contract: FrontendContract): string {
  return `${JSON.stringify(contract, null, 2)}\n`;
}

/** `ops` of `ctx`, as the contract carries them. */
export function contractOperations(
  ctx: EnrichedBoundedContextIR,
  ops: readonly ApiOperationIR[],
  at = `context ${ctx.name}`,
  serverOnlyRole = false,
): ContractOperation[] {
  return ops.map((op) => {
    const agg = ctx.aggregates.find((a) => a.name === op.aggregate);
    return as<ContractOperation>(
      operationRule,
      {
        ...op,
        // The name a caller writes (`listOrders`); the list read's emitted
        // token (`allOrder`) stays in the frozen emitters.
        id: operationCallName(op),
        ...operationFacts(op, agg, serverOnlyRole, ctx.payloads),
        ...(agg ? createFacts(op, ctx, agg) : {}),
      },
      `${at}.operations.${op.id}`,
    );
  });
}

/** What a client needs about the domain operation behind `op`. */
function operationFacts(
  op: ApiOperationIR,
  agg: AggregateIR | undefined,
  serverOnlyRole: boolean,
  payloads: EnrichedBoundedContextIR["payloads"],
): OperationFacts {
  const domain = op.operation;
  if (!domain) {
    // Create and DELETE are lifted without their members; the member's gate
    // still decides whether a client offers it.
    const member = !agg
      ? null
      : op.kind === "create"
        ? factoryCreate(agg)
        : op.kind === "destroy"
          ? canonicalDestroy(agg)
          : null;
    return member ? sessionGates(member, serverOnlyRole) : {};
  }
  const optional = [...maskedPatchParams(domain)];
  const masked = op.kind === "operation" && agg ? maskedWrites(agg, domain) : [];
  const paramDefaults =
    op.kind === "operation"
      ? domain.params.flatMap((p) => (p.default ? [{ name: p.name, value: p.default }] : []))
      : [];
  const invariants = op.kind === "operation" ? operationWireInvariants(agg, domain) : [];
  return {
    opName: domain.name,
    ...(domain.name === "update" && agg && aggregateIsVersioned(agg)
      ? { ifMatch: true as const }
      : {}),
    ...(optional.length > 0 ? { optionalParams: optional } : {}),
    ...(op.kind === "operation" && agg ? storedParamFacts(agg, domain, payloads) : {}),
    ...(invariants.length > 0 ? { invariants } : {}),
    ...(op.kind === "operation" ? sessionGates(domain, serverOnlyRole) : {}),
    ...(masked.length > 0 ? { maskedWrites: masked } : {}),
    ...(paramDefaults.length > 0 ? { paramDefaults } : {}),
  };
}

/** The action gates of `member` the session decides in a browser. */
function sessionGates(
  member: Parameters<typeof clientActionGates>[0],
  serverOnlyRole: boolean,
): Pick<OperationFacts, "clientGates" | "personGates"> {
  const clientGates = clientActionGates(member, serverOnlyRole);
  if (clientGates) return { clientGates };
  const personGates = personActionGates(member, serverOnlyRole);
  return personGates ? { personGates } : {};
}

/** What a client needs about a `create`: the declared command record its body
 *  is, and the aggregate's invariants that read only that record's fields. */
function createFacts(
  op: ApiOperationIR,
  ctx: EnrichedBoundedContextIR,
  agg: AggregateIR,
): OperationFacts {
  if (op.kind !== "create") return {};
  const record = createRequestRecord(ctx.payloads, agg);
  if (!record) return {};
  const invariants = createWireInvariants(ctx.payloads, agg);
  return { request: record.name, ...(invariants.length > 0 ? { invariants } : {}) };
}
