// `loom.handler-unreachable` — a hand-written `commandHandler` / `queryHandler`
// no route and no `send` reaches.
//
// A handler runs when something sends its record: a `route … send <Record>` of
// an api, or a `send` in a workflow, a reaction or another handler.  With
// neither, the body is dead, and often the author believes it guards something:
// `has routes(of: S)` routes the handlers `has handlers` wrote, never one the
// author wrote beside them, so the generated operation stays the way in.
//
// A WARNING, raised only where the model answers the question:
//
//   * a handler a macro wrote is left out: `has handlers` writes one for every
//     operation, whether or not an api serves it;
//   * a context no backend deployable hosts runs nowhere, so its handlers are
//     a library for another file to host;
//   * a `published` record may be sent by a project this one cannot see;
//   * a route counts also where no deployable serves its api
//     (`loom.api-unserved` says that).

import { diagMessage } from "../../../diagnostics/messages.js";
import { handlersOf } from "../../plan/command-bus.js";
import { isPublishedDecl } from "../../plan/published-part.js";
import { sendsIn } from "../../plan/workflow-sends.js";
import type { DeclaredSystemIR } from "../../types/loom-ir.js";
import { isMacroEmitted } from "../../types/origin.js";
import { eachContextBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const key = (context: string, record: string): string => `${context}.${record}`;

/** Every record a route or a `send` of the system carries, as `<Context>.<Record>`. */
function sentRecords(sys: DeclaredSystemIR): ReadonlySet<string> {
  const out = new Set<string>();
  for (const api of sys.apis)
    for (const { binding } of api.routes)
      if (binding.kind === "send") out.add(key(binding.context, binding.record));
  for (const mod of sys.subdomains)
    for (const ctx of mod.contexts)
      eachContextBody(
        ctx,
        {
          expr: "a send is a statement",
          stmts: "only a workflow or handler body sends",
          test: "a test calls an api or an aggregate; it sends no record",
        },
        (b) => {
          if (b.form !== "workflow") return;
          for (const s of sendsIn(b.stmts)) out.add(key(s.context, s.record));
        },
      );
  return out;
}

export function validateUnreachableHandlers(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const hosted = new Set(sys.deployables.flatMap((d) => d.contextNames));
  const sent = sentRecords(sys);
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      if (!hosted.has(ctx.name)) continue;
      const written = new Set(
        [...ctx.commandHandlers, ...ctx.queryHandlers]
          .filter((h) => !isMacroEmitted(h.origin))
          .map((h) => h.name),
      );
      for (const record of ctx.payloads) {
        if (record.kind !== "command" && record.kind !== "query") continue;
        if (isPublishedDecl(record) || sent.has(key(ctx.name, record.name))) continue;
        for (const { handler } of handlersOf(ctx, record.name)) {
          if (handler.form === "workflow-create" || !written.has(handler.name)) continue;
          diags.push({
            severity: "warning",
            code: "loom.handler-unreachable",
            message: diagMessage("loom.handler-unreachable", {
              form: handler.form,
              handler: `${ctx.name}.${handler.name}`,
              record: record.name,
              route: `route ${record.kind === "command" ? "POST" : "GET"} "…" send ${ctx.name}.${record.name}`,
            }),
            source: `${ctx.name}/${handler.name}`,
          });
        }
      }
    }
  }
}
