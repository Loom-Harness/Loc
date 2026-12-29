// Shared loader for the conformance tests: a corpus fixture's node model, its
// backend deployable and contexts, and its reference OpenAPI document.

import { generateProbes, type ProbeSet } from "../../src/conformance/probes.js";
import { withSharedNames } from "../../src/ir/plan/shared-names.js";
import type { BoundedContextIR, DeployableIR, SystemIR } from "../../src/ir/types/loom-ir.js";
import { renderSystemOpenApi } from "../../src/system/openapi.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import { buildLoomModel } from "../_helpers/index.js";
import { theSystem } from "../_helpers/system-view.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

export interface Loaded {
  readonly sys: SystemIR;
  readonly backends: readonly {
    d: DeployableIR;
    /** The system by the names `d` gives two declarations of one name. */
    sys: SystemIR;
    contexts: BoundedContextIR[];
    openapi: unknown;
  }[];
}

export async function loadSource(source: string): Promise<Loaded> {
  const loom = await buildLoomModel(source);
  const sys = theSystem(loom) as SystemIR;
  const docs = renderSystemOpenApi(loom.systems[0]!);
  const backends = sys.deployables.flatMap((d) => {
    const doc = docs.get(serviceSlug(d.name));
    if (!doc) return [];
    const named = withSharedNames(sys, d);
    const contexts = named.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => d.contextNames.includes(c.name));
    return [{ d, sys: named, contexts, openapi: JSON.parse(doc) }];
  });
  return { sys, backends };
}

export async function loadFixture(feature: string): Promise<Loaded> {
  return loadSource(corpusSourceFor(feature, "node"));
}

export function probesOf(m: Loaded, deployable?: string): ProbeSet {
  const b = deployable ? m.backends.find((x) => x.d.name === deployable) : m.backends[0];
  if (!b) throw new Error(`no backend deployable ${deployable ?? ""}`);
  return generateProbes({
    sys: b.sys,
    deployable: b.d,
    contexts: b.contexts,
    openapi: b.openapi as Parameters<typeof generateProbes>[0]["openapi"],
  });
}
