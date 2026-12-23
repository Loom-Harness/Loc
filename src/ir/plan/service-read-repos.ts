// The repositories a `reading`-tier domain-service call needs.  A service
// operation that reads a repository takes that repository as a leading
// argument (or, on the DI backends, the service is an injected bean holding
// it), so the workflow or handler that calls it must construct the repository
// even when its own body never reads it.  Every backend asks the same three
// questions — which ports one call needs, which ports a body's calls need, and
// which services a body calls in each tier — and a backend that answered one
// differently rendered a call against a handle it never built.

import type {
  BoundedContextIR,
  DomainServiceIR,
  ExprIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { type ReadRepo, readReposForOperation } from "../util/domain-service-read-repos.js";
import { walkExprDeep, walkStmtExprsDeep, walkWorkflowStmtExprsDeep } from "../util/walk.js";

export type { ReadRepo };

/** The read ports the call `service.op` consumes, in order; `[]` for a pure
 *  operation or an unknown one.  The operation's own reads come first, then
 *  those of each service operation it calls, at any depth: a caller passes on
 *  the handles its callee needs. */
export function serviceOpReadRepos(
  ctx: Pick<BoundedContextIR, "domainServices">,
  service: string,
  op: string,
): ReadRepo[] {
  const byRepo = new Map<string, ReadRepo>();
  const seen = new Set<string>();
  const add = (serviceName: string, opName: string): void => {
    const svc = ctx.domainServices.find((s) => s.name === serviceName);
    const operation = svc?.operations.find((o) => o.name === opName);
    const key = `${serviceName}.${opName}`;
    if (!operation || seen.has(key)) return;
    seen.add(key);
    for (const p of readReposForOperation(operation)) {
      if (!byRepo.has(p.repo)) byRepo.set(p.repo, p);
    }
    for (const st of operation.body) {
      walkStmtExprsDeep(st, (e) => {
        if (e.kind !== "call") return;
        if (e.callKind === "domain-service" && e.serviceRef) {
          add(e.serviceRef.service, e.serviceRef.op);
        }
        // A bare call of a sibling operation of the same service.
        if (e.callKind === "free") add(serviceName, e.name);
      });
    }
  };
  add(service, op);
  return [...byRepo.values()];
}

/** Every domain-service call in `statements` (and `extra` expressions), at any
 *  depth, in source order. */
function serviceCallsIn(
  statements: readonly WorkflowStmtIR[],
  extra: readonly (ExprIR | undefined)[],
): { service: string; op: string }[] {
  const out: { service: string; op: string }[] = [];
  const visit = (e: ExprIR): void => {
    if (e.kind === "call" && e.callKind === "domain-service" && e.serviceRef) {
      out.push({ service: e.serviceRef.service, op: e.serviceRef.op });
    }
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  for (const e of extra) walkExprDeep(e, visit);
  return out;
}

/** The read ports every domain-service call in a body needs, de-duplicated by
 *  repository, in first-read order. */
export function serviceReadRepos(
  statements: readonly WorkflowStmtIR[],
  extra: readonly (ExprIR | undefined)[],
  ctx: Pick<BoundedContextIR, "domainServices">,
): ReadRepo[] {
  const byRepo = new Map<string, ReadRepo>();
  for (const call of serviceCallsIn(statements, extra)) {
    for (const p of serviceOpReadRepos(ctx, call.service, call.op)) {
      if (!byRepo.has(p.repo)) byRepo.set(p.repo, p);
    }
  }
  return [...byRepo.values()];
}

/** The services a body calls in one tier, de-duplicated, in first-call order:
 *  `"reading"` — a called operation consumes a read port (an injected bean on
 *  the DI backends); `"static"` — it consumes none (a static call). */
export function servicesCalled(
  statements: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "domainServices">,
  tier: "reading" | "static",
): string[] {
  const out = new Set<string>();
  for (const call of serviceCallsIn(statements, [])) {
    const known = (ctx.domainServices ?? [])
      .find((s) => s.name === call.service)
      ?.operations.some((o) => o.name === call.op);
    if (!known) continue;
    const reads = serviceOpReadRepos(ctx, call.service, call.op).length > 0;
    if (reads === (tier === "reading")) out.add(call.service);
  }
  return [...out];
}

/** The distinct read ports a service's own bodies consume, across all its
 *  operations (a service it calls holds its own), de-duplicated by repository, in first-read order.  Non-empty exactly when
 *  the service reads a repository itself. */
export function domainServiceReadRepos(svc: DomainServiceIR): ReadRepo[] {
  const byRepo = new Map<string, ReadRepo>();
  for (const op of svc.operations) {
    for (const p of readReposForOperation(op)) {
      if (!byRepo.has(p.repo)) byRepo.set(p.repo, p);
    }
  }
  return [...byRepo.values()];
}

/** `own` repositories followed by each read port's repository not already in
 *  `own` — service ports append after a body's own repositories. */
export function withReadRepoRepos(
  own: readonly { repoName: string; aggName: string }[],
  ports: readonly ReadRepo[],
): { repoName: string; aggName: string }[] {
  const seen = new Set(own.map((r) => r.repoName));
  const out = [...own];
  for (const port of ports) {
    if (seen.has(port.repo)) continue;
    seen.add(port.repo);
    out.push({ repoName: port.repo, aggName: port.aggregate });
  }
  return out;
}
