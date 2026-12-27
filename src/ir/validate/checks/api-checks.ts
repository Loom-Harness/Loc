// -------------------------------------------------------------------------
// Application- + transport-layer checks (unfoldable-api-derivation.md,
// Layers 3-4).  These gate the explicit `commandHandler` / `queryHandler`
// context members and the `route <METHOD> <PATH> -> <Context>.<Handler>`
// api-body bindings.  All three need the resolved / enriched IR
// (savesAtExit derivation + cross-context handler lookup), so they live at
// the IR-validate altitude rather than the AST-side validators.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { descriptorFor } from "../../../platform/metadata.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { isStdlibError } from "../../../util/error-defaults.js";
import { camelId, opHandler } from "../../../util/openapi-ids.js";
import { RESERVED_WIRE_HEADERS } from "../../../util/runtime-wire-names.js";
import { handlersOf, sentRecord } from "../../plan/command-bus.js";
import { entrySurface, httpEntries } from "../../plan/entry-surface.js";
import {
  routeContext,
  routedStart,
  routeHandler,
  routeHandlerName,
  startedWorkflow,
} from "../../plan/route-handler.js";
import { ROUTE_CREATED_STATUS } from "../../plan/route-success.js";
import { variantTag } from "../../stdlib/unions.js";
import type {
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  DeclaredSystemIR,
  EnrichedLoomModel,
  QueryHandlerIR,
  RouteIR,
  SystemIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { bytesType } from "../../util/bytes-type.js";
import { requestRecordFor } from "../../util/handler-contracts.js";
import { wholeRecordName } from "../../util/request-record.js";
import { routePathTokens } from "../../util/route-path.js";
import {
  routedParamBindings,
  routedParamSource,
  routeFormBody,
} from "../../util/routed-handler.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import { handlerWrites, validateHandlerEffectVocabulary } from "./body-effect-vocabulary.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { isBadIfLetSource } from "./optional-binding-checks.js";

/** Visit every workflow statement in `stmts`, descending into the nested
 *  bodies of `for-each` / `if-let` so a mutation buried in a branch is seen.
 *  Rides `walkWorkflowStmtsDeep` — the hand-rolled twin it replaces named the
 *  two nesting kinds inline, which is exactly the copy that goes stale the day
 *  a third one lands. */
function forEachStmtDeep(stmts: WorkflowStmtIR[], fn: (s: WorkflowStmtIR) => void): void {
  for (const s of stmts) walkWorkflowStmtsDeep(s, fn);
}

/** The distinct set of aggregates a handler body touches — every aggregate it
 *  loads, creates, mutates, or iterates.  A `commandHandler` may touch at most
 *  one (else it must be a `workflow`). */
function aggregatesTouched(h: CommandHandlerIR | QueryHandlerIR): Set<string> {
  const aggs = new Set<string>();
  for (const s of h.savesAtExit) aggs.add(s.aggName);
  forEachStmtDeep(h.statements, (s) => {
    switch (s.kind) {
      case "factory-let":
      case "repo-let":
      case "repo-run":
      case "op-call":
      case "repo-delete":
      case "if-let":
      case "history-let":
      case "event-stream-let":
        aggs.add(s.aggName);
        break;
      // A loop over no rows binds no aggregate: `loom.workflow-foreach-source`
      // names that mistake.
      case "for-each":
        if (s.varAggName !== "Unknown") aggs.add(s.varAggName);
        break;
      // A `match` arm that binds an aggregate variant touches that aggregate.
      case "variant-match":
        for (const arm of s.arms) {
          if (arm.varType.kind === "entity" && arm.savesInArm.length > 0) {
            for (const save of arm.savesInArm) aggs.add(save.aggName);
          }
        }
        break;
      // The kinds that name no aggregate: the two guards, a pure `let`, an
      // own-state write, an event, a resource call, a domain-service call
      // (whose aggregates are reached through its argument expressions, not a
      // statement field), an `if` (whose branches are visited on their own)
      // and an `as tenant` block (whose row is a binding the body already
      // loaded, and whose body is visited on its own).  Named rather than left
      // to a fall-through so a new `WorkflowStmtIR` kind that DOES carry one is
      // a `tsc` error here.
      case "precondition":
      case "requires":
      case "expr-let":
      case "instance-let":
      case "projection-let":
      case "assign":
      case "emit":
      case "resource-call":
      case "domain-service-call":
      case "not-found":
      case "fail":
      case "if":
      case "send":
      case "with-user":
      case "with-tenant":
        break;
      default: {
        const _exhaustive: never = s;
        void _exhaustive;
      }
    }
  });
  // A loop over no row list, or a read of no aggregate, lowers with a
  // placeholder name; its own check reports it.
  aggs.delete("");
  aggs.delete("Unknown");
  return aggs;
}

/** Per-context: the layering contracts on the two explicit handler kinds
 *  (unfoldable-api-derivation.md, Layer 3 — "why three handler kinds"):
 *    - `loom.query-handler-saves` — a `queryHandler` must not mutate/save.
 *    - `loom.command-handler-multi-aggregate` — a `commandHandler` may touch
 *      only ONE aggregate; a cross-aggregate orchestration must be a workflow.
 *    - `loom.iflet-bad-source` — an `if let` source must be an optional read
 *      (`Repo.find(<Criterion>)`, `findById`, `findBy`, a declared optional
 *      find) or an optional binding, the forms every backend renders.
 */
export function validateApplicationHandlers(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const handlerKinds: [readonly (CommandHandlerIR | QueryHandlerIR)[], string][] = [
    [ctx.commandHandlers ?? [], "commandHandler"],
    [ctx.queryHandlers ?? [], "queryHandler"],
  ];
  for (const [handlers, kind] of handlerKinds) {
    for (const h of handlers) {
      forEachStmtDeep(h.statements, (s) => {
        // An `if let` source the lowerer recognised as no optional read has
        // no repository read to render — every backend would emit a call on
        // an empty receiver.
        if (s.kind === "if-let" && isBadIfLetSource(s)) {
          diags.push({
            severity: "error",
            code: "loom.iflet-bad-source",
            message: diagMessage("loom.iflet-bad-source#handler", {
              kind,
              name: h.name,
              var: s.var,
            }),
            source: `${ctx.name}/${h.name}`,
            origin: ctx.origin,
          });
        }
      });
    }
  }
  // `loom.query-handler-saves` and `loom.workflow-mutation-unsaved`: each body
  // against its position's effect vocabulary.
  validateHandlerEffectVocabulary(ctx, diags);
  for (const c of ctx.commandHandlers ?? []) {
    // Extern: no DSL body, so the single-aggregate gate has nothing to count.
    if (c.extern) continue;
    const touched = aggregatesTouched(c);
    if (touched.size > 1) {
      diags.push({
        severity: "error",
        code: "loom.command-handler-multi-aggregate",
        message: diagMessage("loom.command-handler-multi-aggregate", {
          name: ctx.name,
          cName: c.name,
          size: touched.size,
          touched: [...touched].sort().join(", "),
        }),
        source: `${ctx.name}/${c.name}`,
        origin: ctx.origin,
      });
    }
  }
}

/** HTTP methods that denote a READ position — a route that only retrieves.
 *  Loom's `HttpMethod` grammar admits GET|POST|PUT|PATCH|DELETE, so GET is the
 *  sole read verb.  A read route may reach the repository's read-only face only;
 *  binding it to a writing handler is the transport-level twin of the
 *  `reading`-tier `loom.domain-service-no-repo-write` gate
 *  (read-path-architecture.md, "The read-only setting" →
 *  `loom.read-context-repo-write`). */
const READ_ROUTE_METHODS = new Set(["GET"]);

const isReadRoute = (route: RouteIR): boolean => READ_ROUTE_METHODS.has(route.method.toUpperCase());

/** `loom.route-get-command`: browsers, proxies and crawlers repeat a GET at
 *  will, so it reads.  A handler that is seen to write is
 *  `loom.read-context-repo-write`'s. */
function refuseReadRouteCommand(
  api: ApiIR,
  route: RouteIR,
  command: string,
  source: string,
  diags: LoomDiagnostic[],
): void {
  diags.push({
    severity: "error",
    code: "loom.route-get-command",
    message: diagMessage("loom.route-get-command", {
      name: api.name,
      path: route.path,
      command: `${routeContext(route)}.${command}`,
    }),
    source,
  });
}

/** Whole-model: every `route` target must resolve to a `commandHandler`
 *  or `queryHandler` member in the named context
 *  (`loom.route-handler-unresolved`).  The route's context is a real Langium
 *  cross-ref (already resolved), but a `->` route's handler segment is a plain
 *  name the linker doesn't chase, so it's checked here.
 *
 *  Also gates `loom.read-context-repo-write` (read-path-architecture.md): a
 *  READ-method route (GET/HEAD) may not target a handler on the WRITE face — a
 *  mutating `commandHandler`.  This generalises the
 *  shipped `reading`-tier read-only setting (`domain-service-no-repo-write`) and
 *  the `queryHandler` read-only gate (`query-handler-saves`) to the remaining
 *  read position — the api read route — so a read structurally cannot save. */
export function validateRoutes(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const c of allContexts(loom)) ctxByName.set(c.name, c);
  for (const sys of loom.systems) {
    for (const api of sys.apis) {
      for (const route of api.routes ?? []) {
        const label = `${route.method} ${route.path}`;
        const context = routeContext(route);
        const ctx = ctxByName.get(context);
        if (!ctx) {
          diags.push({
            severity: "error",
            code: "loom.route-handler-unresolved",
            message: diagMessage("loom.route-handler-unresolved#api-route-targets-context", {
              name: api.name,
              label,
              context,
            }),
            source: `${sys.name}/${api.name}`,
          });
          continue;
        }
        if (route.binding.kind === "send") {
          const ok = validateSendRoute(ctx, route, label, `${sys.name}/${api.name}`, diags);
          if (!ok) continue;
          // The workflow's command route answers a positional start's route.
          if (startedWorkflow(route, ctx)) {
            if (isReadRoute(route))
              refuseReadRouteCommand(
                api,
                route,
                route.binding.record,
                `${sys.name}/${api.name}`,
                diags,
              );
            continue;
          }
        }
        const routed = routeHandler(route, ctx);
        if (routed && route.binding.kind === "send" && route.binding.reply.length > 0)
          validateRouteReply(
            ctx,
            route,
            routed.handler,
            REDIRECT_STATUSES.has(api.routeStatuses[route.binding.record] ?? 0),
            label,
            `${sys.name}/${api.name}`,
            diags,
          );
        if (!routed) {
          diags.push({
            severity: "error",
            code: "loom.route-handler-unresolved",
            message: diagMessage("loom.route-handler-unresolved#api-route-targets-but-context", {
              name: api.name,
              label,
              context,
              handler: routeHandlerName(route, ctx) ?? "",
            }),
            source: `${sys.name}/${api.name}`,
          });
          continue;
        }
        validateRouteRecordParams(
          ctx,
          route,
          routed.handler,
          label,
          `${sys.name}/${api.name}`,
          diags,
        );
        if (route.binding.kind === "handler") {
          // Every placeholder binds a handler parameter, or a field of the
          // request record it takes; an unbound one would be sent literally.
          const names = new Set<string>();
          for (const p of routed.handler.params) {
            names.add(p.name);
            for (const f of requestRecordFor(p.type, ctx)?.fields ?? []) names.add(f.name);
          }
          for (const placeholder of routePathTokens(route.path))
            if (!names.has(placeholder))
              diags.push({
                severity: "error",
                code: "loom.route-send-placeholder",
                message: diagMessage("loom.route-send-placeholder#handler", {
                  label,
                  handler: routed.handler.name,
                  placeholder,
                }),
                source: `${sys.name}/${api.name}`,
              });
        }
        // `loom.read-context-repo-write` — a READ-method route may only reach the
        // read-only face (a `queryHandler`).  A mutating `commandHandler` is the
        // WRITE face, so a GET/HEAD bound to one lets a
        // read save — exactly what the `reading`-tier gate forbids in a service
        // body, generalised here to the transport edge.
        if (isReadRoute(route)) {
          const cmd = routed.kind === "command" ? routed.handler : undefined;
          if (cmd && !cmd.extern && handlerWrites(ctx, cmd)) {
            diags.push({
              severity: "error",
              code: "loom.read-context-repo-write",
              message: diagMessage("loom.read-context-repo-write", {
                name: api.name,
                label,
                method: route.method,
                context,
                handler: cmd.name,
              }),
              source: `${sys.name}/${api.name}`,
            });
          } else if (cmd)
            refuseReadRouteCommand(api, route, cmd.name, `${sys.name}/${api.name}`, diags);
        }
      }
    }
  }
}

