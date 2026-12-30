export interface BodyGroup {
  i: number;
  seed: number;
  text: string;
  /** The operations of a line it calls. */
  part?: string;
  kinds: string[];
  name?: string;
}
export const HR: string;
export const KINDS: readonly string[];
export function rng(seed: number): () => number;
export function bodyGroup(i: number, seed: number): BodyGroup;
export function modelOf(groups: readonly { i: number; text: string; part?: string }[], rules?: boolean): string;
