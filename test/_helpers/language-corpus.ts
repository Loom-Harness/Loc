// The frozen language corpus: which models it holds, how one is loaded and
// judged, what its reference artefacts are, and what of the language surface
// it reaches.  `test/system/language-version.test.ts` is the gate built on it;
// `test/language-corpus/README.md` says how a cut is taken.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { type AstNode, AstUtils, CstUtils, type Grammar, GrammarAST, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerProject } from "../../src/ir/lower/lower.js";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { hatchContracts } from "../../src/ir/util/hatch-contract.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Deployable, Model } from "../../src/language/generated/ast.js";
import { DddGrammar } from "../../src/language/generated/grammar.js";
import { scanLanguageVersion } from "../../src/language/language-version.js";
import { loadProject } from "../../src/language/project-loader.js";
import { stdFunctions } from "../../src/language/stdlib.js";
import {
  evolveAgainstReferences,
  renderSystemReferences,
  type SystemReferences,
} from "../../src/system/migration-diff.js";
import { BUILTIN_TYPE_NAMES } from "../../src/util/builtin-type-names.js";
import { COLLECTION_OP_SIGNATURES } from "../../src/util/collection-ops.js";
import { INTRINSIC_SIGNATURES } from "../../src/util/intrinsics.js";
import { LANGUAGE_VERSION } from "../../src/util/toolchain-version.js";
import { seamSignatures } from "./seam-signatures.js";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Where the frozen snapshots and the surface fixture set live; a mutation
 *  proof points the gate at a scratch copy with `LOOM_LANGUAGE_CORPUS_DIR`. */
export const CORPUS_DIR = process.env.LOOM_LANGUAGE_CORPUS_DIR
  ? path.resolve(process.env.LOOM_LANGUAGE_CORPUS_DIR)
  : path.join(REPO_ROOT, "test/language-corpus");

/** The shipped models, then the surface fixture set (repository-relative). */
export const CORPUS_SOURCES: readonly string[] = [
  "examples",
  "journey",
  "web/src/examples",
  "test/language-corpus/surface",
];

/** Fixtures the behavioural suites boot, held by the corpus as they are: a word
 *  with run-time behaviour is frozen in a model whose `test e2e` proves what it
 *  does, not in a copy that only parses.  Each is one file; `__PLATFORM__`
 *  reads as `node`.  A fixture joins the list for a word nothing else reaches. */
export const BOOTED_FIXTURES: readonly string[] = [
  "test/behavioral/browser-backplane.ddd", // `use x = Api.op(…)`
  "test/behavioral/frame-ui.ddd", // a component's `action` parameter, a page's `requires`
  "test/fixtures/corpus/create-body-stamps.ddd", // `stamp onCreate`, `unchecked`
  "test/fixtures/corpus/exists-read-gate.ddd", // `exists … as … where`
  "test/fixtures/corpus/handler-aggregate-ops.ddd", // `route DELETE`
  "test/fixtures/corpus/paged-history.ddd", // `AuditEntry` as a type
  "test/fixtures/corpus/projection-abstract-base.ddd", // `join`, `group by`, `ignoring`
  "test/fixtures/corpus/route-redirect.ddd", // `reply { url: header … }`, `origins:`
  "test/fixtures/corpus/route-reply.ddd", // `raw body`, `attachment`
  "test/fixtures/corpus/route-sources.ddd", // `query` / `path` / `form` / `part` bindings, `bytes`
  "test/behavioral/surface-words.ddd", // PUT, PATCH, `token`, `Self id`
  "test/fixtures/corpus/tenant-source.ddd", // `tenant: header`, `in { tenant }`, `membership using`
  "test/fixtures/corpus/tenant-source-path.ddd", // `tenant: path`
  "test/fixtures/corpus/test-assertions.ddd", // `toThrow(invariant)`
  "test/fixtures/corpus/timer-each-tenant.ddd", // `every:`
  "test/fixtures/corpus/with-changes.ddd", // `x with { field: value }`
];

/** The text of the model at `file`, a fixture's platform placeholder filled. */
function sourceOf(file: string): string {
  return fs.readFileSync(file, "utf8").replaceAll("__PLATFORM__", "node");
}

/** Constructs outside `version 1`: a model that uses one is left out of the
 *  corpus, and their rules and keywords are not owed by the census. */
export const OUT_OF_V1_TYPES: ReadonlySet<string> = new Set([
  "StepStmt",
  "GatewayApp",
  "GatheredPart",
]);
export const OUT_OF_V1_KEYWORDS: ReadonlySet<string> = new Set([
  "step",
  "undo",
  "final",
  "gateway",
  "gathers",
  "apps",
  "app",
  "at", // a gathered app's base path
]);