function unwrapped(t: TypeIR): TypeIR {
  if (t.kind === "array") return unwrapped(t.element);
  return t.kind === "optional" ? unwrapped(t.inner) : t;
}

/** A record a request body cannot spell: an aggregate's or part's response
 *  projection (the server's answer, whose `id` and nested parts no request
 *  contract carries), or a record with another record as a field. */
function isNestedResponse(ctx: BoundedContextIR, name: string): boolean {
  const record = ctx.payloads.find((p) => p.name === name);
  if (!record) return false;
  const owner = record.kind === "response" ? name.replace(/Response$/, "") : name;
  const projects =
    owner !== name &&
    ctx.aggregates.some((a) => a.name === owner || a.parts.some((p) => p.name === owner));
  return projects || record.fields.some((f) => unwrapped(f.type).kind === "entity");
}

/** The value object `t` is, or lists. */
function valueObjectName(t: TypeIR): string | undefined {
  const inner = unwrapped(t);
  return inner.kind === "valueobject" ? inner.name : undefined;
}

/** `loom.route-param-undecodable` — a route reads a whole record off its JSON
 *  body.  It refuses an event (a public body would forge a fact the system
 *  raises), a union arm no body can rebuild, a response projection or nested
 *  record, a record or value object bound anywhere but the body, which carries
 *  text, and a list bound to a path placeholder, which holds one value. */
