// ---------------------------------------------------------------------------
// The Loom toolkit API — transport-neutral operations over a `.ddd` source.
//
// One core, many transports: the CLI, the (future) MCP server, the LSP
// adapters, and the in-browser playground all call these same functions, so
// the operation set never drifts per surface.  Everything here parses
// in-memory on EmptyFileSystem (no Node-only imports) and returns the contract
// wire shapes from `src/diagnostics/contract.ts`.
//
// Operations:
//   validate(source)      → ValidateReport   (diagnostics + outline)
//   generate(source)      → GenerateReport   (validation + deployable manifest)
//   applyPatches(src, ps) → PatchResult      (re-exported from language/)
// ---------------------------------------------------------------------------

import type { LangiumDocument } from "langium";
import type { Diagnostic } from "vscode-languageserver-types";
import type {
  GenerateReport,
  ModelAggregate,
  ModelView,
  Outline,
  PrimitiveCatalog,
  ValidateReport,
} from "../diagnostics/contract.js";
import { diagMessage } from "../diagnostics/messages.js";
import { enrichLoomModel } from "../ir/enrich/enrichments.js";
import { lowerModel, lowerProject, mergeLoomModels } from "../ir/lower/lower.js";
import type { EnrichedBoundedContextIR, TypeIR } from "../ir/types/loom-ir.js";
import { declaredResponseFor } from "../ir/util/declared-response.js";
import { responseWireFor } from "../ir/util/response-wire.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { typeLabel } from "../ir/util/type-label.js";
import { CREATE_POSITION_CODE } from "../ir/validate/checks/create-position-checks.js";
import { IR_ILL_FORMED_CODE } from "../ir/validate/checks/lowering-checks.js";
import { MEMBER_UNRESOLVED_CODE } from "../ir/validate/checks/member-resolution-checks.js";
import { UNRESOLVED_TYPE_CODE } from "../ir/validate/checks/unresolved-type-checks.js";
import {
  type LoomDiagnostic,
  type ValidateLoomModelOptions,
  validateLoomModel,
} from "../ir/validate/validate.js";
import type { Model } from "../language/generated/ast.js";
import type { ModelPatch, PatchResult } from "../language/model-patch.js";
import { applyPatches as applyPatchesTo } from "../language/model-patch.js";
import { buildOutline } from "../language/print/index.js";
import { withSharedDocument } from "../language/shared-services.js";
import { systemBriefs } from "../system/briefs.js";
import { generateSystemsFromLoom } from "../system/index.js";
import {
  renderSkeleton,
  type SkeletonForm,
  SkeletonTargetError,
  skeletonFormRefusal,
  skeletonTarget,
} from "../system/skeleton.js";
import { WALKER_LAYOUT_PRIMITIVES, WALKER_SUB_PRIMITIVES } from "../util/walker-primitive-names.js";
import { type CheckSource, renameRefusal } from "./rename-check.js";
import { buildGenerateReport, buildValidateReport, projectDiagnosticsToJson } from "./report.js";
import { planTestStubs, type TestStubPlan, type TestStubResult } from "./test-stubs.js";

export type {
  EditError,
  EditResult,
  FindSymbolResult,
  GenerateReport,
  HoverResult,
  JsonDiagnostic,
  ModelAggregate,
  ModelDeployable,
  ModelSystem,
  ModelView,
  ModelWireField,
  NavError,
  NavLocation,
  NavSymbol,
  NavTextEdit,
  Outline,
  PrimitiveCatalog,
  QuickfixResult,
  ReferencesResult,
  RenameResult,
  UnfoldMacroResult,
  ValidateReport,
} from "../diagnostics/contract.js";
export type {
  ModelPatch,
  PatchApplied,
  PatchError,
  PatchResult,
  PatchTextEdit,
} from "../language/model-patch.js";
export { resolvePatchEdits } from "../language/model-patch.js";
export {
  renderSkeleton,
  SKELETON_FILES,
  SkeletonTargetError,
  skeletonDeployables,
  skeletonTarget,
} from "../system/skeleton.js";
export type { ConformanceProbesReport } from "./conformance.js";
export { conformanceProbes } from "./conformance.js";
export type {
  ChangeClass,
  DiffReport,
  MigrationStepView,
  MigrationView,
  SnapshotFile,
  SnapshotReport,
  WireChangeView,
} from "./evolve.js";
export { diff, diffModels, snapshot } from "./evolve.js";
export { fixHintCodeActions, toLspDiagnostic, toLspDiagnostics } from "./lsp.js";
export type {
  ChainFile,
  MigrationStatusReport,
  ModuleMigrationStatus,
  RecordedFile,
  RecordMigrationOptions,
  RecordMigrationReport,
} from "./migrate.js";
export {
  migrationStatus,
  migrationStatusModels,
  recordMigration,
  recordMigrationModels,
} from "./migrate.js";
export { findSymbol, hover, references } from "./navigate.js";
export { quickfix, rename, unfoldMacro } from "./refactor.js";
export type { HatchesReport, HatchView, RenderFileReport, RenderOptions } from "./render.js";
export { hatches, renderFile } from "./render.js";
export { LOOM_VERSION } from "./report.js";
export { planTestStubs, type TestStub, type TestStubResult } from "./test-stubs.js";

