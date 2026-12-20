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

/** A root whose `version` line is absent is an error (`loom.version-missing`)
 *  when this is `true`.  It is `false` while the shipped models are swept to
 *  carry the line; the sweep sets it. */
export const VERSION_LINE_REQUIRED = false;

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

function skipTrivia(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      i++;
    } else if (c === 47 /* / */ && text.charCodeAt(i + 1) === 47) {
      while (i < text.length && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i++;
    } else if (c === 47 && text.charCodeAt(i + 1) === 42 /* * */) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      break;
    }
  }
  return i;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isWordChar(c: number): boolean {
  return isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}
