// The method behind `let o = Order.get(id) ignoring softDeletable`, per deployable.
//
// A live target loads the row through a method of its own (`getByIdIgnoringSoftDeletable`),
// which reads through the widened by-id find this pass puts on the repository.  A frozen
// target renders no such load: its bodies keep the plain one, so a scaffolded `restore`
// answers 404 there.

import {
  bypassReadMethodName,
  repoOpVerb,
  repoVerbMethod,
} from "../../util/repository-contract.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { mapWorkflowBlocks, walkWorkflowStmtsDeep } from "../util/walk.js";
import { type BypassRead, synthesizeBypassReadFinds } from "./bypass-read-finds.js";

/** The stance and repository of each widened load the bodies of `ctx` make. */
export function widenedLoads(ctx: BoundedContextIR): BypassRead[] {
  const out: BypassRead[] = [];
  const note = (top: WorkflowStmtIR): void =>
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "repo-let" && s.op === "load" && s.bypassRead)
        out.push({ repoName: s.repoName, read: s.bypassRead });
    });
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) h.statements.forEach(note);
  for (const w of ctx.workflows) {
    for (const c of w.creates) c.statements.forEach(note);
    for (const s of w.subscriptions) s.statements.forEach(note);
  }
  return out;
}

const plainLoad = (s: WorkflowStmtIR): WorkflowStmtIR => {
  if (s.kind !== "repo-let" || s.op !== "load" || !s.bypassRead) return s;
  const { bypassRead: _widened, ...load } = s;
  return { ...load, method: repoVerbMethod(repoOpVerb("load", "id")) };
};
const plain = (body: WorkflowStmtIR[]): WorkflowStmtIR[] =>
  body.map((s) => plainLoad(mapWorkflowBlocks(s, plain)));

/** `ctx` as a target renders its widened loads (idempotent). */
export function withWidenedLoads<C extends BoundedContextIR>(ctx: C, live: boolean): C {
  const loads = widenedLoads(ctx);
  if (loads.length === 0) return ctx;
  if (live) {
    const has = loads.every(({ repoName, read }) =>
      ctx.repositories
        .find((r) => r.name === repoName)
        ?.finds.some((f) => f.name === bypassReadMethodName(read.source, read)),
    );
    if (has) return ctx;
    return {
      ...ctx,
      repositories: synthesizeBypassReadFinds(
        ctx.repositories,
        ctx.aggregates,
        ctx.criteria,
        loads,
      ),
    };
  }
  return {
    ...ctx,
    commandHandlers: ctx.commandHandlers.map((h) => ({ ...h, statements: plain(h.statements) })),
    queryHandlers: ctx.queryHandlers.map((h) => ({ ...h, statements: plain(h.statements) })),
    workflows: ctx.workflows.map((w) => ({
      ...w,
      statements: plain(w.statements),
      creates: w.creates.map((c) => ({ ...c, statements: plain(c.statements) })),
      subscriptions: w.subscriptions.map((s) => ({ ...s, statements: plain(s.statements) })),
    })),
  };
}
