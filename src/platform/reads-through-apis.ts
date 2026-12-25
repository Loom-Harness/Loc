// Which hosts are live: a ui host that renders a page's calls on an api
// (`SalesApi.listOrders(…)`), and the backends whose reads answer the live
// shapes.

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

/** Whether a context's reads answer the live shapes: no frozen backend among
 *  `backends`, the platforms that host it.  A frozen one keeps the response it was
 *  frozen with, and the reads of a context have one shape for everybody.  A
 *  context nothing hosts yet has no frozen reader. */
export function servedByLiveTargets(backends: readonly string[]): boolean {
  return backends.every(
    (platform) =>
      (TARGET_FACTS as Readonly<Record<string, { readonly frozen: boolean }>>)[platform]?.frozen ===
      false,
  );
}
