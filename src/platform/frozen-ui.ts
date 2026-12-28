// Whether a ui takes new rendering: its framework and its design pack decide,
// whatever platform hosts it.

import type { DeployableIR } from "../ir/types/loom-ir.js";
import { parseBuiltinDesignRef } from "../util/builtin-formats.js";
import { frameworkFacts, PACK_FAMILY_FACTS } from "./target-facts.js";

/** The frozen targets a ui renders through, none when it is live: its framework
 *  and its built-in design pack. */
export function frozenUiTargets(fw: string, d: DeployableIR): string[] {
  const family = d.design ? parseBuiltinDesignRef(d.design)?.family : undefined;
  return [
    ...(frameworkFacts(fw)?.frozen ? [`ui framework ${fw}`] : []),
    ...(family && PACK_FAMILY_FACTS[family]?.frozen ? [`design pack ${family}`] : []),
  ];
}

/** The one a refusal names: the framework, else the design pack. */
export function frozenUiTarget(fw: string, d: DeployableIR): string | undefined {
  return frozenUiTargets(fw, d)[0];
}