/** Grammar arms whose every use is refused: a valid model cannot reach them,
 *  so the census does not owe them.  Each entry names its refusal. */
export const REFUSED_RULES: Readonly<Record<string, string>> = {
  ConnectionSource:
    "storage `connection:` is reserved and not emitted (`loom.reserved-not-emitted`)",
};
export const REFUSED_KEYWORDS: Readonly<Record<string, string>> = {
  connection: "storage `connection:` is reserved and not emitted (`loom.reserved-not-emitted`)",
  service: "a `connection:` source (`loom.reserved-not-emitted`)",
  literal: "a `connection:` source (`loom.reserved-not-emitted`)",
  instance: "storage `instance:` is reserved and not emitted (`loom.reserved-not-emitted`)",
  loads: "a retrieval's `loads:` is refused (`loom.retrieval-loads-unsupported`)",
  readonly: "a resource's `readonly:` is refused on every backend (`loom.target-unsupported`)",
};

// ---------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------

function dddFilesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...dddFilesUnder(full));
    else if (entry.name.endsWith(".ddd")) out.push(full);
  }
  return out;
}

const IMPORT_LINE = /^\s*import\s+"([^"]+)"/gm;

/** The model roots under `root`'s corpus sources: every `.ddd` that no other
 *  file of the set imports, and the booted fixtures, as a `/`-separated path relative to `root`. */
export function corpusRoots(root: string, sources: readonly string[] = CORPUS_SOURCES): string[] {
  const files = sources.flatMap((s) => dddFilesUnder(path.join(root, s)));
  const imported = new Set<string>();
  for (const file of files) {
    for (const m of fs.readFileSync(file, "utf8").matchAll(IMPORT_LINE)) {
      imported.add(path.resolve(path.dirname(file), m[1] ?? ""));
    }
  }
  return files
    .filter((f) => !imported.has(f))
    .map((f) => path.relative(root, f).split(path.sep).join("/"))
    .concat(BOOTED_FIXTURES.filter((f) => fs.existsSync(path.join(root, f))))
    .sort();
}

// ---------------------------------------------------------------------------
// Loading and judging one model
// ---------------------------------------------------------------------------

export interface LoadedModel {
  /** Error diagnostics, AST and IR phases, as `file:line:col message`. */
  errors: string[];
  /** The enriched model when the AST phases are clean. */
  loom?: EnrichedLoomModel;
  /** Every document of the import graph. */
  models: Model[];
  /** Uses a construct outside `version 1`. */
  outOfV1: boolean;
}

/** Load the project rooted at `entry` the way `ddd parse` does and collect its
 *  errors.  The `version` line is read as the toolchain's own, so a frozen
 *  model of the previous version is judged on its surface, not its number. */
export async function loadModel(entry: string): Promise<LoadedModel> {
  const target = withCurrentVersion(entry);
  try {
    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(target.entry), services.shared);
    const errors: string[] = [];
    for (const doc of all) {
      for (const d of doc.diagnostics ?? []) {
        if (d.severity === 1) {
          const at = `${path.basename(doc.uri.fsPath)}:${d.range.start.line + 1}`;
          errors.push(`${d.code ? `${d.code}: ` : ""}${at}: ${d.message}`);
        }
      }
    }
    const models = all.map((d) => d.parseResult.value as Model);
    const outOfV1 = models.some(usesOutOfV1);
    if (errors.length > 0) return { errors, models, outOfV1 };
    const loom = enrichLoomModel(lowerProject(models));
    for (const d of validateLoomModel(loom)) {
      if (d.severity === "error") errors.push(`${d.code}: ${d.message}`);
    }
    return { errors, loom, models, outOfV1 };
  } finally {
    target.cleanup();
  }
}

/** `entry` itself when it reads as written; otherwise (its `version` line names
 *  another version, or it holds a fixture's platform placeholder) a scratch
 *  copy that does. */