interface ParsedSource {
  doc: LangiumDocument<Model>;
  model: Model | undefined;
  diagnostics: Diagnostic[];
}

/** Parse a `.ddd` source in-memory (lex → parse → link → AST-validate) on the
 *  shared service set and run `fn` while the document is live.  The document is
 *  removed afterwards, so `fn` must finish all AST/IR work before returning.
 *  Browser-safe (EmptyFileSystem). */
function withParsed<T>(source: string, fn: (parsed: ParsedSource) => Promise<T> | T): Promise<T> {
  return withSharedDocument(
    source,
    ({ doc }) =>
      fn({
        doc,
        model: doc.parseResult.value as Model | undefined,
        diagnostics: [...(doc.diagnostics ?? [])],
      }),
    { validation: true },
  );
}

/** A parse/lex error (or a source written for another language version)
 *  means the AST is incomplete and lowering can throw —
 *  callers skip the IR phases when this is true (contract §6). */
function hasParseError(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => {
    const code = (d.data as { code?: string } | undefined)?.code;
    return (
      d.severity === 1 &&
      (code === "parsing-error" || code === "lexing-error" || code === "loom.version-mismatch")
    );
  });
}

/** `loom.unresolved-type`, `loom.ir-ill-formed`, `loom.member-unresolved` and the
 *  factory-call position speak only for a model nothing else refuses; the IR layer cannot see the
 *  AST layer's errors, so a host holding both drops them when it has some. */
function withoutUnresolvedBackstop(langium: Diagnostic[], ir: LoomDiagnostic[]): LoomDiagnostic[] {
  if (!langium.some((d) => d.severity === 1)) return ir;
  // `loom.unknown-method` repeats what the AST member check already says.
  return ir.filter(
    (d) =>
      d.code !== UNRESOLVED_TYPE_CODE &&
      d.code !== IR_ILL_FORMED_CODE &&
      d.code !== CREATE_POSITION_CODE &&
      d.code !== MEMBER_UNRESOLVED_CODE &&
      d.code !== "loom.unknown-method",
  );
}

/** Run the IR phases (lower → enrich → IR-validate) over a parsed project,
 *  surfacing an internal failure as a single diagnostic rather than throwing. */
function irDiagnosticsFor(
  models: Model[],
  path: string,
  options: ValidateLoomModelOptions,
): LoomDiagnostic[] {
  try {
    return validateLoomModel(enrichLoomModel(lowerProject(models)), {
      designPacks: options.designPacks,
    });
  } catch (err) {
    return [
      {
        severity: "error",
        message: diagMessage("loom.ir-internal#generation", {
          err: err instanceof Error ? err.message : String(err),
        }),
        source: path,
        code: "loom.ir-internal",
      },
    ];
  }
}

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

/**
 * Validate a `.ddd` source — the `parse --json` / `validate --json` contract.
 * Runs the Langium phases AND the IR validator and returns the full
 * `ValidateReport` (coded, phase-attributed diagnostics + the outline).
 */
export async function validate(source: string, opts: ToolkitOptions = {}): Promise<ValidateReport> {
  return withParsed(source, ({ doc }) => validateDocuments({ entry: doc, all: [doc] }, opts));
}

/** A built project: the entry document and every document it reaches through
 *  `import` (the entry among them).  A host that can read files loads one
 *  (`loadProject`); a source-only call is a project of one document. */
export interface ProjectDocuments {
  entry: LangiumDocument<Model>;
  all: readonly LangiumDocument<Model>[];
}

