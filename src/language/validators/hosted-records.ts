// `loom.hosted-context-without-records` — a deployable hosts the context, and an
// aggregate or part of it has no `response` record.  What a hosted aggregate
// looks like outside its context is the record the context declares
// (D-WIRE-RECORDS), so the author writes it: `has handlers` on the context, or
// the record by hand.  Nothing adds it out of sight.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { contractRecords } from "../../macros/stdlib/scaffold/_contracts-shared.js";
import { handlersCalls } from "../../macros/stdlib/scaffold/_operation-names.js";
import { composedFor } from "../composed-roots.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isDeployable,
  isPayloadDecl,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The deployable of the project that hosts each context, by context name. */
function hostsOf(model: Model): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const root of [model, ...composedFor(model)]) {
    for (const node of modelContents(root)) {
      if (!isDeployable(node)) continue;
      for (const ref of node.contextRefs) {
        if (!hosts.has(ref.$refText)) hosts.set(ref.$refText, node.name);
      }
    }
  }
  return hosts;
}

/** The response records `ctx` needs of its aggregates, or of one, and does not declare. */
function missingRecords(ctx: BoundedContext, of?: Aggregate): string[] {
  const declared = new Set(ctx.members.filter(isPayloadDecl).map((p) => p.name));
  return contractRecords(ctx, undefined, (agg) => of === undefined || agg === of)
    .filter((r) => r.kind === "response" && !declared.has(r.name))
    .map((r) => r.name);
}

/** The aggregates of `ctx` that lack a response record. */
const aggregatesWithoutRecords = (ctx: BoundedContext): string[] =>
  ctx.members
    .filter(isAggregate)
    .filter((agg) => missingRecords(ctx, agg).length > 0)
    .map((agg) => agg.name);

/** Whether the header of `ctx` names its declarations one by one. */
export const namesItsHandlers = (ctx: BoundedContext): boolean => handlersCalls(ctx).length > 0;

/** What the header of `ctx` lacks: `handlers(of: Memo), handlers(of: Bill)`. */
export const handlersFor = (ctx: BoundedContext): string =>
  aggregatesWithoutRecords(ctx)
    .map((name) => `handlers(of: ${name})`)
    .join(", ");

export function checkHostedRecords(model: Model, accept: ValidationAcceptor): void {
  const contexts = modelContents(model)
    .filter(isBoundedContext)
    .filter((c) => !handlersCalls(c).includes(undefined));
  let hosts: Map<string, string> | undefined;
  for (const ctx of contexts) {
    hosts ??= hostsOf(model);
    const deployable = hosts.get(ctx.name);
    if (deployable === undefined) continue;
    const missing = missingRecords(ctx);
    if (missing.length === 0) continue;
    const records = missing.map((name) => `'${name}'`).join(", ");
    accept(
      "error",
      namesItsHandlers(ctx)
        ? diagMessage("loom.hosted-context-without-records#by-name", {
            deployable,
            context: ctx.name,
            records,
            calls: handlersFor(ctx),
          })
        : diagMessage("loom.hosted-context-without-records", {
            deployable,
            context: ctx.name,
            records,
          }),
      { node: ctx, property: "name", code: "loom.hosted-context-without-records" },
    );
  }
}