function validateRouteRecordParams(
  ctx: BoundedContextIR,
  route: RouteIR,
  handler: CommandHandlerIR | QueryHandlerIR,
  label: string,
  source: string,
  diags: LoomDiagnostic[],
): void {
  for (const binding of routedParamBindings(route, handler, ctx)) {
    // Field by field: a `command` / `query` record's fields are its slots.
    for (const slot of binding.slots) {
      const push = (message: string): void => {
        diags.push({
          severity: "error",
          code: "loom.route-param-undecodable",
          message,
          source,
        });
      };
      // A placeholder is one path segment, so it holds one value.
      const bare = slot.type.kind === "optional" ? slot.type.inner : slot.type;
      if (slot.source === "path" && bare.kind === "array") {
        push(
          diagMessage("loom.route-param-undecodable#path-list", {
            label,
            handler: handler.name,
            field: slot.name,
          }),
        );
        continue;
      }
      // A path or query value is text: it cannot carry a value object, alone
      // or in a list.
      const valueObject = valueObjectName(slot.type);
      if (valueObject !== undefined && (slot.source === "path" || slot.source === "query")) {
        push(
          diagMessage("loom.route-param-undecodable#value-object", {
            label,
            handler: handler.name,
            param: slot.name,
            record: valueObject,
            from: slot.source,
          }),
        );
        continue;
      }
      const name = wholeRecordName(slot.type, ctx);
      if (name === undefined) continue;
      const variants = ctx.payloads.find((p) => p.name === name)?.variants ?? [];
      const event =
        ctx.events.some((e) => e.name === name) ||
        variants.some((v) => v.kind === "entity" && v.declKind === "event");
      const arm = variants.find((v) => {
        const bare = unwrapped(v);
        if (bare.kind !== "entity") return false;
        return (
          bare !== v ||
          bare.declKind === "aggregate" ||
          bare.declKind === "part" ||
          !!ctx.payloads.find((p) => p.name === bare.name)?.variants
        );
      });
      const nested = [name, ...variants.flatMap((v) => (v.kind === "entity" ? [v.name] : []))].find(
        (n) => isNestedResponse(ctx, n),
      );
      if (event)
        push(
          diagMessage("loom.route-param-undecodable#event", {
            label,
            handler: handler.name,
            param: binding.param.name,
            record: name,
          }),
        );
      else if (arm)
        push(
          diagMessage("loom.route-param-undecodable#variant", {
            label,
            handler: handler.name,
            param: binding.param.name,
            record: name,
            variant: variantTag(arm),
          }),
        );
      else if (nested !== undefined)
        push(
          diagMessage("loom.route-param-undecodable#nested", {
            label,
            handler: handler.name,
            param: binding.param.name,
            record: name,
            nested,
          }),
        );
      else if (slot.source !== "body")
        push(
          diagMessage("loom.route-param-undecodable#source", {
            label,
            handler: handler.name,
            param: binding.param.name,
            record: name,
            from: slot.source,
          }),
        );
    }
  }
}

