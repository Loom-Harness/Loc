// OrgSwitch { mine:, others: } — the tenant switcher.
//
// The operands name the two routes the switcher reads
// (`src/ir/plan/tenant-switch.ts`); the markup is the target's generated switcher
// component.  The seam is on the live half of the walker contract: a frozen
// target refuses the primitive at validation.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import type { LiveWalkerSeams } from "../target.js";
import type { WalkContext } from "../walker-core.js";

export function emitOrgSwitch(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const live = ctx.target as typeof ctx.target & Partial<LiveWalkerSeams>;
  if (!live.renderOrgSwitch) {
    throw new Error("internal: `OrgSwitch` reached a target that validation refuses it on");
  }
  return live.renderOrgSwitch(call, ctx, depth);
}
