// Whether a ui takes new rendering: its framework and its design pack decide,
// whatever platform hosts it.

import type { DeployableIR } from "../ir/types/loom-ir.js";
import { parseBuiltinDesignRef } from "../util/builtin-formats.js";
import { frameworkFacts, PACK_FAMILY_FACTS } from "./target-facts.js";

/** The frozen target a ui renders through, or `undefined` when it is live:
 *  its framework, else its built-in design pack. */
export function frozenUiTarget(fw: string, d: DeployableIR): string | undefined {
  if (frameworkFacts(fw)?.frozen) return `ui framework ${fw}`;
  const family = d.design ? parseBuiltinDesignRef(d.design)?.family : undefined;
  if (family && PACK_FAMILY_FACTS[family]?.frozen) return `design pack ${family}`;
  return undefined;
}
