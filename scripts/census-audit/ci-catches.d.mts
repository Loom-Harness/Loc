export const GATE_FILE: RegExp;
export function failedFiles(log: string): Set<string>;
export function isCode(file: string): boolean;
export function isSyncMerge(commit: { parents?: readonly unknown[]; commit: { message: string } }): boolean;

export interface CatchRow {
  census: readonly string[];
  verdict: string;
  pr?: number;
}
export interface CatchStore {
  since: string;
  scannedThrough: string;
  runs: number;
  jobs: number;
  logsMissing: number;
  rows: readonly CatchRow[];
}
export function tally(rows: readonly CatchRow[]): Map<string, Record<string, unknown>>;
export function markdown(store: CatchStore): string;
