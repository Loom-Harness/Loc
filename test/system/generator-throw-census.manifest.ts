// The claims register for `generator-throw-census.test.ts`. Read that file's
// header for what each claim shape means and how the ratchet works.
//
// KEYS are `<relFile>#<enclosingFunction>[$N]` (see
// `generator-throw-sites.ts`). `$N` numbers the Nth throw in the same
// function, so inserting a throw ABOVE an existing one in the same function
// renumbers the later ones. The census then names both, and the fix is to
// re-key them.

export type ThrowClassification =
  | { guardedBy: readonly string[]; note?: string }
  | { invariant: string }
  | { deferred: string; mission: string; reviewUntil: string };

export const CLASSIFICATIONS: Record<string, ThrowClassification> = {
  "src/generator/_api/polymorphic-row.ts#polymorphicRowOf": {
    invariant:
      "Only `contextOperations(ctx)` marks an operation `polymorphicBase`, and it derives one only for a base `routedPolymorphicRead` routes in that same ctx; no .ddd input reaches the throw.",
  },
  "src/generator/_api/polymorphic-row.ts#polymorphicRowOf$2": {
    invariant:
      "`routedPolymorphicRead(base, ctx)` draws its variants from `ctx.aggregates`, so every variant names an aggregate of that ctx; no .ddd input reaches the throw.",
  },

  "src/generator/_auth/required-auth.ts#requiredAuth": {
    guardedBy: ["loom.auth-block-required"],
  },

  "src/generator/_auth/zero-id.ts#zeroIdExpr": {
    invariant:
      "Exhaustive `never` default over the closed language union; tsc proves no other value.",
  },

  "src/generator/_channels/wire-codec.ts#decodeValue": {
    invariant:
      "Exhaustive `never` default: every TypeIR kind has an arm above it. (src/generator/_channels/wire-codec.ts:128)",
  },

  "src/generator/_channels/wire-codec.ts#decodeValue$2": {
    guardedBy: ["loom.audit-entry-position"],
    note: "`AuditEntry` stands only as a queryHandler's `AuditEntry[]` return; in a field, a parameter, a payload, an event or a projection column it is refused (src/language/validators/type-positions.ts#checkAuditEntryPositions).",
  },
  "src/generator/_channels/wire-codec.ts#decodeValue$3": {
    guardedBy: ["loom.bytes-position", "loom.bytes-record"],
    note: "`bytes` stands only as a field of a `command` / `query` record (src/language/validators/type-positions.ts#checkBytesTypes), so it never reaches a stored column, an event, a projection row or a workflow request.",
  },
  "src/generator/_expr/target.ts#renderExprWith": {
    guardedBy: ["loom.model-text-outside-ui"],
  },
  "src/generator/_expr/target.ts#renderExprWith$2": {
    invariant:
      "action-ref is lowered only when env.actions/env.stores are set (page/component/store lowering), and those bodies are rendered only by the frontend walkers (walker-core.ts:2200, heex-walker-core.ts:780), never by the backend renderExprWith callers (domain bodies, requires gates). (src/ir/lower/lower-expr.ts:2455, src/ir/lower/lower-expr.ts:744, src/ir/lower/lower-ui.ts:134/374)",
  },
  "src/generator/_expr/target.ts#renderExprWith$3": {
    invariant:
      "authz-filter is built only by enrichment (tenant-stance.ts:349/451, enrichments.ts:588/682) into contextFilters/writeScopeFilter, and every backend filter translator special-cases it (isDenyFilter/isDeepScopeFilter; in-app path _expr/authz-filter-inapp.ts). Empirically: the 90-fixture corpus with `deny on <every aggregate>` and `deny write` injected into every context, generated on node, node{mikroorm}, dotnet, dotnet{dapper}, python, java and elixir, never reached this throw. The document-shape crossing (policy-document.ddd) was the historical leak and is fixed. (src/ir/util/tenant-stance.ts:349,451; src/generator/_expr/authz-filter-inapp.ts)",
  },
  "src/generator/_expr/target.ts#renderExprWith$4": {
    guardedBy: ["loom.exists-outside-query"],
  },
  "src/generator/_expr/target.ts#renderExprWithMarks": {
    guardedBy: ["loom.model-text-outside-ui"],
  },
  "src/generator/_expr/target.ts#renderExprWithMarks$2": {
    invariant:
      "Only caller is the TS aggregate op-body loop (domain statements); action-ref is lowered only in UI bodies (env.actions/env.stores). (src/generator/typescript/render-stmt.ts:161; src/ir/lower/lower-expr.ts:2455)",
  },
  "src/generator/_expr/target.ts#renderExprWithMarks$3": {
    invariant:
      "Only caller renders aggregate op-body statements, which never contain the enrichment-only authz-filter sentinel (built at tenant-stance.ts:349/451 into filters only). (src/generator/typescript/render-stmt.ts:161)",
  },
  "src/generator/_expr/target.ts#renderExprWithMarks$4": {
    guardedBy: ["loom.exists-outside-query"],
  },
  "src/generator/_frontend/aggregate-model.ts#contractAggregate": {
    invariant:
      "React and Vue ask for the aggregates of their own contexts that they emit an api module for (every concrete one and an `ownTable` read home), and the Frontend Contract lists every aggregate of a served context; the FrontendAggregate equivalence test builds the model for each such aggregate of every tracked React / Vue model and fails on a missing one.",
  },
  "src/generator/_frontend/api-module.ts#emitResponseSchema": {
    invariant:
      "The contract carries a declared response record for every aggregate and part a React / Vue api module emits, an `ownTable` abstract base included: an exposed context declares one per aggregate and part, and the FrontendAggregate equivalence test fails on an aggregate or part with none.",
  },
  "src/generator/_frontend/contract.ts#requireFrontendContract": {
    invariant:
      "Every caller passes the system's Frontend Contract: the orchestrator builds it for any system with a ui and threads it through emitProject (src/system/index.ts emitSystem), the frontend surfaces forward it (src/platform/frontend-dispatch.ts), and each backend embedding a bundle forwards it from its emitProject args.",
  },
  "src/generator/_frontend/form-row-binding.ts#settled": {
    invariant:
      "a shipped pack's field template binds its path or test id through a site the row binder does not rewrite; every shipped pack's dynamic rows render in the form-spec census and the walker suites, so only a new pack template shape reaches it",
  },

  "src/generator/_frontend/gate-expr.ts#renderGateExpr": {
    guardedBy: ["loom.page-gate-not-client-evaluable"],
    note: "firstNonUiGateNode mirrors the renderer arm-for-arm and every renderGateExpr call site renders a page.requires, which validatePageGates checks for every page of every ui.",
  },
  "src/generator/_frontend/gate-expr.ts#renderGateExpr$2": {
    guardedBy: ["loom.page-gate-not-client-evaluable"],
    note: 'A non-.contains method in a page gate is rejected with kind "method".',
  },
  "src/generator/_frontend/gate-expr.ts#renderGateExpr$3": {
    guardedBy: ["loom.page-gate-not-client-evaluable"],
    note: 'Any other expression kind in a page gate is rejected with kind "kind".',
  },
  "src/generator/_frontend/gate-expr.ts#renderLiteral": {
    guardedBy: ["loom.page-gate-not-client-evaluable"],
    note: 'Literal kinds outside string/bool/int/long/decimal/null are rejected with kind "literal"; same set as renderLiteral.',
  },

  "src/generator/_frontend/realtime.ts#renderMessageExpr": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "A toast ref other than the event binding is rejected by toastMessageProblem, which mirrors renderMessageExpr arm for arm.",
  },
  "src/generator/_frontend/realtime.ts#renderMessageExpr$2": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "A member chain not rooted at the event binding is rejected by toastMessageProblem, which mirrors renderMessageExpr arm for arm.",
  },
  "src/generator/_frontend/realtime.ts#renderMessageExpr$3": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Every other expression kind (enumerated explicitly) is rejected by toastMessageProblem, which mirrors renderMessageExpr arm for arm.",
  },

  "src/generator/_frontend/routes-module.ts#place": {
    invariant:
      "Every schema a route's answer spells is an `<Entity>Response`, a value-object or enum `<Name>Schema` or the audit-entry schema.  Each is exported by the api module of the aggregate that owns it, or declared from the contract's enums, value objects and records (`routesModuleScope`): a handler's return type is a declared record, value object or scalar of a served context.",
  },
  "src/generator/_frontend/shell-chrome.ts#entry": {
    invariant:
      "Chrome names are hard-coded string literals at every call site, all present in APP_SHELL_CHROME. (src/generator/svelte/index.ts:436-454; src/generator/elixir/vanilla/shell-emit.ts:233)",
  },
  "src/generator/_frontend/workflows-module.ts#typeScope": {
    invariant:
      "A workflows module is handed only `clientWorkflows(contract, contexts)` — the contract's workflows whose owning context is one of the served `contexts` the scope's homes were built from — so every context it resolves has a home.",
  },
  "src/generator/_frontend/workflows-module.ts#zodForRequest": {
    invariant:
      "`duration` is not in the PrimitiveType grammar, so it exists only as an expression type and never as a declared workflow param type. (src/language/ddd.langium:2162)",
  },
  "src/generator/_frontend/workflows-module.ts#zodForRequest$2": {
    guardedBy: ["loom.slot-out-of-position", "loom.action-out-of-position"],
    note: "`slot`/`action` are rejected on any Parameter not owned by a Component, so a workflow param cannot have them.",
  },
  "src/generator/_frontend/workflows-module.ts#zodForRequest$3": {
    guardedBy: ["loom.generic-position"],
    note: "A generic carrier is allowed only as a find/queryHandler return or a payload field, never as a workflow Parameter (Provenanced has no grammar arm).",
  },
  "src/generator/_frontend/workflows-module.ts#zodForRequest$4": {
    guardedBy: ["loom.union-position"],
    note: "An anonymous `A or B` union is rejected on Parameters; named payload unions lower to an entity marker, and `none` appears only as a union arm.",
  },

  "src/generator/_frontend/workflows-module.ts#zodForRequest$5": {
    guardedBy: ["loom.audit-entry-position"],
    note: "`AuditEntry` stands only as a queryHandler's `AuditEntry[]` return; in a field, a parameter, a payload, an event or a projection column it is refused (src/language/validators/type-positions.ts#checkAuditEntryPositions).",
  },
  "src/generator/_frontend/workflows-module.ts#zodForRequest$6": {
    guardedBy: ["loom.bytes-position", "loom.bytes-record"],
    note: "`bytes` stands only as a field of a `command` / `query` record (src/language/validators/type-positions.ts#checkBytesTypes), so it never reaches a stored column, an event, a projection row or a workflow request.",
  },
  "src/generator/_frontend/zod-schemas.ts#zodForRequest": {
    invariant:
      "Same as api-module: Provenanced<T> only exists on response wire shapes; request callers pass declared types. (src/ir/enrich/wire-projection.ts:435; src/generator/svelte/api-builder.ts:94/121/142)",
  },
  "src/generator/_i18n/ordinal-rules.ts#ordinalTable": {
    invariant:
      "A locale Intl.PluralRules does not support returns undefined before the search, and every supported locale's ordinal rules depend on n mod 10 / 100 / 1000 at most, so one of PERIODS always repeats within VERIFY_UP_TO; test/generator/_i18n/ordinal-rules.test.ts derives the table for every locale the runtime knows.",
  },
  "src/generator/_i18n/wire-error-text.ts#wireErrorMessage": {
    invariant:
      "Every caller passes a wireCode(cls)/fieldCode(reason) key, and WIRE_ERROR_MESSAGES is built from the closed WireRejectionClass/FieldRejectionReason records, so every such key is present.",
  },
  "src/generator/_imports/dotnet.ts#csUsing": {
    invariant:
      'Every slot namespace is an emitter-side constant (`csUsing("System.Linq")`, the persistence/channel header slots); no .ddd input reaches it. (src/generator/_imports/dotnet.ts:59)',
  },
  "src/generator/_imports/dotnet.ts#finalizeCsUnit": {
    invariant:
      "Every `ref()` handle the .NET backend writes is a fixed BCL/package type (`cs-symbols.ts` and the emitters' constant `csRef`s), none sharing a simple name across namespaces; user type names are never written through `ref`. The wiring gate (test/generator/imports/dotnet-imports.test.ts) finalizes corpus units. (src/generator/_imports/dotnet.ts:121)",
  },
  "src/generator/_imports/dotnet.ts#finalizeCsUnit$2": {
    invariant:
      "No emitter writes an aliased handle whose alias a hand-written `using Alias = …;` line already binds to another target; aliases are emitter-side constants. (src/generator/_imports/dotnet.ts:160)",
  },
  "src/generator/_imports/dotnet.ts#finalizeCsUnit$3": {
    invariant:
      "Every emitted .cs unit has a `namespace` declaration or a leading `using` region, so a derived line always has a place; an emitter-authoring contract no .ddd input moves. (src/generator/_imports/dotnet.ts:182)",
  },
  "src/generator/_imports/java.ts#bind": {
    guardedBy: ["loom.target-unsupported"],
    note: "The capability row `names:java-library-type@aggregate` is refused on java (`#java-library-type-name`): an aggregate or entity part named like a JDK / library type the units import (`JAVA_LIBRARY_TYPE_NAMES`, proven by test/system/unspellable-type-names.test.ts).",
  },
  "src/generator/_imports/java.ts#finalizeJavaUnit": {
    invariant:
      "JAVA_IMPORTS / marker placement is an emitter-authoring contract (the slot sits in the leading region; a unit that writes a marker has an import region). No .ddd input moves either; the wiring gate (test/generator/imports/java-imports.test.ts) finalizes every corpus unit. (src/generator/_imports/java.ts:257)",
  },
  "src/generator/_imports/java.ts#finalizeJavaUnit$2": {
    invariant:
      "JAVA_IMPORTS / marker placement is an emitter-authoring contract (the slot sits in the leading region; a unit that writes a marker has an import region). No .ddd input moves either; the wiring gate (test/generator/imports/java-imports.test.ts) finalizes every corpus unit. (src/generator/_imports/java.ts:266)",
  },
  "src/generator/_imports/java.ts#finalizeJavaUnit$3": {
    invariant:
      "Which packages an emitter imports on demand is emitter code, not input: each is a listed framework package or a package of the generated project, so the finalizer can enumerate it. No .ddd input moves it; the explicit-imports census (test/generator/java/java-explicit-imports-census.test.ts) generates every corpus fixture on java. (src/generator/_imports/java.ts:348)",
  },
  "src/generator/_imports/java.ts#finalizeJavaUnit$4": {
    invariant:
      "Which classes an emitter imports statically on demand is emitter code, not input (JUnit's Assertions); no .ddd input moves it, and the explicit-imports census generates every corpus fixture on java. (src/generator/_imports/java.ts:370)",
  },
  "src/generator/_imports/python.ts#collisionAliases": {
    guardedBy: ["loom.target-unsupported"],
    note: "The capability row `names:python-wire-model@valueobject` is refused on python (`#python-wire-model-name`): a value object `X` beside a value object or enum `XModel` (proven by test/system/unspellable-type-names.test.ts).",
  },
  "src/generator/_imports/python.ts#finalizePyModule": {
    invariant:
      "PY_IMPORTS / marker placement is an emitter-authoring contract (the slot sits in the leading region; a module that writes a marker has an import region). No .ddd input moves either; the finalizer wiring gate (test/generator/imports/python-imports.test.ts) finalizes every corpus module. (src/generator/_imports/python.ts:444)",
  },
  "src/generator/_imports/python.ts#finalizePyModule$2": {
    invariant:
      "PY_IMPORTS / marker placement is an emitter-authoring contract (the slot sits in the leading region; a module that writes a marker has an import region). No .ddd input moves either; the finalizer wiring gate (test/generator/imports/python-imports.test.ts) finalizes every corpus module. (src/generator/_imports/python.ts:449)",
  },
  "src/generator/_imports/python.ts#finalizePyModule$3": {
    invariant:
      "Aliasing a framework member to `_<module>_<name>` binds a private name no model type can spell, so the post-alias re-check cannot find a collision; it fails closed on a finalizer defect. No .ddd input moves it. (src/generator/_imports/python.ts:516)",
  },
  "src/generator/_imports/python.ts#finalizePyModule$4": {
    invariant:
      "`declares` is an emitter-authoring option no emitter passes; the module-defines-a-name case is handled by aliasing before this check. No .ddd input moves it. (src/generator/_imports/python.ts:522)",
  },
  "src/generator/_imports/python.ts#finalizePyModule$5": {
    invariant:
      "PY_IMPORTS / marker placement is an emitter-authoring contract (the slot sits in the leading region; a module that writes a marker has an import region). No .ddd input moves either; the finalizer wiring gate (test/generator/imports/python-imports.test.ts) finalizes every corpus module. (src/generator/_imports/python.ts:532)",
  },

  "src/generator/_imports/python.ts#parseStatement": {
    invariant:
      "Parses only import lines the backend's own emitters wrote into a module's leading region (hand-written constant header lines); no .ddd text reaches them, and the python corpus+examples trees finalize clean. Fail-closed so an emitter writing an unsupported form fails generation instead of shipping a broken import. (src/generator/_imports/python.ts:141)",
  },
  "src/generator/_imports/python.ts#parseStatement$2": {
    invariant:
      "Parses only import lines the backend's own emitters wrote into a module's leading region (hand-written constant header lines); no .ddd text reaches them, and the python corpus+examples trees finalize clean. Fail-closed so an emitter writing an unsupported form fails generation instead of shipping a broken import. (src/generator/_imports/python.ts:151)",
  },
  "src/generator/_imports/python.ts#parseStatement$3": {
    invariant:
      "Parses only import lines the backend's own emitters wrote into a module's leading region (hand-written constant header lines); no .ddd text reaches them, and the python corpus+examples trees finalize clean. Fail-closed so an emitter writing an unsupported form fails generation instead of shipping a broken import. (src/generator/_imports/python.ts:160)",
  },
  "src/generator/_imports/python.ts#parseStatement$4": {
    invariant:
      "Parses only import lines the backend's own emitters wrote into a module's leading region (hand-written constant header lines); no .ddd text reaches them, and the python corpus+examples trees finalize clean. Fail-closed so an emitter writing an unsupported form fails generation instead of shipping a broken import. (src/generator/_imports/python.ts:164)",
  },
  "src/generator/_imports/symbol.ts#assertNoMarkers": {
    invariant:
      "Markers are produced only by ref() with validated handles and consumed by the same module's finalizer; a malformed or surviving marker is an emitter bug (a fragment that bypassed the finalizer), never user input. (src/generator/_imports/symbol.ts:133)",
  },

  "src/generator/_imports/symbol.ts#check": {
    invariant:
      "Import handles are constructed by emitter code from fixed module paths and names that pass through the backend's identifier escaping; a malformed handle is an emitter bug, caught at construction instead of emitting a broken import line. (src/generator/_imports/symbol.ts:47)",
  },
  "src/generator/_imports/symbol.ts#check$2": {
    invariant:
      "Import handles are constructed by emitter code from fixed module paths and names that pass through the backend's identifier escaping; a malformed handle is an emitter bug, caught at construction instead of emitting a broken import line. (src/generator/_imports/symbol.ts:49)",
  },
  "src/generator/_imports/symbol.ts#check$3": {
    invariant:
      "Import handles are constructed by emitter code from fixed module paths and names that pass through the backend's identifier escaping; a malformed handle is an emitter bug, caught at construction instead of emitting a broken import line. (src/generator/_imports/symbol.ts:52)",
  },
  "src/generator/_imports/symbol.ts#resolveMarkers": {
    invariant:
      "Markers are produced only by ref() with validated handles and consumed by the same module's finalizer; a malformed or surviving marker is an emitter bug (a fragment that bypassed the finalizer), never user input. (src/generator/_imports/symbol.ts:111)",
  },
  "src/generator/_imports/ts.ts#assertNoSlots": {
    invariant:
      "Slot / marker placement is an emitter-authoring contract: every project-relative symbol is finalized under its module's emitted path, a slot is a line of its own, and every slot names a module the emitter references. No .ddd input moves any of it; TsOutputMap.assertFinal and the corpus diff pin the node tree.",
  },
  "src/generator/_imports/ts.ts#expandDeclSlots": {
    invariant:
      "Slot / marker placement is an emitter-authoring contract: every project-relative symbol is finalized under its module's emitted path, a slot is a line of its own, and every slot names a module the emitter references. No .ddd input moves any of it; TsOutputMap.assertFinal and the corpus diff pin the node tree.",
  },
  "src/generator/_imports/ts.ts#expandDeclSlots$2": {
    invariant:
      "A module offers every enum and value object its contexts can name, and `zodFor` spells a schema only through `wireSchemaRef`, so a local reference always has a declaration; an emitter that offers too little, or one name twice, is an authoring mistake the corpus diff and emitted-symbol-binding.test.ts reach.",
  },
  "src/generator/_imports/ts.ts#render": {
    invariant:
      "Slot / marker placement is an emitter-authoring contract: every project-relative symbol is finalized under its module's emitted path, a slot is a line of its own, and every slot names a module the emitter references. No .ddd input moves any of it; TsOutputMap.assertFinal and the corpus diff pin the node tree.",
  },

  "src/generator/_imports/ts.ts#resolveTsModule": {
    invariant:
      "Slot / marker placement is an emitter-authoring contract: every project-relative symbol is finalized under its module's emitted path, a slot is a line of its own, and every slot names a module the emitter references. No .ddd input moves any of it; TsOutputMap.assertFinal and the corpus diff pin the node tree.",
  },
  "src/generator/_imports/ts.ts#resolveTsModule$2": {
    invariant:
      "Slot / marker placement is an emitter-authoring contract: every project-relative symbol is finalized under its module's emitted path, a slot is a line of its own, and every slot names a module the emitter references. No .ddd input moves any of it; TsOutputMap.assertFinal and the corpus diff pin the node tree.",
  },
  "src/generator/_imports/ts.ts#tsClause": {
    invariant:
      "The clauses are the ones the built-in shadcn pack.json declares and an emitter spells, never text from the model or a user's own pack; test/generator/_packs/template-references.test.ts loads every one of them.",
  },
  "src/generator/_imports/ts.ts#tsSpecifier": {
    invariant:
      "Slot / marker placement is an emitter-authoring contract: every project-relative symbol is finalized under its module's emitted path, a slot is a line of its own, and every slot names a module the emitter references. No .ddd input moves any of it; TsOutputMap.assertFinal and the corpus diff pin the node tree.",
  },

  // `loadPack` throws `diagMessage("loom.design-pack-invalid#load")` for every
  // read-time pack defect, auto-guarded by the phase-⑦ check
  // (design-pack-checks.ts) that inspects the same defect list.
  "src/generator/_kit/loader-fs.ts#repoRoot": {
    invariant:
      "The `kit/` directory sits at the repository root, an ancestor of this module in every layout it runs from (src/ and out/). (src/generator/_kit/loader-fs.ts#repoRoot)",
  },
  "src/generator/_packs/loader-fs.ts#readPackDir": {
    invariant:
      "Fires only for a path inside <repo>/designs/<family>/<ver>, which holds only the shipped packs (their versions match; tests pin this); custom paths outside designs/ are exempt. (src/generator/_packs/loader-fs.ts#readPackDir)",
  },
  "src/generator/_packs/loader-fs.ts#readPackDir$2": {
    invariant:
      "The shipped stack dirs contain only stack-package-*.hbs, and no shipped shared dir has a template with those names, so no clash is possible; a pack picks a stack by name and cannot add files to it. (stacks/*/ (only stack-package-deps/devdeps.hbs))",
  },
  "src/generator/_packs/loader-fs.ts#readSharedSources": {
    invariant:
      "The shared dirs are fixed shipped directories chosen by format, and none of the five format combos has a duplicate .hbs name (checked: vite/api/docker, phoenix, sveltekit, vue/api/docker, angular/api). (src/generator/_packs/loader-fs.ts:29-50)",
  },
  "src/generator/_packs/loader-fs.ts#repoRoot": {
    invariant:
      "The shipped install always has designs/ next to out/; this is a broken-install failure, not model-driven. (src/generator/_packs/loader-fs.ts:55-66)",
  },

  // `compilePack` throws `diagMessage("loom.design-pack-invalid#load")` for
  // every manifest defect (pack-defects.ts#manifestDefects) — auto-guarded.
  "src/generator/_packs/loader.ts#render": {
    invariant:
      "Every template name the generators render is in REQUIRED_PRIMITIVES (checked: all literal render/primitive names in react/_walker/_frontend) and so is enforced at load; the optional ones (realtime-toast-setup, primitive-modal-controlled) are checked with templates.has first. A custom pack of the wrong format is refused by loom.design-pack-format-mismatch, so the required set checked is the framework's own. (src/generator/_packs/required-primitives.ts; src/generator/react/realtime-handlers-builder.ts:33; src/generator/_walker/primitives/forms.ts:978)",
  },

  "src/generator/_packs/pack-chrome.ts#bind": {
    guardedBy: ["loom.design-pack-invalid"],
    note: "Every literal chrome role a template passes hash (hole) values to is scanned in a heex pack (pack-defects.ts kind chrome-hole-heex) by the phase-⑦ inspection; every shipped and every inspected template names its role as a string literal.",
  },
  "src/generator/_packs/pack-chrome.ts#declared": {
    guardedBy: ["loom.design-pack-invalid"],
    note: "Every literal chrome role a template uses is checked against pack.json's chrome map (pack-defects.ts kind chrome-role-undeclared) by the phase-⑦ inspection; built-in packs are inspected clean by test/generator/_packs/pack-defects.test.ts.",
  },
  "src/generator/_packs/pack-chrome.ts#sharedChrome": {
    deferred:
      'A custom NON-heex pack whose template calls {{sharedChrome "prev"}} (the built-in JS packs receive shared chrome as walker-built tokens; only the two HEEx packs call it). Reachable only with a user-supplied CUSTOM design pack (design: "<path>", which parse accepts with just the warning loom.design-pack-custom-unchecked, deployable.ts:498); the error message is descriptive. This is a config error, not a codegen logic bug, but no loom.* diagnostic covers it.',
    mission: "#6200",
    reviewUntil: "2027-01-31",
  },
  "src/generator/_packs/pack-chrome.ts#translateError": {
    deferred:
      'A custom NON-heex pack whose template calls {{translateError "..."}} (only the two shipped HEEx packs do; the built-in JS packs never reference it). Reachable only with a user-supplied CUSTOM design pack (design: "<path>", which parse accepts with just the warning loom.design-pack-custom-unchecked); the error message names the pack and its format. A config error, not a codegen logic bug, but no loom.* diagnostic covers it.',
    mission: "#6200",
    reviewUntil: "2027-01-31",
  },
  "src/generator/_packs/require-design.ts#requireDesign": {
    guardedBy: ["loom.design-required"],
  },

  "src/generator/_packs/shell-emits.ts#emitShellFiles": {
    guardedBy: ["loom.design-pack-invalid"],
    note: "compilePack refuses a shellFiles key with no template (pack-defects.ts kind shellfile-not-emitted) before a LoadedPack exists, and phase ⑦ reports the same defect.",
  },
  "src/generator/_packs/template-references.ts#headerLine": {
    guardedBy: ["loom.design-pack-invalid"],
    note: "Every literal module a template's {{importFrom}} names is checked against pack.json's imports (pack-defects.ts kind header-import-undeclared) by the phase-⑦ inspection; built-in packs are inspected clean by test/generator/_packs/pack-defects.test.ts.",
  },

  "src/generator/_persistence/save-precondition-sql.ts#refusal": {
    guardedBy: ["loom.save-precondition-expr-invalid"],
    note: "A save-time precondition's predicate reads only `persisted.<field>` and the writer's own fields, each a field of the aggregate it guards (src/ir/validate/checks/save-precondition-checks.ts).",
  },
  "src/generator/_stmt/target.ts#liveLeaves": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/_stmt/target.ts#renderStmt": {
    invariant: "Exhaustive `never` default over StmtIR kinds. (src/generator/_stmt/target.ts:221)",
  },

  "src/generator/_trace/sourcemap.ts#fragment": {
    invariant:
      "Markers are produced only by ref() with validated handles and consumed by the same module's finalizer; a malformed or surviving marker is an emitter bug (a fragment that bypassed the finalizer), never user input. (src/generator/_trace/sourcemap.ts:251)",
  },

  "src/generator/_type/position.ts#cell": {
    invariant:
      "`PositionTable` requires a renderer for every cell `TYPE_POSITIONS` marks `render`, so a miss is a refused cell, and each of those names the `loom.*` diagnostic that stops the model first.",
  },

  "src/generator/_type/position.ts#renderElementAt": {
    invariant:
      "A list table's caller passes `TypeIR.element`, and no .ddd type is a list of lists or of optionals (the grammar has neither).",
  },

  "src/generator/_type/target.ts#renderTypeWith": {
    guardedBy: ["loom.slot-out-of-position", "loom.action-out-of-position"],
    note: "`slot`/`action` types are legal only on component params, and those are rendered only by the frontends; renderTypeWith callers are the backend type renderers (java/dotnet/python/typescript render-expr), with no frontend importers.",
  },
  "src/generator/_type/target.ts#renderTypeWith$2": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "`bytes` renders on the reference backend only: a frozen target refuses a record that carries one (`type:bytes@record`, src/ir/validate/checks/frozen-target-checks.ts).",
  },
  "src/generator/_walker/i18n-chrome.ts#authGateMessage": {
    invariant:
      "Every caller (the Feliz and Flutter auth gates, the session views of the pack-rendered frontends) passes a hard-coded session-gate name from its own emitter, all present in AUTH_GATE_CHROME or SESSION_VIEW_CHROME; no .ddd input names the string.",
  },

  "src/generator/_walker/i18n-chrome.ts#chromeMessage": {
    invariant:
      "Every chromeMessage/localizedChrome* call passes a hard-coded name from our own emitters, all present in CHROME_MESSAGES. (src/generator/_walker/i18n-chrome.ts:~60-91 (CHROME_MESSAGES))",
  },

  "src/generator/_walker/i18n-emit.ts#icuParts": {
    invariant:
      "The hole values are supplied by our own emitter call sites against fixed catalog messages; this is a programmer-error precondition, not model-driven. (src/generator/_walker/i18n-emit.ts:722-729)",
  },

  "src/generator/_walker/js-expr-leaves.ts#unreachedExprLeaf": {
    invariant:
      "A shim for the HEEx target, which forks emitExpr into its own renderExpr and never calls the shared dispatcher leaves. (src/generator/elixir/heex-walker-core.ts:701)",
  },

  "src/generator/_walker/primitives/display.ts#emitSlot": {
    invariant:
      "Every shared-walker target implements renderChildrenSlot or is React; HEEx dispatches Slot through its own def.heex (heex-walker-core.ts:1188). (svelte-target.ts:411, vue-target.ts:420, angular-target.ts:602, feliz-target.ts:913, flutter-target.ts:973 (react is in JSX_CHILDREN_PROP_FRAMEWORKS))",
  },

  "src/generator/_walker/primitives/org-switch.ts#emitOrgSwitch": {
    guardedBy: ["loom.target-frozen-unsupported"],
  },
  "src/generator/_walker/render-primitive.ts#packName": {
    invariant:
      "Only the built-in shadcn pack holds references, and the parts an emitter writes itself are declared by its pack.json; test/generator/_packs/template-references.test.ts holds the declarations to the templates.",
  },
  "src/generator/_walker/walker-core.ts#emitExpr": {
    invariant:
      "Every target that runs the shared walker implements renderStoreFieldRead and renderStoreActionCall; HEEx forks its own walker (heex-target.ts:230). (tsx-target.ts:474/481, vue-target.ts:541/549, svelte-target.ts:455/462, angular-target.ts:636/645, feliz-target.ts:330/333, flutter-target.ts:287/292)",
  },
  "src/generator/_walker/walker-core.ts#emitExpr$2": {
    invariant:
      "Every target that runs the shared walker implements renderStoreFieldRead and renderStoreActionCall; HEEx forks its own walker (heex-target.ts:230). (tsx-target.ts:474/481, vue-target.ts:541/549, svelte-target.ts:455/462, angular-target.ts:636/645, feliz-target.ts:330/333, flutter-target.ts:287/292)",
  },
  "src/generator/_walker/walker-core.ts#emitExpr$3": {
    invariant:
      "Every shared-walker target implements renderRouteId. (tsx-target.ts:398, vue-target.ts:393, svelte-target.ts:325, angular-target.ts:330, feliz-target.ts:381, flutter-target.ts:315)",
  },
  "src/generator/_walker/walker-core.ts#emitExpr$4": {
    guardedBy: ["loom.ui-this-unbound"],
    note: "validateUiBodyRules (ui-body-vocabulary-checks.ts) refuses `this` in every page / component / store surface the walker renders: bodies, titles, derived, state inits and action bodies.",
  },
  "src/generator/_walker/walker-core.ts#emitExpr$5": {
    invariant:
      "authz-filter is built only by enrichment into aggregate contextFilters/writeScopeFilter, which page/component bodies never contain. (src/ir/util/tenant-stance.ts:349/451; src/ir/enrich/enrichments.ts:588/682)",
  },
  "src/generator/_walker/walker-core.ts#emitExpr$6": {
    invariant:
      "Exhaustive `never` default over ExprIR kinds. (src/generator/_walker/walker-core.ts:2240)",
  },
  "src/generator/_walker/walker-core.ts#emitExpr$7": {
    guardedBy: ["loom.exists-outside-query"],
  },
  "src/generator/_walker/walker-core.ts#renderTextContent": {
    invariant:
      "Every target that runs the shared walker implements renderStoreFieldRead and renderStoreActionCall; HEEx forks its own walker (heex-target.ts:230). (tsx-target.ts:474/481, vue-target.ts:541/549, svelte-target.ts:455/462, angular-target.ts:636/645, feliz-target.ts:330/333, flutter-target.ts:287/292)",
  },
  "src/generator/_walker/walker-core.ts#stmtText": {
    invariant:
      "Every target that runs the shared walker implements renderStoreFieldRead and renderStoreActionCall; HEEx forks its own walker (heex-target.ts:230). (tsx-target.ts:474/481, vue-target.ts:541/549, svelte-target.ts:455/462, angular-target.ts:636/645, feliz-target.ts:330/333, flutter-target.ts:287/292)",
  },
  "src/generator/_walker/walker-core.ts#unsupportedPageStmt": {
    guardedBy: [
      "loom.ui-assign-not-state",
      "loom.ui-body-statement-kind",
      "loom.if-stmt-page-body-unsupported",
    ],
    note: "Callers: a `:=` / `+=` / `-=` whose root is not a state field of the host (loom.ui-assign-not-state, every action of every page / component / store, nested arms included); return / precondition / requires (loom.ui-body-statement-kind); if (loom.if-stmt-page-body-unsupported); emit does not resolve in ui scope (phase ③); every shared-walker target implements renderVariantMatch.",
  },
  "src/generator/_walker/walker-core.ts#walk": {
    invariant:
      "Every target that runs the shared walker implements renderStoreFieldRead and renderStoreActionCall; HEEx forks its own walker (heex-target.ts:230). (tsx-target.ts:474/481, vue-target.ts:541/549, svelte-target.ts:455/462, angular-target.ts:636/645, feliz-target.ts:330/333, flutter-target.ts:287/292)",
  },

  "src/generator/_workflow/stmt-target.ts#liveLeaf": {
    guardedBy: ["loom.target-frozen-unsupported"],
  },
  "src/generator/_workflow/stmt-target.ts#lowerPipelineStmtOwn": {
    guardedBy: ["loom.target-frozen-unsupported"],
  },
  "src/generator/_workflow/stmt-target.ts#pagedRouteOnly": {
    guardedBy: ["loom.event-stream-read-placement"],
    note: "An event-stream read stands only as the returned read of a paged queryHandler, which its route renders; anywhere else it is refused, so the statement spine never meets one.",
  },
  "src/generator/_workflow/stmt-target.ts#unrendered": {
    invariant:
      "Every backend renders workflow `send` / `step` (`stmt:send@workflow-body` is SUPPORTED on all five), and each attaches the optional `send` / `step` leaves to the target of every body that can hold one.",
  },
  "src/generator/_workflow/stmt-target.ts#unrenderedTenantLoop": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A target without a `forEachTenant` leaf is a frozen backend, and the loop is refused there (`stmt:tenantLoop@workflow`).",
  },
  "src/generator/angular/api-module.ts#responseRows": {
    invariant:
      "The contract carries a declared response record for every aggregate and part an Angular api module emits: the module is emitted only for a `clientAggregates` aggregate (one with a response record), and an exposed context declares one per aggregate and part; the workflows module asks only for aggregates with a record.",
  },
  "src/generator/angular/from-contract.ts#generateAngularFromContract": {
    invariant:
      "`contractHomes` builds a home for every served context, and a `clientAggregates` aggregate belongs to a served context, so its home is always in the map.",
  },
  "src/generator/angular/workflows-module.ts#instanceTypeDeps": {
    invariant:
      "The homes are built from the workflows' own contexts, so every workflow's context has one.",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathFor": {
    invariant:
      "All artifacts reaching byLayer.pathFor are tagged with a category by our own emit sites (byFeature delegates only already-checked artifacts). (src/generator/dotnet/index.ts:1382-1388 (place() takes a required DotnetArtifactCategory) and adapters/cqrs-style.ts:234-241 (categoriseCqrsPath tags every CQRS artifact); no other caller reaches the dotnet layout adapters)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory": {
    invariant:
      "'entity' artifacts come only from place() in index.ts, which always sets aggregateName. (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$2": {
    invariant:
      "'repository-interface' artifacts come only from place() in index.ts, which always sets aggregateName. (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$3": {
    invariant:
      "'request-dto' artifacts come only from cqrsStyleAdapter.emitForAggregate, which always sets aggregateName. (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$4": {
    invariant:
      "'response-dto' artifacts come only from cqrsStyleAdapter.emitForAggregate, which always sets aggregateName. (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$5": {
    invariant:
      "command/handler/validator artifacts come only from cqrsStyleAdapter (emitForAggregate / emitHandlerOrService), which always set aggregateName. (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$6": {
    invariant:
      "query/query-handler artifacts come only from cqrsStyleAdapter, which always sets aggregateName. (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$7": {
    invariant:
      "extern-handler artifacts would only come from cqrsStyleAdapter, which always sets aggregateName (emitCqrs in fact never writes a Handlers/ path, see cqrs/*.ts out.set paths). (src/generator/dotnet/index.ts:1387 (place() always sets aggregateName: agg.name) and index.ts:1777 + adapters/cqrs-style.ts:236-243 (cqrs artifacts always carry aggregateName); these are the only pathFor callers)",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$8": {
    invariant:
      "No emit site ever routes a 'test-csproj' category through the layout adapter; test projects are written at fixed paths. (src/generator/dotnet/index.ts:2124 (test csproj written directly via out.set, never through layout.pathFor))",
  },
  "src/generator/dotnet/adapters/by-layer-layout.ts#pathForCategory$9": {
    invariant:
      "No emit site ever routes a 'test-class' category through the layout adapter. (src/generator/dotnet/index.ts:480-491,1786 (test classes written directly via out.set, never through layout.pathFor))",
  },

  "src/generator/dotnet/adapters/cqrs-style.ts#categoriseCqrsPath": {
    invariant:
      "emitCqrs / emitOperationCommandAndHandler only ever write Application/*/{Commands,Queries,Requests,Responses}/ or Api/ paths, all of which classify. (src/generator/dotnet/cqrs/{commands,queries,dtos,controller}.ts out.set paths (all Application/<Agg>/{Commands,Queries,Requests,Responses}/... or Api/...))",
  },
  "src/generator/dotnet/adapters/cqrs-style.ts#emitEndpoint": {
    invariant:
      "emitEndpoint is a StyleAdapter shim method the dotnet engine never invokes. (grep: no caller of styleAdapter.emitEndpoint in src (index.ts:1775 only calls emitForAggregate))",
  },
  "src/generator/dotnet/adapters/cqrs-style.ts#hostOf": {
    invariant:
      "hostOf is only used by the per-operation adapter methods emitEndpoint/emitHandlerOrService, which the engine never calls. (grep: no caller of styleAdapter.emitEndpoint/emitHandlerOrService anywhere in src (only index.ts:1775 calls emitForAggregate))",
  },
  "src/generator/dotnet/codec-spelling.ts#calendarDateFormat": {
    invariant:
      "The Codec fact's date wire form is `calendar-date` (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/dotnet/codec-spelling.ts#csEnvelopeInstant": {
    invariant:
      "The Codec fact rules the envelope instant to be the wire instant (`envelopeInstantWire` returns `instantWire()`, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/dotnet/codec-spelling.ts#csInstantIngressTruncate": {
    invariant:
      "The Codec fact's datetime wire form carries exactly three fraction digits (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/dotnet/codec-spelling.ts#csInt32Range": {
    invariant:
      "The Codec fact's int range is the CLR int32 (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/dotnet/codec-spelling.ts#csMoneyGrammar": {
    invariant:
      "The Codec fact's money grammar is the fixed `MONEY_WIRE_GRAMMAR` the emitted IsMoneyGrammar loop spells (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/dotnet/codec-spelling.ts#csSqlTypeName": {
    invariant:
      "csSqlTypeName is reached only from csSqlType, csIdSqlType and csJsonSqlType, which pass the Codec fact's column for a storable scalar or an id value type; the fact maps none of those to `bigserial` or `array` (pinned by test/ir/codec.test.ts). (src/ir/enrich/codec.ts)",
  },
  "src/generator/dotnet/codec-spelling.ts#instantFormat": {
    invariant:
      "The Codec fact's datetime wire form truncates at ingress and drops the fraction on a whole second (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/dotnet/dto-mapping.ts#domainToRequestExpr": {
    invariant:
      "Dead helper (no external callers), and even if called it would only receive declared domain types, which never carry the response-only provenanced carrier. (grep: domainToRequestExpr has no callers outside its own recursion in dto-mapping.ts)",
  },
  "src/generator/dotnet/dto-mapping.ts#wireToCommandArgument": {
    invariant:
      "A genericInstance 'provenanced' TypeIR is only synthesized on response-side wire fields and cannot be written by users, while wireToCommandArgument is only fed declared param/field types. (src/ir/enrich/wire-projection.ts:434 (the provenanced carrier is only built by responseWireFor for response/read wire fields); src/ir/stdlib/generics.ts:86-90 (no grammar arm for Provenanced<T>); callers cqrs/controller.ts:81,267,348 + workflow-emit.ts:2215 pass declared param/field types)",
  },

  "src/generator/dotnet/emit/channels.ts#renderDotnetChannels": {
    invariant:
      "renderDotnetChannels runs only with at least one binding and every binding's transport is one of the three wired drivers. (src/generator/dotnet/index.ts:370,604 (called only when channelBindings.length > 0) + src/generator/_channels/bindings.ts:22,74 (BrokerTransport is exactly redis|rabbitmq|kafka))",
  },
  "src/generator/dotnet/emit/dapper-scope.ts#buildDapperScope": {
    invariant:
      "A capability filter outside the Dapper SQL subset. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },

  "src/generator/dotnet/emit/dapper.ts#arrayElemCs": {
    invariant:
      "Array element types of stored fields are limited by grammar+linker to primitive/enum/valueobject/id (part arrays become containments), exactly the handled set. (src/language/ddd-linker.ts:90-113 + src/language/containment.ts:19-26 (part[] fields lower to containments); grammar TypeRef (ddd.langium:2146) has no nested array/optional element)",
  },
  "src/generator/dotnet/emit/dapper.ts#authzFilterToSql": {
    invariant:
      "Exhaustive switch over the closed authz-filter union (deny | scope); the default is a compile-time never. (src/generator/dotnet/emit/dapper.ts:901-903 (`const _exhaustive: never`))",
  },
  "src/generator/dotnet/emit/dapper.ts#composeValueObject": {
    invariant:
      "A value-object type reaching a column is declared in the context's scope: the linker resolves a field's value-object type only against the value objects in scope (src/language/ddd-linker.ts:90-113), and the scope the repository passes is that context.",
  },
  "src/generator/dotnet/emit/dapper.ts#fieldColumns": {
    invariant:
      "Stored field types can only be primitive/enum/valueobject/id/array after linking + lowering (entity-part types become containments, carriers/unions/cross-aggregate entities are rejected), all of which fieldColumns handles; probes with events, payloads, unions, carriers, aggregate and part types all failed parse or generated fine. (src/language/ddd-linker.ts:90-113 (field type scope: primitives/enum/valueobject/aggregate/part only); src/language/containment.ts:19-26 (part-typed fields become containments, never columns); loom.generic-position (language/validators/generics.ts:89), loom.union-position (validators/unions.ts:58), loom.cross-aggregate-entity-part (validators/structural.ts:191))",
  },
  "src/generator/dotnet/emit/dapper.ts#fieldColumns$2": {
    invariant:
      "A value-object type reaching a column is declared in the context's scope: the linker resolves a field's value-object type only against the value objects in scope (src/language/ddd-linker.ts:90-113), and the scope the repository passes is that context.",
  },
  "src/generator/dotnet/emit/dapper.ts#fieldColumns$3": {
    invariant:
      "A value-object collection is a field of an aggregate or an entity part, whose columns are always built with their owner; a workflow state or projection row carries no value-object collection (src/system/migrations-builder.ts workflowStateTableShape / projectionTableShape create no child table for one).",
  },
  "src/generator/dotnet/emit/dapper.ts#renderDapperRepository": {
    invariant:
      "writeScopeFilter is only synthesized by enrichment as a scope/deny authz-filter sentinel or `this.tenantId == currentUser.<claim>`, all of which whereToSql renders. (src/ir/enrich/enrichments.ts:680-684,759 + src/ir/util/tenant-stance.ts:369-455 (writeScopeFilter is only ever buildDeepScopeFilter / buildDenyFilter))",
  },
  "src/generator/dotnet/emit/dapper.ts#scalarColumn": {
    invariant:
      "Called only with a field's primitive / enum / id type or a value-object leaf's type; voLeaves recurses through every nested value object, so a leaf is never a value object, collection or optional.",
  },

  "src/generator/dotnet/emit/integration-tests.ts#renderStmt": {
    guardedBy: [
      "loom.expect-requires-matcher",
      "loom.locator-matcher-receiver",
      "loom.matcher-e2e-only",
      "loom.unit-absent-invalid",
    ],
    note: "Every non-e2e `expect` must end in an intrinsic matcher; the value matchers missing from the C# VERBS table (toBeSameInstant, toBeAbsent) and all locator matchers are refused outside `test e2e`, so renderExplicitMatcherToAwesome always returns a line here.",
  },
  "src/generator/dotnet/emit/integration-tests.ts#renderStmt$2": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A context integration test statement outside let/expression/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/dotnet/emit/tests.ts#renderTestStmt": {
    guardedBy: [
      "loom.expect-requires-matcher",
      "loom.locator-matcher-receiver",
      "loom.matcher-e2e-only",
      "loom.unit-absent-invalid",
    ],
    note: "Bare-boolean expects, locator matchers (no page-row local outside test e2e), toBeSameInstant and toBeAbsent are all refused in unit tests, leaving only matchers present in the C# VERBS table.",
  },
  "src/generator/dotnet/emit/tests.ts#renderTestStmt$2": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A unit-test statement outside let/expression/call/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/dotnet/layout.ts#contextOfPlural": {
    invariant:
      "A role path under `Domain/<Plural>/` or `Application/<Plural>/` is written only by an aggregate's emission, inside its context's `within` scope or for a hosted aggregate whose plural the layout indexes. (src/generator/dotnet/index.ts out.within)",
  },
  "src/generator/dotnet/layout.ts#ownedContext": {
    invariant:
      "Criteria and domain services are emitted per hosted context inside its `within` scope; a criterion emitted over the merged context is found by name in the context declaring it. (src/generator/dotnet/index.ts out.within)",
  },
  "src/generator/dotnet/layout.ts#place": {
    invariant:
      "A repository is emitted per hosted aggregate inside its context's `within` scope, or named `<Aggregate>Repository` for a hosted aggregate. (src/generator/dotnet/index.ts emitAggregate)",
  },
  "src/generator/dotnet/layout.ts#place$2": {
    invariant:
      "Every role path the .NET emitters write is one of the role folders `place` lists; a new folder is added there with its emitter. (src/generator/dotnet/layout.ts ROLE)",
  },
  "src/generator/dotnet/layout.ts#relocate": {
    invariant:
      "Two units landing on one path is a placement bug in this module (two role paths mapped to one project folder), never a property of valid input. (src/generator/dotnet/layout.ts place)",
  },
  "src/generator/dotnet/query-projection-emit.ts#dapperAggregationWhere": {
    invariant:
      "An aggregation projection `where` outside the Dapper SQL subset. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/dotnet/query-projection-emit.ts#groupCol": {
    guardedBy: [
      "loom.projection-groupby-key-not-columnar",
      "loom.projection-groupby-select-not-grouped",
    ],
    note: "groupCol runs on group-by keys and grouped key selects, both validated to satisfy groupKeyOf.",
  },
  "src/generator/dotnet/query-projection-emit.ts#groupCol$2": {
    invariant:
      "The only transform (startOfDay) has a C# intrinsic renderer. (src/ir/util/projection-aggregate.ts:111,135 + src/generator/dotnet/render-expr.ts:898 (datetime.startOfDay C# renderer))",
  },
  "src/generator/dotnet/query-projection-emit.ts#renderProjectionSourceHandler": {
    invariant:
      "sourceKind 'projection' is only set when the `from` reference resolved to a projection in the same context. (src/ir/lower/lower-projection.ts:150-217 + context-scoped ProjectionSource linking (verified: cross-context `from OrderBoard` is a linker error))",
  },
  "src/generator/dotnet/query-projection-emit.ts#renderWorkflowHandler": {
    invariant:
      "sourceKind 'workflow' is only set when the `from` reference resolved to a workflow in the same context, so ctx.workflows always contains it. (src/ir/lower/lower-projection.ts:150-217 (sourceKind set only when the `from` cross-reference resolves to a workflow); linker scopes ProjectionSource to the enclosing context (cross-context `from` fails with 'Could not resolve reference to ProjectionSource'))",
  },
  "src/generator/dotnet/query-projection-emit.ts#sqlGroupKeyAlias": {
    guardedBy: [
      "loom.projection-groupby-key-not-columnar",
      "loom.projection-groupby-select-not-grouped",
    ],
    note: "sqlGroupKeyAlias is called on grouped key selects / group-by exprs, all of which the validator pins to groupKeyOf != null.",
  },
  "src/generator/dotnet/query-projection-emit.ts#sqlGroupKeyExpr": {
    guardedBy: [
      "loom.projection-groupby-key-not-columnar",
      "loom.projection-groupby-select-not-grouped",
    ],
    note: "Every group-by expression and every per-row select of a grouped projection must satisfy groupKeyOf (the same function the emitter calls), else these errors fire.",
  },
  "src/generator/dotnet/query-projection-emit.ts#sqlGroupKeyExpr$2": {
    invariant:
      "The only grouping-key transform is startOfDay and PG_INTRINSIC_SQL has its snippet. (src/ir/util/projection-aggregate.ts:111,135 (GroupKeyTransform is the closed union 'startOfDay') + src/generator/_expr/pg-intrinsics.ts:55 (datetime.startOfDay snippet exists))",
  },

  "src/generator/dotnet/render-expr.ts#renderCall": {
    guardedBy: [
      "loom.resource-op-outside-workflow",
      "loom.projection-fold-impure",
      "loom.resource-verb-invalid",
    ],
    note: "A resource-op reaches codegen only from a site RESOURCE_OP_SITES (src/ir/validate/checks/resource-op-positions.ts) declares legal — every other expression site, a workflow `function` included, is refused (fail-closed on an undeclared site), a projection fold by loom.projection-fold-impure — and every legal site renders with resourceClasses on all five backends (test/system/resource-op-positions.test.ts). A raw verb on an in-system-bound api resource (which has no storage, so no class mapping) is refused at every site by loom.resource-verb-invalid#api-bound.",
  },
  "src/generator/dotnet/render-expr.ts#renderCsAuthzFilter": {
    invariant:
      "Exhaustive switch over the closed authz-filter union; the default is a compile-time never. (src/generator/dotnet/render-expr.ts:488-490 (`const _exhaustive: never`))",
  },

  "src/generator/dotnet/workflow-emit.ts#historyLet": {
    guardedBy: ["loom.history-read-placement"],
    note: "Only the explicit-handler path passes the history query type, and a history read outside a queryHandler body is refused.",
  },
  "src/generator/dotnet/workflow-emit.ts#instanceLet": {
    guardedBy: ["loom.instance-read-placement"],
    note: "Only the explicit-handler path passes the instance-read class, and an instance read outside a queryHandler body is refused.",
  },
  "src/generator/dotnet/workflow-emit.ts#projectionLet": {
    guardedBy: ["loom.projection-read-placement"],
    note: "Only the explicit-handler path passes the projection-read class, and a projection read outside a queryHandler body is refused.",
  },
  "src/generator/dotnet/workflow-eventsourced-emit.ts#esCorrIdClass": {
    guardedBy: ["loom.workflow-correlation-required", "loom.correlation-field-ambiguous"],
    note: "Every `eventSourced` workflow must declare exactly one id-shaped state field (its event-stream key), with or without event consumers, so correlationField is always set and id-typed here.",
  },
  "src/generator/dotnet/workflow-send-emit.ts#requestOf": {
    guardedBy: ["loom.target-frozen-unsupported", "loom.workflow-send-handler"],
    note: "A send record's one catcher is a commandHandler or a non-paged queryHandler, each with a dispatch entry: a workflow-create catcher (a workflow start) is refused on a frozen backend as loom.target-frozen-unsupported, a paged handler is loom.workflow-send-handler (ruling 583).",
  },
  "src/generator/elixir/domain-service-emit.ts#renderOperation": {
    invariant:
      "A read-repo can only name a repository of the service's own context because lowerDomainService builds serviceRepos from its own context, so readingIsSingleContext is always true (cross-context reads lower to an unresolved ref refused by loom.domain-service-cross-context-read). (src/ir/lower/lower-domain-service.ts:29-33 (serviceRepos built from env.ctx.members only))",
  },
  "src/generator/elixir/domain-service-emit.ts#renderOperation$2": {
    guardedBy: ["loom.elixir-match-stmt-unsupported"],
    note: "The gate runs the identical elixirMatchRefusal(op.body,'value') predicate on every domain-service operation of a context hosted by an elixir deployable.",
  },

  "src/generator/elixir/domain-service-emit.ts#renderStatement": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/domain-service-emit.ts#renderStatement$2": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/heex-handlers.ts#renderStmt": {
    guardedBy: ["loom.if-stmt-page-body-unsupported"],
    note: "Any `if` statement in any ui page/component/store action or inline handler is an error on every frontend.",
  },
  "src/generator/elixir/heex-handlers.ts#renderStmt$2": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/heex-handlers.ts#renderStmt$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/heex-handlers.ts#renderVariantMatchStmt": {
    guardedBy: ["loom.async-effect-subject-unsupported", "loom.effect-in-lambda"],
    note: "Every page/component action variant-match whose subject is not an aggregate-op method call is refused, and that accepted shape always satisfies detectAwaitedOp; inline-lambda placement is refused by loom.effect-in-lambda (verified).",
  },
  "src/generator/elixir/heex-handlers.ts#renderVariantMatchStmt$2": {
    guardedBy: ["loom.ui-aggregate-unserved"],
    note: "A page `match await <Agg>.op()` names an aggregate through a bare aggregate ref; loom.ui-aggregate-unserved now also covers a backend that mounts its ui itself (HEEx LiveView), refusing any page read of an aggregate outside the deployable's own contexts \u2014 so every awaited aggregate is a served one.",
  },
  "src/generator/elixir/heex-target.ts#bindDataAccess": {
    invariant:
      "heexTarget is walked only by walkBodyToHeex / renderThroughSharedCore, which always seed the HEEx walk context into the sink; the guard only names a broken caller. (src/generator/elixir/heex-walker-core.ts walkShared / renderThroughSharedCore)",
  },

  "src/generator/elixir/heex-target.ts#renderChildrenSlot": {
    invariant:
      "heexTarget is walked only by walkBodyToHeex / renderThroughSharedCore, which always seed the HEEx walk context into the sink; the guard only names a broken caller. (src/generator/elixir/heex-walker-core.ts walkShared / renderThroughSharedCore)",
  },
  "src/generator/elixir/heex-target.ts#renderLocaleSwitcher": {
    invariant:
      "heexTarget is walked only by walkBodyToHeex / renderThroughSharedCore, which always seed the HEEx walk context into the sink, and LocaleSwitcher is a call node; the guard only names a broken caller. (src/generator/elixir/heex-walker-core.ts walkShared / renderThroughSharedCore)",
  },
  "src/generator/elixir/heex-target.ts#renderNestedStateWrite": {
    invariant:
      "heexTarget is never handed to the shared _walker engine; the HEEx walker calls only a handful of its methods directly and never renderNestedStateWrite, so this shim is dead. (src/generator/elixir/heex-walker-core.ts:74 (heexTarget imported only here; only renderStateRead/renderStateWrite/renderMatch/renderApiCall/renderNavigate are invoked, at :873,:1466,:1620,:2178,:2222))",
  },

  "src/generator/elixir/heex-walker-core.ts#interceptedKind": {
    invariant:
      "A HEEX_TARGET leaf for a kind HEEX_NODE_RENDERERS intercepts before the shared dispatcher reaches the leaves; the table and the leaf set are declared side by side. (src/generator/elixir/heex-walker-core.ts HEEX_TARGET)",
  },
  "src/generator/elixir/heex-walker-core.ts#rejectAuthzFilter": {
    invariant:
      "authz-filter sentinels are built only by tenancy/deny enrichment into aggregate query-filter positions, never into a UI page body expression. (src/ir/util/tenant-stance.ts:349,:451 (only producers of authz-filter, used for aggregate contextFilters/writeScopeFilter in enrichment))",
  },

  "src/generator/elixir/liveview-emit.ts#assertSingleInstancePerStatefulComponent": {
    guardedBy: ["loom.heex-stateful-component-reused"],
    note: "The validator computes the same transitive per-page instance count of state-declaring components on every phoenixLiveView-mounted ui.",
  },
  "src/generator/elixir/liveview-emit.ts#gatherComponentHandlers": {
    guardedBy: ["loom.heex-handler-name-collision"],
    note: "A bare store-action handler (`onClick: Cart.clear`) now names its own hyphenated event (`store-cart-clear`), which no `snake(action)` clause can spell, so the only cross-surface clause collisions left are page/component action names \u2014 exactly what loom.heex-handler-name-collision refuses.",
  },
  "src/generator/elixir/migrations-emit.ts#renderEctoStep": {
    invariant:
      "`addForeignKey` / `dropForeignKey` are derived only for a cross-context reference `crossContextForeignKeys` admits, and it admits none for a frozen host, which every Elixir deployable is; no .ddd input reaches the throw. (src/ir/plan/cross-context-fk.ts)",
  },

  "src/generator/elixir/realtime-liveview.ts#go": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "A toast ref other than the event binding is refused by the target-agnostic toast-subset gate.",
  },
  "src/generator/elixir/realtime-liveview.ts#go$2": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "A member chain not rooted at the event binding is refused by the toast-subset gate (toastMemberPath accepts exactly the chains it admits).",
  },
  "src/generator/elixir/realtime-liveview.ts#go$3": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Every ExprIR kind outside literal/ref/member/paren/binary is refused by name in the toast-subset gate.",
  },

  "src/generator/elixir/render-expr.ts#readContextOf": {
    invariant:
      "A `repo-read` call is lowered only for a domain-service body (`matchRepoRead` runs only where the lowering environment carries the service's repositories), and renderOperation, the one renderer of those bodies, sets `boundedContext`. (src/ir/lower/lower-domain-service.ts, src/generator/elixir/domain-service-emit.ts#renderOperation)",
  },
  "src/generator/elixir/render-expr.ts#renderCall": {
    guardedBy: [
      "loom.resource-verb-invalid",
      "loom.resource-op-outside-workflow",
      "loom.projection-fold-impure",
    ],
    note: "buildPhoenixResourceModules maps only storage-backed resources; a resource-op on an in-system-bound api resource (no storage) is refused at every site by loom.resource-verb-invalid#api-bound. Every other resource-op sits on a site RESOURCE_OP_SITES (src/ir/validate/checks/resource-op-positions.ts) declares legal, each proven to render on all five backends by test/system/resource-op-positions.test.ts; the rest are refused (a projection fold by loom.projection-fold-impure).",
  },
  "src/generator/elixir/render-expr.ts#renderDecimalBinary": {
    guardedBy: ["loom.operator-non-bool-operands"],
    note: "Only &&/|| reach the throw, and the language type checker rejects them on non-bool (money/decimal) operands (verified: `x && y` on decimals -> error).",
  },
  "src/generator/elixir/render-expr.ts#renderEctoExists": {
    invariant:
      "Every Ecto filter render context that can hold an `exists` (renderEctoRestriction, the retrieval module, the repository finds) threads the context's aggregates as `pool`, and `loom.exists-cross-context` refuses a quantifier whose aggregate is not in that context. (src/generator/elixir/vanilla/capability-filter.ts, retrieval-emit.ts, repository-emit.ts)",
  },
  "src/generator/elixir/render-expr.ts#renderExpr": {
    invariant:
      "Exhaustive-switch `never` default over the authz-filter decision kinds. (src/generator/elixir/render-expr.ts:319 (`never` default over the closed authz-filter `filter.kind` union in src/ir/types/loom-ir.ts:3853))",
  },
  "src/generator/elixir/render-expr.ts#renderTypespec": {
    guardedBy: ["loom.slot-out-of-position", "loom.action-out-of-position"],
    note: "`slot` and `action` types are only legal on a component's parameter list, so they never reach a backend typespec.",
  },

  "src/generator/elixir/render-expr.ts#renderTypespec$2": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "`bytes` renders on the reference backend only: a frozen target refuses a record that carries one (`type:bytes@record`, src/ir/validate/checks/frozen-target-checks.ts).",
  },
  "src/generator/elixir/store-emit.ts#renderStoreStmt": {
    guardedBy: ["loom.ui-body-statement-kind"],
    note: "precondition / requires / return / match await in a LiveView store action are refused by the #liveview-store arm of the gate.",
  },
  "src/generator/elixir/store-emit.ts#renderStoreStmt$2": {
    guardedBy: ["loom.if-stmt-page-body-unsupported"],
  },
  "src/generator/elixir/store-emit.ts#renderStoreStmt$3": {
    invariant:
      "Scope resolution gives a ui body no aggregate to emit from, so an `emit` never lowers into a store action. (src/language/ddd-scope.ts)",
  },
  "src/generator/elixir/store-emit.ts#renderStoreStmt$4": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/store-emit.ts#renderStoreStmt$5": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/codec-spelling-ex.ts#exCalendarDateWire": {
    invariant:
      "The Codec fact's date wire form is `calendar-date` (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/elixir/vanilla/codec-spelling-ex.ts#exEnvelopeInstant": {
    invariant:
      "The Codec fact rules the envelope instant to be the wire instant (`envelopeInstantWire` returns `instantWire()`, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/elixir/vanilla/codec-spelling-ex.ts#exMoneyColumnSql": {
    invariant:
      "The Codec fact's money column is the bounded `NUMERIC(19,4)` decimal (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/elixir/vanilla/codec-spelling-ex.ts#exMoneyGrammarRegex": {
    invariant:
      "The Codec fact's money grammar is the fixed `MONEY_WIRE_GRAMMAR` the emitted regex spells (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/elixir/vanilla/codec-spelling-ex.ts#exPgInstantType": {
    invariant:
      "The Codec fact's datetime column is the `datetime` instant column (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/elixir/vanilla/codec-spelling-ex.ts#exSchemaType": {
    invariant:
      "exSchemaType is reached only from exEctoScalarType, exEctoIdType, exEctoIdJsonType and exEctoJsonType, which pass the Codec fact's column for a storable scalar or an id value type; the fact maps none of those to `bigserial` or `array` (pinned by test/ir/codec.test.ts). (src/ir/enrich/codec.ts)",
  },
  "src/generator/elixir/vanilla/datetime-type-emit.ts#renderLoomDatetimeModule": {
    invariant:
      "The Codec fact's datetime wire form is three truncated fraction digits with none on a whole second (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/elixir/vanilla/domain-core-emit.ts#forEachEsCoreStmt": {
    guardedBy: ["loom.elixir-match-stmt-unsupported"],
    note: "validateElixirMatchStatements refuses ANY statement match in an event-sourced operation / create / destroy on an elixir-hosted context (`#event-sourced`).",
  },
  "src/generator/elixir/vanilla/domain-core-emit.ts#forEachEsCoreStmt$2": {
    invariant:
      "Exhaustive `never` default: every StmtIR kind has an arm above it. (src/generator/elixir/vanilla/domain-core-emit.ts#forEachEsCoreStmt)",
  },

  "src/generator/elixir/vanilla/domain-core-emit.ts#forEachEsCoreStmt$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/domain-core-emit.ts#forEachEsCoreStmt$4": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/eventsourced-emit.ts#sortPath": {
    guardedBy: ["loom.elixir-match-stmt-unsupported"],
    note: "validateElixirMatchStatements refuses ANY statement match in an event-sourced operation / create / destroy on an elixir-hosted context (`#event-sourced`).",
  },
  "src/generator/elixir/vanilla/eventsourced-emit.ts#sortPath$2": {
    guardedBy: ["loom.target-unsupported"],
    note: "The capability row `stmt:non-event@event-sourced-command` is refused on elixir (`#event-sourced-command-statement`): a call, an expression statement or a `return` anywhere in an event-sourced operation / create / destroy body.",
  },

  "src/generator/elixir/vanilla/eventsourced-emit.ts#sortPath$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/eventsourced-emit.ts#sortPath$4": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/fold-stmt-emit.ts#renderFoldNewMap": {
    guardedBy: ["loom.cross-aggregate-entity-part"],
    note: "validatePartConstructionOwner (body-stmt-vocabulary.ts) refuses an entity-part construction outside the aggregate that owns it, so an aggregate fold only builds its own parts (which resolvePart finds) and a workflow fold builds none.",
  },
  "src/generator/elixir/vanilla/fold-stmt-emit.ts#renderFoldStatement": {
    guardedBy: [
      "loom.applier-stmt-invalid",
      "loom.applier-emits",
      "loom.applier-impure-call",
      "loom.applier-guard",
      "loom.variant-match-placement",
    ],
    note: "validateApplierBodies holds every applier (aggregate and workflow) to APPLIER_STMT_KINDS (assign / add / remove / let / if), all of which the fold renders. `expression` is refused too, so the renderer's `expression` arm is unreachable.",
  },
  "src/generator/elixir/vanilla/fold-stmt-emit.ts#renderFoldStatement$2": {
    invariant:
      "Exhaustive `never` default: every StmtIR kind has an arm above it. (src/generator/elixir/vanilla/fold-stmt-emit.ts#renderFoldStatement)",
  },

  "src/generator/elixir/vanilla/fold-stmt-emit.ts#renderFoldStatement$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/fold-stmt-emit.ts#renderFoldStatement$4": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/function-emit.ts#renderPureBlock": {
    guardedBy: ["loom.function-block-impure"],
    note: "A call statement to anything but a pure function is #call-stmt.",
  },
  "src/generator/elixir/vanilla/function-emit.ts#renderPureBlock$2": {
    guardedBy: ["loom.function-block-impure"],
  },
  "src/generator/elixir/vanilla/function-emit.ts#renderPureBlock$3": {
    guardedBy: ["loom.variant-match-placement"],
  },

  "src/generator/elixir/vanilla/function-emit.ts#renderPureBlock$4": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/function-emit.ts#renderPureBlock$5": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/integration-tests-emit.ts#renderStmt": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A context integration test statement outside let/expression/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/elixir/vanilla/openapi-emit.ts#annotateApiControllers": {
    invariant:
      "Two documented operations share a method + path only if two derived builders mint the same route; the derived surface keys each route once (deriveAggregateOperations / servedOperationEntries), and an explicit route on a derived path is skipped by apiOperations' `published` check.",
  },
  "src/generator/elixir/vanilla/openapi-emit.ts#annotateApiControllers$2": {
    invariant:
      "Each routed controller action is mounted by exactly one router route per documented operation: every emitter that pushes an ApiRoute names a distinct action per method + path.",
  },
  "src/generator/elixir/vanilla/openapi-emit.ts#annotateApiControllers$3": {
    invariant:
      "Every ApiRoute is pushed by the emitter that writes its controller module into the same output map before annotateApiControllers runs (index.ts calls it after the last route is collected).",
  },
  "src/generator/elixir/vanilla/openapi-emit.ts#withOperations": {
    invariant:
      "Every emitted Phoenix controller opens with `use <App>Web, :controller`; a routed controller without it would not compile.",
  },
  "src/generator/elixir/vanilla/openapi-emit.ts#withOperations$2": {
    invariant:
      "A router route names a controller action the same emitter defines as a `def <action>(` clause; an undefined action would fail `mix compile --warnings-as-errors`.",
  },
  "src/generator/elixir/vanilla/operation-returns-emit.ts#renderReturningStmt": {
    guardedBy: ["loom.elixir-match-stmt-unsupported", "loom.variant-match-placement"],
    note: "The gate runs the identical elixirMatchRefusal predicate (or the stricter event-sourced one) over every aggregate operation / create / destroy in an elixir-hosted context; a pure fold or function is refused by the placement rule on every backend.",
  },

  "src/generator/elixir/vanilla/operation-returns-emit.ts#renderReturningStmt$2": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/operation-returns-emit.ts#renderReturningStmt$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/elixir/vanilla/projections-emit.ts#renderProjectionRowSchema": {
    invariant:
      "Projection state-field types that resolve are always primitive/enum/VO/id (union/generic/entity are refused by type-position validators and events/payloads don't resolve), all of which mapTypeToEcto maps. (src/language/ddd-linker.ts:110 (projection field types resolve only to primitive/enum/valueobject/id); src/generator/elixir/vanilla/schema-emit.ts:470-550 maps all of those (+array/optional))",
  },

  "src/generator/elixir/vanilla/query-projections-emit.ts#ectoAggregate": {
    guardedBy: ["loom.projection-aggregate-arg-not-columnar"],
    note: "Any non-count aggregate whose argument is not a `member` is rejected for every query projection select.",
  },
  "src/generator/elixir/vanilla/query-projections-emit.ts#keyExpr": {
    guardedBy: ["loom.projection-groupby-key-not-columnar"],
    note: "Every grouping key for which groupKeyOf returns null is rejected; per-row selects must match a key (projection-groupby-select-not-grouped).",
  },
  "src/generator/elixir/vanilla/query-projections-emit.ts#keyExpr$2": {
    invariant:
      "The only grouping-key transform maps to an intrinsic that the Ecto fragment table defines. (src/ir/util/projection-aggregate.ts:135-137 (GroupKeyTransform has the single member startOfDay) and src/generator/elixir/render-expr.ts:747 (ECTO_INTRINSIC_FRAGMENTS has datetime.startOfDay))",
  },

  "src/generator/elixir/vanilla/tests-emit.ts#renderCreate": {
    invariant:
      "renderCreate is only called after isCreate(e), which requires kind 'method-call'. (src/generator/elixir/vanilla/tests-emit.ts:591-606 (isCreate/isAggOp) and call sites :230,:243,:343,:346,:446-447)",
  },
  "src/generator/elixir/vanilla/tests-emit.ts#renderOp": {
    invariant:
      "renderOp is only called after isAggOp(e), which requires kind 'method-call'. (src/generator/elixir/vanilla/tests-emit.ts:591-606 (isCreate/isAggOp) and call sites :230,:243,:343,:346,:446-447)",
  },
  "src/generator/elixir/vanilla/tests-emit.ts#renderOp$2": {
    invariant:
      "isAggOp requires findOp to resolve against env.agg, so an aggregate is in scope whenever renderOp runs. (src/generator/elixir/vanilla/tests-emit.ts:591-606 (isCreate/isAggOp) and call sites :230,:243,:343,:346,:446-447)",
  },
  "src/generator/elixir/vanilla/tests-emit.ts#renderOp$3": {
    invariant:
      "isAggOp requires findOp(e.member, env) !== undefined, the same lookup renderOp repeats. (src/generator/elixir/vanilla/tests-emit.ts:591-606 (isCreate/isAggOp) and call sites :230,:243,:343,:346,:446-447)",
  },

  "src/generator/elixir/vanilla/workflow-execution-emit.ts#opCallParamFields": {
    guardedBy: ["loom.workflow-unknown-binding", "loom.workflow-unknown-operation"],
    note: "An op-call whose binding is not an own-context aggregate or whose op does not exist on it is an error (verified: an op-call on a foreign-context factory-let -> loom.workflow-unknown-binding).",
  },
  "src/generator/elixir/vanilla/workflow-execution-emit.ts#send": {
    guardedBy: ["loom.target-frozen-unsupported", "loom.workflow-send-handler"],
    note: "A send record's one catcher is a commandHandler or a non-paged queryHandler, each with a dispatch entry: a workflow-create catcher (a workflow start) is refused on a frozen backend as loom.target-frozen-unsupported, a paged handler is loom.workflow-send-handler (ruling 583).",
  },
  "src/generator/elixir/vanilla/workflow-execution-emit.ts#sendRendering": {
    invariant:
      "Every body that holds a `send` is given its send rendering by the command, reactor and event-sourced emitters, which compute it from `hasSend` of that body.",
  },
  "src/generator/feliz/auth-gate.ts#renderFelizGate": {
    guardedBy: ["loom.ui-gate-expr-unsupported", "loom.page-gate-not-client-evaluable"],
    note: "renderFelizGate is only called on page.requires (feliz/from-contract.ts renderPageView / renderRootView; opActionGate catches); pageGateProblem refuses any ref other than current-user/enum-value for every mounted feliz ui.",
  },
  "src/generator/feliz/auth-gate.ts#renderFelizGate$2": {
    guardedBy: ["loom.ui-gate-expr-unsupported", "loom.page-gate-not-client-evaluable"],
    note: "pageGateProblem refuses any method-call other than collection contains with exactly one arg, mirroring the renderer arm.",
  },
  "src/generator/feliz/auth-gate.ts#renderFelizGate$3": {
    guardedBy: ["loom.ui-gate-expr-unsupported", "loom.page-gate-not-client-evaluable"],
    note: "pageGateProblem's default arm refuses every expression kind the renderer's switch lacks.",
  },
  "src/generator/feliz/auth-gate.ts#renderGateLiteral": {
    guardedBy: ["loom.ui-gate-expr-unsupported"],
    note: "Only string/bool/int/long/decimal literals pass the closed-framework page-gate check; exactly the literals the F# renderer spells.",
  },

  "src/generator/feliz/from-contract.ts#generateFelizFromContract": {
    guardedBy: ["loom.feliz-deployable-missing-ui"],
    note: "A platform: feliz deployable with no ui:/hosts binding is rejected; embedding hosts (elixir/dotnet/java/python) only call it under deployable.uiName, which the host carries as uiName.",
  },
  "src/generator/feliz/from-contract.ts#generateFelizFromContract$2": {
    invariant:
      "uiName is read off a resolved Langium cross-reference (ui: / hosts: ref=[Ui:ID]), so the named ui is in sys.uis, and the Frontend Contract copies every ui of the system. (src/ir/lower/lower-deployment.ts:34-35, src/ir/contract/frontend-contract.ts buildFrontendContract)",
  },

  "src/generator/feliz/fs-expr.ts#renderFsExpr": {
    guardedBy: ["loom.match-non-union-subject"],
    note: "A subject-form match in an action needs a union-typed subject; no union type resolves in ui scope (payloads/inline unions are refused there) and member/let unions infer as string, so every attempt is refused by loom.match-non-union-subject (tried find-return union, payload union field, extern fn).",
  },
  "src/generator/feliz/fs-expr.ts#renderFsExpr$2": {
    guardedBy: ["loom.match-empty"],
    note: "AST validator rejects a match with zero arms and no else.",
  },
  "src/generator/feliz/fs-expr.ts#renderFsExpr$3": {
    guardedBy: ["loom.ui-body-feature-unsupported"],
    note: "UI_BODY_FEATURE_RENDERERS['block-lambda-in-action'] omits feliz; any block lambda in a page / component / store action body is refused on a Feliz host.",
  },
  "src/generator/feliz/fs-expr.ts#renderFsExpr$4": {
    guardedBy: ["loom.ui-this-unbound", "loom.ui-body-feature-unsupported"],
    note: "The kinds reaching the default arm: `this` (loom.ui-this-unbound, target-neutral) and `action-ref` (UI_BODY_FEATURE_RENDERERS['action-ref-value'] omits feliz); `authz-filter` is built only by enrichment into aggregate filters, never a ui body.",
  },
  "src/generator/feliz/fs-expr.ts#renderFsExpr$5": {
    invariant:
      "authz-filter is built only by enrichment into an aggregate's contextFilters / writeScopeFilter, never into a ui body. (src/ir/util/tenant-stance.ts)",
  },
  "src/generator/feliz/fs-expr.ts#renderFsExpr$6": {
    guardedBy: ["loom.exists-outside-query"],
  },
  "src/generator/feliz/fs-expr.ts#renderFsMethodCall": {
    guardedBy: [
      "loom.intrinsic-unknown",
      "loom.unknown-member",
      "loom.frontend-collection-op-unsupported",
      "loom.ui-body-feature-unsupported",
    ],
    note: "A method on a typed primitive / list / value-object receiver outside the stdlib is refused target-neutrally (intrinsic-unknown / unknown-member — by the AST typing pass since M-T5.47, and by validateUiBodyRules on an action-body lambda param and a value-object function); the eight unrendered catalogue ops by frontend-collection-op-unsupported; `matches` by the per-target table (string-regex-match). Every remaining member — the intrinsic catalogue, the nine rendered ops, `length` — has an arm (ui-body-vocabulary-census.test.ts generates each).",
  },

  "src/generator/feliz/realtime.ts#renderFsToastMessage": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "toastMessageProblem refuses any ref other than the handler's event binding, for every ui (ui-checks.ts:341).",
  },
  "src/generator/feliz/realtime.ts#renderFsToastMessage$2": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Member chains not rooted at the event binding are refused, matching toastMemberPath's condition.",
  },
  "src/generator/feliz/realtime.ts#renderFsToastMessage$3": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Every kind outside literal/ref/member/paren/binary is refused by name.",
  },

  "src/generator/feliz/update-emit.ts#renderUpdateStmt": {
    guardedBy: ["loom.unresolved-action-ref"],
    note: "`toast(…)` now renders (Cmd.ofEffect → updateToast). Every other private-operation call in a page / component / store action body is refused by loom.unresolved-action-ref, which now walks store action bodies too.",
  },
  "src/generator/feliz/update-emit.ts#renderUpdateStmt$2": {
    guardedBy: ["loom.ui-body-feature-unsupported", "loom.feliz-async-effect-unsupported"],
    note: "A variant-match reaches the per-statement renderer only nested in another arm (nested-async-effect), in a store action (store-async-effect) or beside sibling statements (async-effect-with-siblings) — all omit feliz in UI_BODY_FEATURE_RENDERERS; a component host is loom.feliz-async-effect-unsupported.",
  },
  "src/generator/feliz/update-emit.ts#renderUpdateStmt$3": {
    guardedBy: ["loom.ui-body-statement-kind", "loom.if-stmt-page-body-unsupported"],
    note: "return/precondition/requires (deep, incl. stores) and if are refused for non-LiveView frameworks; emit cannot resolve an event from ui scope (linking error).",
  },

  "src/generator/feliz/wire-codec.ts#assertNotDurationWireField": {
    invariant:
      "PrimitiveType has no 'duration' spelling and wire/param/state types are all declared TypeRefs, so no wire field can be duration-typed. (src/language/ddd.langium:2162)",
  },
  "src/generator/feliz/wire.ts#collectBodyReads": {
    guardedBy: ["loom.ui-read-unresolved", "loom.ui-api-operation-unknown"],
    note: "A QueryView read naming anything other than all/byId/history is refused (tried create/delete/undeclared names).",
  },

  "src/generator/flutter/auth-gate.ts#renderFlutterGate": {
    guardedBy: ["loom.ui-gate-expr-unsupported", "loom.page-gate-not-client-evaluable"],
    note: "Only call site is page.requires (flutter/from-contract.ts renderConsumerPage; opActionGate catches); non-currentUser/enum refs refused.",
  },
  "src/generator/flutter/auth-gate.ts#renderFlutterGate$2": {
    guardedBy: ["loom.ui-gate-expr-unsupported", "loom.page-gate-not-client-evaluable"],
    note: "Any method other than one-arg collection contains is refused.",
  },
  "src/generator/flutter/auth-gate.ts#renderFlutterGate$3": {
    guardedBy: ["loom.ui-gate-expr-unsupported", "loom.page-gate-not-client-evaluable"],
    note: "Default arm of pageGateProblem refuses every kind the renderer lacks.",
  },
  "src/generator/flutter/auth-gate.ts#renderGateLiteral": {
    guardedBy: ["loom.ui-gate-expr-unsupported"],
    note: "GATE_LITERAL_KINDS (string/bool/int/long/decimal) equals the Dart renderer's literal arms; null/money/now refused for flutter.",
  },

  "src/generator/flutter/realtime.ts#renderDartToastMessage": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Same target-agnostic toast subset check as Feliz.",
  },
  "src/generator/flutter/realtime.ts#renderDartToastMessage$2": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Member chains not rooted at the event binding refused.",
  },
  "src/generator/flutter/realtime.ts#renderDartToastMessage$3": {
    guardedBy: ["loom.toast-message-unsupported"],
    note: "Kinds outside the five-arm subset refused.",
  },

  "src/generator/flutter/riverpod-emit.ts#renderNotifierStmt": {
    guardedBy: ["loom.unresolved-action-ref"],
    note: "navigate / toast render; any other private-operation call in a page, component or store action body is refused by loom.unresolved-action-ref (store bodies are now walked).",
  },
  "src/generator/flutter/riverpod-emit.ts#renderNotifierStmt$2": {
    guardedBy: [
      "loom.ui-body-feature-unsupported",
      "loom.ui-body-statement-kind",
      "loom.if-stmt-page-body-unsupported",
      "loom.flutter-async-effect-unsupported",
    ],
    note: "variant-match reaches here only nested in another arm or in a store action (nested-async-effect / store-async-effect omit flutter); a component host is loom.flutter-async-effect-unsupported; return / precondition / requires and if have their own gates.",
  },
  "src/generator/flutter/riverpod-emit.ts#renderVariantMatchNotifier": {
    guardedBy: [
      "loom.flutter-action-body-unsupported",
      "loom.async-effect-subject-unsupported",
      "loom.ui-api-operation-unknown",
    ],
    note: "Only called for top-level page match awaits: non-aggregate subjects, standard ops (#match-await-standard-op), and undeclared/private ops are all refused (tested delete and a private op).",
  },

  "src/generator/java/codec-spelling.ts#assertCalendarDate": {
    invariant:
      "The Codec fact's date wire form is `calendar-date` (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/java/codec-spelling.ts#instantUnit": {
    invariant:
      "The Codec fact's datetime wire form carries exactly three fraction digits and truncates at ingress (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/java/codec-spelling.ts#javaEnvelopeInstant": {
    invariant:
      "The Codec fact rules the envelope instant to be the wire instant (`envelopeInstantWire` returns `instantWire()`, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/java/codec-spelling.ts#javaInstantWire": {
    invariant:
      "The Codec fact's datetime wire form drops the fraction on a whole second (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/java/codec-spelling.ts#javaIntOutOfRange": {
    invariant:
      "The Codec fact's int range is the JVM int (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/java/codec-spelling.ts#javaJsonSqlType": {
    invariant:
      "The Codec fact stores the `json` scalar in a `json` column (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/java/codec-spelling.ts#javaMoneyColumnLabel": {
    invariant:
      "The Codec fact's money column is the bounded `decimal` NUMERIC(19,4) (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/java/emit/channels.ts#transportPickLine": {
    invariant:
      "renderJavaChannelFiles is only called when channelBindings.length > 0, and every BrokerBinding.transport is one of redis|rabbitmq|kafka, so at least one driver is always wired. (src/generator/java/index.ts:389,1319; src/generator/_channels/bindings.ts:22)",
  },

  "src/generator/java/emit/integration-tests.ts#renderStmt": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A context integration test statement outside let/expression/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/java/emit/jpa-annotations.ts#jpaFieldAnnotations": {
    guardedBy: ["loom.collection-field-unpersisted"],
    note: "A projection / workflow state row's `X id[]` takes the `stateRow` jsonb arm before the association lookup; every other `X id[]` that is not an aggregate root's own non-optional field (optional, entity part, inside a value object) is refused by loom.collection-field-unpersisted, and enrichment derives one AssociationIR per remaining field.",
  },
  "src/generator/java/emit/jpa-annotations.ts#jpaFieldAnnotations$2": {
    guardedBy: ["loom.collection-field-unpersisted"],
    note: "A `<VO>[]` on a projection / workflow state row (the only owner without a ValueCollectionIR) is refused by loom.collection-field-unpersisted#state-value-collection; for aggregates / parts valueCollectionsFor derives one entry per VO-array field.",
  },

  "src/generator/java/emit/projection-reads.ts#corrValueType": {
    guardedBy: ["loom.projection-key-not-id"],
    note: "Whenever the id-source wire row exists it is the `key:` field, which validateKey requires to be type kind 'id' (enrichments.ts:1268-1279 builds the row from that field).",
  },
  "src/generator/java/emit/projection-reads.ts#corrWire": {
    guardedBy: ["loom.projection-event-unkeyed"],
    note: "A folded projection with no `key:` is refused for every handler, with or without an explicit `by` (loom.projection-event-unkeyed#singleton), so every folded projection reaching the read emitter has an id-source wire field.",
  },
  "src/generator/java/emit/projection-reads.ts#guardProjectionField": {
    invariant:
      "Entity-part types only resolve inside their own aggregate, so a projection field can never be entity-typed (file comment and test/generator/java/generator-java-readmodel-gates.test.ts pin this). (src/language/ddd-scope.ts:45-61)",
  },

  "src/generator/java/emit/projection-state.ts#correlationField": {
    guardedBy: ["loom.projection-event-unkeyed", "loom.projection-key-unknown"],
    note: "A keyless folded projection is refused whether its handlers use `by` or not (loom.projection-event-unkeyed#singleton); a keyed one names a declared state field (loom.projection-key-unknown).",
  },
  "src/generator/java/emit/projection-state.ts#projectionCorrIdClass": {
    guardedBy: ["loom.projection-key-not-id"],
    note: "correlationField() returns the keyed-by state field, which validateKey rejects unless its type kind is 'id' (stricter than the throw, which also unwraps optional).",
  },

  "src/generator/java/emit/query-projection-reads.ts#groupKeyCoerce": {
    guardedBy: ["loom.projection-columnless-source", "loom.projection-groupby-key-not-columnar"],
    note: "Every bare source column type has an arm (json and File included); a value-object or collection key is refused as loom.projection-columnless-source, a computed key as loom.projection-groupby-key-not-columnar, and `duration` has no field syntax so it is never a column.",
  },
  "src/generator/java/emit/query-projection-reads.ts#keyCol": {
    guardedBy: [
      "loom.projection-groupby-key-not-columnar",
      "loom.projection-groupby-select-not-grouped",
    ],
    note: "keyCol runs groupKeyOf over group-by exprs and non-aggregate selects; the validator calls the same groupKeyOf on both and errors when it returns null.",
  },
  "src/generator/java/emit/query-projection-reads.ts#keyCol$2": {
    invariant:
      "The only GroupKeyTransform is startOfDay → 'datetime.startOfDay', which JPQL_INTRINSIC_SQL defines. (src/ir/util/projection-aggregate.ts:126-137; src/generator/java/render-jpql.ts:190)",
  },
  "src/generator/java/emit/query-projection-reads.ts#renderJavaQueryProjections": {
    invariant:
      "`from <Workflow>` is a linker cross-reference scoped to the projection's own context (a cross-context name fails to resolve: 'Could not resolve reference to ProjectionSource'), so the workflow is always in ctx.workflows. (src/language/ddd.langium:1630; src/language/ddd-scope.ts)",
  },
  "src/generator/java/emit/query-projection-reads.ts#renderJavaQueryProjections$2": {
    invariant:
      "`from <Projection>` resolves only within the same context (verified: cross-context source gives a linker error), so the source projection is always in ctx.projections. (src/language/ddd.langium:1630; src/language/ddd-scope.ts)",
  },

  "src/generator/java/emit/tests.ts#renderTestStmt": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A unit-test statement outside let/expression/call/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/java/emit/workflow-eventsourced.ts#esWorkflowCorrIdClass": {
    guardedBy: ["loom.workflow-correlation-required", "loom.correlation-field-ambiguous"],
    note: "Every `eventSourced` workflow must declare exactly one id-shaped state field (its event-stream key), with or without event consumers, so correlationField is always set and id-typed here.",
  },

  "src/generator/java/emit/workflow-instances.ts#guardInstanceField": {
    invariant:
      "Entity-part types never resolve in workflow scope, so a saga-state field cannot be entity-typed. (src/language/ddd-scope.ts:45-61)",
  },
  "src/generator/java/emit/workflow-instances.ts#idTargetName": {
    invariant:
      "The id-source instance wire row exists only when correlationField is set, and lowering sets correlationField only to the single state field whose type kind is 'id'. (src/ir/enrich/enrichments.ts:1229-1231,1316-1327; src/ir/lower/lower-workflow.ts:151-152)",
  },
  "src/generator/java/emit/workflow-send.ts#sentOf": {
    guardedBy: ["loom.target-frozen-unsupported", "loom.workflow-send-handler"],
    note: "A send record's one catcher is a commandHandler or a non-paged queryHandler, each with a dispatch entry: a workflow-create catcher (a workflow start) is refused on a frozen backend as loom.target-frozen-unsupported, a paged handler is loom.workflow-send-handler (ruling 583).",
  },

  "src/generator/java/emit/workflow-state.ts#corrIdClass": {
    invariant:
      "correlationField is always the unique state field whose type kind is 'id'. (src/ir/lower/lower-workflow.ts:151-152)",
  },
  "src/generator/java/emit/workflow-state.ts#correlationField": {
    invariant:
      "Only correlationWorkflows (correlationField set) reach this, and lowering derives correlationField from a member of stateFields. (src/generator/java/emit/workflow-state.ts:37-39; src/ir/lower/lower-workflow.ts:151-152)",
  },
  "src/generator/java/emit/workflow.ts#factoryLet": {
    guardedBy: ["loom.workflow-create-unknown-aggregate"],
    note: "Every workflow factory-let naming an aggregate outside the context's aggregates is rejected by the IR validator.",
  },

  "src/generator/java/java-output.ts#assertOpen": {
    invariant:
      "The Java orchestrator writes every unit before it finalizes the project and never after; a later write is an orchestration bug no .ddd input moves. (src/generator/java/java-output.ts:55)",
  },
  "src/generator/java/java-output.ts#spellingOf": {
    invariant:
      "An emitter defect, not an input: the source map asks only for units the same emission finalized.",
  },
  "src/generator/java/layout.ts#ctxOf": {
    invariant:
      "Every per-declaration category is placed by our own emitter with the declaring aggregate's name, or while a hosted context is being emitted; no user input controls either. (src/generator/java/index.ts emitProjectFromContexts)",
  },
  "src/generator/java/layout.ts#javaPathFor": {
    invariant:
      "place() always builds the artifact with a required JavaArtifactCategory, so javaPathFor never sees a category-less artifact. (src/generator/java/index.ts emitProjectFromContexts)",
  },
  "src/generator/java/layout.ts#packageFor": {
    invariant:
      "A route controller is placed with its api's name by our own emitter (emitExplicitRouteController's caller); no user input reaches it. (src/generator/java/index.ts)",
  },
  "src/generator/java/layout.ts#packageFor$2": {
    invariant:
      "Exhaustive `never` arm over JavaArtifactCategory: every emit site tags a category the switch lists. (src/generator/java/layout.ts)",
  },
  "src/generator/java/render-expr.ts#renderCall": {
    guardedBy: [
      "loom.projection-fold-impure",
      "loom.resource-op-outside-workflow",
      "loom.resource-verb-invalid",
    ],
    note: "loom.projection-fold-impure now looks inside the VALUES of the pure fold kinds, so a resource op in a fold assignment is refused. Every other resource-op sits on a site RESOURCE_OP_SITES (src/ir/validate/checks/resource-op-positions.ts) declares legal — each proven to render with resourceClasses on all five backends (the dispatcher's event-starter / reactor bodies included) by test/system/resource-op-positions.test.ts — or is refused there (fail-closed); a raw verb on an in-system-bound api resource is loom.resource-verb-invalid#api-bound.",
  },
  "src/generator/java/render-expr.ts#renderCall$2": {
    invariant:
      "Lowering sets a call's `repoRead` only inside a domain-service operation, and that emitter always passes `queryMethod`. (src/generator/java/emit/domain-service.ts)",
  },
  "src/generator/java/render-expr.ts#renderMoneyBinary": {
    guardedBy: ["loom.operator-non-bool-operands"],
    note: "Only &&/|| fall to the default, and both are rejected unless both operands are bool, so they can't have a money/decimal operand.",
  },
  "src/generator/java/render-expr.ts#renderNew": {
    guardedBy: ["loom.aggregate-test-context"],
    note: "Part types resolve only inside their own aggregate, where every rendering context sets JavaRenderContext.agg; the one aggregate-scoped body without an aggregate instance \u2014 a nested unit test \u2014 refuses a part builder as loom.aggregate-test-context.",
  },
  "src/generator/java/wire-policy-java.ts#javaIngressCoercions": {
    invariant:
      "JACKSON_LOGICAL_TYPE is a closed emitter-side table; two primitives sharing a Jackson logical type must carry the same ingress rule, which the java wire-policy census pins. No .ddd input moves it.",
  },

  "src/generator/python/channels-builder.ts#transportPickLines": {
    invariant:
      "buildPyChannelsFile is only called when channelBindings is non-empty, and every binding's transport is redis|rabbitmq|kafka. (src/generator/python/index.ts:211,622; src/generator/_channels/bindings.ts:22)",
  },
  "src/generator/python/codec-spelling.ts#pyCalendarDateWire": {
    invariant:
      "The Codec fact's date wire form is `calendar-date` (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/python/codec-spelling.ts#pyEnvelopeInstant": {
    invariant:
      "The Codec fact rules the envelope instant to be the wire instant (`envelopeInstantWire` returns `instantWire()`, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/python/codec-spelling.ts#pyIsoHelperBody": {
    invariant:
      "The Codec fact's datetime wire form is three fraction digits, truncated at ingress, none on a whole second (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/python/codec-spelling.ts#pyMoneyGrammar": {
    invariant:
      "The Codec fact's money grammar is the fixed end-anchored `MONEY_WIRE_GRAMMAR` (pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/python/codec-spelling.ts#pySaColumnType": {
    invariant:
      "pySaColumnType is reached only from pyScalarColumn and the id / instant / int column helpers, which pass the Codec fact's column for a storable scalar; the fact maps none of those to `bigserial` or `array` (pinned by test/ir/codec.test.ts). (src/ir/enrich/codec.ts)",
  },

  "src/generator/python/emit/integration-tests.ts#renderStmt": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A context integration test statement outside let/expression/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/python/emit/tests.ts#renderTestStmt": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A unit-test statement outside let/expression/call/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/python/find-predicate.ts#lower": {
    invariant:
      "Exhaustive switch over the authz-filter kind union with a `never` default; TypeScript guarantees every variant has an arm. (src/generator/python/find-predicate.ts:313-315)",
  },

  "src/generator/python/layout.ts#<module>": {
    invariant:
      "A row marker is only written for a class a models module declared first (models are emitted before every module that names a row).",
  },
  "src/generator/python/layout.ts#<module>$2": {
    invariant:
      "The owner table is built from the same hosted contexts every emitter iterates; a name that no hosted context declares is an emitter-side bug, not reachable from valid IR.",
  },
  "src/generator/python/layout.ts#<module>$3": {
    invariant:
      "Virtual module kinds are the closed set the layout's own builders mint; no .ddd input produces another.",
  },
  "src/generator/python/layout.ts#contextOfAggregate": {
    invariant:
      "The owner table is built from the same hosted contexts every emitter iterates; a name that no hosted context declares is an emitter-side bug, not reachable from valid IR.",
  },
  "src/generator/python/layout.ts#contextOfHandler": {
    invariant:
      "The owner table is built from the same hosted contexts every emitter iterates; a name that no hosted context declares is an emitter-side bug, not reachable from valid IR.",
  },
  "src/generator/python/layout.ts#declareRows": {
    invariant:
      "Row classes are named after their aggregate and part, which are unique across the deployable's contexts (cross-context name uniqueness is validated), so no two models modules declare one.",
  },
  "src/generator/python/py-columns.ts#columnsFor": {
    guardedBy: [
      "loom.generic-position",
      "loom.union-position",
      "loom.slot-out-of-position",
      "loom.action-out-of-position",
    ],
    note: "The unhandled kinds (genericInstance, option/inline union, slot, action) are all rejected as stored-field types; named payload unions/payloads are not resolvable as field types (verified).",
  },

  "src/generator/python/py-columns.ts#columnsFor$2": {
    guardedBy: ["loom.audit-entry-position"],
    note: "`AuditEntry` stands only as a queryHandler's `AuditEntry[]` return; in a field, a parameter, a payload, an event or a projection column it is refused (src/language/validators/type-positions.ts#checkAuditEntryPositions).",
  },
  "src/generator/python/py-columns.ts#columnsFor$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "`bytes` renders on the reference backend only: a frozen target refuses a record that carries one (`type:bytes@record`, src/ir/validate/checks/frozen-target-checks.ts).",
  },
  "src/generator/python/py-output.ts#assertFinal": {
    invariant:
      "The orchestrator seals every merged module before writing; a leftover part is an emitter-side ordering bug, not reachable from valid IR.",
  },
  "src/generator/python/py-output.ts#spellingOf": {
    invariant:
      "The generator asks only for a module it has just set: the fragment recorder runs after the seal over the modules it placed, and the dispatch and workflow recorders sit inside the branch that sets their file. (src/generator/python/index.ts)",
  },
  "src/generator/python/query-projections-builder.ts#keyCol": {
    guardedBy: [
      "loom.projection-groupby-key-not-columnar",
      "loom.projection-groupby-select-not-grouped",
    ],
    note: "The validator runs the same groupKeyOf on every group-by expr and non-aggregate select and errors when it returns null.",
  },
  "src/generator/python/query-projections-builder.ts#keyCol$2": {
    invariant:
      "The only transform is startOfDay → 'datetime.startOfDay', which SQLALCHEMY_INTRINSIC_SQL defines. (src/ir/util/projection-aggregate.ts:126-137; src/generator/python/find-predicate.ts:121)",
  },

  "src/generator/python/render-expr.ts#renderCall": {
    invariant:
      "A `repo-read` call is lowered only for a domain-service body (`matchRepoRead` runs only where the lowering environment carries the service's repositories), and the one renderer of those bodies sets `queryMethod`. (src/ir/lower/lower-domain-service.ts, src/generator/python/emit/domain-service.ts)",
  },
  "src/generator/python/workflow-eventsourced-emit.ts#corrIdClass": {
    invariant:
      "esWorkflowFoldBlock is only emitted when wf.correlationField is set, and that field is always the unique id-typed state field (unlike Java, verified with g5-es-wf-nocorr-python.ddd which generates cleanly). (src/generator/python/dispatch-builder.ts:271-275; src/ir/lower/lower-workflow.ts:151-152)",
  },
  "src/generator/python/workflow-eventsourced-emit.ts#renderApplierStmt": {
    guardedBy: [
      "loom.applier-stmt-invalid",
      "loom.applier-emits",
      "loom.applier-impure-call",
      "loom.applier-guard",
      "loom.variant-match-placement",
    ],
    note: "The renderer covers APPLIER_STMT_KINDS (+ `expression`); validateApplierBodies refuses every other kind in a workflow applier.",
  },
  "src/generator/python/workflow-eventsourced-emit.ts#renderApplierStmt$2": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "An `append` statement is lowered only in an `observe` body, and an `observe` member is refused on every frozen target (`member:observe@aggregate`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/python/workflow-eventsourced-emit.ts#renderApplierStmt$3": {
    guardedBy: ["loom.target-frozen-unsupported"],
    note: "A `for` in an operation or `apply` is refused on every frozen target (`stmt:for@body`, src/util/post-freeze-constructs.ts); the live tables render it through `LiveStmtLeaves`.",
  },
  "src/generator/python/workflow-send-emit.ts#sentOf": {
    guardedBy: ["loom.target-frozen-unsupported", "loom.workflow-send-handler"],
    note: "A send record's one catcher is a commandHandler or a non-paged queryHandler, each with a dispatch entry: a workflow-create catcher (a workflow start) is refused on a frozen backend as loom.target-frozen-unsupported, a paged handler is loom.workflow-send-handler (ruling 583).",
  },
  "src/generator/react/attempt-key.ts#withAttemptKeys": {
    invariant:
      "`withAttemptKeys` edits the checked-in React api client kit; only a kit edit that drops an anchor reaches the throw, never a .ddd input.",
  },
  "src/generator/react/from-contract.ts#reactProject": {
    guardedBy: ["loom.web-deployable-missing-ui"],
    note: "A react deployable without ui:/hosts: is rejected (verified: parse reports the error).",
  },
  "src/generator/react/from-contract.ts#reactProject$2": {
    invariant:
      "uiName comes from a resolved Langium cross-reference (an unresolved ui name is a linking error), a project has exactly one system, and the Frontend Contract carries every ui of the system, so the ui is always in the contract's uis. (src/ir/lower/lower-deployment.ts:34-35)",
  },

  "src/generator/react/org-switch.ts#insert": {
    invariant:
      "`withTenantHeaders` edits the checked-in React api client kit; only a kit edit that drops an anchor reaches the throw, never a .ddd input.",
  },
  "src/generator/react/page-user.ts#both": {
    invariant:
      "`withPageUser` edits the checked-in React api client kit; only a kit edit that drops an anchor reaches the throw, never a .ddd input.",
  },
  "src/generator/react/page-user.ts#withPageUser": {
    invariant:
      "`withPageUser` edits the checked-in React api client kit; only a kit edit that drops an anchor reaches the throw, never a .ddd input.",
  },
  "src/generator/sql-pg-expr.ts#renderSqlScalarExpr": {
    invariant:
      "Backfill rendering is wrapped in try/catch (and reported by loom.migration-expr-invalid), and the column-default path is gated by sqlLiteralColumnDefault, which admits no this-prop ref. (src/system/migrations-builder.ts:2266-2270, :3291-3295)",
  },

  "src/generator/sql-pg.ts#seedSqlLiteral": {
    guardedBy: ["loom.seed-raw-non-literal-column"],
    note: "isRawSeedLiteral admits exactly literal + enum-value refs, mirroring seedSqlLiteral (verified: `size: -4` on a raw row is rejected).",
  },

  "src/generator/svelte/from-contract.ts#generateSvelteFromContract": {
    guardedBy: ["loom.web-deployable-missing-ui"],
    note: "A svelte deployable without ui:/hosts: is rejected (verified: parse reports the error).",
  },
  "src/generator/svelte/from-contract.ts#generateSvelteFromContract$2": {
    invariant:
      "uiName comes from a resolved Langium cross-reference (an unresolved ui name is a linking error), a project has exactly one system, and the Frontend Contract carries every ui of the system, so the ui is always in the contract's uis. (src/ir/lower/lower-deployment.ts:34-35)",
  },

  "src/generator/typescript/codec-spelling.ts#drizzleColumn": {
    invariant:
      "drizzleColumn is reached only from drizzleScalarColumn / drizzleIdColumn, which pass the Codec fact's column for a storable scalar or an id value type; the fact maps none of those to `bigserial` or `array` (pinned by test/ir/codec.test.ts). (src/ir/enrich/codec.ts)",
  },
  "src/generator/typescript/codec-spelling.ts#tsEnvelopeInstant": {
    invariant:
      "The Codec fact rules the envelope instant to be the wire instant (`envelopeInstantWire` returns `instantWire()`, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },
  "src/generator/typescript/codec-spelling.ts#tsInstantWire": {
    invariant:
      "The Codec fact's datetime wire form carries exactly three fraction digits (RS-38, pinned by test/ir/codec.test.ts); only a change to the fact itself, never a .ddd input, reaches this throw. (src/ir/enrich/codec.ts)",
  },

  "src/generator/typescript/emit/channels.ts#transportFactoryLine": {
    invariant:
      "renderChannelsModule is only called when brokerChannelBindings() is non-empty, and every binding's transport is typed BrokerTransport = redis|rabbitmq|kafka (bindings skip any other storage type), so at least one driver is always wired. (src/platform/hono/shared/emit.ts:1431-1434; src/generator/_channels/bindings.ts:22,73)",
  },

  "src/generator/typescript/emit/integration-tests.ts#renderStmt": {
    guardedBy: ["loom.expect-requires-matcher"],
    note: "checkExpectMatcher rejects any `expect` whose trailing suffix is not an intrinsic matcher call; lowering (lower-expr.ts:1023) marks that suffix isIntrinsicMatcher, so renderExplicitMatcher never returns null for a validated expect.",
  },
  "src/generator/typescript/emit/integration-tests.ts#renderStmt$2": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A context integration test statement outside let/expression/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/typescript/emit/mikroorm-entities.ts#columnsForType": {
    guardedBy: ["loom.collection-field-unpersisted"],
    note: "A collection of references or value objects nested inside a persisted value object is refused (loom.collection-field-unpersisted#nested-in-value-object), and a state row's `X id[]` takes the jsonb stateFieldColumns arm, so only primitive / enum arrays reach the array arm.",
  },
  "src/generator/typescript/emit/mikroorm-entities.ts#columnsForType$2": {
    invariant:
      "The remaining kinds cannot reach a stored field: genericInstance/union/none are refused in Property position (loom.generic-position, loom.union-position), slot/action by loom.slot-out-of-position/loom.action-out-of-position, a bare aggregate by loom.bare-aggregate-in-type, and the linker's field-type scope resolves no event/payload names (tried: 'Unknown type'), while a bare entity-part field lowers as containment. (src/language/validators/generics.ts:86; src/language/validators/unions.ts:58; src/language/validators/structural.ts:74-118; src/language/validators/structural.ts:171)",
  },

  "src/generator/typescript/emit/mikroorm-filter.ts#authzFilterEntry": {
    invariant:
      "Exhaustive `never` default over the authz-filter discriminated union; every variant has an arm, so tsc guarantees it is unreachable. (src/generator/typescript/emit/mikroorm-filter.ts:580-582)",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#comparisonEntry": {
    invariant:
      "A MikroORM comparison with no column operand. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#comparisonEntry$2": {
    invariant:
      "orientComparison only returns a `column` operand for which isColumnSide is true, i.e. thisFieldColumn!==null || mikroColumnSql!==null, so when thisFieldColumn is null mikroColumnSql is necessarily non-null (same pure function, same args). (src/generator/typescript/emit/mikroorm-filter.ts:305-317; src/ir/util/comparison-operands.ts:62-73)",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#comparisonEntry$3": {
    invariant:
      "comparisonEntry is only entered for `==` or a FILTER_OP key (<,>,<=,>=,!=), and MIRRORED_COMPARE_OP maps that set onto itself, so the oriented op always has a FILTER_OP entry. (src/generator/typescript/emit/mikroorm-filter.ts:461-463; src/ir/util/comparison-operands.ts:30-37)",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#comparisonEntry$4": {
    invariant:
      "Same as the raw-key arm: entry requires `==` or a FILTER_OP op and mirroring is closed over that set, so FILTER_OP[oriented.op] is always defined. (src/generator/typescript/emit/mikroorm-filter.ts:461-463; src/ir/util/comparison-operands.ts:30-37)",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#existsEntry": {
    guardedBy: [
      "loom.exists-cross-context",
      "loom.exists-unsupported",
      "loom.criterion-not-selectable",
    ],
    note: "the raw-SQL renderer covers exactly what `firstNonQueryablePredicate` admits inside an `exists`",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#filterValue": {
    invariant:
      "A MikroORM filter value that is a non-param ref. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#filterValue$2": {
    invariant:
      "A MikroORM filter value that is a non-principal member (a column renders through the raw column-vs-column arm first). Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#filterValue$3": {
    invariant:
      "A MikroORM method-call value on a non-primitive receiver. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#filterValue$4": {
    invariant:
      "A MikroORM method-call value that is not a queryable intrinsic (the oracle refuses it as non-queryable). Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#filterValue$5": {
    invariant:
      "A MikroORM literal kind outside string/number/bool/null/now (none exists). Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#filterValue$6": {
    invariant:
      "A MikroORM value of a kind the queryable oracle refuses (lambda, call, new, …). Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#predicateEntry": {
    invariant:
      "A `<list>.contains(x)` whose value is no column of the row. `firstNonQueryableNode` (src/ir/validate/checks/shared.ts) admits a list membership only on a column, and an `exists` or a quantifier renders through the raw-SQL arm instead.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#predicateEntry$2": {
    invariant:
      "A `this.<refColl>.contains(x)` the queryable oracle admits names an aggregate root's own non-optional `X id[]` (loom.collection-field-unpersisted refuses the other positions), which always has an AssociationIR, and every whereToMikroFilter caller \u2014 context filters and the write-scope guard included \u2014 passes the aggregate, so containsMembershipFragment resolves it; every other shape is measured by test/system/predicate-position-census.test.ts.",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts#rawPredicateEntry": {
    guardedBy: ["loom.policy-row-not-queryable", "loom.criterion-not-selectable"],
    note: "reached only for `currentTenant.ancestors.contains(<column>)`, which the predicate gate admits only with a row column — exactly what `lineageSql` renders",
  },

  "src/generator/typescript/emit/schema.ts#drizzleColumnLinesForName": {
    invariant:
      "`duration` is not a writable PrimitiveType in the grammar (only an inferred expression type), and every drizzle column comes from a declared Property TypeRef (aggregate/part/VO/workflow/folded-projection fields). (src/language/ddd.langium:2161-2162)",
  },
  "src/generator/typescript/emit/schema.ts#drizzleColumnLinesForName$2": {
    guardedBy: ["loom.slot-out-of-position", "loom.action-out-of-position"],
    note: "slot/action types are only legal on a Component parameter; any stored-field position is rejected.",
  },
  "src/generator/typescript/emit/schema.ts#drizzleColumnLinesForName$3": {
    guardedBy: ["loom.generic-position"],
    note: "Any TypeRef with generic ctors (paged/envelope) outside a find/queryHandler return or payload field is rejected, so no stored field can carry a genericInstance (the IR gate validateGenericInstancesUnimplemented is a no-op since all backends are 'supported').",
  },
  "src/generator/typescript/emit/schema.ts#drizzleColumnLinesForName$4": {
    guardedBy: ["loom.union-position", "loom.generic-position"],
    note: "Inline `A or B` unions are refused outside find/op returns and payload fields (loom.union-position), and `T option` (the only other source of union/none) is a GenericCtor refused by loom.generic-position.",
  },

  "src/generator/typescript/emit/schema.ts#drizzleColumnLinesForName$5": {
    guardedBy: ["loom.audit-entry-position"],
    note: "`AuditEntry` stands only as a queryHandler's `AuditEntry[]` return; in a field, a parameter, a payload, an event or a projection column it is refused (src/language/validators/type-positions.ts#checkAuditEntryPositions).",
  },
  "src/generator/typescript/emit/schema.ts#drizzleColumnLinesForName$6": {
    guardedBy: ["loom.bytes-position", "loom.bytes-record"],
    note: "`bytes` stands only as a field of a `command` / `query` record (src/language/validators/type-positions.ts#checkBytesTypes), so it never reaches a stored column, an event, a projection row or a workflow request.",
  },
  "src/generator/typescript/emit/tests.ts#renderTestStmt": {
    guardedBy: ["loom.expect-requires-matcher"],
    note: "Every `expect` must end in an intrinsic matcher call, which lowers to a method-call with isIntrinsicMatcher=true, so renderExplicitMatcher always succeeds.",
  },
  "src/generator/typescript/emit/tests.ts#renderTestStmt$2": {
    guardedBy: ["loom.test-statement-invalid", "loom.aggregate-test-context"],
    note: "A unit-test statement outside let/expression/call/expect/expect-throws — refused since #3133 (the test-tier statement vocabulary).",
  },

  "src/generator/typescript/layout.ts#entityModule": {
    invariant:
      "The name comes from a type lowering resolved in this context, and an entity-shaped type is an aggregate, a part, an event, a record or a projection of its own context; a reference across contexts is an id or a declared value object, which the caller names from another module.",
  },
  "src/generator/typescript/layout.ts#held": {
    invariant:
      "Emitters name `~@aggregate/<Name>` / `~@repository/<Name>` / `~@routes/<Name>` only for aggregates and parts of the contexts the deployable hosts, which the resolver is built from. (src/platform/hono/shared/emit.ts TsOutputMap)",
  },
  "src/generator/typescript/layout.ts#held$2": {
    invariant:
      "Only a built-in with `perContext` is held by two contexts, and code outside their folders that reads one is written through `inContext`, which names the context. (src/platform/hono/shared/explicit-handlers-builder.ts, src/platform/hono/shared/routes-builder.ts)",
  },
  "src/generator/typescript/layout.ts#nodeModuleResolver": {
    invariant:
      "A body reaches a resource's verbs through a declared `resource`, whose `use:` links to a declared storage (an unknown one is a linking error), and the caller's table holds every declared resource. (src/generator/typescript/layout.ts)",
  },
  "src/generator/typescript/layout.ts#nodeModuleResolver$2": {
    invariant:
      "Every `~@<kind>` an emitter spells comes from the layout module's own constructors (`barrel`, `aggregateModule`, …), whose kinds the resolver lists. (src/generator/typescript/layout.ts)",
  },
  "src/generator/typescript/layout.ts#pathFor": {
    invariant:
      "Every hono artifact is placed via `place(ctx, category, aggregateName, ...)` or `placeArtifact`, which always tag a category; a missing one is a programmer error in our own emit sites. (src/platform/hono/shared/emit.ts placeArtifact)",
  },
  "src/generator/typescript/layout.ts#pathForCategory": {
    invariant:
      "emit.ts places derived routes through `placeArtifact`, which fills in the api unit from `routesApiOf` (never undefined: the first served api, else the implicit one) for every `http-routes` artifact; only a direct caller that omits it reaches this. (src/platform/hono/shared/emit.ts placeArtifact)",
  },
  "src/generator/typescript/layout.ts#pathForCategory$2": {
    invariant:
      "Every node emit site tags a `HonoArtifactCategory`; only a threaded style adapter returning another category reaches this, and it names the artifact rather than writing to an undefined path. (src/generator/typescript/layout.ts HonoArtifactCategory)",
  },
  "src/generator/typescript/raw-writers.ts#assertNoRawWriter": {
    invariant:
      "How a generated module answers is the emitter's choice, never the model's: `raw-writer-refusal.test.ts` holds that a model's own `json` or `redirect` is not read as one, and every corpus project is written through the rule.",
  },
  "src/generator/typescript/read-record.ts#servedGatheredLines": {
    invariant:
      "`gatheredRecord` (src/ir/plan/disclosures.ts) lists every row source of the projection, and a query-time projection always reads one `from`.",
  },
  "src/generator/typescript/read-record.ts#spell": {
    invariant:
      "The members of a disclosed field are the paths `carriedByEntity` (src/ir/plan/disclosures.ts) walked through this aggregate's own `contains`, so every step names a contained part.",
  },
  "src/generator/typescript/record-wire.ts#collect": {
    invariant:
      "The answered types come from the context's own handlers, and lowering resolves a payload-family type to a record of that ctx's `payloads`; no .ddd input reaches the throw.",
  },
  "src/generator/typescript/record-wire.ts#collect$2": {
    invariant: "Exhaustive `never` default: every TypeIR kind has an arm above it.",
  },
  "src/generator/typescript/record-wire.ts#fieldWire": {
    invariant:
      "A record field's value-object type resolves at link time, so it is in the ctx's value-object scope; no .ddd input reaches the throw.",
  },
  "src/generator/typescript/render-expr.ts#renderCall": {
    invariant:
      "a call lowers to a `repoRead` only in a `reading` domain service, a workflow or a handler, and each of those renderers passes `queryMethod`",
  },
  "src/generator/typescript/render-expr.ts#renderMoneyBinary": {
    guardedBy: ["loom.operator-non-bool-operands"],
    note: "The only BinOps without a MONEY_METHOD entry are && and ||, which the type validator rejects unless both operands are bool, so a money operand never reaches them.",
  },

  "src/generator/typescript/render-expr.ts#renderMoneyOp": {
    invariant:
      "`eq` / `ne` over two Money values never reach `renderMoneyOp`: the money-op plan routes them to the value-object equality plan. (src/generator/typescript/render-expr.ts:714)",
  },
  "src/generator/typescript/repository-find-predicate.ts#lowerExpr": {
    invariant:
      "Exhaustive `never` default over the authz-filter discriminated union; tsc guarantees every variant is handled. (src/generator/typescript/repository-find-predicate.ts:222-225)",
  },

  "src/generator/typescript/request-caller.ts#assertCallerFromWork": {
    invariant:
      "Where a generated module takes the caller from is the emitter's choice, never the model's; every corpus project is written through the rule, and `request-caller-refusal.test.ts` fires it.",
  },
  "src/generator/typescript/restricted-imports.ts#assertAllowedImports": {
    invariant:
      "The emitters write every import by a literal path; the migrator, which loads two packages by a computed one, is the named exception.  An operation a model calls `import` or `require` is a declaration, not a call (`restricted-imports.test.ts`).",
  },
  "src/generator/typescript/restricted-imports.ts#assertAllowedImports$2": {
    invariant:
      "What a repository, a route or the workflow routes may not import is the emitter's choice, never the model's; every corpus project is written through the rule, and `restricted-imports.test.ts` fires it.",
  },
  "src/generator/typescript/restricted-imports.ts#assertAllowedImports$3": {
    invariant:
      "Which module an emitter writes an import into is the emitter's choice, never the model's: a restricted import outside its kinds of module is a generator bug.",
  },
  "src/generator/typescript/restricted-imports.ts#assertAllowedImports$4": {
    invariant:
      "No emitter exports a restricted name but the barrels of the tables, which the rule admits; the model's own exports are declarations.",
  },
  "src/generator/typescript/ts-output.ts#assertNoVirtualModules": {
    invariant:
      "An emitter defect, not an input: virtual module names are written by the layout module and resolved in the same emission.",
  },
  "src/generator/typescript/ts-output.ts#spellingOf": {
    invariant:
      "An emitter defect, not an input: the source map asks only for modules the same emission wrote.",
  },
  "src/generator/typescript/typed-bodies.ts#assertTypedBodies": {
    invariant:
      "How a body binds an answer is the emitter's choice, never the model's; every corpus project is written through the rule, and `typed-bodies-refusal.test.ts` fires it.",
  },
  "src/generator/vue/from-contract.ts#generateVueFromContract": {
    guardedBy: ["loom.web-deployable-missing-ui"],
    note: "A vue deployable without ui:/hosts: is rejected (verified: parse reports the error).",
  },
  "src/generator/vue/from-contract.ts#generateVueFromContract$2": {
    invariant:
      "uiName comes from a resolved Langium cross-reference (an unresolved ui name is a linking error), a project has exactly one system, and the Frontend Contract carries every ui of the system, so the ui is always in the contract's uis. (src/ir/lower/lower-deployment.ts:34-35)",
  },

  "src/generator/zod-refine.ts#unrenderable": {
    invariant:
      "refineClauseFor/takeSingleFieldChain screen with classifyForWire + refineRenderable before rendering; renderRefineExpr has no other production caller. (src/generator/zod-refine.ts:320, :338-339)",
  },

  "src/platform/hono/shared/body-acts.ts#aggregate": {
    invariant:
      "The name comes off a create, call, delete or save of the body, which lowering resolved in the body's own context; a cross-context one is refused before generation.",
  },
  "src/platform/hono/shared/body-acts.ts#changedRow": {
    invariant:
      "The caller renders only a save with a write behind it, and a write is the row's create or an operation on it: the create is found among the save's writes, and an operation leaves a result here.",
  },
  "src/platform/hono/shared/explicit-handlers-builder.ts#buildExplicitRoutesFile": {
    invariant:
      "`emit.ts` registers a dispatch entry in `sentRecords` for every start `reachedWorkflowStarts` lists, and that list holds every served route's `routedStart`, so a route reaching a start always finds its entry.",
  },
  "src/platform/hono/shared/explicit-handlers/answer-schema.ts#answerZod": {
    invariant:
      "`none`, `slot` and `action` are types of a page's component parameters and of a handler without an answer; a handler's return type parses as none of them, and the callers screen an absent one.",
  },
  "src/platform/hono/shared/explicit-handlers/answer-schema.ts#recordZod": {
    invariant:
      "The record is one the handler's own return type names, which lowering resolved in this context; an entity's `<Entity>Response` is normalised to its entity above the throw.",
  },
  "src/platform/hono/shared/explicit-handlers/answer-schema.ts#rowZod": {
    invariant:
      "`rowZod` receives the entity kinds that are not payload records, and the switch renders each of them but an event, whose answer stops earlier, where the contract document is composed (#8645).",
  },
  "src/platform/hono/shared/explicit-handlers/dispatch-files.ts#contextDispatchBlocks": {
    invariant:
      "`dispatchedHandlers` keeps exactly the handlers `emitRouteHandler` splices a dispatch entry out of (a non-extern, non-paged, non-expected-failure catcher of its record), so the entry is always emitted; a handler without one would be a bus entry the bus cannot call, which this check turns into a build failure instead of a silent gap.",
  },
  "src/platform/hono/shared/explicit-handlers/request.ts#pageControlZod": {
    invariant:
      "A caller passes a literal control name or one `writtenPageControls` lists, and that list holds the four cases of the switch.",
  },
  "src/platform/hono/shared/explicit-handlers/route.ts#emitPagedRunHandler": {
    guardedBy: ["loom.handler-one-record", "loom.handler-duplicate"],
  },
  "src/platform/hono/shared/explicit-handlers/route.ts#emitPagedRunHandler$2": {
    invariant:
      "The aggregate is the one the handler's own `X.history(id)` statement names, which lowering resolved in this context; no .ddd input reaches it.",
  },
  "src/platform/hono/shared/explicit-handlers/route.ts#emitPagedRunHandler$3": {
    invariant:
      "The paged route is emitted only for a handler `routedPagedRun` names, which is either a row read — an event stream or an audit trail (rendered above the throw) — or a paged run; no .ddd input reaches it.",
  },
  "src/platform/hono/shared/handler-answer.ts#answeredArm": {
    invariant: "a leaf's tag is one lowering read off the handler's own declared union",
  },
  "src/platform/hono/shared/handler-answer.ts#owned": {
    invariant:
      "a handler's result names an aggregate, a part of one or a projection; a workflow's rows go out through `answersRaw`",
  },
  "src/platform/hono/shared/handler-history.ts#savesLines": {
    invariant:
      "`parentFirstSaves` saves a row that a statement of the list created or changed since its last save, which `announcementPlan` records as a write of that save, or a created row a domain service was handed since, which `handedOnly` names and this function leaves out.",
  },
  "src/platform/hono/shared/paged-list-route.ts#pagedListCall": {
    invariant:
      "Lowering makes an `instance-let` only for a workflow the handler's context declares, and the paged-shape gate runs over the same context.",
  },
  "src/platform/hono/shared/paged-list-route.ts#pagedProjection": {
    invariant:
      "Lowering makes a `projection-let` only for a projection the handler's context declares, and the paged-shape gate runs over the same context.",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#buildQueryProjectionsFile": {
    invariant:
      "A projection row `where` Drizzle cannot lower. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#buildQueryProjectionsFile$2": {
    invariant:
      "An aggregation projection `where` Drizzle cannot lower. Every shape the target-neutral predicate oracle admits renders here: test/system/predicate-position-census.test.ts measures each position × adapter × shape and fails on a crash.",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#emitQueryProjectionRoute": {
    invariant:
      "The repository arm is reached only by a query-time projection with an aggregate source, and synthProjectionFinds returns one find per such projection of that source, named by the same stem. (src/generator/typescript/projection-finds.ts)",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#groupKeyExpr": {
    invariant:
      "GROUP_KEY_TRANSFORM_INTRINSIC maps the only transform to 'datetime.startOfDay', which DRIZZLE_INTRINSIC_SQL defines. (src/ir/util/projection-aggregate.ts:135-137; src/generator/typescript/repository-find-predicate.ts:88)",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#groupKeyOrThrow": {
    guardedBy: [
      "loom.projection-groupby-key-not-columnar",
      "loom.projection-groupby-select-not-grouped",
    ],
    note: "Every group-by entry must satisfy groupKeyOf (else not-columnar) and every non-aggregate select must match a group key via groupKeyOf (else select-not-grouped); those are exactly the expressions groupKeyOrThrow is called on.",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#mikroGroupKeySql": {
    invariant:
      "GroupKeyTransform is the single literal 'startOfDay', and MIKRO_GROUP_KEY_TRANSFORM_SQL is a Record keyed by that type with a startOfDay entry, so the lookup cannot miss. (src/ir/util/projection-aggregate.ts:111,126; src/platform/hono/shared/projection-query-routes-builder.ts:984-989)",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#rawTableKey": {
    invariant:
      "Called only for a `from` over a workflow's instances or a folded projection's rows, and a source without a correlation field keeps no table to read (`loom.projection-workflow-source-not-observable`).",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow": {
    guardedBy: ["loom.projection-select-duration"],
    note: "A select-only row field takes its select expression's type, and a `duration`-typed select is refused (loom.projection-select-duration); `duration` has no field syntax, so it never reaches a declared row field either.",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow$2": {
    guardedBy: ["loom.slot-out-of-position", "loom.action-out-of-position"],
    note: "slot/action types only exist on Component params; a declared projection field is refused, and select expressions are candidate-rooted reads that cannot reference a component parameter.",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow$3": {
    invariant:
      "Declared row fields cannot be generic (loom.generic-position) and select-derived row types come from candidate-rooted column/aggregation expressions, which cannot call a find/queryHandler (the only producers of paged/envelope types). (src/language/validators/generics.ts:86; src/language/ddd.langium:1648-1649)",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow$4": {
    invariant:
      "Declared row fields cannot be unions/option (loom.union-position, loom.generic-position), and select expressions are column/aggregate reads over the source whose types are declared field types (ternary joins of incompatible types are rejected by the type checker). (src/language/validators/unions.ts:58; src/language/validators/generics.ts:86)",
  },

  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow$5": {
    guardedBy: ["loom.audit-entry-position"],
    note: "`AuditEntry` stands only as a queryHandler's `AuditEntry[]` return; in a field, a parameter, a payload, an event or a projection column it is refused (src/language/validators/type-positions.ts#checkAuditEntryPositions).",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow$6": {
    guardedBy: ["loom.bytes-position", "loom.bytes-record"],
    note: "`bytes` stands only as a field of a `command` / `query` record (src/language/validators/type-positions.ts#checkBytesTypes), so it never reaches a stored column, an event, a projection row or a workflow request.",
  },
  "src/platform/hono/shared/routes-builder.ts#wireToDomainExpr": {
    invariant:
      "Same as zodFor: wireToDomainExpr converts request bodies, whose TypeIRs never contain the response-only synthesized provenanced carrier. (src/language/ddd.langium:2155-2156; src/platform/hono/shared/routes-builder.ts:2466-2469)",
  },
  "src/platform/hono/shared/routes-builder.ts#zodFor": {
    invariant:
      "`provenanced` is not a user-spellable GenericCtor; the carrier is synthesized only on the response side (routes-builder.ts:2468), and zodFor is only fed request-side TypeIRs. (src/language/ddd.langium:2155-2156; src/platform/hono/shared/routes-builder.ts:2466-2469)",
  },

  "src/platform/hono/shared/skeleton-shell/index.ts#pinOf": {
    invariant:
      "Reads a fixed name from the registered node package's own pin set, which carries every name the shell asks for; no .ddd input reaches the throw.",
  },
  "src/platform/hono/shared/workflow-builder.ts#buildWorkflowsFile": {
    invariant:
      "`emit.ts` registers a dispatch entry in `sentRecords` for every start `reachedWorkflowStarts` lists before it passes that same list here, so each start has its entry.",
  },

  "src/platform/hono/shared/workflow-eventsourced-builder.ts#renderApplierStmt": {
    guardedBy: [
      "loom.applier-stmt-invalid",
      "loom.applier-emits",
      "loom.applier-impure-call",
      "loom.applier-guard",
      "loom.variant-match-placement",
    ],
    note: "The renderer covers APPLIER_STMT_KINDS (+ `expression`); validateApplierBodies refuses every other kind in a workflow applier.",
  },
  "src/platform/hono/shared/workflow-eventsourced-builder.ts#rowReaderOf": {
    invariant:
      "An `apply(e: Event)` links only to an event of the workflow's own context (another one's is a linking error), and `rowReaders` gives each context a function over every event its workflows fold.",
  },
  "src/platform/hono/shared/workflow-send-builder.ts#send": {
    guardedBy: ["loom.workflow-send-handler"],
    note: "A send record's one catcher has a dispatch entry: a commandHandler or non-paged queryHandler in its context's dispatch module, a workflow create in the start entries `reachedWorkflowStarts` registers for every send; a paged handler is loom.workflow-send-handler (ruling 583).",
  },
  "src/platform/hono/shared/workflow/statements.ts#act": {
    invariant:
      "Every builder of a body passes `acts` unless its statements hold no create, call or delete; only a statement of one of those kinds asks.",
  },
  "src/platform/hono/shared/workflow/statements.ts#historyLet": {
    invariant:
      "A `history-let` names a repository of the same context, and lowering takes its aggregate from that repository, so the aggregate is in `ctx.aggregates`.",
  },
  "src/platform/hono/shared/workflow/statements.ts#instanceLet": {
    invariant:
      "An `instance-let` names a workflow of the body's own context: lowering builds it from the resolved `W.instance(…)` / `W.instances()`, whose receiver is one.",
  },
  "src/platform/metadata.ts#descriptorFor": {
    guardedBy: ["loom.platform-unknown"],
    note: "checkDeployablePlatform rejects any non-backend platform not in FRONTEND_KEYWORDS; every backend family and frontend keyword resolves in PLATFORM_DESCRIPTORS (checked all 12).",
  },

  "src/platform/registry.ts#resolvePlatformRef": {
    guardedBy: ["loom.platform-version-unknown"],
    note: "A pinned `family@version` must be a registered backend surface (isRegisteredBackendRef), and barewords resolve through BUILTIN_PLATFORM_LATEST to a discovered surface.",
  },
  "src/platform/registry.ts#resolvePlatformRef$2": {
    guardedBy: ["loom.platform-unknown"],
    note: "A non-backend bareword not in FRONTEND_KEYWORDS is rejected, so the `platforms` lookup always hits.",
  },
};
