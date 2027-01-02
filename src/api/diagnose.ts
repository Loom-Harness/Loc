// The diagnostics of a built project, phases ①–⑦: the one path behind `ddd parse`, the
// toolkit's `validate()` / `generate()` and the editor (`src/lsp/whole-model.ts`).

import type { LangiumDocument } from "langium";
import type { Diagnostic } from "vscode-languageserver-types";
import { diagMessage } from "../diagnostics/messages.js";
import { enrichLoomModel } from "../ir/enrich/enrichments.js";
import { lowerProject } from "../ir/lower/lower.js";
import type { EnrichedLoomModel } from "../ir/types/loom-ir.js";
import { CREATE_POSITION_CODE } from "../ir/validate/checks/create-position-checks.js";
import { IR_ILL_FORMED_CODE } from "../ir/validate/checks/lowering-checks.js";
import { MEMBER_UNRESOLVED_CODE } from "../ir/validate/checks/member-resolution-checks.js";
import { UNRESOLVED_TYPE_CODE } from "../ir/validate/checks/unresolved-type-checks.js";
import {
  type LoomDiagnostic,
  type ValidateLoomModelOptions,
  validateLoomModelSteps,
} from "../ir/validate/validate.js";
import type { Model } from "../language/generated/ast.js";
import { inLanguageOf } from "../util/naming.js";
import { runSteps, type Steps } from "../util/steps.js";
import type { DocumentDiagnostics } from "./report.js";

/** Options shared by `validate()` / `generate()`. */
export interface ToolkitOptions {
  /** The path reported as the diagnostics' source. */
  path?: string;
  /** Reads a custom `design:` pack so phase ⑦ can check it.  The source is
   *  parsed in memory, so the toolkit never touches a filesystem itself: a
   *  Node host passes `fsDesignPackInspector(<the .ddd's dir>)`; without one,
   *  custom packs are not inspected. */
  designPacks?: ValidateLoomModelOptions["designPacks"];
}

/** A built project: the entry document and every document it reaches through
 *  `import` (the entry among them).  A host that can read files loads one
 *  (`loadProject`); a source-only call is a project of one document. */
export interface ProjectDocuments {
  entry: LangiumDocument<Model>;
  all: readonly LangiumDocument<Model>[];
}

export interface ProjectDiagnostics {
  /** What phases ①–④ reported, per document. */
  langium: DocumentDiagnostics[];
  /** What phases ⑤–⑦ reported on the whole model. */
  ir: LoomDiagnostic[];
  /** The model they reported on; absent when the project did not reach them. */
  loom?: EnrichedLoomModel;
}

/** A parse/lex error (or a source written for another language version)
 *  means the AST is incomplete and lowering can throw —
 *  callers skip the IR phases when this is true (contract §6). */
export function hasParseError(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => {
    const code = (d.data as { code?: string } | undefined)?.code;
    return (
      d.severity === 1 &&
      (code === "parsing-error" || code === "lexing-error" || code === "loom.version-mismatch")
    );
  });
}

/** What speaks only for a model nothing else refuses.  The IR layer cannot see the AST
 *  layer's errors, so a host holding both drops these when it has some. */
const BACKSTOPS: ReadonlySet<string> = new Set([
  UNRESOLVED_TYPE_CODE,
  IR_ILL_FORMED_CODE,
  CREATE_POSITION_CODE,
  MEMBER_UNRESOLVED_CODE,
  // It repeats what the AST member check already says.
  "loom.unknown-method",
]);

function withoutBackstops(
  langium: readonly Diagnostic[],
  ir: readonly LoomDiagnostic[],
): LoomDiagnostic[] {
  const refused = langium.some((d) => d.severity === 1);
  return ir.filter((d) => !refused || !BACKSTOPS.has(d.code ?? ""));
}

/** The IR phases (lower → enrich → IR-validate) over a parsed project; an
 *  internal failure is a single diagnostic rather than a throw. */
function* irDiagnosticSteps(
  models: readonly Model[],
  path: string,
  options: ToolkitOptions,
): Steps<Omit<ProjectDiagnostics, "langium">> {
  try {
    const lowered = lowerProject(models);
    yield;
    // The dictionary enrichment installs is put back: an editor holds several projects.
    const loom = inLanguageOf(lowered, () => enrichLoomModel(lowered));
    yield;
    const ir = yield* validateLoomModelSteps(loom, { designPacks: options.designPacks });
    return { ir, loom };
  } catch (err) {
    return {
      ir: [
        {
          severity: "error",
          message: diagMessage("loom.ir-internal#generation", {
            err: err instanceof Error ? err.message : String(err),
          }),
          source: path,
          code: "loom.ir-internal",
        },
      ],
    };
  }
}

/** The IR diagnostics of a project whose documents reported `langium`. */
export function* projectIrSteps(
  langium: readonly DocumentDiagnostics[],
  path: string,
  options: ToolkitOptions,
): Steps<Omit<ProjectDiagnostics, "langium">> {
  const models = langium.map(({ doc }) => doc.parseResult.value as Model | undefined);
  const flat = langium.flatMap((d) => d.diagnostics);
  if (!models.every((m): m is Model => !!m) || hasParseError(flat)) return { ir: [] };
  const { ir, loom } = yield* irDiagnosticSteps(models, path, options);
  return { ir: withoutBackstops(flat, ir), loom };
}

export function diagnose(
  project: ProjectDocuments,
  path: string,
  options: ToolkitOptions,
): ProjectDiagnostics {
  const langium = project.all.map((doc) => ({ doc, diagnostics: [...(doc.diagnostics ?? [])] }));
  return { langium, ...runSteps(projectIrSteps(langium, path, options)) };
}
