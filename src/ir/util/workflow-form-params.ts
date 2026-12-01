// The `WorkflowForm` sites of a ui body whose workflow takes a parameter that
// is a list of `payload` records.

import type { ExprIR, SystemIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

/** True when `t` (optional peeled) is a list of record-shaped `payload`s. */
function isPayloadRecordList(t: TypeIR, payloads: ReadonlySet<string>): boolean {
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind !== "array") return false;
  const el = inner.element.kind === "optional" ? inner.element.inner : inner.element;
  return el.kind === "entity" && el.declKind === "payload" && payloads.has(el.name);
}

/** Every `WorkflowForm { runs: W }` in the ui's pages and components whose
 *  workflow `W` has a payload-list parameter, labelled for a diagnostic. */
export function payloadArrayWorkflowForms(ui: UiIR, sys: SystemIR): string[] {
  const params = new Map<string, { name: string; type: TypeIR }[]>();
  const payloads = new Set<string>();
  for (const sd of sys.subdomains) {
    for (const c of sd.contexts) {
      for (const w of c.workflows) params.set(w.name, w.params);
      for (const p of c.payloads) if (p.kind === "payload" && !p.variants) payloads.add(p.name);
    }
  }
  const out: string[] = [];
  const scan = (host: string, body: ExprIR | undefined): void => {
    walkExprDeep(body, (e) => {
      if (e.kind !== "call" || e.name !== "WorkflowForm") return;
      const i = (e.argNames ?? []).indexOf("runs");
      const arg = i >= 0 ? e.args[i] : e.args[0];
      const wf = arg?.kind === "ref" ? arg.name : undefined;
      const bad = wf
        ? params.get(wf)?.find((p) => isPayloadRecordList(p.type, payloads))
        : undefined;
      if (wf && bad) {
        out.push(`${host} (\`WorkflowForm { runs: ${wf} }\`, parameter '${bad.name}')`);
      }
    });
  };
  for (const p of ui.pages) scan(`page '${p.name}'`, p.body);
  for (const c of ui.components) scan(`component '${c.name}'`, c.body);
  return out;
}
