// `loom.event-key-optional` — an event handler finds its row by a value that may
// be absent.
//
// A projection's fold and a workflow's reactor or event-started `create` each
// address one row by its key: the `by <expr>` value, or the event field named
// for the key.  A key is never absent, so an optional value has no row to find.
// A `by` value of a workflow is held to the key's own type, optionality
// included, by `loom.correlation-type-mismatch`.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedLoomModel, EventIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

interface Consumer {
  readonly owner: string;
  readonly label: string;
  readonly event: string;
  readonly param: string;
  readonly by: ExprIR | undefined;
  readonly key: string;
}

export function validateEventKeys(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const contexts = [...allContexts(loom)];
  const everyEvent = contexts.flatMap((c) => c.events);
  for (const ctx of contexts) {
    const eventNamed = (name: string): EventIR | undefined =>
      ctx.events.find((e) => e.name === name) ?? everyEvent.find((e) => e.name === name);
    const report = (c: Consumer, source: string, origin: LoomDiagnostic["origin"]): void => {
      const value = optionalKey(c, eventNamed(c.event));
      if (value === undefined) return;
      diags.push({
        severity: "error",
        code: "loom.event-key-optional",
        message: diagMessage("loom.event-key-optional", {
          owner: c.owner,
          label: c.label,
          value,
          key: c.key,
        }),
        source,
        origin,
      });
    };
    for (const p of ctx.projections) {
      if (p.correlationField === undefined) continue;
      for (const h of p.handlers)
        report(
          {
            owner: `projection '${p.name}'`,
            label: `on(${h.param}: ${h.event})`,
            event: h.event,
            param: h.param,
            by: h.correlation,
            key: p.correlationField,
          },
          `${ctx.name}/${p.name}`,
          p.origin,
        );
    }
    for (const wf of ctx.workflows) {
      const key = wf.correlationField;
      if (key === undefined) continue;
      const owner = `workflow '${wf.name}'`;
      for (const s of wf.subscriptions) {
        if (s.correlation) continue;
        report(
          {
            owner,
            label: `on(${s.param}: ${s.event})`,
            event: s.event,
            param: s.param,
            by: undefined,
            key,
          },
          `${ctx.name}/${wf.name}`,
          wf.origin,
        );
      }
      for (const c of wf.creates) {
        if (c.triggerKind !== "event" || !c.eventRef || c.correlation) continue;
        const param = c.eventBinding ?? "e";
        report(
          {
            owner,
            label: `create(${param}: ${c.eventRef})`,
            event: c.eventRef,
            param,
            by: undefined,
            key,
          },
          `${ctx.name}/${wf.name}`,
          wf.origin,
        );
      }
    }
  }
}

/** The key value as written, when it may be absent. */
function optionalKey(c: Consumer, event: EventIR | undefined): string | undefined {
  if (c.by) {
    const t: TypeIR | undefined = c.by.kind === "member" ? c.by.memberType : undefined;
    return t?.kind === "optional" && c.by.kind === "member"
      ? `${c.param}.${c.by.member}`
      : undefined;
  }
  const field = event?.fields.find((f) => f.name === c.key);
  return field && (field.optional || field.type.kind === "optional")
    ? `${c.param}.${c.key}`
    : undefined;
}
