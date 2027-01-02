// Census of MODULE-GLOBAL MUTABLE STATE in `src/` and `test/_helpers/`, and the discipline that
// keeps each entry from leaking across a test-file boundary.
//
// WHY THIS EXISTS.  `vitest.config.ts` runs the unit project with
// `isolate: false` — one module graph per worker, deliberately, because it
// takes the full run from >10 min to ~6.  The cost is that every module-level
// binding is SHARED by every test file the worker happens to run.  A module
// global that one file mutates and does not restore is therefore a coin-flip
// for every later file in that worker: green or red purely on the file-to-
// worker assignment, with a failure whose cause looks unrelated to whichever
// file exposes it.
//
// That is not hypothetical.  `test/util/source-types.test.ts` failed on three
// assertions about a `clickhouseCloud` sourceType it never declares — written
// into the shared registry by `test/platform/source-type-plugins.test.ts`,
// which deleted its temp DIRECTORY but not its registry ENTRY.  Both files
// predated the change that exposed it; all that moved was the file set, and
// with it the worker assignment.  It was found by a full run going red, which
// is the expensive way to find this class.
//
// WHAT THIS PINS.  Every module-scope `let`, and every module-scope
// `const X = new Map/Set/WeakMap/WeakSet` or array literal that is mutated in
// its own file, must appear below with a DISCIPLINE saying why it cannot leak.
// A new one fails as UNPINNED; a pinned one that no longer exists fails as
// STALE, so the table can only shrink without a deliberate edit.  Both
// directions matter — a census that only ratchets one way rots into a list of
// things that used to be true.
//
// The scan uses the TypeScript parser rather than a regex, and that is load-
// bearing: five of this repo's most convincing-looking grep hits
// (`nextId` in `svelte/emit-templates.ts`, the four `let`s in
// `hono/shared/auth-emit.ts`, `subscribers`/`rooms` in `realtime-builder.ts`) live
// inside TEMPLATE LITERALS — they are EMITTED code, module-global in the
// GENERATED project and irrelevant here.  A regex census reports them and
// buries the real entries in noise.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

type Discipline =
  /** Saved and restored across a call via `try`/`finally`. */
  | "scoped-restore"
  /** Reassigned unconditionally at the start of every run, before any read. */
  | "per-run-reset"
  /** Built once from constants and never mutated after; readers never mutate. */
  | "build-once-cache"
  /** A WeakMap/WeakSet keyed by an owning object; entries die with the key. */
  | "keyed-cache"
  /** Set once at module wiring to break an import cycle; never reassigned after. */
  | "wiring-injection"
  /** Restored by an exported hook, named in `hook`. */
  | "test-reset-hook"
  /** Holds only an ordering promise whose value is discarded; carries no data between calls. */
  | "ordering-chain"
  /** Only ever incremented to mint a unique id; never read for control flow. */
  | "monotonic-counter";

interface Pin {
  discipline: Discipline;
  reason: string;
  /** Required for `test-reset-hook`: the exported restorer, asserted to exist. */
  hook?: { file: string; name: string };
}