/** An api's `httpStatus <Name> -> <code>` lines.  `<Name>` is an error the api
 *  can answer (a declared `error` record or a stdlib error) — any status — or a
 *  command record one of its routes sends, which may only declare the success
 *  status `201`.  Any other name matches nothing the api answers. */
export function validateApiHttpStatuses(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const errorRecords = new Set<string>();
  for (const c of allContexts(loom))
    for (const p of c.payloads) if (p.kind === "error") errorRecords.add(p.name);
  for (const sys of loom.systems) {
    for (const api of sys.apis) {
      const source = `${sys.name}/${api.name}`;
      for (const [name, code] of Object.entries(api.routeStatuses)) {
        if (code === ROUTE_CREATED_STATUS) continue;
        if (REDIRECT_STATUSES.has(code)) {
          // A redirect names its target: every route sending the record
          // answers a `Location` header from its reply block.
          for (const route of api.routes) {
            if (route.binding.kind !== "send" || route.binding.record !== name) continue;
            const located = route.binding.reply.some(
              (b) => b.target === "header" && b.header.toLowerCase() === "location",
            );
            if (!located)
              diags.push({
                severity: "error",
                code: "loom.api-status-command-code",
                message: diagMessage("loom.api-status-command-code#redirect-location", {
                  name: api.name,
                  record: name,
                  code,
                  label: `${route.method} ${route.path}`,
                }),
                source,
              });
          }
          continue;
        }
        diags.push({
          severity: "error",
          code: "loom.api-status-command-code",
          message: diagMessage("loom.api-status-command-code", {
            name: api.name,
            record: name,
            code,
            created: ROUTE_CREATED_STATUS,
          }),
          source,
        });
      }
      for (const [name, code] of Object.entries(api.errorStatuses)) {
        if (errorRecords.has(name) || isStdlibError(name)) {
          if (code < 400 || code > 599)
            diags.push({
              severity: "error",
              code: "loom.api-status-error-code",
              message: diagMessage("loom.api-status-error-code", {
                name: api.name,
                record: name,
                code,
              }),
              source,
            });
          continue;
        }
        diags.push({
          severity: "error",
          code: "loom.api-status-unknown",
          message: diagMessage("loom.api-status-unknown", { name: api.name, record: name }),
          source,
        });
      }
    }
  }
}

/** The redirect statuses a route may answer (no 304: caching is the runtime's
 *  ETag). */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** A deployable's `origins:` entries: each an `http(s)://host[:port]` origin,
 *  with no path, query or fragment. */
export function validateDeployableOrigins(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems)
    for (const d of sys.deployables)
      for (const origin of d.origins ?? [])
        if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(origin))
          diags.push({
            severity: "error",
            code: "loom.deployable-origin",
            message: diagMessage("loom.deployable-origin", { name: d.name, origin }),
            source: `${sys.name}/${d.name}`,
          });
}

/** The `send <Ctx>.<Record>` checks.  The record must be a `command` or
 *  `query` record of the route's context, caught by exactly one
 *  `commandHandler` / `queryHandler` (`handlersOf`), or a workflow's implicit
 *  `Start<W>` sent at `POST /workflows/<w>`, which that workflow's command
 *  route answers; any other workflow `create` catcher is not routable.  Every path placeholder names a record field,
 *  since path, query string and body bind to fields by name.  A binding block
 *  names record fields, binds the raw body (at most once, to a `bytes` field,
 *  on a method with a body, and then no field rides a JSON body) or a header
 *  (to a `string` field).  Answers
 *  whether the route resolved to a handler. */
const BODYLESS = new Set(["GET", "DELETE", "HEAD"]);

