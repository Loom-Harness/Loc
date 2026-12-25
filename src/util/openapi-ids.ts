// Canonical operationId tokens — the single source of truth for the
// `operationId` every backend stamps on its OpenAPI operations.
//
// Each `op*` function returns an ordered **token array** (e.g.
// `["get", "Project", "byId"]`).  A backend renders that array in its own
// idiom by joining the tokens:
//
//   camelId(opGetById("Project"))  // → "getProjectById"   (Hono / .NET)
//   snakeId(opGetById("Project"))  // → "get_project_by_id" (Phoenix)
//
// The conformance gate compares operationIds case-insensitively (lower +
// strip separators), so the same token array renders to forms that
// compare equal across backends.  Keeping the token arrays here — rather
// than hand-built per backend — is what stops the three specs from
// drifting on operationId naming (the divergence the parity series
// flagged: `all` vs `list`, `…Workflow` vs `run_…`, `…View` vs `query_…`).
//
// Canonical token sequences (chosen to match Hono's pre-existing scheme,
// which the playground Backend console keys on as a stable picker id):
//   create   → [create, <Agg>]
//   getById  → [get, <Agg>, byId]
//   list     → [all, <Agg>]            (canonical stem is `all`, not `list`)
//   operation→ [<op>, <Agg>]
//   find     → [<find>, <Agg>]
//   workflow → [<wf>, workflow]
//   update   → [update, <Agg>]
//   projection read → [projection, <P>]; folded list / by-key → [list, <P>] / [get, <P>]
//   handler  → [<handler>]

import { lowerFirst, plural, snake, upperFirst } from "./naming.js";

/** An operationId as an ordered token array (each token may itself be
 *  camelCase, e.g. `"addPipeline"`). */
export type OpIdTokens = readonly string[];

/** `POST /<aggs>` — create a new aggregate.  An event-sourced aggregate's
 *  creation is a named factory (`create open(...)`) and its operationId is that
 *  name, the spelling a scaffolded handler takes (`openAccount`). */
export function opCreate(aggName: string, createName = "create"): OpIdTokens {
  return [createName, aggName];
}

/** `GET /<aggs>/{id}/can_<op>` — the permission query of an operation. */
export function opCan(aggName: string, opName: string): OpIdTokens {
  return ["can", opName, aggName];
}

/** `GET /<aggs>/{id}` — fetch one aggregate by id. */
export function opGetById(aggName: string): OpIdTokens {
  return ["get", aggName, "byId"];
}

/** `DELETE /<aggs>/{id}` — hard-delete an aggregate (canonical destroy). */
export function opDestroy(aggName: string): OpIdTokens {
  return ["destroy", aggName];
}

/** `PATCH /<aggs>/{id}` — the scaffolded field update (recorded as the audit
 *  row's operation). */
export function opUpdate(aggName: string): OpIdTokens {
  return ["update", aggName];
}

/** The name a `.ddd` caller writes for `GET /<aggs>`: the name of the handler
 *  `routes(of:)` puts there (`ListOrders` → `listOrders`). */
export function listCallName(aggName: string): string {
  return `list${plural(aggName)}`;
}

/** `GET /<aggs>` — the list read's operationId tokens (canonical stem is `all`;
 *  a caller writes `listCallName`). */
export function opList(aggName: string): OpIdTokens {
  return ["all", aggName];
}

/** `POST /<aggs>/{id}/<op>` — invoke a domain operation. */
export function opOperation(aggName: string, opName: string): OpIdTokens {
  return [opName, aggName];
}

/** `GET /<aggs>/<find>` — a repository finder. */
export function opFind(aggName: string, findName: string): OpIdTokens {
  return [findName, aggName];
}

/** `POST /workflows/<wf>` — run a workflow. */
export function opWorkflow(wfName: string, createName?: string): OpIdTokens {
  return createName ? [createName, wfName, "workflow"] : [wfName, "workflow"];
}

/** `GET /workflows/<wf>/instances` — list a workflow's running instances. */
export function opWorkflowInstances(wfName: string): OpIdTokens {
  return ["all", wfName, "instances"];
}

/** `GET /workflows/<wf>/instances/{id}` — fetch one workflow instance by its
 *  correlation id. */
export function opWorkflowInstanceById(wfName: string): OpIdTokens {
  return ["get", wfName, "instance", "byId"];
}

/** `GET /projections/<p>` — a query-time projection's read. */
export function opProjection(projName: string): OpIdTokens {
  return ["projection", projName];
}

/** `GET /projections/<p>` — a folded projection's list read. */
export function opProjectionList(projName: string): OpIdTokens {
  return ["list", projName];
}

/** `GET /projections/<p>/{key}` — a folded projection's by-key read. */
export function opProjectionGet(projName: string): OpIdTokens {
  return ["get", projName];
}

/** The route of an explicit command / query handler. */
export function opHandler(handlerName: string): OpIdTokens {
  return [handlerName];
}

/** Render tokens as camelCase (`getProjectById`) — Hono / .NET idiom. */
export function camelId(tokens: OpIdTokens): string {
  return tokens.map((t, i) => (i === 0 ? lowerFirst(t) : upperFirst(t))).join("");
}

/** Render tokens as snake_case (`get_project_by_id`) — Phoenix idiom.
 *  Each token is individually snake-cased, so a camelCase token like
 *  `addPipeline` becomes `add_pipeline` before the tokens are joined. */
export function snakeId(tokens: OpIdTokens): string {
  return tokens.map((t) => snake(t)).join("_");
}
