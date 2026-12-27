// Whether a walk renders the reference pair: React on a live pack.  What only
// that pair renders branches on this; a frozen frontend or pack keeps its output.

import { isBuiltinFrozenPack } from "../_packs/pack-defects.js";
import type { WalkContext } from "./walker-core.js";

export function isReferencePair(ctx: WalkContext): boolean {
  return ctx.target.framework === "react" && !isBuiltinFrozenPack(ctx.pack.manifest.name);
}
