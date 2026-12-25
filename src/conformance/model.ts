// The probe sets of a model: one per backend deployable that serves a
// reference OpenAPI document, with that document.  The CLI runner and the
// `loom_conformance_probes` tool both start here, so they judge the same
// deployables against the same documents.

import type { EnrichedDeclaredSystemIR } from "../ir/types/loom-ir.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { viewForEmission } from "../system/deployable-view.js";
import { renderSystemOpenApi } from "../system/openapi.js";
import { inLanguageOf } from "../util/naming.js";
import { serviceSlug } from "../util/service-slug.js";
import { generateProbes, type OpenApiDoc, type ProbeSet } from "./probes.js";

export interface BackendProbes {
  readonly deployable: string;
  readonly openapi: OpenApiDoc;
  readonly set: ProbeSet;
}

/** Every backend deployable of `sys` with a reference document, probed. */
export function backendProbeSets(sys: EnrichedDeclaredSystemIR): BackendProbes[] {
  return inLanguageOf(sys, () => backendProbeSetsIn(sys));
}

function backendProbeSetsIn(sys: EnrichedDeclaredSystemIR): BackendProbes[] {
  const docs = renderSystemOpenApi(sys);
  return sys.deployables.flatMap((d) => {
    const doc = docs.get(serviceSlug(d.name));
    if (doc === undefined) return [];
    const openapi = JSON.parse(doc) as OpenApiDoc;
    const view = viewForEmission(deployableView(sys, d), d);
    const contexts = view.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => d.contextNames.includes(c.name));
    return [
      {
        deployable: d.name,
        openapi,
        set: generateProbes({ sys: view, deployable: d, contexts, openapi }),
      },
    ];
  });
}