/** The diagnostics of a built project, phases ①–⑦. */
function diagnose(project: ProjectDocuments, path: string, opts: ToolkitOptions) {
  const models = project.all.map((doc) => doc.parseResult.value as Model | undefined);
  const langium = project.all.map((doc) => ({ doc, diagnostics: [...(doc.diagnostics ?? [])] }));
  const flat = langium.flatMap((d) => d.diagnostics);
  const ir =
    models.every((m): m is Model => !!m) && !hasParseError(flat)
      ? withoutUnresolvedBackstop(flat, irDiagnosticsFor(models, path, opts))
      : [];
  return { models, langium, ir };
}

/** `validate()` over a whole project: every document's diagnostics, the IR
 *  checks over the merged model, and the outline of all of it. */
export function validateDocuments(
  project: ProjectDocuments,
  opts: ToolkitOptions = {},
): ValidateReport {
  const path = opts.path ?? "<source>";
  const { models, langium, ir } = diagnose(project, path, opts);
  const imported = langium.flatMap((d, i) =>
    d.doc === project.entry ? [] : [{ ...d, model: models[i] }],
  );
  return buildValidateReport({
    modelPath: path,
    doc: project.entry,
    langiumDiagnostics: [...(project.entry.diagnostics ?? [])],
    model: project.entry.parseResult.value,
    imported,
    irDiagnostics: ir,
  });
}

/**
 * The model's `outline` — the address book of contexts / aggregates / members
 * (the targets a `ModelPatch` and a diagnostic `node` use).  Cheap: parse +
 * walk, no IR phases.  Always returns a valid object.
 */
export async function outline(source: string): Promise<Outline> {
  return withParsed(source, ({ model }) => {
    if (!model) return { systems: [], contexts: [] };
    try {
      return buildOutline(model);
    } catch {
      return { systems: [], contexts: [] };
    }
  });
}

/**
 * Validation + deployable manifest for a `.ddd` source — the `generate --json`
 * contract (§4).  Reports whether the model would generate and which
 * deployables (name / platform / port) it produces; it does not write files
 * (use the CLI `generate system -o` to emit a tree).
 */
export async function generate(source: string, opts: ToolkitOptions = {}): Promise<GenerateReport> {
  return withParsed(source, ({ doc }) => generateDocuments({ entry: doc, all: [doc] }, opts));
}

/** `generate()` over a whole project. */
export function generateDocuments(
  project: ProjectDocuments,
  opts: ToolkitOptions = {},
): GenerateReport {
  const path = opts.path ?? "<source>";
  const { models, langium, ir } = diagnose(project, path, opts);
  const flat = langium.flatMap((d) => d.diagnostics);
  const deployables =
    !models.every((m): m is Model => !!m) ||
    hasParseError(flat) ||
    ir.some((d) => d.code === "loom.ir-internal")
      ? []
      : enrichLoomModel(lowerProject(models)).systems.flatMap((sys) =>
          sys.deployables.map((d) => ({ name: d.name, platform: d.platform, port: d.port })),
        );
  return buildGenerateReport({
    modelPath: path,
    diagnostics: projectDiagnosticsToJson(langium, ir),
    deployables,
  });
}

/** Project a bounded context's aggregates to their resolved wire shape. */
function aggregatesOf(ctx: EnrichedBoundedContextIR): ModelAggregate[] {
  return ctx.aggregates.map((agg) => ({
    name: agg.name,
    context: ctx.name,
    // The declared response record's rows — the read contract every backend's
    // DTO renders.  A context no deployable exposes declares no record and
    // serves no wire.
    wire: (declaredResponseFor(ctx.payloads, agg) ? responseWireFor(ctx.payloads, agg) : []).map(
      (f) => ({
        name: f.name,
        type: typeLabel(f.type),
        optional: f.optional,
        source: f.source,
      }),
    ),
    members: [
      {
        name: "id",
        type: typeLabel({ kind: "id", targetName: agg.name }),
        optional: false,
        source: "id",
      },
      ...agg.fields.map((f) => ({
        name: f.name,
        type: typeLabel(f.type),
        optional: f.optional,
        source: "property",
      })),
      ...agg.contains.map((c) => {
        const part: TypeIR = { kind: "entity", name: c.partName, declKind: "part" };
        return {
          name: c.name,
          type: typeLabel(c.collection ? { kind: "array", element: part } : part),
          optional: !!c.optional && !c.collection,
          source: "containment",
        };
      }),
      ...agg.derived.map((d) => ({
        name: d.name,
        type: typeLabel(d.type),
        optional: d.type.kind === "optional",
        source: "derived",
      })),
    ],
  }));
}

