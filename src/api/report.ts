// ---------------------------------------------------------------------------
// Structured-diagnostics serializers — the pure core that turns Langium
// (phases ①③④) and IR (phase ⑦) diagnostics into the contract wire shape
// (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/ai-diagnostics-contract.md).  Transport-neutral: consumed by
// the CLI, the (future) MCP server, the LSP adapters, and the in-browser
// playground alike.  No Node-only imports — safe in the browser.
// ---------------------------------------------------------------------------

import { type AstNode, CstUtils, type LangiumDocument } from "langium";
import type { Diagnostic } from "vscode-languageserver-types";
import { isAdvisoryCode } from "../diagnostics/advisory.js";
import type {
  GenerateDeployable,
  GenerateReport,
  JsonDiagnostic,
  JsonPhase,
  JsonReportSummary,
  JsonSeverity,
  ValidateReport,
} from "../diagnostics/contract.js";
import {
  irDiagnosticSourceRef,
  type LoomDiagnostic,
  offsetToPosition,
} from "../ir/validate/validate.js";
import { diagnosticCode } from "../language/diagnostic-code.js";
import { fixHintFor } from "../language/fix-hints.js";
import type { Model } from "../language/generated/ast.js";
import { addressOf, buildOutline } from "../language/print/index.js";
import { TOOLCHAIN_VERSION } from "../util/toolchain-version.js";

/** The `loomVersion` field and the CLI `.version()`: the toolchain version. */
export const LOOM_VERSION = TOOLCHAIN_VERSION;

/** Defensive fallback for an IR diagnostic that somehow lacks a `code`.
 *  Every `diags.push` in `validate.ts` now carries a stable `loom.*` code
 *  (gated by test/ir/diagnostic-codes-completeness.test.ts), so this should
 *  not fire in practice — it only guards a future uncoded addition. */
const IR_FALLBACK_CODE = "loom.ir-validate";

function severityOf(d: Diagnostic): JsonSeverity {
  return d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info";
}

/** The internal Langium phase marker, stashed on `Diagnostic.data.code` for
 *  lex/parse/link errors (validator diagnostics carry a `loom.*` `code`). */
function dataCode(d: Diagnostic): string | undefined {
  return (d.data as { code?: string } | undefined)?.code;
}

function phaseOf(d: Diagnostic): JsonPhase {
  switch (dataCode(d)) {
    case "lexing-error":
    case "parsing-error":
    case "loom.version-mismatch":
      return "parse";
    case "linking-error":
      return "scope-link";
    default:
      return "ast-validate";
  }
}

/** Resolve a CST-backed diagnostic to its AST node + address + source slice
 *  (best-effort; all fields may be absent). */
function locate(
  d: Diagnostic,
  doc: LangiumDocument,
): { ast?: AstNode; node?: string; sourceText?: string } {
  try {
    const rootCst = doc.parseResult?.value?.$cstNode;
    if (!rootCst) return {};
    const offset = doc.textDocument.offsetAt(d.range.start);
    const leaf = CstUtils.findLeafNodeAtOffset(rootCst, offset);
    const ast = leaf?.astNode;
    if (!ast) return {};
    const node = addressOf(ast);
    const raw = ast.$cstNode?.text;
    const sourceText = raw ? raw.split("\n", 1)[0]?.slice(0, 200) : undefined;
    return { ast, node, sourceText };
  } catch {
    return {};
  }
}

export function langiumDiagnosticToJson(d: Diagnostic, doc: LangiumDocument): JsonDiagnostic {
  const { ast, node, sourceText } = locate(d, doc);
  const fixHint = ast ? fixHintFor(d, doc, ast) : undefined;
  return {
    code: diagnosticCode(d),
    severity: severityOf(d),
    phase: phaseOf(d),
    message: typeof d.message === "string" ? d.message : d.message.value,
    ...(node ? { node } : {}),
    range: {
      start: { line: d.range.start.line, character: d.range.start.character },
      end: { line: d.range.end.line, character: d.range.end.character },
    },
    ...(sourceText ? { sourceText } : {}),
    ...(fixHint ? { fixHint } : {}),
  };
}

export function irDiagnosticToJson(d: LoomDiagnostic, doc?: LangiumDocument): JsonDiagnostic {
  const range = doc ? irDiagnosticRange(d, doc) : undefined;
  return {
    code: d.code ?? IR_FALLBACK_CODE,
    severity: d.severity,
    phase: "ir-validate",
    message: d.message,
    ...(isAdvisoryCode(d.code) ? { advisory: true as const } : {}),
    // `source` stays the location handle; a diagnostic whose check attached
    // the IR node's `origin` ALSO carries the CST range it resolves to.
    ...(d.source ? { node: d.source } : {}),
    ...(range ? { range } : {}),
  };
}

/** The wire `range` of an IR diagnostic's `origin`, when that origin resolves
 *  to a span inside `doc` (the model being validated).  Undefined for an
 *  origin-less diagnostic or one pointing into another document. */
function irDiagnosticRange(d: LoomDiagnostic, doc: LangiumDocument): JsonDiagnostic["range"] {
  const ref = irDiagnosticSourceRef(d);
  if (!ref || ref.path !== doc.uri.path) return undefined;
  const text = doc.textDocument.getText();
  return {
    start: offsetToPosition(text, ref.span.start),
    end: offsetToPosition(text, ref.span.end),
  };
}

