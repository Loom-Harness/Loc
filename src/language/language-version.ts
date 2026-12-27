// The language-version pre-scan: what `version N` a source says it is written
// for, read off the raw text before any parse.
//
// A model written for another language version may not parse under this
// grammar at all, so the version cannot be read from the AST: the scan skips
// whitespace and comments and reads `version <digits>` as the first statement.
// A mismatch then replaces every other diagnostic of the document
// (`DddDocumentValidator.validateDocument`), and the project loader does not
// follow the imports of a root that mismatches.
//
// Node-free: the CLI, the LSP, the toolkit and the playground all read it.

import { LANGUAGE_VERSION } from "../util/toolchain-version.js";

/** The `version N` statement at the head of a source. */
export interface ScannedVersion {
  /** The number the source names. */
  readonly version: number;
  /** Offset of the `version` word. */
  readonly offset: number;
  /** Length from `version` to the end of the number. */
  readonly length: number;
}

/** The `version N` that opens `text`, or `undefined` when the first statement
 *  is anything else. */
export function scanLanguageVersion(text: string): ScannedVersion | undefined {
  let i = skipTrivia(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (!text.startsWith("version", i) || isWordChar(text.charCodeAt(i + 7))) return undefined;
  const offset = i;
  i = skipTrivia(text, i + 7);
  const start = i;
  while (i < text.length && isDigit(text.charCodeAt(i))) i++;
  if (i === start || isWordChar(text.charCodeAt(i))) return undefined;
  return { version: Number(text.slice(start, i)), offset, length: i - offset };
}

/** The scanned version when it differs from the one this toolchain compiles. */
export function mismatchedLanguageVersion(text: string): ScannedVersion | undefined {
  const scanned = scanLanguageVersion(text);
  return scanned && scanned.version !== LANGUAGE_VERSION ? scanned : undefined;
}

/** One insertion or replacement in a source. */
export interface VersionLineEdit {
  readonly start: number;
  readonly end: number;
  readonly newText: string;
}

/** The edit that makes `text` open with `version <version>`, or `undefined`
 *  when it already does.  A line that stands there gets the number; otherwise
 *  the line goes below the file's header comment (the leading comment that a
 *  blank line sets off, or a first line that only names the file), else at the
 *  very top, so a comment written on the first declaration stays on it. */
export function versionLineEdit(
  text: string,
  version: number = LANGUAGE_VERSION,
): VersionLineEdit | undefined {
  const scanned = scanLanguageVersion(text);
  if (scanned) {
    if (scanned.version === version) return undefined;
    const end = scanned.offset + scanned.length;
    return { start: end - digitsBefore(text, end), end, newText: String(version) };
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const at = versionLineOffset(text);
  const next = text.slice(skipTrivia(text, at));
  const gap = next === "" || /^import\b/.test(next) ? "" : eol;
  return { start: at, end: at, newText: `version ${version}${eol}${gap}` };
}

/** `text` with `version <version>` as its first statement. */
export function withVersionLine(text: string, version: number = LANGUAGE_VERSION): string {
  const edit = versionLineEdit(text, version);
  return edit ? text.slice(0, edit.start) + edit.newText + text.slice(edit.end) : text;
}

function digitsBefore(text: string, end: number): number {
  let i = end;
  while (i > 0 && isDigit(text.charCodeAt(i - 1))) i--;
  return end - i;
}

/** Where a missing `version` line goes: a line start inside the leading trivia. */
function versionLineOffset(text: string): number {
  const top = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const title = /^\/\/ *\S+\.ddd[ \t]*\r?\n/.exec(text.slice(top));
  if (title) return top + title[0].length;
  const first = skipTrivia(text, top);
  let sawComment = false;
  let i = top;
  while (i < first) {
    if (text.charCodeAt(i) === 47) {
      sawComment = true;
      i = skipComment(text, i);
      continue;
    }
    // A whitespace run: two line ends in it are a blank line.
    let end = i;
    while (end < first && text.charCodeAt(end) !== 47) end++;
    const run = text.slice(i, end);
    if (sawComment && run.split("\n").length > 2) return i + run.lastIndexOf("\n") + 1;
    i = end;
  }
  return sawComment ? top : text.lastIndexOf("\n", first - 1) + 1 || top;
}

function skipTrivia(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      i++;
      continue;
    }
    const after = skipComment(text, i);
    if (after === i) break;
    i = after;
  }
  return i;
}

/** The offset past the comment that starts at `i`, or `i` when none does. */
function skipComment(text: string, i: number): number {
  if (text.charCodeAt(i) !== 47 /* / */) return i;
  if (text.charCodeAt(i + 1) === 47) {
    let j = i;
    while (j < text.length && text.charCodeAt(j) !== 10 && text.charCodeAt(j) !== 13) j++;
    return j;
  }
  if (text.charCodeAt(i + 1) === 42 /* * */) {
    const end = text.indexOf("*/", i + 2);
    return end < 0 ? text.length : end + 2;
  }
  return i;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isWordChar(c: number): boolean {
  return isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}
