// The conformance probes of a `.ddd` source, as the toolkit serves them: what
// the conformance gate will check on each backend deployable (every probe with
// the model rule it names, and the rules it cannot probe with the reason),
// plus the harness contract a server must meet to be judged.  Running the
// probes against a server is `ddd conform` (docs/conformance.md); this reads
// no network.

import { harnessContractDocument } from "../conformance/harness-contract.js";
import { backendProbeSets } from "../conformance/model.js";
import type { NotProbed, Probe, Unprobed } from "../conformance/probes.js";
import type { JsonDiagnostic } from "../diagnostics/contract.js";
import { loadMigratableSource } from "./evolve.js";

export interface ConformanceProbesReport {
  readonly ok: boolean;
  readonly harnessContract: Record<string, unknown>;
  readonly deployables: readonly {
    readonly deployable: string;
    readonly probes: readonly Probe[];
    readonly notProbed: readonly NotProbed[];
    readonly unprobed: readonly Unprobed[];
  }[];
  readonly diagnostics: readonly JsonDiagnostic[];
}

export async function conformanceProbes(
  source: string,
  opts: { deployable?: string } = {},
): Promise<ConformanceProbesReport> {
  const harnessContract = harnessContractDocument();
  const loaded = await loadMigratableSource(source);
  if ("error" in loaded) {
    return { ok: false, harnessContract, deployables: [], diagnostics: loaded.error };
  }
  const deployables = loaded.loom.systems
    .flatMap((sys) => backendProbeSets(sys))
    .filter((b) => opts.deployable === undefined || b.deployable === opts.deployable)
    .map((b) => ({
      deployable: b.deployable,
      probes: b.set.probes,
      notProbed: b.set.notProbed,
      unprobed: b.set.unprobed,
    }));
  return { ok: true, harnessContract, deployables, diagnostics: loaded.diagnostics };
}
