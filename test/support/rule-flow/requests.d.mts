import type { BodyGroup } from "./bodies.mjs";

export const REQUEST_KINDS: string[];
export interface RequestGroup extends BodyGroup {
  routes: string;
}
export function requestGroup(i: number, seed: number, fixed?: Record<string, unknown>): RequestGroup;
export function requestModel(groups: readonly RequestGroup[]): string;
