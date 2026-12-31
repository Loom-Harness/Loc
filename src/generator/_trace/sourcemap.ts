// ---------------------------------------------------------------------------
// SourceMapRecorder — the generate-time recorder each backend orchestrator's
// per-construct emit loop optionally reports into.  Records a whole-file
// [startLine, endLine] region against the `OriginRef` chain the IR node
// carried in from lowering (see src/ir/types/origin.ts).
//
// Construct-granular by default (see
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/source-map-debug-kickoff.md §2): `file()` records one region
// per emitted file, not per statement/line.  Pooled/merged files
// (domain/ids.ts, db/schema.ts, ...) are simply never `.file(...)`-recorded
// — they stay unmapped rather than getting a misleading single-origin
// region.  `fragment` (source-map-and-debugging.md §5.2)
// layers statement-granular sub-regions onto one already-`file()`-recorded
// fragment (e.g. one operation body) by anchoring its exact text in the
// file's final content — line-anchored, not offset-tracked, so it needs no
// cooperation from the string-builder that assembled the file.
//
// Pure and side-effect-free besides its own internal Map — safe to import
// from browser-bundled code (the web playground), like the rest of
// src/generator/.
// ---------------------------------------------------------------------------

import type { OriginRef } from "../../ir/types/origin.js";
import { hasMarkers } from "../_imports/symbol.js";
import { type Spelling, spelledOffset } from "../_symbols/ts-locals.js";

export interface SourceMapRegion {
  /** 1-based inclusive [startLine, endLine] in the generated file. */
  target: [number, number];
  origin: OriginRef;
  /** Dotted construct id, e.g. "Sales.Order" or "Sales.Order.confirm". */
  construct?: string;
  /** OPTIONAL real generated column range — 1-based, half-open
   *  `[startCol, endCol)` (mirrors `offsetToLineCol`'s existing 1-based col
   *  convention: `startCol` is the column of the first marked character,
   *  `endCol` the column one past the last).  Converted to 0-based only at
   *  the Source Map v3 boundary (`src/system/sourcemap-v3.ts`), the same
   *  treatment `target`'s line numbers already get.  Only meaningful when
   *  `target[0] === target[1]` (a single-line region) — present only for
   *  expression-level marks produced by a backend's marks-carrying
   * statement renderer (span-tracking-emission.md,; TS/Hono
   *  only).  Absent everywhere else, leaving the col-0 v3 fallback in
   *  place. */
  targetCol?: [number, number];
}

/** One statement-granular sub-region within a `fragment()` call — a line
 *  range RELATIVE to the start of the fragment text (1-based, inclusive),
 *  paired with the origin of the statement it covers.  `origin: undefined`
 *  (a synthesized statement with no `.ddd` span) is skipped, same as a
 *  `file()` call with no origin. */
export interface SourceMapSubRegion {
  rel: [number, number];
  origin: OriginRef | undefined;
  construct?: string;
  /** OPTIONAL real generated column range within the sub-region's own
   *  single `rel` line — 1-based, half-open `[startCol, endCol)`, straight
   *  passthrough into `SourceMapRegion.targetCol` (see there for the
   *  convention).  Only ever set by `statementSubRegions`'s `exprMarks`
   *  parameter below; a plain per-statement sub-region carries none. */
  col?: [number, number];
}

/** One expression-level mark inside a SINGLE already-rendered statement
 *  chunk (span-tracking-emission.md) — `start`/`end`
 *  are 0-based, end-exclusive character offsets into that OWNING chunk
 *  string (not the whole fragment), paired with the origin the marked
 *  sub-expression resolved to.  Produced by a backend's marks-carrying
 *  statement helper (e.g. `statementExprMarks` in
 *  `src/generator/typescript/render-stmt.ts`) by locating a
 *  `renderExprWithMarks` result's text inside the chunk via the same
 *  one-occurrence anchor discipline `fragment()` uses below. */
export interface ChunkMark {
  start: number;
  end: number;
  origin: OriginRef;
}

/** One `fragment()` sub-region per statement, keyed to the chunk list a
 *  backend's chunk-producing statement renderer built from the SAME
 *  statements array (same length, same order — one chunk per statement,
 *  chunks joined with `"\n"` to form the fragment).  `rel` is a 1-based
 *  inclusive line range relative to the fragment's own first line; a
 *  statement with no `origin` (synthesized) is simply omitted.
 *  Origin-generic on purpose: `StmtIR` and `WorkflowStmtIR` both satisfy
 *  the element shape, so every backend shares this one cursor walk.
 *
 *  `exprMarks`, when passed, layers FINER column-level sub-regions onto the
 *  same cursor walk: `exprMarks[i]` is the `ChunkMark[]` for `chunks[i]`
 * (span-tracking-emission.md,; TS/Hono only — every other caller
 *  omits the parameter).  Each mark's chunk-relative offset is turned into a
 *  (line, col) via the shared `offsetToLineCol`; a mark whose start and end
 *  fall on DIFFERENT lines is skipped.  Only single-line
 *  `let`/`assign`/`return` RHS expressions are marked, so that should not
 *  occur — but a multi-line mark has no single `col` to report, and an honest
 *  skip beats a wrong one. */