/**
 * The resolved model view — the ENRICHED IR projected to the wire contract an
 * agent reasons about: each system's deployable manifest plus every aggregate's
 * canonical `wireShape` (id → properties → containments → derived, with each
 * field's rendered type / optionality / provenance).  This is the semantic
 * layer the AST-level {@link outline} deliberately omits.  Runs lower + enrich
 * (like {@link generate}); returns an empty view when the source can't lower.
 */
export async function readModel(source: string): Promise<ModelView> {
  return withParsed(source, ({ model, diagnostics }) => {
    if (!model || hasParseError(diagnostics)) return emptyModelView();
    return modelViewOf(model);
  });
}

function modelViewOf(model: Model): ModelView {
  let loom: ReturnType<typeof enrichLoomModel>;
  try {
    loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
  } catch {
    return emptyModelView();
  }
  return {
    systems: loom.systems.map((sys) => ({
      name: sys.name,
      deployables: sys.deployables.map((d) => ({
        name: d.name,
        platform: d.platform,
        port: d.port,
      })),
      // A system's contexts live under its subdomains (top-level members fold
      // into the lone system as subdomains during lowering).
      aggregates: sys.subdomains.flatMap((sd) => sd.contexts).flatMap(aggregatesOf),
    })),
    // Top-level loose contexts (single-deployable legacy shape) keep their
    // per-context grouping.
    contexts: loom.contexts.map((ctx) => ({ name: ctx.name, aggregates: aggregatesOf(ctx) })),
    requirements: loom.requirements.map((r) => ({ ...r })),
  };
}

function emptyModelView(): ModelView {
  return { systems: [], contexts: [], requirements: [] };
}

/**
 * Insert a `test e2e … verifies <TestCase>` stub after every test case that has
 * no executable test (`./test-stubs.ts`).  Each stub asserts nothing, so the
 * patched model is refused until its `expect` is written.  `against` names the
 * deployable the stubs run against (default: the model's only backend).
 * Writes nothing; never edits an existing test.
 */
export async function scaffoldTestStubs(
  source: string,
  options: { against?: string } = {},
): Promise<TestStubResult> {
  const plan = await withParsed(source, ({ model, diagnostics }): TestStubPlan => {
    if (!model || hasParseError(diagnostics))
      return { ok: false, reason: "the source does not parse" };
    try {
      return planTestStubs(enrichLoomModel(mergeLoomModels([lowerModel(model)])), options.against);
    } catch {
      return { ok: false, reason: "the source does not lower" };
    }
  });
  if (!plan.ok) return { ok: false, source, stubs: [], reason: plan.reason };
  if (plan.stubs.length === 0) return { ok: true, source, stubs: [] };
  const patched = await applyPatches(
    source,
    plan.stubs.map((s) => s.patch),
  );
  if (!patched.ok) {
    return {
      ok: false,
      source,
      stubs: [],
      reason: patched.errors.map((e) => e.message).join("; "),
    };
  }
  return { ok: true, source: patched.text, stubs: plan.stubs };
}

/** Apply `patches` to `source` atomically (`language/model-patch.ts`), then
 *  refuse the batch when a `rename` in it left the model invalid.  `check`
 *  judges that; a host that can read the files `source` imports passes one
 *  that checks the whole project. */
export async function applyPatches(
  source: string,
  patches: ModelPatch[],
  check?: CheckSource,
): Promise<PatchResult> {
  const result = await applyPatchesTo(source, patches);
  const renames = patches.filter((p) => p.op === "rename");
  if (!result.ok || renames.length === 0) return result;
  // A batch of one rename reads the new name back as the old when matching
  // errors; a mixed batch has no such pair and compares messages as they are.
  const only = patches.length === 1 ? renames[0]! : undefined;
  const refusal = await renameRefusal(
    source,
    result.text,
    only ? (only.target.split(/[ .]/).pop() ?? "") : "\u0000",
    only?.source ?? "\u0000",
    check,
  );
  if (!refusal) return result;
  return {
    ok: false,
    text: source,
    applied: [],
    errors: renames.map((patch) => ({ patch, message: refusal })),
  };
}

/** One unit's brief, as {@link briefs} answers it. */
export interface BriefView {
  system: string;
  deployable: string;
  unit: string;
  markdown: string;
}