/** A value one text segment carries: a scalar, an id or an enum member, and,
 *  where the part may be absent (a query or form field), its optional.  Not
 *  a list, a record, `bytes` or `money`. */
function isWireScalar(t: TypeIR, absentOk: boolean): boolean {
  if (t.kind === "optional") return absentOk && isWireScalar(t.inner, false);
  if (t.kind === "id" || t.kind === "enum") return true;
  return t.kind === "primitive" && !bytesType(t) && t.name !== "money" && t.name !== "json";
}

function isText(t: TypeIR): boolean {
  const inner = t.kind === "optional" ? t.inner : t;
  return inner.kind === "primitive" && inner.name === "string";
}

function validateSendRoute(
  ctx: BoundedContextIR,
  route: RouteIR,
  label: string,
  source: string,
  diags: LoomDiagnostic[],
): boolean {
  if (route.binding.kind !== "send") return true;
  const send = route.binding;
  const record = send.record;
  const decl = sentRecord(ctx, record);
  if (!decl) {
    diags.push({
      severity: "error",
      code: "loom.route-send-record",
      message: diagMessage("loom.route-send-record", { label, record, context: ctx.name }),
      source,
    });
    return false;
  }
  const fields = new Set(decl.fields.map((f) => f.name));
  const pathBound = new Set(
    send.binds.filter((b) => b.source === "path").map((b) => (b as { wire: string }).wire),
  );
  const tokens = routePathTokens(route.path);
  for (const placeholder of tokens) {
    if (!fields.has(placeholder) && !pathBound.has(placeholder))
      diags.push({
        severity: "error",
        code: "loom.route-send-placeholder",
        message: diagMessage("loom.route-send-placeholder", { label, record, placeholder }),
        source,
      });
  }
  const err = (message: string): void => {
    diags.push({ severity: "error", code: "loom.route-send-binding", message, source });
  };
  const bodyless = BODYLESS.has(route.method.toUpperCase());
  const wireSeen = new Set<string>();
  let rawBodies = 0;
  for (const b of send.binds) {
    const field = decl.fields.find((f) => f.name === b.field);
    if (!field) {
      err(diagMessage("loom.route-send-binding#unknown-field", { label, record, field: b.field }));
      continue;
    }
    // A field named like a placeholder is already bound by it.
    if (b.source !== "path" && tokens.includes(b.field))
      err(diagMessage("loom.route-send-binding#path-field", { label, field: b.field }));
    if (b.source === "raw-body") {
      rawBodies++;
      if (!bytesType(field.type))
        err(
          diagMessage("loom.route-send-binding#raw-body-type", { label, record, field: b.field }),
        );
      continue;
    }
    const where = `${b.source} "${b.wire}"`;
    const key = `${b.source === "header" ? "header" : b.source === "path" ? "path" : b.source === "query" ? "query" : "form"}:${b.source === "header" ? b.wire.toLowerCase() : b.wire}`;
    if (wireSeen.has(key)) err(diagMessage("loom.route-send-binding#wire-twice", { label, where }));
    wireSeen.add(key);
    switch (b.source) {
      case "header":
        if (RESERVED_WIRE_HEADERS.has(b.wire.toLowerCase()))
          err(
            diagMessage("loom.route-send-binding#runtime-header", {
              label,
              field: b.field,
              header: b.wire,
            }),
          );
        else if (!isText(field.type))
          err(
            diagMessage("loom.route-send-binding#header-type", {
              label,
              record,
              field: b.field,
              header: b.wire,
            }),
          );
        break;
      case "path":
        if (!tokens.includes(b.wire))
          err(
            diagMessage("loom.route-send-binding#path-missing", {
              label,
              field: b.field,
              wire: b.wire,
            }),
          );
        if (!isWireScalar(field.type, false))
          err(
            diagMessage("loom.route-send-binding#scalar-type", {
              label,
              record,
              field: b.field,
              where,
            }),
          );
        break;
      case "query":
      case "form":
        if (!isWireScalar(field.type, true))
          err(
            diagMessage("loom.route-send-binding#scalar-type", {
              label,
              record,
              field: b.field,
              where,
            }),
          );
        break;
      case "part": {
        const inner = field.type.kind === "optional" ? field.type.inner : field.type;
        if (!bytesType(inner) && !isText(field.type))
          err(
            diagMessage("loom.route-send-binding#part-type", {
              label,
              record,
              field: b.field,
              wire: b.wire,
            }),
          );
        break;
      }
    }
    if ((b.source === "form" || b.source === "part") && bodyless)
      err(
        diagMessage("loom.route-send-binding#form-method", { label, method: route.method, where }),
      );
  }
  if (rawBodies > 1) err(diagMessage("loom.route-send-binding#raw-body-twice", { label, record }));
  const form = routeFormBody(route);
  if (rawBodies > 0 && form) err(diagMessage("loom.route-send-binding#raw-body-form", { label }));
  if (rawBodies > 0 || form) {
    // The body is the bound field's bytes, or a form: no field rides JSON.
    if (rawBodies > 0 && bodyless)
      err(diagMessage("loom.route-send-binding#raw-body-method", { label, method: route.method }));
    else if (!bodyless) {
      const jsonFields = decl.fields
        .filter((f) => routedParamSource(f.name, route, false) === "body")
        .map((f) => f.name);
      if (jsonFields.length > 0)
        err(
          form
            ? diagMessage("loom.route-send-binding#form-json-field", {
                label,
                record,
                fields: jsonFields.join("', '"),
              })
            : diagMessage("loom.route-send-binding#raw-body-json-field", {
                label,
                record,
                fields: jsonFields.join("', '"),
              }),
        );
    }
  }
  const catchers = handlersOf(ctx, record);
  if (catchers.length === 0) {
    diags.push({
      severity: "error",
      code: "loom.route-send-handler",
      message: diagMessage("loom.route-send-handler#none", { label, record, kind: decl.kind }),
      source,
    });
    return false;
  }
  if (catchers.length > 1) {
    diags.push({
      severity: "error",
      code: "loom.route-send-handler",
      message: diagMessage("loom.route-send-handler#several", {
        label,
        record,
        handlers: catchers.map((c) => c.handler.name).join("', '"),
      }),
      source,
    });
    return false;
  }
  return true;
}

