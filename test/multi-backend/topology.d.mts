// Types for the plain-JS `topology.mjs`.

export interface Member {
  readonly key: string;
  readonly clause: string;
}
export const MEMBERS: readonly Member[];
export const MEMBER_KEYS: readonly string[];
export const CHECKS: readonly ("wire" | "database" | "cache")[];
export function projectOf(key: string): string;
export function platformDeployable(source: string): string;
export function variantFor(source: string, key: string): { source: string; deployable: string };
export function selectMembers(spec: string | undefined): string[];
