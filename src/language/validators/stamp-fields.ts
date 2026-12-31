// `loom.stamp-field-missing` — a `stamp` writes a field that an aggregate it
// lands on does not store: none of that name, or a `derived` or a list of parts.
//
// A context's stamp lands on every aggregate it holds, so each of them needs the
// field.  A stamp for some aggregates belongs in a `capability`, which brings its
// fields along.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { chainProperties } from "../factory-call.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  isStampDecl,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";
import { stampsOn, targetName } from "./stamped-fields.js";

export function checkStampFields(model: Model, accept: ValidationAcceptor): void {
  for (const ctx of modelContents(model)) {
    if (isAggregate(ctx)) checkOwn(ctx, accept);
    if (!isBoundedContext(ctx)) continue;
    const aggregates = ctx.members.filter(isAggregate).filter((a) => !a.isAbstract);
    for (const stamp of ctx.members.filter(isStampDecl)) {
      for (const st of stamp.assignments) {
        const field = targetName(st);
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

/** The stamps an aggregate has itself, by a base or by a capability. */
function checkOwn(agg: Aggregate, accept: ValidationAcceptor): void {
  if (agg.isAbstract || agg.persistedAs === "eventLog") return;
  const stored = new Set(chainProperties(agg).map((p) => p.name));
  for (const stamp of stampsOn(agg)) {
    if (isBoundedContext(stamp.$container)) continue;
    for (const st of stamp.assignments) {
      const field = targetName(st);
      if (!field || stored.has(field)) continue;
      const own = stamp.$container === agg && st.$cstNode;
      accept(
        "error",
        diagMessage("loom.stamp-field-missing#own", {
          events: stamp.events.join(", "),
          field,
          agg: agg.name,
        }),
        {
          node: own ? st : agg,
          property: own ? "target" : "name",
          code: "loom.stamp-field-missing",
        },
      );
    }
  }
}