// key = "<file>:<identifier>"
const PINNED: Record<string, Pin> = {
  "src/macros/expander.ts:_expandedRoots": {
    discipline: "keyed-cache",
    reason:
      "WeakSet of the AST root nodes the expander has written into; a re-parse produces a fresh root, which expands afresh.",
  },
  "src/macros/expander.ts:_clock": {
    discipline: "monotonic-counter",
    reason:
      "Numbers each macro call as it runs.  `asBefore` compares only the order of two numbers of one project, which no earlier run changes.",
  },
  "src/macros/expander.ts:_ranAt": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the MacroCall node; a re-parse produces fresh nodes.",
  },
  "src/macros/expander.ts:_writtenAt": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the spliced AST node; a re-parse produces fresh nodes.",
  },
  "src/ir/contract/allowlist.ts:DENIED": {
    discipline: "build-once-cache",
    reason:
      "WeakSet marking the rules `deny()` built while the contract spec modules load; never mutated after module init, and only read to tell a denied field from a shipped one.",
  },
  "src/ir/contract/allowlist.ts:REGISTRY": {
    discipline: "build-once-cache",
    reason:
      "Every named Frontend Contract spec, registered once while the spec modules load (a second registration of a name throws); read-only afterwards, by the allowlist census.",
  },
  "src/language/storage-config-key.ts:clauses": {
    discipline: "build-once-cache",
    reason:
      "Memoised clause names of the grammar's `Storage` rule — built once from the static grammar, never mutated.",
  },
  "src/generator/typescript/repository-find-predicate.ts:hosted": {
    discipline: "per-run-reset",
    reason:
      "The contexts of the node deployable being emitted, replaced wholesale by `hostContexts` at the start of every `generateTypeScriptForContexts`; read only to resolve an `exists` over another hosted context, so a stale map from an earlier run is never read by a later one.",
  },
  "src/ir/enrich/mask-held.ts:judged": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the claim reading and the mask's expression, the two it is computed from; a re-lowered model has fresh expressions, so the entry dies with the one it describes.",
  },
  "src/ir/plan/version-rung.ts:DECLARED": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the enriched system, which nothing mutates after enrichment; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/ir/plan/absent-claims.ts:views": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the enriched system (or a tenancy's view of it), which nothing mutates after enrichment; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/ir/plan/long-widening.ts:views": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the system it rewrites, which nothing mutates after enrichment; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/ir/plan/shared-names.ts:views": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the tenancy view of a system and the deployable's name; nothing mutates a view after enrichment.",
  },
  "src/ir/util/renamed-declarations.ts:uniqueViews": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the system it renames, which nothing mutates; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/ir/util/renamed-declarations.ts:uniqueValueViews": {
    discipline: "keyed-cache",
    reason: "The same, for the enums and value objects alone.",
  },
  "src/ir/util/renamed-declarations.ts:declaredViews": {
    discipline: "keyed-cache",
    reason: "The same, for the renaming taken back.",
  },
  "src/ir/plan/sensitive-copies.ts:known": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the first enriched context of the set it answers for, which nothing mutates after enrichment; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/ir/plan/disclosures.ts:tagScopes": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the enriched context the label flow was read from, which nothing mutates after enrichment; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/ir/util/stand-in.ts:standsFor": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the ref a renderer made for one element of one page; the ref lives in that rendering only, and its entry dies with it.",
  },
  "src/generator/typescript/emit/tests.ts:recording": {
    discipline: "scoped-restore",
    reason:
      "The helper uses of the test file being rendered, set for the length of `collectTestHelperUses` and restored in its `finally`.",
  },
  "src/ir/enrich/exists-reads.ts:DERIVED": {
    discipline: "keyed-cache",
    reason:
      "WeakSet keyed by the `exists` IR node whose write scope was ANDed in; marks the node itself, so a second enrichment of the same lowered model skips it, and dies with the node.",
  },
  "src/generator/_payload/provenanced-wire.ts:provNamesCache": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the aggregate map it derives from; dies with that map.",
  },
  "src/generator/dotnet/validator-emit.ts:dateLocal": {
    discipline: "per-run-reset",
    reason:
      "`buildFluentRules` sets it to 0 before rendering each rule's predicate, synchronously.",
  },
  "src/language/catalogue.ts:composedRoles": {
    discipline: "per-run-reset",
    reason:
      "`lowerProject` calls `setComposedRoles` before lowering any body; it is read only while that lowering runs.",
  },
  "src/ir/lower/lower-expr.ts:ambientEnumIndex": {
    discipline: "per-run-reset",
    reason: "`lowerModel` calls `setAmbientEnumIndex` before lowering any body (lower.ts:271).",
  },
  "src/ir/lower/lower-expr.ts:projectRoots": {
    discipline: "per-run-reset",
    reason: "`lowerProject` calls `setProjectRoots` before lowering any body.",
  },
  "src/ir/lower/lower-expr.ts:projectEnumIndex": {
    discipline: "per-run-reset",
    reason: "Built from `projectRoots` on first use; `setProjectRoots` clears it.",
  },
  "src/ir/lower/lower-expr.ts:modelTextIndex": {
    discipline: "per-run-reset",
    reason: "`lowerProject` calls `setModelTextIndex` before lowering any body.",
  },
  "src/ir/lower/lower-expr.ts:topLevelFnIndex": {
    discipline: "per-run-reset",
    reason: "`lowerModel` calls `setTopLevelFnIndex` before lowering any body (lower.ts:293).",
  },
  "src/language/typing/shared.ts:sessions": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the AST root it types; reassigned empty by `invalidateTyping` on every `DocumentBuilder.onUpdate`.",
  },
  "src/language/composed-roots.ts:composedRootsOf": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by a parsed AST root, bound to its workspace's import-closure lookup at the Parsed build phase; a lookup only answers for a root its workspace still holds.",
  },
  "src/language/composed-roots.ts:lastGood": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by LangiumDocument; an entry goes when its document parses without an error.",
  },
  "src/language/composed-roots.ts:lastGoodIsRead": {
    discipline: "scoped-restore",
    reason: "`readingLastGood` saves the previous value and restores it in a `finally`.",
  },
  "src/language/declarations-text.ts:texts": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by a parsed AST root, a pure function of its source text.",
  },
  "src/macros/stdlib/scaffold/_operation-names.ts:projectRoots": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by a parsed AST root; `expandDocuments` deletes the entry in a `finally`.",
  },
  "src/ir/lower/lower-expr.ts:lowerExprObserver": {
    discipline: "scoped-restore",
    reason:
      "M-T5.47 shadow-mode observer: unset outside the typing differential, which installs it per document and clears it in a `finally`.",
  },
  "src/ir/lower/lower-expr.ts:unresolvedSink": {
    discipline: "scoped-restore",
    reason:
      "`collectUnresolvedTypes` installs a fresh sink per `lowerProject` run and restores the outer one in a `finally`.",
  },
  "src/ir/lower/lower-expr.ts:uiEnumIndexByRoot": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the AST root node.",
  },
  "src/ir/lower/lower-types.ts:eventsBySystem": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the system's AST node; a re-parse produces a fresh node, so the entry dies with the document version it describes.",
  },
  "src/ir/lower/lower-test.ts:hoistedTestsBySubject": {
    discipline: "per-run-reset",
    reason: "Reassigned wholesale by the hoist pass at the start of each lowering.",
  },
  "src/ir/lower/lower-types.ts:ambientDeclIndex": {
    discipline: "per-run-reset",
    reason: "Reassigned wholesale before any type is lowered.",
  },
  "src/language/validators/types.ts:unaddressableIndexCache": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the AST ROOT node the index was built from; a re-parse " +
      "produces a fresh root, so the entry dies with the document version it describes.",
  },
  "src/language/validators/value-sites.ts:domainServicesByRoot": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the AST root node the index was built from; a re-parse produces a fresh root.",
  },
  "src/language/validators/types.ts:ENUM_VALUES_BY_ROOT": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the AST root node; a re-parse produces a fresh root.",
  },
  "src/language/ui-callees.ts:storeIndexByModel": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the Model root node; a re-parse produces a fresh root.",
  },
  "src/language/validators/repo-verbs.ts:AGGREGATES_BY_ROOT": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the AST root node; a re-parse produces a fresh root.",
  },
  "src/language/print/print-expr.ts:printStatement": {
    discipline: "wiring-injection",
    reason:
      "Late-bound `printStmt` reference, installed once to break the " +
      "print-expr / print-stmt import cycle.  Never reassigned per call.",
  },
  "src/language/read-run.ts:active": {
    discipline: "scoped-restore",
    reason:
      "Per-validation-run memory: `asReadRun` installs it for one synchronous `DddValidator.check` and clears it in a `finally` (a nested call reuses the outer one); outside a run `oncePerRun` computes afresh.",
  },
  "src/language/read-run.ts:shared": {
    discipline: "keyed-cache",
    reason:
      "The memory the validation runs of one build share, keyed by AST root.  `DddDocumentBuilder.buildDocuments` opens it for the last phase, which writes nothing, and drops it in a `finally`.",
  },
  "src/generator/_i18n/rule-text.ts:live": {
    discipline: "scoped-restore",
    reason:
      "`withLiveRuleTexts` saves the previous value and restores it in a `finally`; `namedRuleText` only reads it.",
  },
  "src/generator/_i18n/source-text.ts:active": {
    discipline: "scoped-restore",
    reason:
      "`withSourceOverrides` saves the previous override set and restores it in a `finally`; `sourceText` only reads it.",
  },
  "src/generator/python/find-predicate.ts:existsScope": {
    discipline: "scoped-restore",
    reason: "`lowerOver` saves the prior scope and restores it in a `finally`.",
  },
  "src/ir/util/column-name.ts:naming": {
    discipline: "scoped-restore",
    reason:
      "`withColumnNaming` saves the outer naming and restores it in a `finally`; it refuses an asynchronous derivation, and a column asked for outside a scope throws.",
  },
  "src/language/print/print-expr.ts:currentCol": {
    discipline: "scoped-restore",
    reason: "`withColumn` and `atColumn` both restore the prior column in a `finally`.",
  },
  "src/language/shared-services.ts:sharedServices": {
    discipline: "build-once-cache",
    reason:
      "Lazily-built Langium service set; calls are serialised and each removes its document from the index in `finally`, so no declarations survive a call.",
  },
  "src/language/shared-services.ts:queue": {
    discipline: "ordering-chain",
    reason: "Serialises calls on the shared services; the chained value is always `undefined`.",
  },
  "src/language/shared-services.ts:uriSeq": {
    discipline: "monotonic-counter",
    reason: "Gives every call a fresh document URI; only ever incremented.",
  },
  "src/language/builtin-libraries.ts:builtLibraries": {
    discipline: "build-once-cache",
    reason:
      "The built-in library declarations, built once per registry name from constants; consumers only read.",
  },
  "src/language/builtin-libraries.ts:libraryOf": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by a built library's own context node, set once when it is built.",
  },
  "src/language/builtin-libraries.ts:usedLibraries": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the BoundedContext node; a re-parse produces a fresh node.",
  },
  "src/language/tenant-type.ts:libraryRegistry": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by a built library's own context node, set once when it is built.",
  },
  "src/language/stdlib.ts:cached": {
    discipline: "build-once-cache",
    reason: "Parsed stdlib decls, built once; consumers only read.",
  },
  "src/macros/api/factories-internals.ts:_activeOrigin": {
    discipline: "scoped-restore",
    reason: "`_withOrigin` saves the previous origin and restores it in a `finally`.",
  },
  "src/macros/expander.ts:_diagnosticsByRoot": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by a parsed AST root, filled by its one expansion.",
  },
  "src/macros/expander.ts:_macroDepsByDoc": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by LangiumDocument.",
  },
  "src/language/page-macro-sites.ts:_sites": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by document root.",
  },
  "src/macros/prelude.ts:_cache": {
    discipline: "build-once-cache",
    reason:
      "Built-in capabilities, built once.  The expander deep-clones their members " +
      "into each implementing aggregate, so the cached nodes are never mutated.",
  },
  "src/macros/registry.ts:registry": {
    discipline: "test-reset-hook",
    reason:
      "COUPLED — see the hook's own doc comment.  `_resetRegistryForTests()` empties " +
      "the registry but does NOT bring the stdlib back: `loadStdlibMacros()` latches " +
      "on `_loaded` in stdlib/index.ts.  A caller must either replay the prior " +
      "contents in order, or also call `_resetStdlibLoadFlag()`.  " +
      "`test/macro/registry-unit.test.ts` demonstrates both halves.",
    hook: { file: "src/macros/registry.ts", name: "_resetRegistryForTests" },
  },
  "src/macros/stdlib/index.ts:_loaded": {
    discipline: "test-reset-hook",
    reason: "Boot-once latch for the stdlib registration; the other half of the pair above.",
    hook: { file: "src/macros/stdlib/index.ts", name: "_resetStdlibLoadFlag" },
  },
  "src/platform/metadata.ts:backendVersionSource": {
    discipline: "test-reset-hook",
    reason: "Injectable version source for out-of-tree backends.",
    hook: { file: "src/platform/metadata.ts", name: "resetBackendVersionSource" },
  },
  "src/platform/registry.ts:backendSource": {
    discipline: "test-reset-hook",
    reason:
      "Injectable backend-discovery source (the playground injects a VFS-backed one). " +
      "`resetBackendSource` also restores the metadata version source it sets.",
    hook: { file: "src/platform/registry.ts", name: "resetBackendSource" },
  },
  "src/system/frozen-tenant-view.ts:rewritten": {
    discipline: "keyed-cache",
    reason:
      "WeakMap keyed by the enriched system or context, which nothing mutates after enrichment; a re-lowered model is a fresh object, so the entry dies with the one it describes.",
  },
  "src/system/traceability.ts:nodeSeq": {
    discipline: "per-run-reset",
    reason:
      "`renderTraceabilityDiagram` sets it to 0 as its first statement, so emitted " +
      "node ids do not depend on how many diagrams the process rendered before.",
  },
  "src/util/naming.ts:declaredPlurals": {
    discipline: "per-run-reset",
    reason:
      "The macro expander and `enrichLoomModel` replace it wholesale from the model's `language` " +
      "dictionary before any emitter reads it, so a run sees only its own model's terms.",
  },
  "src/util/source-types.ts:REGISTRY": {
    discipline: "test-reset-hook",
    reason:
      "The registry the clickhouseCloud leak escaped through.  The hook re-seeds the " +
      "built-ins, so overriding a built-in name restores it rather than removing it.",
    hook: { file: "src/util/source-types.ts", name: "_unregisterSourceTypeForTests" },
  },
  "test/_helpers/generated-tsc.ts:libs": {
    discipline: "build-once-cache",
    reason:
      "Parsed library declarations by path, one compiler target for every caller; a " +
      "source file is never changed after it is parsed.",
  },
  "test/_helpers/node-calls.ts:PARSED": {
    discipline: "build-once-cache",
    reason:
      "Parsed generated files by path, used only where the text is the same; a source " +
      "file is never changed after it is parsed, and one compiler target serves every caller.",
  },
  "test/_helpers/node-gate-sites.ts:APPS": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by the emission's file map; a changed tree is a new map.",
  },
  "test/_helpers/node-gate-sites.ts:GUARDS": {
    discipline: "keyed-cache",
    reason: "WeakMap keyed by a body of one resolved app; dies with that app.",
  },
  "test/_helpers/parse.ts:_chain": {
    discipline: "ordering-chain",
    reason:
      "Serialises `parseString` calls.  It only ever holds a promise whose value is " +
      "discarded and whose rejection is swallowed, so no data crosses a call.",
  },
  "test/_helpers/parse.ts:_pendingUris": {
    discipline: "per-run-reset",
    reason:
      "Drained by `evictPrevious` at the start of every parse, before the new document " +
      "is added, so each parse sees only its own document.",
  },
  "test/_helpers/parse.ts:_rawParser": {
    discipline: "build-once-cache",
    reason: "Lazily built stateless LangiumParser over EmptyFileSystem; never reassigned.",
  },
  "test/_helpers/parse.ts:_services": {
    discipline: "build-once-cache",
    reason:
      "Lazily built shared Langium services.  The workspace documents it accumulates " +
      "are evicted per parse through `_pendingUris`, the entry above.",
  },
};