/**
 * The briefs of the model's backend deployables — one Markdown page per unit
 * of work (aggregate create / operation / destroy, routed handler, workflow
 * start): its gates in order, tenancy stance, rules, writes, concurrency and
 * statuses, rendered from the plan facts (`src/system/briefs.ts`).  `unit`
 * narrows to one unit (`Invoice.writeOff`, `workflow payInvoice`,
 * `handler ListInvoicesByNumber`); `deployable` to one deployable.  Empty when
 * the source cannot lower.
 */
export async function briefs(
  source: string,
  opts: { deployable?: string; unit?: string } = {},
): Promise<{ briefs: BriefView[] }> {
  return withParsed(source, ({ model, diagnostics }) => {
    if (!model || hasParseError(diagnostics)) return { briefs: [] };
    let loom: ReturnType<typeof enrichLoomModel>;
    try {
      loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
    } catch {
      return { briefs: [] };
    }
    const out: BriefView[] = [];
    for (const sys of loom.systems) {
      for (const { deployable, briefs: list } of systemBriefs(sys)) {
        if (opts.deployable !== undefined && deployable.name !== opts.deployable) continue;
        for (const b of list) {
          if (opts.unit !== undefined && b.unit !== opts.unit) continue;
          out.push({
            system: sys.name,
            deployable: deployable.name,
            unit: b.unit,
            markdown: b.markdown,
          });
        }
      }
    }
    return { briefs: out };
  });
}

/** A skeleton bundle, as {@link skeleton} answers it. */
export interface SkeletonReport {
  /** The deployable the bundle is built for; absent when none was built. */
  deployable?: string;
  /** The bundle's files, sorted by path; empty when none was built. */
  files: { path: string; content: string }[];
  /** Why no bundle was built: a model that does not validate, or no single
   *  backend deployable to build it for. */
  error?: string;
}

/**
 * Skeleton form A of one backend deployable: the reference contract, the
 * briefs, the model's backend `test e2e` suite, the traceability evidence and
 * the diagrams (each as `generate system` emits it), the model source and the
 * harness contract, as one bundle a team builds against in any stack
 * (`src/system/skeleton.ts`).  `deployable` is required when the system has
 * more than one backend.  `modelPath` names the source under `model/`
 * (default `model.ddd`).  The CLI's `generate skeleton` writes the same files.
 */
export async function skeleton(
  source: string,
  opts: { deployable?: string; modelPath?: string; form?: SkeletonForm } = {},
): Promise<SkeletonReport> {
  return withParsed(source, ({ model, diagnostics }) => {
    if (!model || hasParseError(diagnostics)) {
      return { files: [], error: "the model does not parse" };
    }
    const loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    if (errors.length > 0) {
      return { files: [], error: `the model has ${errors.length} validation error(s)` };
    }
    const sys = loom.systems[0];
    if (!sys) return { files: [], error: "the model declares no system" };
    let deployable: string;
    try {
      deployable = skeletonTarget(sys, opts.deployable);
      const refusal = opts.form === "c" ? skeletonFormRefusal(sys, deployable) : undefined;
      if (refusal) return { files: [], error: refusal };
    } catch (err) {
      if (err instanceof SkeletonTargetError) return { files: [], error: err.message };
      throw err;
    }
    const { files, deployableMigrations } = generateSystemsFromLoom(loom);
    const entry = opts.modelPath ?? "model.ddd";
    let bundle: ReadonlyMap<string, string>;
    try {
      bundle = renderSkeleton({
        files,
        sys: deployableView(sys, sys.deployables.find((d) => d.name === deployable)!),
        deployable,
        sources: [{ path: entry, text: source }],
        migrations: deployableMigrations.get(deployable) ?? [],
        entry,
        form: opts.form ?? "a",
      });
    } catch (err) {
      if (err instanceof SkeletonTargetError) return { files: [], error: err.message };
      throw err;
    }
    return {
      deployable,
      files: [...bundle].map(([path, content]) => ({ path, content })),
    };
  });
}

/**
 * The closed page-body primitive vocabulary the UI walker admits — the exact
 * set an agent may use as `BuilderCall` types in a `page`/component body
 * without declaring a domain type.  Static (no source input): sourced from the
 * walker registry's admissibility sets, so it can't drift from what the
 * validator accepts.  Sorted for stable output.
 */
export function listPrimitives(): PrimitiveCatalog {
  return {
    layout: [...WALKER_LAYOUT_PRIMITIVES].sort(),
    sub: [...WALKER_SUB_PRIMITIVES].sort(),
  };
}
