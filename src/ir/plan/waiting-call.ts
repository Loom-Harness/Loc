// Which calls wait for an answer: an outside call (`outsideCallClass`), a read of
// a repository, and a call of a domain-service operation that reads one, itself or
// through another.  A target whose calls wait (`await`) renders such a call only
// where the code around it may wait too, which a lambda may not.

import { repoOpVerb } from "../../util/repository-contract.js";
import type { BoundedContextIR, ExprIR } from "../types/loom-ir.js";
import { outsideCallClass } from "./ports.js";
import { serviceOpReadRepos } from "./service-read-repos.js";

export interface WaitingCall {
  /** What the call reaches; `service` is a domain service that reads. */
  readonly via: "resource" | "api" | "port" | "service" | "repository";
  /** The call as a diagnostic names it (`Gate.ask(…)`). */
  readonly label: string;
}

/** The waiting call `e` is, or undefined.  `service` is the domain service whose body
 *  holds `e`: a bare name there calls an operation of the same service. */
export function waitingCall(
  ctx: Pick<BoundedContextIR, "domainServices">,
  e: ExprIR,
  service?: string,
): WaitingCall | undefined {
  const outside = outsideCallClass(e);
  if (outside) return { via: outside.via, label: outside.label };
  if (e.kind !== "call") return undefined;
  const reads = (name: string, op: string): boolean => serviceOpReadRepos(ctx, name, op).length > 0;
  if (e.callKind === "repo-read")
    return { via: "repository", label: `${e.repoRead.aggregate}.${repoOpVerb(e.repoRead.op)}(…)` };
  if (e.callKind === "domain-service" && reads(e.serviceRef.service, e.serviceRef.op))
    return { via: "service", label: `${e.serviceRef.service}.${e.serviceRef.op}(…)` };
  if (e.callKind === "free" && service !== undefined && reads(service, e.name))
    return { via: "service", label: `${e.name}(…)` };
  return undefined;
}
