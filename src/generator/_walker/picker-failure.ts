import { nameFrom } from "./name-from.js";
import type { WalkContext } from "./walker-core.js";

/** A picker whose options did not load has nothing to pick, and says why. */
export function pickerFailure(ctx: WalkContext, read: string, testId: string): string {
  return `{ ${read}.isError && (<${nameFrom(ctx, "../lib/read-failure", "ReadFailure")} error={${read}.error} onRetry={() => { void ${read}.refetch(); }} className="text-sm text-destructive" testid="${testId}-failure" />) }`;
}