/** `loom.api-unserved` (eval item #29): an `api` no backend deployable lists in
 *  its `serves:`.  Nothing mounts its explicit routes and nothing pins its
 *  contract, so the declaration is dead — and before this it was silent
 *  (`0 error(s), 0 warning(s)`), which reads as "served".  A WARNING: the model
 *  still generates, it just does not do what the declaration suggests.
 *
 *  IR-level, not beside `checkDeployableServes`: top-level `api` / `deployable`
 *  declarations from sibling files fold into the one system at lowering, so
 *  only the lowered system knows every `serves:` list.  Two cases stay quiet:
 *  a system with no deployables at all (a domain-only model serves nothing on
 *  purpose), and an api a `resource { kind: api, use: … }` binds — that one
 *  already raises the `loom.resource-api-unserved` ERROR. */
export function validateUnservedApis(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  if (sys.deployables.length === 0) return;
  const served = new Set(
    sys.deployables.filter((d) => !descriptorFor(d.platform).isFrontend).flatMap((d) => d.serves),
  );
  const resourceBound = new Set(sys.dataSources.map((r) => r.apiName).filter(Boolean));
  const backends = sys.deployables
    .filter((d) => !descriptorFor(d.platform).isFrontend)
    .map((d) => `'${d.name}'`);
  for (const api of sys.apis) {
    if (served.has(api.name) || resourceBound.has(api.name)) continue;
    // A surfaceless api is already refused (`loom.api-no-surface`).
    if (!api.sourceModule && api.routes.length === 0) continue;
    diags.push({
      severity: "warning",
      code: "loom.api-unserved",
      message: diagMessage("loom.api-unserved", {
        name: api.name,
        backends: backends.length > 0 ? backends.join(", ") : "(none declared)",
      }),
      source: `${sys.name}/${api.name}`,
    });
  }
}

/** `loom.serves-context-unhosted`: a backend deployable `serves:` an api with a
 *  route to a context it does not host, so that route is never mounted.  One api
 *  belongs to the deployable that hosts every context it reaches; the routes
 *  `routes(of: S)` wrote count like written ones.  One diagnostic per unhosted
 *  context: hosting the context is the one fix, however many of its routes the
 *  api declares.  IR-level for the same reason as `validateUnservedApis`. */
export function validateServedApiContexts(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const d of sys.deployables) {
    if (descriptorFor(d.platform).isFrontend) continue;
    const hosted = new Set(d.contextNames);
    for (const apiName of d.serves) {
      const api = sys.apis.find((a) => a.name === apiName);
      if (!api) continue;
      const unhosted = new Map<string, string[]>();
      for (const route of api.routes) {
        const context = routeContext(route);
        if (hosted.has(context)) continue;
        const labels = unhosted.get(context) ?? [];
        labels.push(`'${route.method} ${route.path}'`);
        unhosted.set(context, labels);
      }
      for (const [context, labels] of unhosted)
        diags.push({
          severity: "error",
          code: "loom.serves-context-unhosted",
          message: diagMessage("loom.serves-context-unhosted", {
            name: d.name,
            apiName: api.name,
            labels: labels.join(", "),
            plural: labels.length > 1,
            context,
          }),
          source: `${sys.name}/${d.name}`,
        });
    }
  }
}

/** The method and path a route is mounted at; path parameters compare by
 *  position, since `/orders/{id}` and `/orders/{orderId}` are one mount. */
function mountKey(route: { method: string; path: string }): string {
  return `${route.method.toUpperCase()} ${route.path.replace(/\{[^}]*\}/g, "{}")}`;
}

/** The handler a route reaches, or its context and path when no one handler
 *  catches the record it sends. */
function routeTarget(route: RouteIR, contexts: ReadonlyMap<string, BoundedContextIR>): string {
  const ctx = contexts.get(routeContext(route));
  return (ctx && routeHandlerName(route, ctx)) ?? `${routeContext(route)}:${route.path}`;
}

/** The operation a route publishes: its operationId and what it reaches. */
interface ServedOperation {
  readonly id: string;
  readonly context: string;
  /** `'Sales.SettleOrder'`, or `the start of workflow 'Sales.Settling'`. */
  readonly reaches: string;
  readonly starts: boolean;
}