export function statementSubRegions(
  stmts: readonly { origin?: OriginRef }[],
  chunks: readonly string[],
  construct: string,
  exprMarks?: readonly (readonly ChunkMark[])[],
): SourceMapSubRegion[] {
  const regions: SourceMapSubRegion[] = [];
  let cursor = 1;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    const chunkLines = (chunk.match(/\n/g)?.length ?? 0) + 1;
    const origin = stmts[i]?.origin;
    if (origin) regions.push({ rel: [cursor, cursor + chunkLines - 1], origin, construct });
    for (const mark of exprMarks?.[i] ?? []) {
      const startPos = offsetToLineCol(chunk, mark.start);
      const endPos = offsetToLineCol(chunk, mark.end);
      if (startPos.line !== endPos.line) continue;
      const absLine = cursor + startPos.line - 1;
      regions.push({
        rel: [absLine, absLine],
        origin: mark.origin,
        construct,
        col: [startPos.col, endPos.col],
      });
    }
    cursor += chunkLines;
  }
  return regions;
}

/** The DECLARATION-level sub-region for a member whose body was rendered as
 *  `chunks` — one region covering the whole fragment, carrying the MEMBER's
 *  own origin (the `operation foo(...) {` header span) rather than any
 *  statement's.
 *
 *  Why it exists (finding F-021).  Before it, the only regions a member
 *  produced were per-STATEMENT (from {@link statementSubRegions}) plus the
 *  enclosing whole-FILE region, so `ddd breakpoints --line <the declaration
 *  line>` had nothing that started at the declaration: every statement region
 *  missed the header line, the file region contained it — and
 *  `translateBreakpoint` drops containing regions only when a narrower one
 *  matched, so the answer degraded to `<file>:1`.  Exactly the lines an
 *  engineer sets a breakpoint on resolved to the import block.
 *
 *  Spanning the body (not the signature) is deliberate: it is the first line
 *  a debugger can actually stop on, and it keeps this region strictly
 *  narrower — in TARGET terms — than the file region it replaces.  In ORIGIN
 *  terms it is wider than any statement inside it, so `translateBreakpoint`'s
 *  narrowest-origin-span ordering still prefers the precise statement region
 *  for a statement line, and this one only wins where nothing finer overlaps:
 *  the declaration line itself. */
export function declarationSubRegion(
  origin: OriginRef | undefined,
  chunks: readonly string[],
  construct: string,
): SourceMapSubRegion[] {
  if (!origin || chunks.length === 0) return [];
  const lines = lineCount(chunks.join("\n"));
  return [{ rel: [1, lines], origin, construct }];
}

/** Number of 1-based lines `content` spans.  A trailing `"\n"` doesn't
 *  count as an extra (empty) final line.  Exported for the callers that
 *  build a single-subregion `fragment()` call per statement (rather than
 *  the cursor-walked `statementSubRegions` — the elixir workflow/reactor
 *  bodies, whose bucketing REORDERS statements relative to source order, so
 *  the single-fragment relative-cursor shape doesn't apply; see M13,
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/source-map-and-debugging.md). */
export function lineCount(content: string): number {
  const parts = content.split("\n");
  const n = content.endsWith("\n") ? parts.length - 1 : parts.length;
  return Math.max(1, n);
}

/** 1-based line number of `content[idx]` — the line `idx` (a match start)
 *  falls on, counting every `"\n"` strictly before it. */
function lineAt(content: string, idx: number): number {
  let n = 1;
  for (let i = 0; i < idx; i++) if (content[i] === "\n") n++;
  return n;
}

/** 1-based (line, col) of `offset` within `text` — this is the
 *  origin-tooling shared home for byte-offset → (line, col) conversion
 *  (`OriginRef` spans stay byte offsets everywhere else; this is the
 *  conversion boundary).  Consumed by `src/system/sourcemap-v3.ts` (which
 *  converts to the 0-based pairs the Source Map v3 spec uses at its own
 *  call site) and by the .NET enhanced `#line` directive weave
 *  (`src/generator/dotnet/emit/entity.ts`), which wants 1-based pairs
 *  directly — C#'s `#line (line,col)-(line,col)` form is 1-based. */
export function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, col: offset - lineStart + 1 };
}

export class SourceMapRecorder {
  private readonly store: Map<string, SourceMapRegion[]>;
  private readonly prefix: string;

  private constructor(store: Map<string, SourceMapRegion[]>, prefix: string) {
    this.store = store;
    this.prefix = prefix;
  }

  static create(): SourceMapRecorder {
    return new SourceMapRecorder(new Map(), "");
  }

  /** View that prefixes every recorded path with `${prefix}/`.  Shares the
   *  underlying store, so regions recorded through a scoped view are
   *  visible via `entries()` on the recorder it was scoped from. */
  scope(prefix: string): SourceMapRecorder {
    const nested = this.prefix ? `${this.prefix}/${prefix}` : prefix;
    return new SourceMapRecorder(this.store, nested);
  }

