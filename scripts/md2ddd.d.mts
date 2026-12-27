export interface TangleWarning {
  line: number;
  column: number;
  message: string;
}

/** Keywords that open a `{ … }` block when a heading's code span starts with one. */
export const BLOCK_KEYWORDS: ReadonlySet<string>;

/** The marker appended to every file md2ddd writes. */
export const GENERATED_MARKER: string;

/** Convert one Markdown document to Loom source, keeping every token's line and column. */
export function tangle(
  md: string,
  opts?: { mapImport?: (spec: string) => string; version?: number },
): { text: string; warnings: TangleWarning[]; imports: string[] };

/** Convert an entry Markdown file and every Markdown file it imports. */
export function convertProject(
  entry: string,
  opts?: { outDir?: string; write?: boolean },
): {
  files: { source: string; output: string; text: string }[];
  warnings: (TangleWarning & { file: string })[];
};