function servedOperation(route: RouteIR, ctx: BoundedContextIR): ServedOperation | undefined {
  const b = route.binding;
  const own = startedWorkflow(route, ctx);
  // The workflow's own route is named by the record it sends; a start routed
  // anywhere else by its workflow, as `routeHandlerName` answers.
  const name = own && b.kind === "send" ? b.record : routeHandlerName(route, ctx);
  if (name === undefined) return undefined;
  const started = own ?? routedStart(route, ctx)?.workflow;
  return {
    id: camelId(opHandler(name)),
    context: ctx.name,
    reaches: own
      ? `workflow '${ctx.name}.${own.name}' at its own path`
      : started
        ? `the start of workflow '${ctx.name}.${started.name}'`
        : `'${ctx.name}.${name}'`,
    starts: started !== undefined,
  };
}

/** Same-named handlers of two hosted contexts: `loom.hosted-type-name-collision`
 *  reports the names. */
const namesakeHandlers = (a: ServedOperation, b: ServedOperation): boolean =>
  !a.starts && !b.starts && a.context !== b.context;

/** `loom.route-path-builtin`: a route of a served api at a path the deployable
 *  serves itself.  Under the api's base (the session routes, the live stream, the
 *  file store) it is never reached; the names beside it (`/health`)
 *  are reserved. */
export function validateRouteBuiltinPaths(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const all = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const d of sys.deployables) {
    if (descriptorFor(d.platform).isFrontend) continue;
    const contexts = all.filter((c) => d.contextNames.includes(c.name));
    const builtin = new Set(
      httpEntries(entrySurface({ deployable: d, contexts, sys }))
        .filter((e) => e.role !== "api")
        .map((e) => mountKey(e.trigger)),
    );
    for (const api of sys.apis) {
      if (!d.serves.includes(api.name)) continue;
      for (const route of api.routes) {
        const under = builtin.has(mountKey({ ...route, path: `${API_BASE_PATH}${route.path}` }));
        if (!under && !builtin.has(mountKey(route))) continue;
        diags.push({
          severity: "error",
          code: "loom.route-path-builtin",
          message: under
            ? diagMessage("loom.route-path-builtin", {
                method: route.method,
                path: route.path,
                deployable: d.name,
              })
            : diagMessage("loom.route-path-builtin#beside", {
                method: route.method,
                path: route.path,
                deployable: d.name,
              }),
          source: `${sys.name}/${api.name}`,
        });
      }
    }
  }
}

/** `loom.serves-route-duplicate`: a backend deployable mounts every route of
 *  the apis it serves on one router, so two routes with the same method and
 *  path — two apis scaffolding the same subdomain, or one api declaring a
 *  route twice — would mount twice and clobber each other's generated files.
 *  One diagnostic per pair of apis, naming every shared route.  Two routes to
 *  same-named handlers of two hosted contexts are left to
 *  `loom.hosted-type-name-collision`, which reports the clashing names: renaming
 *  them renames the scaffolded routes too. */
export function validateServedRouteDuplicates(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const contexts = new Map(sys.subdomains.flatMap((sd) => sd.contexts).map((c) => [c.name, c]));
  for (const d of sys.deployables) {
    if (descriptorFor(d.platform).isFrontend) continue;
    const owner = new Map<string, { api: string; context: string; handler: string }>();
    // The served document names an operation by the handler its route reaches
    // (a workflow's own route by the record its create catches), so one handler behind
    // two routes, or a handler named like a start, publishes one operationId twice.
    const operations = new Map<string, ServedOperation & { mount: string; label: string }>();
    const shared = new Map<string, { first: string; second: string; labels: string[] }>();
    for (const apiName of new Set(d.serves)) {
      const api = sys.apis.find((a) => a.name === apiName);
      if (!api) continue;
      for (const route of api.routes) {
        const key = mountKey(route);
        const mount = {
          api: api.name,
          context: routeContext(route),
          handler: routeTarget(route, contexts),
        };
        const seen = owner.get(key);
        const ctx = contexts.get(mount.context);
        const operation = ctx && servedOperation(route, ctx);
        if (operation) {
          const label = `${route.method} ${route.path}`;
          const first = operations.get(operation.id);
          if (first === undefined)
            operations.set(operation.id, { ...operation, mount: key, label });
          else if (first.mount !== key && !namesakeHandlers(first, operation)) {
            diags.push({
              severity: "error",
              code: "loom.route-operation-duplicate",
              message:
                first.reaches === operation.reaches
                  ? diagMessage("loom.route-operation-duplicate", {
                      name: d.name,
                      first: first.label,
                      second: label,
                      handler: operation.reaches,
                      operationId: operation.id,
                    })
                  : diagMessage("loom.route-operation-duplicate#start", {
                      name: d.name,
                      first: first.label,
                      second: label,
                      handler: operation.reaches,
                      operationId: operation.id,
                      other: first.reaches,
                    }),
              source: `${sys.name}/${d.name}`,
            });
          }
        }
        if (seen === undefined) {
          owner.set(key, mount);
          continue;
        }
        if (seen.context !== mount.context && seen.handler === mount.handler) continue;
        const first = seen.api;
        const pair = `${first}/${api.name}`;
        const entry = shared.get(pair) ?? { first, second: api.name, labels: [] };
        entry.labels.push(`'${route.method} ${route.path}'`);
        shared.set(pair, entry);
      }
    }
    for (const { first, second, labels } of shared.values()) {
      const plural = labels.length > 1;
      diags.push({
        severity: "error",
        code: "loom.serves-route-duplicate",
        message:
          first === second
            ? diagMessage("loom.serves-route-duplicate#same", {
                name: d.name,
                first,
                labels: labels.join(", "),
                plural,
              })
            : diagMessage("loom.serves-route-duplicate", {
                name: d.name,
                first,
                second,
                labels: labels.join(", "),
                plural,
              }),
        source: `${sys.name}/${d.name}`,
      });
    }
  }
}

