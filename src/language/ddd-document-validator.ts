// ---------------------------------------------------------------------------
// Document validation policy — WHAT IS EVEN WORTH SAYING once the parse broke.
//
// Langium's default runs every phase unconditionally: lexer errors, then
// parser errors, then linking errors, then the AST validators.  On a file
// that parses cleanly that is exactly right.  On a file with ONE syntax error
// it is a fire hose of fiction, because every later phase is reading an AST
// that is missing whole subtrees.  A single unsupported operator in a page
// body produced, on the field-test model:
//
//   * 7 × "v2 syntax: construct 'Alert' with builder-call form" at 1:1 —
//     the validator walking a `ui` block the parser never finished, with no
//     CST to attach to, so every one of them landed on line 1;
//   * 3 × "Duplicate api 'issues'" — the same declaration recovered twice;
//   * "Could not resolve reference to Ui named 'WebApp'" — the `ui` the
//     parser dropped;
//   * 6 further parse errors, each one the previous one's resynchronisation.
//
// Fifteen errors, one cause, and the cause was not among them.  So:
//
//   1. STOP AFTER A LEX/PARSE ERROR.  Linking and validation are skipped
//      wholesale — nothing they could say about a truncated AST is
//      trustworthy.  Langium already has the switches for this
//      (`stopAfterLexingErrors` / `stopAfterParsingErrors`); Loom just turns
//      them on for every caller instead of leaving them to each entry point.
//   2. REPORT THE FIRST PARSE ERROR ONLY.  After a mismatch the parser
//      resynchronises and everything it says next is downstream of a guess.
//      One accurate position beats seven speculative ones; the next run
//      reports the next real error.
//   3. REPORT IT WHERE IT ACTUALLY IS — see `refineParseErrorOffset` in
//      `parse-errors.ts` for the ALL(*) builder-call walk-back.
//
// The IR phases were already gated on a clean parse (`hasParseError` in
// `src/api/index.ts`, the early `process.exit` in `runParse`), so this closes
// the last phase that spoke over a broken AST.
// ---------------------------------------------------------------------------

import {
  type AstNode,
  type Cancellation,
  DefaultDocumentValidator,
  type DiagnosticInfo,
  GrammarUtils,
  type LangiumCoreServices,
  type LangiumDocument,
  type LinkingError,
  type ParseResult,
  UriUtils,
  type ValidationOptions,
  type ValidationSeverity,
} from "langium";
import type { Diagnostic } from "vscode-languageserver-types";
import { diagMessage } from "../diagnostics/messages.js";
import { LANGUAGE_VERSION } from "../util/toolchain-version.js";
import { channelTenantClause } from "./channel-tenant-clause.js";
import { diagnosticCode } from "./diagnostic-code.js";
import { matchedEnum } from "./enum-match.js";
import { isVariantArm, isVariantStmtArm } from "./generated/ast.js";
import { mismatchedLanguageVersion, type ScannedVersion } from "./language-version.js";
import { macroCallSiteOf } from "./macro-origin.js";
import { misplacedDeclaration } from "./misplaced-declaration.js";
import {
  bareConditionForm,
  declaredFind,
  projectionClauseOrder,
  refineParseErrorOffset,
  reservedDeclarationName,
  ruleParserOf,
  sortText,
  sourceTextOf,
  twoCallerWords,
} from "./parse-errors.js";
import { removedSpelling } from "./removed-spellings.js";
import { storageConfigKey } from "./storage-config-key.js";

/** An unresolved name written as a match arm that names no declaration: `Ok`,
 *  or a value of the enum the match is over.  A name that enum does not have is
 *  reported by `checkEnumMatches`. */
function isNamedCase(error: LinkingError): boolean {
  const { container, reference } = error.info;
  const atom = container.$container;
  const arm = atom?.$container;
  if (!arm || !(isVariantArm(arm) || isVariantStmtArm(arm)) || arm.varType !== atom) return false;
  return reference.$refText === "Ok" || matchedEnum(arm.$container) !== undefined;
}

export class DddDocumentValidator extends DefaultDocumentValidator {
  private readonly coreServices: LangiumCoreServices;

  constructor(services: LangiumCoreServices) {
    super(services);
    this.coreServices = services;
  }

  /** Every caller gets the stop-after-lex/parse policy, whatever options it
   *  passed.  An explicit `false` from a caller is honoured — the LSP or a
   *  test may deliberately want the noisy behaviour — but nobody has to
   *  remember to ask for the quiet one. */
  override async validateDocument(
    document: LangiumDocument,
    options: ValidationOptions = {},
    cancelToken?: Cancellation.CancellationToken,
  ): Promise<Diagnostic[]> {
    // A source written for another language version is read against a
    // grammar it was not written for, so nothing else said about it is
    // trustworthy: the mismatch is its only diagnostic.
    const mismatch = mismatchedLanguageVersion(document.textDocument.getText());
    if (mismatch) return [versionMismatchDiagnostic(document, mismatch)];
    const found = await super.validateDocument(
      document,
      {
        stopAfterLexingErrors: true,
        stopAfterParsingErrors: true,
        ...options,
      },
      cancelToken,
    );
    for (const d of found) d.code ??= diagnosticCode(d);
    return found;
  }

