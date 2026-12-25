// Whether a deployable's target answers only the routes an api writes.  A frozen
// target keeps mounting every derived route no written route claims.

import { factsFor } from "../../platform/metadata.js";
import type { DeployableIR } from "../types/loom-ir.js";

export function answersWrittenRoutesOnly(platform: DeployableIR["platform"] | undefined): boolean {
  return platform !== undefined && factsFor(platform)?.frozen === false;
}
