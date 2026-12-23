// ---------------------------------------------------------------------------
// `loom.mask-value-object-field` — where an `internal` / `secret` value
// object field cannot be honoured.
//
// A value object has no response record, so the live serializers leave such a
// field off its wire by reading the declaration (`forApiRead`).  The places
// below have no way to do that, or would lose the value doing it, and refuse
// the model instead of serving the field:
//
//   - a frozen backend or frontend, which serializes every declared field;
//   - an event, which carries the whole value object to its consumers and
//     its stream, and is what they rebuild it from;
//   - a workflow's state, whose instance read serves the stored row as it is;
//   - a call into another deployable's api, whose request body is the value
//     object itself;
//   - an `internal` field on a value object a client supplies: an aggregate's
//     `internal` field is no part of its create or update input, and a value
//     object is replaced whole, so the client could neither send the field nor
//     keep it.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import { frameworkFacts } from "../../../platform/target-facts.js";
import { createInputFields } from "../../enrich/wire-projection.js";
import type {
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  SystemIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { apiResourceBindings, servedContextsFor } from "../../util/api-resource-binding.js";
import { reachesHiddenValueObjectField } from "../../util/wire-access.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Every type a client supplies a value of in `ctx`, with where it does. */
function clientInputs(ctx: EnrichedBoundedContextIR): { at: string; type: TypeIR }[] {
  const out: { at: string; type: TypeIR }[] = [];
  const params = (at: string, list: readonly { name: string; type: TypeIR }[]) => {
    for (const p of list) out.push({ at: `${at}(${p.name})`, type: p.type });
  };
  for (const agg of ctx.aggregates) {
    for (const f of createInputFields(agg)) out.push({ at: `${agg.name}.${f.name}`, type: f.type });
    for (const op of agg.operations) {
      if (op.visibility === "public") params(`${agg.name}.${op.name}`, op.params);
    }
    for (const c of agg.creates ?? []) params(`${agg.name}.create`, c.params);
  }
  for (const repo of ctx.repositories) {
    for (const find of repo.finds) params(`${repo.name}.${find.name}`, find.params);
  }
  for (const wf of ctx.workflows) {
    params(wf.name, wf.params);
    for (const c of wf.creates) params(wf.name, c.params);
  }
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    params(h.name, h.params);
  }
  return out;
}

export function validateValueObjectAccess(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) checkSystem(sys as SystemIR, diags);
}

function checkSystem(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((s) => s.contexts) as EnrichedBoundedContextIR[];
  const hidden = (ctx: EnrichedBoundedContextIR, t: TypeIR) =>
    reachesHiddenValueObjectField(t, ctx.valueObjects, ctx.payloads);
  const refuse = (source: string, message: string) =>
    diags.push({
      severity: "error",
      code: "loom.mask-value-object-field",
      message,
      source: `${sys.name}/${source}`,
    });

  for (const ctx of contexts) {
    const vos = ctx.valueObjects.filter((v) => hidden(ctx, { kind: "valueobject", name: v.name }));
    if (vos.length === 0) continue;
    const frozen = sys.deployables.find(
      (d) =>
        d.contextNames.includes(ctx.name) &&
        (factsFor(d.platform)?.frozen || frameworkFacts(d.uiFramework)?.frozen),
    );
    if (frozen) {
      for (const vo of vos) {
        refuse(
          `${ctx.name}/${vo.name}`,
          diagMessage("loom.mask-value-object-field#frozen", {
            vo: vo.name,
            deployable: frozen.name,
          }),
        );
      }
    }
    for (const event of ctx.events) {
      for (const f of event.fields) {
        if (!hidden(ctx, f.type)) continue;
        refuse(
          `${ctx.name}/${event.name}.${f.name}`,
          diagMessage("loom.mask-value-object-field#event", {
            event: event.name,
            field: f.name,
          }),
        );
      }
    }
    for (const wf of ctx.workflows) {
      for (const f of wf.stateFields) {
        if (!hidden(ctx, f.type)) continue;
        refuse(
          `${ctx.name}/${wf.name}.${f.name}`,
          diagMessage("loom.mask-value-object-field#workflow-state", {
            workflow: wf.name,
            field: f.name,
          }),
        );
      }
    }
    // Once per value object: the first input naming it.  Create, update and
    // their command records all take the same one.
    const reported = new Set<string>();
    for (const vo of ctx.valueObjects.filter((v) =>
      v.fields.some((f) => f.access === "internal"),
    )) {
      for (const input of clientInputs(ctx)) {
        const reaches = reachesHiddenValueObjectField(
          input.type,
          ctx.valueObjects,
          ctx.payloads,
          (f) => f === vo.fields.find((x) => x.access === "internal"),
        );
        if (!reaches) continue;
        if (!reported.has(input.at)) {
          reported.add(input.at);
          refuse(
            `${ctx.name}/${input.at}`,
            diagMessage("loom.mask-value-object-field#internal-input", { at: input.at }),
          );
        }
        break;
      }
    }
  }
  for (const dep of sys.deployables) {
    for (const binding of apiResourceBindings(dep, sys)) {
      for (const served of servedContextsFor(binding, sys)) {
        const ctx = served as EnrichedBoundedContextIR;
        for (const input of clientInputs(ctx)) {
          if (!hidden(ctx, input.type)) continue;
          refuse(
            `${ctx.name}/${input.at}`,
            diagMessage("loom.mask-value-object-field#api-call", {
              at: input.at,
              deployable: dep.name,
              resource: binding.resource.name,
            }),
          );
        }
      }
    }
  }
}
