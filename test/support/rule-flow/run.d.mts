import type { loadMigratableSource } from "../../../src/api/evolve.js";
import type { createFastHost } from "../../../src/cli/fast/host.js";
import type { generateSystemsFromLoom } from "../../../src/system/index.js";
import type { BodyGroup } from "./bodies.mjs";

export interface Kit {
  loadMigratableSource: typeof loadMigratableSource;
  createFastHost: typeof createFastHost;
  generateSystemsFromLoom: typeof generateSystemsFromLoom;
}
export interface RuleFlowResult {
  bodies: number;
  run: number;
  refused: number;
  invalid: Record<string, number>;
  counts: Record<string, number>;
  found: { i: number; seed: number; kind: "reads" | "writes"; text: string }[];
}
export function anyGroup(i: number, seed: number): BodyGroup;
export function runBodies(
  kit: Kit,
  options: {
    seed?: number;
    count?: number;
    from?: number;
    batch?: number;
    trials?: number;
    rules?: boolean;
    groups?: readonly BodyGroup[];
    log?: (soFar: RuleFlowResult) => void;
  },
): Promise<RuleFlowResult>;
