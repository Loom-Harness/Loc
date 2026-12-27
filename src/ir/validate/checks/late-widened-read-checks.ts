// `loom.ignoring-read-after-write`: a body reads with `ignoring tenantOwned` (or
// `ignoring *`) after its transaction has written (`plan/late-widened-reads.ts`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { lateWidenedReads, type OrderedBody } from "../../plan/late-widened-reads.js";
import { type SendIR, sendDelivery } from "../../plan/workflow-sends.js";
import type { BoundedContextIR, ExprIR, SystemIR } from "../../types/loom-ir.js";
import { type Body, eachContextBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateLateWidenedReads(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  const contexts = sys?.subdomains.flatMap((s) => s.contexts) ?? [ctx];
  const world = {
    contexts,
    // A handler on another database commits by itself.  Hosted nowhere, or here
    // in one deployable and there in another, it may share the transaction.
    joins: (send: SendIR, sender: BoundedContextIR) => {
      const hosts = sys?.deployables.filter((d) => d.contextNames.includes(sender.name)) ?? [];
      return (
        hosts.length === 0 || hosts.some((d) => sendDelivery(send, sender, d, sys!).kind === "now")
      );
    },
  };
  /** What each entry answers, evaluated after its statements. */
  const answers = new Map<object, ExprIR>();
  const bodies: (Body & { form: "workflow" })[] = [];
  eachContextBody(
    ctx,
    {
      stmts: "an aggregate's own body reads no repository, and a service writes nothing",
      test: "a test's steps are requests of their own",
      "workflow-primary": "the same statements as its primary create",
    },
    (body) => {
      if (body.kind === "handler-answer" || body.kind === "create-answer") {
        if (body.form === "expr") answers.set(body.decl, body.expr);
      } else if (body.form === "workflow") bodies.push(body);
    },
  );
  for (const body of bodies) {
    const name = body.source.split("/")[1]!;
    const handler = body.kind === "command-handler" || body.kind === "query-handler";
    const where = `${handler ? "handler" : "workflow"} '${name}'`;
    const answer = answers.get(body.decl);
    const ordered: OrderedBody = {
      statements: body.stmts,
      ...(answer ? { returnValue: answer } : {}),
    };
    for (const late of lateWidenedReads(ordered, ctx, world)) {
      const params = {
        where,
        read:
          late.via.length === 0
            ? `it reads '${late.aggName}'`
            : `'${late.via.join(" → ")}' reads '${late.aggName}'`,
        after: late.after,
      };
      diags.push({
        severity: "error",
        code: "loom.ignoring-read-after-write",
        message: late.loop
          ? diagMessage("loom.ignoring-read-after-write#loop", params)
          : diagMessage("loom.ignoring-read-after-write", params),
        source: `${ctx.name}/${name}`,
        origin: late.at ?? ctx.origin,
      });
    }
  }
}
