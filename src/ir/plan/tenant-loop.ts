// The loop over every tenant (`for o in Org.all() { … }`, docs/tenancy.md →
// "A job for every tenant").
//
// A per-tenant job is a tenant-less body (a timer tick or a shared event) that
// enters each tenant in turn.  The body's own principal has no tenant and is no
// caller, so no repository answers it: a repository applies a read scope that
// judges a caller, and the registry may sit in another context.  The PLATFORM
// reads the registry instead, and hands the body one thing per tenant, its id:
//
//   - every tenant that is not closed, in id order;
//   - page by page, by key and not by offset, because the body runs between two
//     pages;
//   - through the handle the body holds.  A reaction is one transaction
//     (`workflow-transaction.ts`), so its loop is too: a tenant whose work
//     fails rolls every tenant's back, and the tick is redelivered or parked as
//     a whole.  A job that must isolate its tenants raises an event per tenant
//     instead, whose listener runs once per tenant.
//
// So the loop's row has an `id` and nothing else, and only a deployable that
// hosts the registry can run it.

import type { BoundedContextIR, SystemIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { eachContextBody } from "../util/bodies.js";
import { walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";

export type TenantLoop = Extract<WorkflowStmtIR, { kind: "for-each"; over: "tenants" }>;

function isTenantLoop(st: WorkflowStmtIR): st is TenantLoop {
  return st.kind === "for-each" && st.over === "tenants";
}

/** The tenant loops of `body`, at any depth. */
export function tenantLoopsIn(body: readonly WorkflowStmtIR[]): TenantLoop[] {
  const out: TenantLoop[] = [];
  for (const top of body) {
    walkWorkflowStmtsDeep(top, (st) => {
      if (isTenantLoop(st)) out.push(st);
    });
  }
  return out;
}

/** Each tenant loop `ctx` writes, with the name of the declaration it is in. */
export function tenantLoopsOf(
  ctx: BoundedContextIR,
): { readonly loop: TenantLoop; readonly source: string }[] {
  const out: { loop: TenantLoop; source: string }[] = [];
  const seen = new Set<TenantLoop>();
  eachContextBody(
    ctx,
    {
      expr: "an expression holds no loop",
      stmts: "a domain body holds no loop",
      test: "a test body holds no loop over the registry",
    },
    (b) => {
      if (b.form !== "workflow") return;
      for (const loop of tenantLoopsIn(b.stmts)) {
        if (seen.has(loop)) continue;
        seen.add(loop);
        out.push({ loop, source: b.source });
      }
    },
  );
  return out;
}

/** Does a context a deployable hosts loop over every tenant?  Its platform then
 *  reads the registry's ids. */
export function readsEveryTenant(sys: SystemIR, hostedContextNames: readonly string[]): boolean {
  return sys.subdomains
    .flatMap((s) => s.contexts)
    .some((c) => hostedContextNames.includes(c.name) && tenantLoopsOf(c).length > 0);
}

/** What `loop`'s body reads off its row besides the id: a field's name, or `""`
 *  for the row itself.  `undefined` when it reads the id only. */
export function tenantLoopOverread(loop: TenantLoop): string | undefined {
  const fields: string[] = [];
  let rows = 0;
  for (const top of loop.body) {
    walkWorkflowStmtExprsDeep(top, (e) => {
      if (e.kind === "ref" && e.refKind === "let" && e.name === loop.var) rows += 1;
      if (
        e.kind === "member" &&
        e.receiver.kind === "ref" &&
        e.receiver.refKind === "let" &&
        e.receiver.name === loop.var
      )
        fields.push(e.member);
    });
  }
  const other = fields.find((f) => f !== "id");
  if (other !== undefined) return other;
  return rows > fields.length ? "" : undefined;
}
