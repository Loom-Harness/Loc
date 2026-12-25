// `loom.hosted-context-without-records` — a deployable hosts the context, and an
// aggregate or part of it has no `response` record.  What a hosted aggregate
// looks like outside its context is the record the context declares
// (D-WIRE-RECORDS), so the author writes it: `has handlers` on the context, or
// the record by hand.  Nothing adds it out of sight.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { contractRecords } from "../../macros/stdlib/scaffold/_contracts-shared.js";
import { composedFor } from "../composed-roots.js";
import { headerCalls } from "../decl-header.js";
import {
  type BoundedContext,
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

/** The response records `ctx` needs and does not declare. */
function missingRecords(ctx: BoundedContext): string[] {
  const declared = new Set(ctx.members.filter(isPayloadDecl).map((p) => p.name));
  return contractRecords(ctx)
    .filter((r) => r.kind === "response" && !declared.has(r.name))
    .map((r) => r.name);
}

export function checkHostedRecords(model: Model, accept: ValidationAcceptor): void {
  const contexts = modelContents(model)
    .filter(isBoundedContext)
    .filter((c) => !headerCalls(c.header).some((call) => call.name === "handlers"));
  let hosts: Map<string, string> | undefined;
  for (const ctx of contexts) {
    hosts ??= hostsOf(model);
    const deployable = hosts.get(ctx.name);
    if (deployable === undefined) continue;
    const missing = missingRecords(ctx);
    if (missing.length === 0) continue;
    accept(
      "error",
      diagMessage("loom.hosted-context-without-records", {
        deployable,
        context: ctx.name,
        records: missing.map((name) => `'${name}'`).join(", "),
      }),
      { node: ctx, property: "name", code: "loom.hosted-context-without-records" },
    );
  }
}
