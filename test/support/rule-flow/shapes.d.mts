import type { BodyGroup } from "./bodies.mjs";

export const SHAPES: Record<string, (i: number) => string>;
export function shapeGroups(first?: number): (BodyGroup & { name: string })[];
