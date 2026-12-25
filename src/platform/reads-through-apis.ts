// Whether a ui host renders a page's calls on an api (`SalesApi.listOrders(…)`,
// `SalesApi.getOrderById(id: id)`): the host's backend platform, ui framework
// and design pack are all live, which today is React on the shadcn pack.  The
// scaffold macros and the page-read check ask this one question, so a ui the
// scaffold writes api reads for is a ui whose aggregate-shaped reads are refused.

import { parseBuiltinDesignRef } from "../util/builtin-formats.js";
import { frameworkFacts, PACK_FAMILY_FACTS, TARGET_FACTS } from "./target-facts.js";

export interface UiHost {
  readonly platform: string;
  /** The ui's own `framework:`, when it declares one. */
  readonly framework?: string;
  readonly design?: string;
}

export function hostReadsThroughApis(host: UiHost): boolean {
  const facts = (
    TARGET_FACTS as Readonly<Record<string, (typeof TARGET_FACTS)[keyof typeof TARGET_FACTS]>>
  )[host.platform];
  const framework = host.framework ?? facts?.defaultUiFramework;
  if (!facts || facts.frozen || !framework || frameworkFacts(framework)?.frozen !== false) {
    return false;
  }
  const family = host.design ? parseBuiltinDesignRef(host.design)?.family : undefined;
  return family !== undefined && PACK_FAMILY_FACTS[family]?.frozen === false;
}

/** Whether a context's reads answer the live shapes: no frozen backend hosts it
 *  and no frozen ui reads it.  A frozen one keeps the response it was frozen
 *  with, and the reads of a context have one shape for everybody.  A context
 *  nothing hosts yet has no frozen reader. */
export function servedByLiveTargets(hosts: {
  readonly backends: readonly string[];
  readonly uis: readonly UiHost[];
}): boolean {
  const frozen = (platform: string): boolean =>
    (TARGET_FACTS as Readonly<Record<string, { readonly frozen: boolean }>>)[platform]?.frozen !==
    false;
  return !hosts.backends.some(frozen) && hosts.uis.every(hostReadsThroughApis);
}