function withCurrentVersion(entry: string): { entry: string; cleanup(): void } {
  const written = fs.readFileSync(entry, "utf8");
  const text = sourceOf(entry);
  const scanned = scanLanguageVersion(text);
  const otherVersion = scanned !== undefined && scanned.version !== LANGUAGE_VERSION;
  if (!otherVersion && text === written) return { entry, cleanup: () => {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-corpus-"));
  // A fixture is one file; a versioned model may import its neighbours.
  if (text === written) fs.cpSync(path.dirname(entry), dir, { recursive: true });
  const copy = path.join(dir, path.basename(entry));
  fs.writeFileSync(
    copy,
    otherVersion && scanned
      ? `${text.slice(0, scanned.offset)}version ${LANGUAGE_VERSION}${text.slice(scanned.offset + scanned.length)}`
      : text,
  );
  return { entry: copy, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function usesOutOfV1(model: Model): boolean {
  for (const node of AstUtils.streamAllContents(model)) {
    if (OUT_OF_V1_TYPES.has(node.$type)) return true;
    if (node.$type === "Deployable" && (node as Deployable).platform === "gateway") return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Reference artefacts and the breaking-change classifier
// ---------------------------------------------------------------------------

/** Per system name, its reference artefacts. */
export type ModelReferences = Record<string, SystemReferences>;

export function renderReferences(loom: EnrichedLoomModel): ModelReferences {
  return Object.fromEntries(loom.systems.map((sys) => [sys.name, renderSystemReferences(sys)]));
}

/** Whether `loom` asks for a hand-written file: only then is it generated for
 *  its seams, which costs far more than its references. */
export function hasSeams(loom: EnrichedLoomModel): boolean {
  return hatchContracts(loom).size > 0 || loom.systems.some((s) => (s.adapters ?? []).length > 0);
}

/** What moved, against stored references, that `ddd diff` classes as
 *  breaking: a `breaking-for-clients` contract change or a
 *  `breaking-for-data` schema change.  Empty when the model is compatible. */
export function breakingChanges(loom: EnrichedLoomModel, refs: ModelReferences): string[] {
  const out: string[] = [];
  const current = new Set(loom.systems.map((s) => s.name));
  for (const name of Object.keys(refs)) {
    if (!current.has(name)) out.push(`system ${name}: removed`);
  }
  for (const sys of loom.systems) {
    const base = refs[sys.name];
    if (!base) continue;
    const evo = evolveAgainstReferences(loom, sys, base);
    for (const [module, message] of evo.destructive)
      out.push(`breaking-for-data ${module}: ${message}`);
    for (const c of evo.wire?.changes ?? []) {
      if (c.breaking) out.push(`breaking-for-clients ${c.subject}: ${c.detail}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The snapshot of one version
// ---------------------------------------------------------------------------

/** `v<N>/`: `models/` (each root and the files it imports, at their
 *  repository paths), `references/<root>.json`, `seams/<root>.json` for a root
 *  with hand-written files, and `manifest.json` (every
 *  root, and the sha256 of every other file of the snapshot). */
export interface Manifest {
  version: number;
  roots: string[];
  digests: Record<string, string>;
}

export function snapshotDir(version: number): string {
  return path.join(CORPUS_DIR, `v${version}`);
}

/** The versions that have a snapshot, ascending. */
export function snapshotVersions(): number[] {
  if (!fs.existsSync(CORPUS_DIR)) return [];
  return fs
    .readdirSync(CORPUS_DIR)
    .map((d) => /^v(\d+)$/.exec(d)?.[1])
    .filter((v): v is string => v !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

export function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Every file under `dir` except the manifest, `/`-separated and sorted. */
export function snapshotFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(dir, full).split(path.sep).join("/"));
    }
  };
  walk(dir);
  return out.filter((f) => f !== "manifest.json").sort();
}

/** Take the snapshot of the current version from the live corpus.  A root
 *  that does not validate, or uses a construct outside `version 1`, is left
 *  out and named in the returned list. */
export async function takeSnapshot(): Promise<{
  manifest: Manifest;
  skipped: string[];
  gaps: SurfaceGaps;
}> {
  const dir = snapshotDir(LANGUAGE_VERSION);
  fs.rmSync(dir, { recursive: true, force: true });
  const roots: string[] = [];
  const skipped: string[] = [];
  const reach = emptyReach();
  for (const rel of corpusRoots(REPO_ROOT)) {
    const loaded = await loadModel(path.join(REPO_ROOT, rel));
    if (loaded.outOfV1) {
      skipped.push(rel);
      continue;
    }
    // A shipped model that does not validate would be missing from the snapshot
    // for good, and only a word no other model reaches would show it.
    if (!loaded.loom || loaded.errors.length > 0)
      throw new Error(`${rel} does not validate:\n  ${loaded.errors.join("\n  ")}`);
    for (const model of loaded.models) {
      addReach(reach, model);
      const src = BOOTED_FIXTURES.includes(rel)
        ? path.join(REPO_ROOT, rel)
        : model.$document?.uri.fsPath;
      if (!src) continue;
      const to = path.join(dir, "models", path.relative(REPO_ROOT, src));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, sourceOf(src));
    }
    const refPath = path.join(dir, "references", `${rel}.json`);
    fs.mkdirSync(path.dirname(refPath), { recursive: true });
    fs.writeFileSync(refPath, `${JSON.stringify(renderReferences(loaded.loom), null, 2)}\n`);
    if (hasSeams(loaded.loom)) {
      const seamPath = path.join(dir, "seams", `${rel}.json`);
      fs.mkdirSync(path.dirname(seamPath), { recursive: true });
      fs.writeFileSync(seamPath, `${JSON.stringify(await seamSignatures(loaded.loom), null, 2)}\n`);
    }
    roots.push(rel);
  }
  const digests: Record<string, string> = {};
  for (const f of snapshotFiles(dir)) digests[f] = sha256(fs.readFileSync(path.join(dir, f)));
  const manifest: Manifest = { version: LANGUAGE_VERSION, roots, digests };
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, skipped, gaps: surfaceGaps(reach) };
}

// ---------------------------------------------------------------------------
// The completeness census
// ---------------------------------------------------------------------------

export interface SurfaceReach {
  rules: Set<string>;
  keywords: Set<string>;
  names: Set<string>;
}

export interface SurfaceGaps {
  rules: string[];
  keywords: string[];
  stdlib: string[];
}

/** The rule sets that admit a keyword as an ordinary name. */
const SOFT_KEYWORD_RULES = new Set(["CommonSoftKeywords", "SoftKeywordsExceptSort"]);

export function emptyReach(): SurfaceReach {
  return { rules: new Set(), keywords: new Set(), names: new Set() };
}

/** Add what `model` reaches: the parser rules its CST was built by, the
 *  keywords it writes in a keyword role (not as a name), and every word it
 *  writes, for the stdlib names. */
export function addReach(reach: SurfaceReach, model: Model): void {
  const root = model.$cstNode;
  if (!root) return;
  reach.rules.add("Model");
  for (const node of CstUtils.streamCst(root)) {
    const source = node.grammarSource;
    // A cross-reference (`[Aggregate:QualifiedName]`) is written by its terminal rule.
    const call = GrammarAST.isCrossReference(source) ? source.terminal : source;
    if (GrammarAST.isRuleCall(call)) {
      const rule = call.rule.ref;
      if (GrammarAST.isParserRule(rule)) reach.rules.add(rule.name);
    } else if (GrammarAST.isKeyword(source) && !isNameRole(source)) {
      reach.keywords.add(source.value);
    }
    if (node.text && /^[A-Za-z_]\w*$/.test(node.text)) reach.names.add(node.text);
  }
}

/** A keyword written where the grammar takes a name: inside a soft-keyword
 *  set, or an alternative of `ID`. */
function isNameRole(keyword: GrammarAST.Keyword): boolean {
  const rule = AstUtils.getContainerOfType(keyword, GrammarAST.isParserRule);
  if (rule && SOFT_KEYWORD_RULES.has(rule.name)) return true;
  const parent: AstNode = keyword.$container;
  return (
    GrammarAST.isAlternatives(parent) &&
    parent.elements.some((e) => GrammarAST.isRuleCall(e) && e.rule.ref?.name === "ID")
  );
}

/** What the surface owes the corpus: every parser rule, every keyword, every
 *  stdlib name, minus the constructs outside `version 1`. */
export function surfaceInventory(grammar: Grammar = DddGrammar()): SurfaceGaps {
  const rules = grammar.rules
    .filter((r): r is GrammarAST.ParserRule => GrammarAST.isParserRule(r) && !r.fragment)
    .map((r) => r.name)
    .filter((n) => !OUT_OF_V1_TYPES.has(n) && !SOFT_KEYWORD_RULES.has(n) && !(n in REFUSED_RULES));
  const keywords = new Set<string>();
  for (const node of AstUtils.streamAllContents(grammar) as Iterable<AstNode>) {
    if (
      GrammarAST.isKeyword(node) &&
      /^[A-Za-z]/.test(node.value) &&
      !OUT_OF_V1_KEYWORDS.has(node.value) &&
      !(node.value in REFUSED_KEYWORDS)
    ) {
      keywords.add(node.value);
    }
  }
  const stdlib = new Set<string>([
    // An `internal` intrinsic is the built-in parse service's own, refused in
    // model source: not surface.
    ...INTRINSIC_SIGNATURES.filter((s) => !s.internal).map((s) => s.name),
    ...COLLECTION_OP_SIGNATURES.map((s) => s.name),
    ...stdFunctions().keys(),
    ...BUILTIN_TYPE_NAMES,
  ]);
  return {
    rules: [...new Set(rules)].sort(),
    keywords: [...keywords].sort(),
    stdlib: [...stdlib].sort(),
  };
}

/** What the inventory owes that `reach` does not cover. */
export function surfaceGaps(
  reach: SurfaceReach,
  inventory: SurfaceGaps = surfaceInventory(),
): SurfaceGaps {
  return {
    rules: inventory.rules.filter((r) => !reach.rules.has(r)),
    keywords: inventory.keywords.filter((k) => !reach.keywords.has(k)),
    stdlib: inventory.stdlib.filter((n) => !reach.names.has(n)),
  };
}
