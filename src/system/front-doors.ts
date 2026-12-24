import type { DeclaredSystemIR, DeployableIR } from "../ir/types/loom-ir.js";
import { gatewaysOf } from "../ir/util/gateway.js";
import { platformFor } from "../platform/registry.js";

/** The deployables a browser signs in to `backend` from: each frontend that
 *  targets it, and each gateway that gathers one of those.  Their origins are
 *  where a sign-in may return to (src/util/return-to.ts).  Narrower than the
 *  CORS allow-list (every frontend in the system), and kept apart from it: a
 *  redirect target is an open-redirect surface, so it never inherits a widened
 *  CORS list. */
export function signInFrontDoors(sys: DeclaredSystemIR, backend: DeployableIR): DeployableIR[] {
  const parts = sys.deployables.filter(
    (f) => f.targetName === backend.name && platformFor(f.platform).isFrontend,
  );
  const names = new Set(parts.map((f) => f.name));
  const gateways = gatewaysOf(sys).filter((g) =>
    (g.gathers ?? []).some((p) => names.has(p.deployable)),
  );
  return [...parts, ...gateways];
}