// ---------------------------------------------------------------------------

const MUTATORS = new Set([
  "set",
  "add",
  "delete",
  "clear",
  "push",
  "pop",
  "splice",
  "shift",
  "unshift",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

const CONTAINER_CTORS = new Set(["Map", "Set", "WeakMap", "WeakSet"]);

/** `src/` is the toolchain; `test/_helpers/` is shared by every test file in a
 *  worker under `isolate: false`, so its module state leaks exactly the same way. */
const SCAN_ROOTS = ["src", "test/_helpers"] as const;

function sourceFiles(): string[] {
  // `src/language/generated/` is committed `langium generate` output, not
  // hand-written source — its module state is regenerated, not maintained.
  return execFileSync("find", [...SCAN_ROOTS, "-name", "*.ts", "-not", "-path", "*/generated/*"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter(Boolean)
    .sort();
}

/** Every module-scope mutable binding, as "<file>:<identifier>". */
function scan(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    const text = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);

    // Only `sf.statements` — top level. Anything nested in a function, class or
    // template literal is out of scope by construction.
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      const isLet = (st.declarationList.flags & ts.NodeFlags.Let) !== 0;
      const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;

      for (const decl of st.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;

        if (isLet) {
          found.push(`${file}:${name}`);
          continue;
        }
        if (!isConst || !decl.initializer) continue;

        const init = decl.initializer;
        const isContainer =
          (ts.isNewExpression(init) &&
            ts.isIdentifier(init.expression) &&
            CONTAINER_CTORS.has(init.expression.text)) ||
          ts.isArrayLiteralExpression(init);
        if (!isContainer) continue;

        // A `const` container only counts when this file actually mutates it.
        // A frozen lookup table (the ~130 keyword/primitive Sets) is not shared
        // mutable state and would drown the census.
        let mutated = false;
        const visit = (n: ts.Node): void => {
          if (mutated) return;
          if (
            ts.isCallExpression(n) &&
            ts.isPropertyAccessExpression(n.expression) &&
            ts.isIdentifier(n.expression.expression) &&
            n.expression.expression.text === name &&
            MUTATORS.has(n.expression.name.text)
          ) {
            mutated = true;
            return;
          }
          ts.forEachChild(n, visit);
        };
        ts.forEachChild(sf, visit);
        if (mutated) found.push(`${file}:${name}`);
      }
    }
  }
  return found.sort();
}

describe("module-global mutable state in src/ and test/_helpers/", () => {
  const found = scan();

  it("reaches every scan root", () => {
    const files = sourceFiles();
    expectReach("src/ files", files.filter((f) => f.startsWith("src/")).length, 1100);
    expectReach(
      "test/_helpers/ files",
      files.filter((f) => f.startsWith("test/_helpers/")).length,
      32,
    );
  });

  it("finds nothing unpinned — every module global declares how it cannot leak", () => {
    const unpinned = found.filter((k) => !(k in PINNED));
    expect(
      unpinned,
      unpinned.length === 0
        ? ""
        : `${unpinned.length} module-global(s) in ${SCAN_ROOTS.join(" / ")} are not in the census.\n` +
            `Under \`isolate: false\` an unrestored module global is an order-dependent\n` +
            `failure in an unrelated test FILE.  Add each to PINNED with the discipline\n` +
            `that makes it safe — or give it one first:\n  ${unpinned.join("\n  ")}`,
    ).toEqual([]);
  });

  it("has no stale pins — the census can only shrink", () => {
    const live = new Set(found);
    const stale = Object.keys(PINNED).filter((k) => !live.has(k));
    expect(
      stale,
      stale.length === 0
        ? ""
        : `${stale.length} pinned entr(y/ies) no longer exist in ${SCAN_ROOTS.join(" / ")}.  Delete them ` +
            `from PINNED in the same change that removed the state:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every `test-reset-hook` names a restorer that is actually exported", () => {
    // Without this the discipline is a comment.  A renamed or deleted hook has
    // to fail here rather than the next time someone trusts the table.
    const broken: string[] = [];
    for (const [key, pin] of Object.entries(PINNED)) {
      if (pin.discipline !== "test-reset-hook") continue;
      if (!pin.hook) {
        broken.push(`${key}: discipline is test-reset-hook but no hook is named`);
        continue;
      }
      const src = readFileSync(pin.hook.file, "utf8");
      if (!new RegExp(`export function ${pin.hook.name}\\b`).test(src)) {
        broken.push(`${key}: ${pin.hook.file} exports no \`${pin.hook.name}\``);
      }
    }
    expect(broken, broken.join("\n")).toEqual([]);
  });

  it("keeps the coupled macro-registry pair together", () => {
    // The one genuine trap the census found, kept explicit because the fix is a
    // convention rather than a mechanism: the two hooks cannot be fused without
    // closing an import cycle (stdlib/index.ts already imports registerMacro
    // from registry.ts), so what stops the trap is that both are pinned and
    // this assertion names the pairing.
    expect(PINNED["src/macros/registry.ts:registry"]?.hook?.name).toBe("_resetRegistryForTests");
    expect(PINNED["src/macros/stdlib/index.ts:_loaded"]?.hook?.name).toBe("_resetStdlibLoadFlag");

    const registrySrc = readFileSync("src/macros/registry.ts", "utf8");
    // The doc comment used to claim "Stdlib re-registers itself on next import",
    // which is false and is exactly how a caller walks into the trap.
    expect(registrySrc).not.toMatch(/[Ss]tdlib re-registers\s+\*?\s*itself/);
    expect(registrySrc).toMatch(/_resetStdlibLoadFlag/);
  });
});
