export interface CellExplanation {
  unchanged: number;
  moved: string[];
  regrouped: string[];
  pathBearing: { path: string; diff: string[] }[];
  changed: { path: string; diff: string[] }[];
  ambiguous: string[];
}

/** Explain every difference between two generated trees of one cell. */
export function explainCell(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): CellExplanation;