/** An RFC 6838 media type, `type/subtype`, with no parameters: a `string`
 *  body gets `; charset=utf-8` from the runtime. */
const MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

/** An HTTP header name (an RFC 9110 token). */
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** A route's `reply { … }` block.  It maps fields of the handler's declared
 *  result record: one may be the raw body (a `bytes` or `string` field, with a
 *  media type), any scalar may be a response header, and a `string` the
 *  attachment's file name.  A raw body leaves no JSON to carry the others, so
 *  then every field is bound. */
function validateRouteReply(
  ctx: BoundedContextIR,
  route: RouteIR,
  h: { name: string; returnType?: TypeIR },
  /** The route answers a redirect: it has no body, so every field is a header. */
  redirect: boolean,
  label: string,
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (route.binding.kind !== "send") return;
  const replyErr = (message: string): void => {
    diags.push({ severity: "error", code: "loom.route-reply", message, source });
  };
  const t = h.returnType;
  const record =
    t?.kind === "entity" && (t.declKind === "response" || t.declKind === "payload")
      ? ctx.payloads.find((p) => p.name === t.name && !p.variants)
      : undefined;
  if (!record) {
    replyErr(diagMessage("loom.route-reply#no-record", { label, handler: h.name }));
    return;
  }
  const seenFields = new Set<string>();
  const seenHeaders = new Set<string>();
  let rawBodies = 0;
  let attachments = 0;
  for (const b of route.binding.reply) {
    const field = record.fields.find((f) => f.name === b.field);
    if (!field) {
      replyErr(
        diagMessage("loom.route-reply#unknown-field", {
          label,
          record: record.name,
          field: b.field,
        }),
      );
      continue;
    }
    if (seenFields.has(b.field))
      replyErr(diagMessage("loom.route-reply#field-twice", { label, field: b.field }));
    seenFields.add(b.field);
    switch (b.target) {
      case "raw-body":
        rawBodies++;
        if (!MEDIA_TYPE.test(b.mediaType))
          replyErr(diagMessage("loom.route-reply#media-type", { label, mediaType: b.mediaType }));
        if (
          !bytesType(field.type) &&
          !(field.type.kind === "primitive" && field.type.name === "string")
        )
          replyErr(
            diagMessage("loom.route-reply#raw-body-type", {
              label,
              record: record.name,
              field: b.field,
            }),
          );
        break;
      case "header": {
        const lower = b.header.toLowerCase();
        if (!HEADER_TOKEN.test(b.header))
          replyErr(diagMessage("loom.route-reply#header-name", { label, header: b.header }));
        else if (RESERVED_WIRE_HEADERS.has(lower))
          replyErr(
            diagMessage("loom.route-reply#runtime-header", {
              label,
              field: b.field,
              header: b.header,
            }),
          );
        if (seenHeaders.has(lower))
          replyErr(diagMessage("loom.route-reply#header-twice", { label, header: b.header }));
        seenHeaders.add(lower);
        if (!isWireScalar(field.type, true))
          replyErr(
            diagMessage("loom.route-reply#header-type", {
              label,
              record: record.name,
              field: b.field,
              header: b.header,
            }),
          );
        break;
      }
      case "attachment":
        attachments++;
        if (!isText(field.type))
          replyErr(
            diagMessage("loom.route-reply#attachment-type", {
              label,
              record: record.name,
              field: b.field,
            }),
          );
        break;
    }
  }
  if (rawBodies > 1) replyErr(diagMessage("loom.route-reply#raw-body-twice", { label }));
  if (attachments > 1) replyErr(diagMessage("loom.route-reply#attachment-twice", { label }));
  if (redirect) {
    const unbound = record.fields
      .filter((f) => {
        const b =
          route.binding.kind === "send"
            ? route.binding.reply.find((x) => x.field === f.name)
            : undefined;
        return b?.target !== "header";
      })
      .map((f) => f.name);
    if (unbound.length > 0)
      replyErr(
        diagMessage("loom.route-reply#redirect-body", {
          label,
          record: record.name,
          fields: unbound.join("', '"),
        }),
      );
  } else if (rawBodies > 0) {
    const unbound = record.fields.filter((f) => !seenFields.has(f.name)).map((f) => f.name);
    if (unbound.length > 0)
      replyErr(
        diagMessage("loom.route-reply#unbound-field", {
          label,
          record: record.name,
          fields: unbound.join("', '"),
        }),
      );
  }
}