  /** A diagnostic raised on a macro-synthesised node lands on the `with X(...)`
   *  clause that produced it, and says which macro wrote the code.  Such a
   *  node has no `$cstNode` of its own (the factories build it in memory), so
   *  Langium's range lookup would otherwise fall back to 1:1 — a position the
   *  user cannot act on, in text they never wrote.  The diagnostic keeps its
   *  own code; only the range and the attribution change.  Every AST-phase
   *  diagnostic (validators, type system, linking) is built here, so the
   *  redirect needs no per-check cooperation. */
  protected override toDiagnostic<N extends AstNode>(
    severity: ValidationSeverity,
    message: string,
    info: DiagnosticInfo<N, string>,
  ): Diagnostic {
    if (info.range || info.node.$cstNode) return super.toDiagnostic(severity, message, info);
    const site = macroCallSiteOf(info.node);
    const callCst = site?.callNode.$cstNode;
    if (!site || !callCst) return super.toDiagnostic(severity, message, info);
    const nameCst = GrammarUtils.findNodeForProperty(callCst, "name") ?? callCst;
    return super.toDiagnostic(
      severity,
      diagMessage("loom.macro-synthesised", { message, macro: site.macroName }),
      { ...info, range: nameCst.range },
    );
  }

  /** A character the language has no token for, in a spelling it dropped
   *  (`payload P = A | B`), names the replacement like a parse error does. */
  protected override processLexingErrors(
    parseResult: ParseResult,
    diagnostics: Diagnostic[],
    options: ValidationOptions,
  ): void {
    const before = diagnostics.length;
    super.processLexingErrors(parseResult, diagnostics, options);
    const text = sourceTextOf(parseResult);
    if (!text) return;
    parseResult.lexerErrors.forEach((e, i) => {
      const diagnostic = diagnostics[before + i];
      const removed = removedSpelling(e.offset, text);
      if (diagnostic && removed) rewrite(diagnostic, text, removed);
    });
  }

  /** A match arm may name no declaration, and its unresolved name is then not an
   *  error: `Ok => …` is the success arm of an operation that answers nothing
   *  (whether the subject is one is checked on the IR), and an arm over an enum
   *  value names one of its values. */
  protected override processLinkingErrors(
    document: LangiumDocument,
    diagnostics: Diagnostic[],
    options: ValidationOptions,
  ): void {
    const references = document.references.filter((r) => !(r.error && isNamedCase(r.error)));
    super.processLinkingErrors({ ...document, references }, diagnostics, options);
  }

  /** One parse diagnostic per document, at the innermost position we can
   *  justify.  Everything after the first error is recovery noise. */
  protected override processParsingErrors(
    parseResult: ParseResult,
    diagnostics: Diagnostic[],
    options: ValidationOptions,
  ): void {
    const [first] = parseResult.parserErrors;
    if (!first) return;

    const before = diagnostics.length;
    super.processParsingErrors({ ...parseResult, parserErrors: [first] }, diagnostics, options);
    const diagnostic = diagnostics[before];
    if (!diagnostic) return;

    const text = sourceTextOf(parseResult);
    if (!text) return;
    const found =
      removedSpelling(first.token.startOffset, text) ??
      refineParseErrorOffset(first, text, ruleParserOf(this.coreServices)) ??
      storageConfigKey(first, text) ??
      channelTenantClause(first, text) ??
      reservedDeclarationName(first, text) ??
      bareConditionForm(first, text) ??
      declaredFind(first, text) ??
      twoCallerWords(first.token.startOffset, text) ??
      projectionClauseOrder(first, text) ??
      misplacedDeclaration(first, text);
    const refined = sortText(found?.offset ?? first.token.startOffset, text) ?? found;
    if (!refined) return;
    rewrite(diagnostic, text, refined);
  }
}

/** The `loom.version-mismatch` diagnostic, on the `version N` line.  It
 *  carries the code in `data` like a parse error does, so every host that
 *  gates its later phases on a parse error gates on it too. */
function versionMismatchDiagnostic(document: LangiumDocument, scanned: ScannedVersion): Diagnostic {
  const text = document.textDocument.getText();
  const start = offsetToPosition(text, scanned.offset);
  return {
    severity: 1,
    range: { start, end: { line: start.line, character: start.character + scanned.length } },
    message: diagMessage("loom.version-mismatch", {
      file: UriUtils.basename(document.uri),
      written: scanned.version,
      current: LANGUAGE_VERSION,
    }),
    code: "loom.version-mismatch",
    source: "loom",
    data: { code: "loom.version-mismatch" },
  };
}

/** Put a rewritten failure's position and words on the diagnostic Langium built,
 *  which keeps its `data` (what tells a host the later phases were skipped). */
function rewrite(
  diagnostic: Diagnostic,
  text: string,
  to: { offset: number; length: number; message: string; code?: string },
): void {
  const start = offsetToPosition(text, to.offset);
  diagnostic.range = {
    start,
    end: { line: start.line, character: start.character + to.length },
  };
  diagnostic.message = to.message;
  if (to.code) diagnostic.code = to.code;
}

/** Line/character for an absolute offset.  The refinement walk works in
 *  offsets (it slices the source), and the diagnostic wants a position;
 *  `TextDocument` is not reachable from `processParsingErrors`, so convert
 *  here rather than thread a document through. */
function offsetToPosition(text: string, offset: number): { line: number; character: number } {
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, character: Math.max(0, Math.min(offset, text.length) - lineStart) };
}
