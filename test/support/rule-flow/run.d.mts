import type { loadMigratableSource } from "../../../src/api/evolve.js";
import type { createFastHost } from "../../../src/cli/fast/host.js";
import type { EnrichedLoomModel } from "../../../src/ir/types/loom-ir.js";
import type { BodyGroup } from "./bodies.mjs";

type Emission = NonNullable<Parameters<ReturnType<typeof createFastHost>["run"]>[0]["emission"]>;

export interface Kit {
  loadMigratableSource: typeof loadMigratableSource;
  createFastHost: typeof createFastHost;
  /** What the compiler emits for a model that compiles. */
  emit: (source: string, loom: EnrichedLoomModel) => Promise<Emission> | Emission;
}
/** A generator's model, and the suite that calls it. */
export interface Model {
  batch: number;
}
export interface RuleFlowResult {
  bodies: number;
  run: number;
  refused: number;
  invalid: Record<string, number>;
  counts: Record<string, number>;
  found: { i: number; seed: number; kind: "reads" | "writes" | "calls"; text: string }[];
}
export function anyGroup(i: number, seed: number): BodyGroup;
export function runBodies(
  kit: Kit,
  options: {
    /** Bodies of one operation where absent. */
    of?: Model;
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
