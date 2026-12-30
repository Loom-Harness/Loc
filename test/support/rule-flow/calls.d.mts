import type { BodyGroup } from "./bodies.mjs";
import type { Model } from "./run.mjs";
export const CALL_KINDS: readonly string[];
export const CALLS: Model;
export interface CallGroup extends BodyGroup {
  own: string[];
  body: unknown[];
}
export function callGroup(i: number, seed: number): CallGroup;
export function callModel(groups: readonly CallGroup[]): string;
export function outcome(
  group: CallGroup,
  row: Record<string, number>,
  args: { q: number; s: number; g: number; es: number[]; ln: number; ln2: number; mk: number },
  role: string,
): { status: number; value?: number; row: Record<string, unknown> };
