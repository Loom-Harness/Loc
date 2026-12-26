import { isBuiltinFrozenPack } from "../_packs/pack-defects.js";
import type { WalkContext } from "./walker-core.js";

/** Whether this walk renders the reference frontend on a pack the freeze does
 *  not hold (`docs/agent-runbook.md` → "Frozen targets").  A frozen framework
 *  or pack keeps the output it was frozen with. */
export function isReferencePair(ctx: Pick<WalkContext, "target" | "pack">): boolean {
  return ctx.target.framework === "react" && !isBuiltinFrozenPack(ctx.pack.manifest.name);
}
