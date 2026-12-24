// `loom.stamp-field-missing` — a context-level `stamp` writes a field that one of
// the context's aggregates does not declare.
//
// A context's stamp lands on every aggregate it holds, so each of them needs the
// field.  A stamp for some aggregates belongs in a `capability`, which brings its
// fields along.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { chainProperties } from "../factory-call.js";
import { isAggregate, isBoundedContext, isStampDecl, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkStampFields(model: Model, accept: ValidationAcceptor): void {
  for (const ctx of modelContents(model)) {
    if (!isBoundedContext(ctx)) continue;
    const aggregates = ctx.members.filter(isAggregate).filter((a) => !a.isAbstract);
    for (const stamp of ctx.members.filter(isStampDecl)) {
      for (const st of stamp.assignments) {
        const field = st.target.thisRef ? st.target.tail[0] : st.target.head;
        if (!field) continue;
        const agg = aggregates.find((a) => !chainProperties(a).some((p) => p.name === field));
        if (!agg) continue;
        accept(
          "error",
          diagMessage("loom.stamp-field-missing", {
            ctx: ctx.name,
            events: stamp.events.join(", "),
            field,
            agg: agg.name,
          }),
          { node: st, property: "target", code: "loom.stamp-field-missing" },
        );
      }
    }
  }
}
