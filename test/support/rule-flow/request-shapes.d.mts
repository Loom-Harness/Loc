import type { RequestGroup } from "./requests.mjs";
export type Verdict = "refused" | "open" | string[];
export function requestShapes(first?: number): (RequestGroup & { name: string; verdict: Verdict })[];
export function anyRequest(i: number, seed: number): RequestGroup;