  /** Record a whole-file region `[1, lineCount(content)]`.  No-op when
   *  `origin` is undefined — derived/synthesized IR nodes (auto-findAll,
   *  etc.) carry no origin and are silently skipped, never faked. */
  file(path: string, content: string, origin: OriginRef | undefined, construct?: string): void {
    if (!origin) return;
    this.push(path, { target: [1, lineCount(content)], origin, construct });
  }

  /** Forget the file at `path`: it is left out of the project after all. */
  drop(path: string): void {
    this.store.delete(this.prefix ? `${this.prefix}/${path}` : path);
  }

  /** Record statement-granular sub-regions inside a single already-emitted
   *  fragment (e.g. one operation body) of an emitted file.  Anchors
   *  `fragmentText` in `content` by exact-text search rather than tracking
   *  offsets through the renderer:
   *
   *  - absent, or present more than once, in `content` → record NOTHING
   *    (an honest skip — a non-unique anchor would be a guess, not a fact);
   *  - otherwise, the fragment's absolute start line is `content`'s line at
   *    the match index, and each `subRegions` entry with a defined `origin`
   *    is pushed as a `[abs + rel[0] - 1, abs + rel[1] - 1]` region (`rel`
   *    is 1-based and relative to the fragment's own first line).
   *
   *  A sub-region with `origin: undefined` (a synthesized statement) is
   *  skipped silently, same as `file()`.
   *
   *  `within`, when given, is the text of the span that holds the fragment
   *  (its whole function): the span is anchored first, by the same rule, and
   *  the fragment inside it — for a body a file renders twice, once per
   *  function.
   *
   *  `spelling`, when given, says how `content` was rewritten after the
   *  fragment was rendered; a column is reported where its character stands in
   *  the rewritten text.  The rewrite keeps every line. */
  fragment(
    path: string,
    content: string,
    fragmentText: string,
    subRegions: readonly SourceMapSubRegion[],
    within?: string,
    spelling?: Spelling,
  ): void {
    // A fragment still carrying `ref()` import markers can never match the
    // finalized module text — fail loudly instead of silently dropping its
    // regions (M-T9.84: spell it with `spellMarkers` first).
    if (hasMarkers(fragmentText)) {
      throw new Error(`${path}: source-map fragment carries unresolved import markers`);
    }
    const spanIdx = within === undefined ? 0 : uniqueIndex(content, within);
    if (spanIdx === -1) return;
    const span = within ?? content;
    const relIdx = uniqueIndex(span, fragmentText);
    if (relIdx === -1) return;
    const abs = lineAt(content, spanIdx + relIdx);
    for (const sub of subRegions) {
      if (!sub.origin) continue;
      this.push(path, {
        target: [abs + sub.rel[0] - 1, abs + sub.rel[1] - 1],
        origin: sub.origin,
        construct: sub.construct,
        ...(sub.col
          ? {
              targetCol: spelling
                ? respelledColumns(spelling, abs + sub.rel[0] - 1, sub.col)
                : sub.col,
            }
          : {}),
      });
    }
  }

  private push(path: string, region: SourceMapRegion): void {
    const key = this.prefix ? `${this.prefix}/${path}` : path;
    const existing = this.store.get(key);
    if (existing) existing.push(region);
    else this.store.set(key, [region]);
  }

  entries(): ReadonlyMap<string, readonly SourceMapRegion[]> {
    return this.store;
  }

  /** Record `other`'s regions here, each path passed through `move`: a file
   *  an emitter rewrote after recording (moved to another path, header lines
   *  added above its body) keeps its regions pointing at the same text.  A
   *  whole-file region stays whole-file; any other shifts by `shift` lines.
   *  A path `move` maps to `undefined` was not written and is dropped. */
  adopt(
    other: SourceMapRecorder,
    move: (
      path: string,
    ) => { path: string; shift: number; lines: number; wasLines: number } | undefined,
  ): void {
    for (const [from, regions] of other.entries()) {
      const to = move(from);
      if (to === undefined) continue;
      for (const r of regions) {
        const whole = r.target[0] === 1 && r.target[1] === to.wasLines;
        this.push(to.path, {
          ...r,
          target: whole ? [1, to.lines] : [r.target[0] + to.shift, r.target[1] + to.shift],
        });
      }
    }
  }
}

/** The columns `col` of line `line` of the text an emitter wrote, in the text
 *  it was respelled to. */
function respelledColumns(
  spelling: Spelling,
  line: number,
  col: readonly [number, number],
): [number, number] {
  let start = 0;
  for (let n = 1; n < line; n++) start = spelling.reserved.indexOf("\n", start) + 1;
  const moved = spelledOffset(spelling, start);
  return [
    spelledOffset(spelling, start + col[0] - 1) - moved + 1,
    spelledOffset(spelling, start + col[1] - 1) - moved + 1,
  ];
}

/** The index of `text`'s one occurrence in `content`; -1 when it is absent or
 *  occurs more than once. */
function uniqueIndex(content: string, text: string): number {
  const first = content.indexOf(text);
  if (first === -1 || content.indexOf(text, first + 1) !== -1) return -1;
  return first;
}
