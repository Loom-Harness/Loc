// The named components a deployable's API contract publishes that no model
// declaration spells: a request or response body, a list or paged carrier, a
// union's success side.  A value object and an enum are components under the
// name the author gave them, in the same flat namespace, so one that takes a
// name of this list would replace the body the routes refer to.  These names
// are public (every client imports them), so nothing can be spelled around:
// the model type is refused (`loom.contract-name-taken`,
// D-RESERVED-GENERATED-NAMES).
//
// The list and what is published cannot differ: `src/system/openapi.ts`
// publishes a derived component only through it, and
// `test/conformance/contract-names-served.test.ts` holds the names the node
// server publishes to it.

import { upperFirst } from "../../util/naming.js";
import type { EnrichedBoundedContextIR, TypeIR } from "../types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../types/projection.js";
import { emitsRestCreate } from "../util/canonical-lifecycle.js";
import { COMPONENT_NAMES, resultComponents } from "../util/component-names.js";
import { projectionQueryParams } from "./projection-params.js";
import { contextOperations, routedPolymorphicRead } from "./repo-polymorphic.js";
import {
  baseRequestComponentName,
  requestComponentNamer,
  requestComponentOwners,
} from "./request-component-names.js";

/** One generated component: its name, and what it is, for a message. */
export interface ContractComponent {
  readonly name: string;
  readonly what: string;
}

/** The events `t` answers: itself, or what its carriers and variants hold. */
function answeredEvents(t: TypeIR | undefined): string[] {
  if (!t) return [];
  if (t.kind === "optional") return answeredEvents(t.inner);
  if (t.kind === "array") return answeredEvents(t.element);
  if (t.kind === "genericInstance") return answeredEvents(t.arg);
  if (t.kind === "union") return t.variants.flatMap(answeredEvents);
  return t.kind === "entity" && t.declKind === "event" ? [t.name] : [];
}

/** Every component a contract over `ctx` — a deployable's merged contexts —
 *  can publish beside the model's own value objects and enums. */
export function contractComponents(ctx: EnrichedBoundedContextIR): ContractComponent[] {
  const out = new Map<string, ContractComponent>();
  const add = (name: string, what: string): void => {
    if (!out.has(name)) out.set(name, { name, what });
  };
  const result = (t: TypeIR | undefined): void => {
    for (const c of resultComponents(t)) add(c.name, c.what);
  };

  add("ProblemDetails", "the body of every error answer");
  add("AuditEntry", "one line of an audit trail");
  add("AuditFieldChange", "one change of an audit trail");
  add("FileRef", "a stored file");
  add("ProvenanceLineage", "the lineage of a provenanced field");
  const requestName = requestComponentNamer(ctx);
  for (const o of requestComponentOwners(ctx)) {
    const what =
      o.kind === "workflow"
        ? `the request body of workflow '${o.workflow}'`
        : `the request body of ${o.aggregate}.${o.kind === "create" ? "create" : o.operation}`;
    add(requestName(o), what);
    add(baseRequestComponentName(o), what);
  }
  for (const agg of ctx.aggregates) {
    if (emitsRestCreate(agg))
      add(COMPONENT_NAMES.createResponse(agg.name), `what creating ${agg.name} answers`);
    if (!agg.isAbstract || routedPolymorphicRead(agg, ctx))
      add(COMPONENT_NAMES.response(agg.name), `the response record of ${agg.name}`);
    if (!agg.isAbstract) add(COMPONENT_NAMES.listResponse(agg.name), `a list of ${agg.name}`);
    if (routedPolymorphicRead(agg, ctx)) {
      add(COMPONENT_NAMES.paged(agg.name), `a page of ${agg.name}`);
      add(COMPONENT_NAMES.pageQuery(agg.name), `the paging parameters of ${agg.name}`);
    }
    for (const p of agg.parts)
      add(COMPONENT_NAMES.response(p.name), `the response record of ${p.name}`);
  }
  for (const wf of ctx.workflows) {
    if (!wf.instanceWireShape) continue;
    add(COMPONENT_NAMES.instanceResponse(wf.name), `an instance of workflow '${wf.name}'`);
    add(COMPONENT_NAMES.instanceListResponse(wf.name), `the instances of workflow '${wf.name}'`);
  }
  for (const p of ctx.projections ?? []) {
    if (!isMaterializedProjection(p) && !isQueryTimeProjection(p)) continue;
    const what = `the read of projection '${p.name}'`;
    add(COMPONENT_NAMES.response(upperFirst(p.name)), what);
    add(
      isMaterializedProjection(p)
        ? COMPONENT_NAMES.listResponse(p.name)
        : COMPONENT_NAMES.row(p.name),
      what,
    );
    if (projectionQueryParams(p, ctx).length > 0)
      add(COMPONENT_NAMES.projectionQuery(p.name), `the parameters of projection '${p.name}'`);
  }
  for (const p of ctx.payloads) {
    if (p.generic) add(p.name, `the ${p.generic.ctor} carrier '${p.name}'`);
    else if (p.kind === "payload" || p.kind === "response")
      add(COMPONENT_NAMES.response(p.name), `the wire form of '${p.name}'`);
  }
  for (const op of contextOperations(ctx)) result(op.responseType);
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) result(h.returnType);
  for (const wf of ctx.workflows) for (const c of wf.creates ?? []) result(c.returnType);
  // An event a handler answers is published as its record.  A response record
  // is listed above from its declaration; an event is listed only when a result
  // names it, so an event nobody answers takes no component name.
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers])
    for (const name of answeredEvents(h.returnType))
      add(COMPONENT_NAMES.response(name), `the wire form of event '${name}'`);
  return [...out.values()];
}