/**
 * Total, deterministic order (contract §3.4): CST-ranged diagnostics first by
 * (line, character) — an IR diagnostic with an `origin` counts as ranged —
 * then rangeless (IR) diagnostics, all tie-broken by
 * (code, node) so two runs over the same model are byte-identical.
 */
export function sortDiagnostics(diags: JsonDiagnostic[]): JsonDiagnostic[] {
  return [...diags].sort((a, b) => {
    const fa = a.file ?? "";
    const fb = b.file ?? "";
    if (fa !== fb) return fa < fb ? -1 : 1;
    if (a.range && !b.range) return -1;
    if (!a.range && b.range) return 1;
    if (a.range && b.range) {
      if (a.range.start.line !== b.range.start.line) return a.range.start.line - b.range.start.line;
      if (a.range.start.character !== b.range.start.character)
        return a.range.start.character - b.range.start.character;
    }
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    const na = a.node ?? "";
    const nb = b.node ?? "";
    return na < nb ? -1 : na > nb ? 1 : 0;
  });
}

/** The report tally.  Advisory diagnostics count as `suggestions`, not
 *  `warnings` — the same split the CLI's human footer and `Suggestions (N):`
 *  heading make, so `parse` and `parse --json` agree on the count. */
function summarise(diagnostics: JsonDiagnostic[]): JsonReportSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  let suggestions = 0;
  for (const d of diagnostics) {
    if (d.severity === "error") errors++;
    else if (d.advisory) suggestions++;
    else if (d.severity === "warning") warnings++;
    else infos++;
  }
  return { errors, warnings, infos, suggestions };
}

/** One document of a project and what phases ①–④ reported on it. */
export interface DocumentDiagnostics {
  doc: LangiumDocument;
  diagnostics: Diagnostic[];
}

/** Every diagnostic of a project in wire shape.  With more than one document
 *  each located diagnostic names its `file`: a range alone does not say which
 *  one it is in.  An IR diagnostic is ranged in the document its origin points
 *  into. */
export function projectDiagnosticsToJson(
  documents: readonly DocumentDiagnostics[],
  irDiagnostics: readonly LoomDiagnostic[],
): JsonDiagnostic[] {
  const many = documents.length > 1;
  const named = (d: JsonDiagnostic, doc: LangiumDocument): JsonDiagnostic =>
    many ? { ...d, file: doc.uri.fsPath } : d;
  return [
    ...documents.flatMap(({ doc, diagnostics }) =>
      diagnostics.map((d) => named(langiumDiagnosticToJson(d, doc), doc)),
    ),
    ...irDiagnostics.map((d) => {
      const { doc, json } = irDiagnosticIn(
        documents.map((at) => at.doc),
        d,
      );
      return doc ? named(json, doc) : json;
    }),
  ];
}

/** An IR diagnostic in wire shape, and the document of the project its origin points
 *  into. */
export function irDiagnosticIn(
  documents: readonly LangiumDocument[],
  d: LoomDiagnostic,
): { doc?: LangiumDocument; json: JsonDiagnostic } {
  const path = irDiagnosticSourceRef(d)?.path;
  const doc = documents.length > 1 ? documents.find((at) => at.uri.path === path) : documents[0];
  return { doc, json: irDiagnosticToJson(d, doc) };
}

export function buildValidateReport(args: {
  modelPath: string;
  /** The entry document, its diagnostics and its model. */
  doc: LangiumDocument;
  langiumDiagnostics: Diagnostic[];
  model: Model | undefined;
  /** The documents it imports, when the project has more than one. */
  imported?: readonly (DocumentDiagnostics & { model?: Model })[];
  irDiagnostics: LoomDiagnostic[];
}): ValidateReport {
  const imported = args.imported ?? [];
  const diagnostics = sortDiagnostics(
    projectDiagnosticsToJson(
      [...imported, { doc: args.doc, diagnostics: args.langiumDiagnostics }],
      args.irDiagnostics,
    ),
  );
  const summary = summarise(diagnostics);

  // Outline is always a valid object, even on a broken AST (contract §6).
  const outline: ValidateReport["outline"] = { systems: [], contexts: [] };
  for (const model of [args.model, ...imported.map((d) => d.model)]) {
    if (!model) continue;
    try {
      const own = buildOutline(model);
      outline.systems.push(...own.systems);
      outline.contexts.push(...own.contexts);
    } catch {
      // that document contributes nothing
    }
  }

  return {
    loomVersion: LOOM_VERSION,
    model: args.modelPath,
    ok: summary.errors === 0,
    summary,
    diagnostics,
    outline,
  };
}

export function buildGenerateReport(args: {
  modelPath: string;
  diagnostics: JsonDiagnostic[];
  deployables: GenerateDeployable[];
}): GenerateReport {
  const diagnostics = sortDiagnostics(args.diagnostics);
  const summary = summarise(diagnostics);
  return {
    loomVersion: LOOM_VERSION,
    model: args.modelPath,
    ok: summary.errors === 0,
    summary,
    diagnostics,
    deployables: args.deployables,
  };
}
