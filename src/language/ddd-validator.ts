// Validator dispatcher.  The previous monolith (~2541 LOC, 39
// check* methods) has been split into themed modules under
// `src/language/validators/`; this file is now a thin orchestrator
// that wires Langium's ValidationRegistry to those modules.
//
// See `src/language/validators/index.ts` for the barrel of
// per-theme entry points.

import {
  type AstNode,
  AstUtils,
  isOperationCancelled,
  type ValidationAcceptor,
  type ValidationChecks,
} from "langium";
import { diagMessage } from "../diagnostics/messages.js";
import { inLanguageOf } from "../util/naming.js";
import type { DddServices } from "./ddd-module.js";
import type {
  Api,
  AuthBlock,
  BoundedContext,
  DddAstType,
  Deployable,
  I18nBlock,
  Model,
  Resource,
  Storage,
  Subdomain,
  System,
  ThemeBlock,
  Ui,
} from "./generated/ast.js";
import { isSystem, isUserBlock } from "./generated/ast.js";
import { projectLanguage } from "./language-terms.js";
import { checkBuiltinAggregateUses } from "./validators/builtin-aggregates.js";
import { composedRoots } from "./validators/composition.js";
import { checkImportPlacement, checkLanguageVersion } from "./validators/file-statements.js";
import {
  checkActionTypePosition,
  checkAmbiguousPartRefs,
  checkApiRoutes,
  checkAppsPrimitive,
  checkAuditEntryPositions,
  checkAuthBlock,
  checkAvgProjection,
  checkBinaryOperands,
  checkBindableInputArgs,
  checkBindingLayout,
  checkBlockKeys,
  checkBuilderCallType,
  checkBypassPlacement,
  checkBytesTypes,
  checkCallableBodies,
  checkCallableSites,
  checkCallStatements,
  checkCanExprs,
  checkChannels,
  checkClaimTypeNames,
  checkComponent,
  checkComponentPropTypes,
  checkConstructionFields,
  checkContext,
  checkCreateArgs,
  checkCriteria,
  checkDecimalSizes,
  checkDefaultCycles,
  checkDeployable,
  checkDropdownShape,
  checkDuplicateNames,
  checkDuplicateSiblings,
  checkDurationConstructors,
  checkEnumMatches,
  checkEventStreamNames,
  checkEventStreamUnionPositions,
  checkExistsNames,
  checkExpectMatcher,
  checkFactoryCreateFields,
  checkFactoryCreateFieldTypes,
  checkFailStatements,
  checkFieldAccessLines,
  checkFileUploadBinding,
  checkForeignInternal,
  checkForeignNames,
  checkFrames,
  checkGenericCarriers,
  checkHandlerBodies,
  checkHostedRecords,
  checkI18nBlock,
  checkIconOnlyButtonName,
  checkIdTargets,
  checkImageAltText,
  checkImmutableFields,
  checkInheritance,
  checkIntegerLiteralPrecision,
  checkIntrinsicCalls,
  checkLetAnnotations,
  checkLetRebindings,
  checkMacroExpansion,
  checkMatchExpressions,
  checkMatcherArgTypes,
  checkMatcherArity,
  checkMatchesCalls,
  checkMigrationOwnerNames,
  checkMigrations,
  checkModelText,
  checkNullableReceivers,
  checkObserveJoinPoints,
  checkPageElements,
  checkPageLinks,
  checkPageMacroRecords,
  checkPageRoutes,
  checkPartOperations,
  checkPayloads,
  checkPermissionImplies,
  checkPolicyFns,
  checkPortOperationKinds,
  checkPrimitiveConversions,
  checkPrimitiveTargets,
  checkProjectSingletons,
  checkPublished,
  checkRateLimits,
  checkReadGates,
  checkRecordTypeCalls,
  checkRemovedForms,
  checkRemovedScaffold,
  checkRepoKeyLookups,
  checkRepositoryNames,
  checkRepoVerbs,
  checkRequiresPlacement,
  checkReservedAggregateVerbs,
  checkReservedBuiltinNames,
  checkReservedMemberNames,
  checkReservedTypeNames,
  checkResource,
  checkRoles,
  checkSavePreconditions,
  checkSeeds,
  checkSelfType,
  checkSlotMemberAccess,
  checkSlotTypePosition,
  checkStampedFields,
  checkStampFields,
  checkStatementPlacement,
  checkStatePersist,
  checkStorageType,
  checkStoreActionCallArgs,
  checkStringPlaceholders,
  checkTableKeys,
  checkTemplateHoles,
  checkTenancyDecls,
  checkTenantContextSurface,
  checkTernaryExprs,
  checkTestBodyCallArgs,
  checkTestPlacement,
  checkTheme,
  checkThemeContrast,
  checkThrowKindPlacement,
  checkTimers,
  checkTopLevelDomainComposition,
  checkTopLevelFunctions,
  checkTraceability,
  checkTransportTypePositions,
  checkTypeReferences,
  checkUi,
  checkUiAggregateCalls,
  checkUiForeignTypes,
  checkUiIdNames,
  checkUncheckedPlacement,
  checkUnhandledResults,
  checkUnions,
  checkUnknownMemberAccess,
  checkUnknownNameRefs,
  checkUnpagedTables,
  checkUseHandles,
  checkUserVisibleConcat,
  checkValueMenus,
  checkValueObject,
  checkValueObjectCycles,
  checkValueSites,
  checkWordSearch,
  checkWorkflowExplicitSave,
} from "./validators/index.js";
import { withModelContentsCache } from "./validators/model-contents.js";

/** Collapse whitespace/newlines so an error message stays one line
 *  inside a diagnostic. */
function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Per-theme fault-isolation guard (remediation finding 21).
 *
 * Runs a single themed check family (`fn`).  On a thrown error it:
 *   1. converts the throw into ONE `error` diagnostic on `node` naming the
 *      failed family and noting that the remaining checks still ran, and
 *   2. logs the full stack via `console.error` for debugging.
 * Then it returns so the dispatcher proceeds with the next family — one
 * crash costs one check family, not every diagnostic for the document.
 *
 * `console.error` is used bare (no Node-only APIs) so the validator stays
 * browser-safe for `src/api/` and the playground (EmptyFileSystem path).
 *
 * Langium's own cancellation signal (`OperationCancelled`) is re-thrown
 * untouched so validation cancellation continues to propagate — the guard
 * only swallows genuine check faults, never control-flow exceptions.
 */
export function runChecked(
  name: string,
  node: AstNode,
  accept: ValidationAcceptor,
  fn: () => void,
): void {
  try {
    fn();
  } catch (err) {
    if (isOperationCancelled(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    accept(
      "error",
      diagMessage("loom.validator-check-crashed", { name, message: oneLine(message) }),
      { node, code: "loom.validator-check-crashed" },
    );
    console.error(`[loom] validator check '${name}' threw:`, err);
  }
}

type Guard = (name: string, node: AstNode, fn: () => void) => void;

/** The top-level members that compose into the project's single system. */
const FOLDABLE_TOP_LEVEL: ReadonlySet<string> = new Set([
  "Deployable",
  "Ui",
  "ThemeBlock",
  "AuthBlock",
  "Api",
  "Storage",
  "Resource",
  "Subdomain",
]);

/** `emit`, restricted to diagnostics on `model`'s own nodes: a diagnostic is
 *  attached to the document being validated, so one raised on another file's
 *  node belongs to that file's own run. */
function reportingOn(model: Model, emit: ValidationAcceptor): ValidationAcceptor {
  return (severity, message, info) => {
    if (AstUtils.findRootNode(info.node) === model) emit(severity, message, info);
  };
}

function documentKey(model: Model): string {
  // An unattached root (a unit test's hand-built model) sorts first.
  return model.$document?.uri.toString() ?? "";
}

export class DddValidator {
  /** Langium services — held so per-theme checks can reach the
   *  workspace-wide index (cross-document name resolution for
   *  surfaces like top-level components whose names aren't
   *  cross-references). */
  private readonly services: DddServices;

  constructor(services: DddServices) {
    this.services = services;
  }

  /** Entry: full model walk.  Dispatch order matches the pre-split
   *  monolith — model-level passes first (macro diagnostics, then
   *  match / matcher / builder / traceability / type references /
   *  binary operands / primitive conversions), then a structural
   *  walk per top-level member that delegates to the themed checks.
   *
   *  Every themed `check*` invocation runs inside `runChecked` so a
   *  throw in one family is isolated to a single diagnostic and the
   *  remaining families still run (finding 21).
   *
   *  The whole run shares one flattened walk per document
   *  (`withModelContentsCache`): the model-level checks each iterate every
   *  node, and re-walking the tree for each of them dominated validation. */
  check(model: Model, accept: ValidationAcceptor): void {
    withModelContentsCache(() => this.checkModel(model, accept));
  }

  private checkModel(model: Model, accept: ValidationAcceptor): void {
    const guard = (name: string, node: AstNode, fn: () => void): void =>
      runChecked(name, node, accept, fn);
    // Macro-expansion diagnostics — drained from the side channel
    // populated by `src/macros/expander.ts` during the pre-link
    // pass.  Surfaced here so unknown macros, bad args, and
    // composition collisions show up alongside other validator
    // diagnostics rather than in a separate diagnostic pipeline.
    guard("macro-expansion", model, () => checkMacroExpansion(model, accept, this.services));
    // File-level order: imports before declarations; `version N` once, first,
    // and only in the root file.
    guard("import-placement", model, () => checkImportPlacement(model, accept));
    guard("language-version", model, () =>
      checkLanguageVersion(model, accept, this.services.shared.workspace.LangiumDocuments),
    );
    // Validate every `string.matches(regex)` call's
    // argument is a string literal that compiles as a RegExp.
    // Walks the entire AST so the rule applies in invariants,
    // preconditions, derived bodies, function bodies, and guards
    // alike — anywhere the operator can appear.
    guard("matches-calls", model, () => checkMatchesCalls(model, accept));
    // Test-assertion matchers (`toBe`/`toHaveText`/…) are a known builtin
    // surface — enforce their fixed argument arity.
    guard("matcher-arity", model, () => checkMatcherArity(model, accept));
    guard("matcher-arg-types", model, () => checkMatcherArgTypes(model, accept));
    // Assertions are method-based: every `expect(...)` must end in a matcher
    // (no bare boolean); `toThrow`'s status arg is e2e-only and its KIND arg
    // (`precondition` / `invariant`) is unit-tier-only.
    guard("expect-matcher", model, () => checkExpectMatcher(model, accept));
    // The grammar's `ThrowKind` slot is reachable on any member call, because
    // both words are hard keywords no ordinary argument rule can carry.  Keep
    // the closed matcher catalogue closed: they mean a `toThrow` rung, nothing
    // else.
    guard("throw-kind-placement", model, () => checkThrowKindPlacement(model, accept));
    // Unit-test placement: a hoisted `test` (context/root) must name its home
    // aggregate with `for`; a nested one must not restate it (test-placement.md).
    guard("test-placement", model, () => checkTestPlacement(model, accept));
    // Statement PLACEMENT: the statement `match` has no form in a pure fold or
    // `function`, and `for` / `if let` lower only inside a workflow / handler
    // body (elsewhere they would lower to a `<unknown>` call sentinel after
    // `0 error(s)`).
    guard("stmt-placement", model, () => checkStatementPlacement(model, accept));
    // A workflow / handler body persists at its exit, so an explicit
    // `Repo.save(x)` statement is refused rather than reinterpreted.
    guard("workflow-explicit-save", model, () => checkWorkflowExplicitSave(model, accept));
    // An aggregate factory call `Agg.create(…)`, in any body: the retired
    // record form, and an argument list that maps onto no create-input record.
    guard("create-args", model, () => checkCreateArgs(model, accept));
    // A field's access word stands on the field's own line.
    guard("field-access-line", model, () => checkFieldAccessLines(model, accept));
    // Match expressions: warn on a missing `else` arm.
    // Type-checking arm conditions is best-effort here (the lowering's
    // type system is the source of truth); structural checks run
    // unconditionally.
    guard("match-expressions", model, () => checkMatchExpressions(model, accept));
    guard("enum-matches", model, () => checkEnumMatches(model, accept));
    // A record type (value object, entity part, record payload) is built
    // with `Name { … }`; `Name(args)` names nothing callable.
    guard("record-type-calls", model, () => checkRecordTypeCalls(model, accept));
    // BuilderCall.type is a bare string (not a Langium cross-reference),
    // so typos like `Mony { ... }` pass parsing & linking silently.  The
    // validator resolves the type name against the available builder
    // targets (VO / EntityPart / user-component / walker primitive) and
    // errors on misses.
    guard("builder-call-type", model, () => checkBuilderCallType(model, accept, this.services));
    guard("construction-fields", model, () => checkConstructionFields(model, accept));
    // `Agg.create(…)` factory: reject argument names that are not on the
    // aggregate's create-input contract (server-owned `protected`/`stamped`/`token`/`internal`
    // fields, or typos) — they compile the .ddd but fail the emitted project's tsc.
    guard("factory-create-fields", model, () => checkFactoryCreateFields(model, accept));
    // …and the VALUE-type twin: an argument that binds a valid create-input
    // field but whose value type mismatches (`Order.create(qty: "abc")` where
    // `qty: int`) — the factory analogue of construction-field-type.
    guard("factory-create-field-types", model, () => checkFactoryCreateFieldTypes(model, accept));
    // Every value flowing into a declared slot: record entries, `send` fields,
    // call arguments.
    guard("default-cycles", model, () => checkDefaultCycles(model, accept));
    guard("value-object-cycles", model, () => checkValueObjectCycles(model, accept));
    guard("primitive-targets", model, () => checkPrimitiveTargets(model, accept));
    guard("immutable-fields", model, () => checkImmutableFields(model, accept));
    guard("stamped-fields", model, () => checkStampedFields(model, accept));
    guard("stamp-fields", model, () => checkStampFields(model, accept));
    guard("value-sites", model, () => checkValueSites(model, accept));
    // A save-time precondition is a predicate on every aggregate it reaches.
    guard("save-preconditions", model, () => checkSavePreconditions(model, accept));
    guard("observe-join-points", model, () => checkObserveJoinPoints(model, accept));
    // Store-action calls (`Cart.add(42)`) in page/component/store action bodies —
    // never walked by the aggregate statement checker, so arity + arg types went
    // unchecked. Resolve `<store>.<action>` and check both invocation forms.
    // Operation-call arguments inside unit / integration `test` bodies — not an
    // aggregate operation, so the statement walk above never reached them.
    guard("test-body-call-args", model, () => checkTestBodyCallArgs(model, accept));
    guard("store-action-args", model, () => checkStoreActionCallArgs(model, accept));
    // User-component prop passing (`Panel(amount: "x")` / `Panel { amount: "x" }`) —
    // check each provided prop value against the component's declared param type.
    guard("component-prop-types", model, () => checkComponentPropTypes(model, accept));
    // A bindable input (`Field`/`Toggle`/…) wires to page state via `bind:`;
    // `value:` is silently ignored by the walker — warn and suggest `bind:`.
    guard("bindable-input-args", model, () => checkBindableInputArgs(model, accept));
    guard("file-upload-binding", model, () => checkFileUploadBinding(model, accept));
    guard("dropdown-shape", model, () => checkDropdownShape(model, accept));
    // i18n: string `+` in a user-visible page slot won't translate — reject and
    // nudge toward template interpolation (i18n-strings.md).  ERROR, not
    // warning: the template→ICU runtime makes interpolation first-class, so
    // there is always a translatable spelling to move to.
    guard("user-visible-concat", model, () => checkUserVisibleConcat(model, accept));
    // i18n: `label(…)` / `plural(…)` resolve to a model element, sit only in a
    // page / component body, and never inside a template or `+` chain.
    guard("model-text", model, () => checkModelText(model, accept, this.services));
    // Accessibility: an `Image`/`Avatar` rendering an image needs a text
    // alternative (`alt:` or `decorative: true`).  Alt text is human content
    // Loom can't derive — a missing alt fails WCAG 1.1.1 (accessibility.md).
    guard("a11y-missing-alt", model, () => checkImageAltText(model, accept));
    // Accessibility: a user `theme {}` colour whose fill shade leaves no
    // readable text colour can't produce a WCAG-AA app — warn at compile time
    // (accessibility.md, `loom.a11y-theme-contrast`).
    guard("a11y-theme-contrast", model, () => checkThemeContrast(model, accept));
    // Accessibility: an icon-only `Button` (a glyph with no visible text and no
    // `label:`) has no accessible name — a screen reader announces the default
    // "Button" (`loom.a11y-icon-only-no-name`, WCAG 4.1.2).
    guard("a11y-icon-only-no-name", model, () => checkIconOnlyButtonName(model, accept));
    // Project composition: a top-level `subdomain` (declared outside any
    // `system { }`) folds into the project's single system — enforce that
    // exactly one system exists across the import graph.  See
    // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/implicit-system-composition.md.
    guard("top-level-domain-composition", model, () =>
      checkTopLevelDomainComposition(model, accept, this.services),
    );
    // A composed project (single system) admits at most one `user` / `theme`
    // block, wherever in the import graph they're written.
    guard("project-singletons", model, () => checkProjectSingletons(model, accept, this.services));
    // `component` declarations: enforce the extern↔body exclusivity the
    // grammar admits but can't constrain (extern ⇒ no body; normal ⇒ body).
    guard("component", model, () => checkComponent(model, accept));
    // Traceability artifacts.  The grammar admits a
    // permissive requirement prop-bag and any code cross-reference;
    // semantic constraints (allowed keys / enum values / required
    // props / parent acyclicity / unambiguous code references) are
    // enforced here.
    guard("traceability", model, () => checkTraceability(model, accept, this.services));
    // Type-position references: bare aggregate name (must be `X id`),
    // and cross-aggregate entity-part name (must go through the root).
    guard("type-references", model, () => checkTypeReferences(model, accept));
    // Duplicate-name family (finding 10): sibling aggregate / value-object /
    // event / enum names per context; property / derived / containment field
    // names per aggregate / value-object / event; operation / function /
    // create / destroy param names; enum values.  Without it a duplicate
    // silently replaces / retypes the first.
    guard("duplicate-names", model, () => checkDuplicateNames(model, accept));
    guard("duplicate-siblings", model, () => checkDuplicateSiblings(model, accept));
    guard("reserved-builtin-names", model, () => checkReservedBuiltinNames(model, accept));
    guard("reserved-aggregate-verbs", model, () => checkReservedAggregateVerbs(model, accept));
    guard("repository-names", model, () => checkRepositoryNames(model, accept));
    // A domain type named like a name the generated code binds (`Page`,
    // `Promise`, FastAPI's `Request`, …) is refused on every target
    // (`loom.reserved-type-name`, src/util/reserved-type-names.ts).
    guard("reserved-member-names", model, () => checkReservedMemberNames(model, accept));
    guard("reserved-type-names", model, () => checkReservedTypeNames(model, accept));
    // Ambiguous entity-part `X id` link: two aggregates declaring an
    // `entity <Name>` make a bare `Name id` resolve to an arbitrary one via
    // the global scope — report the ambiguity at the reference site.
    guard("ambiguous-part-ref", model, () => checkAmbiguousPartRefs(model, accept));
    // `X id` must name an identity — an aggregate or an entity part; a value
    // object / enum / event / payload / workflow has no id to reference.
    guard("id-targets", model, () => checkIdTargets(model, accept));
    guard("unchecked-placement", model, () => checkUncheckedPlacement(model, accept));
    // Aggregate-inheritance surface (aggregate-inheritance.md, I1):
    // `extends` may only target an `abstract` base; abstract bases have no
    // repository and declare no lifecycle actions; a binding's `inheritanceUsing:`
    // entry is only valid for a participant; and an event-sourced / document concrete
    // of a `sharedTable` base is forced to `ownTable` (D-ES-TPH).
    guard("inheritance", model, () => checkInheritance(model, accept));
    // Payload declarations (payload-transport-layer.md, P1): name
    // uniqueness within a context (and vs. value objects / events) and
    // distinct non-empty field names.
    guard("payloads", model, () => checkPayloads(model, accept));
    // Generic-carrier instantiation: the single type argument of `paged` must be
    // a carrier, only single-level (non-nested) instantiation is admitted, and a
    // carrier stands only where the type-position table admits it.
    guard("generic-carriers", model, () => checkGenericCarriers(model, accept));

    // loom.requires-not-bool / loom.policy-unknown-rule — the read-path gates.
    guard("read-gates", model, () => checkReadGates(model, accept));
    // loom.permission-implies-* — `implies` targets resolve by name against the
    // subdomain catalogue; self-implication is rejected.
    guard("permission-implies", model, () => checkPermissionImplies(model, accept));
    guard("roles", model, () => checkRoles(model, accept, this.services));
    // `Self id` (typed-capabilities.md) is only valid inside a `capability`.
    guard("self-type", model, () => checkSelfType(model, accept));
    // Discriminated unions (payload-transport-layer.md, P4): anonymous
    // `A or B` and named `payload Foo = A or B` variant sets must be distinct
    // (unambiguous wire discriminator) and carrier-typed (no `slot` variant).
    guard("unions", model, () => checkUnions(model, accept));
    // loom.transport-type-position / loom.union-position#named — an event or
    // payload record, or a named union, written as a type where the
    // type-position table does not admit it.
    guard("transport-type-positions", model, () => checkTransportTypePositions(model, accept));
    guard("audit-entry-positions", model, () => checkAuditEntryPositions(model, accept));
    guard("bytes-types", model, () => checkBytesTypes(model, accept));
    guard("decimal-sizes", model, () => checkDecimalSizes(model, accept));
    // The built-in `<Aggregate>Event` union of an event-sourced aggregate: its
    // position, its reserved name and the two members it adds to every event.
    guard("event-stream-positions", model, () => checkEventStreamUnionPositions(model, accept));
    guard("event-stream-names", model, () => checkEventStreamNames(model, accept));
    guard("removed-forms", model, () => checkRemovedForms(model, accept));
    guard("removed-scaffold", model, () => checkRemovedScaffold(model, accept));
    guard("value-menus", model, () => checkValueMenus(model, accept));
    guard("binding-layout", model, () => checkBindingLayout(model, accept));
    guard("builtin-aggregate-uses", model, () => checkBuiltinAggregateUses(model, accept));
    // Seed datasets (database-seeding.md): a seed may only populate
    // aggregates of its own context, and a record may not repeat a field.
    guard("seeds", model, () => checkSeeds(model, accept));
    // Migration blocks: structural rename-intent checks — unique block
    // names, no self-rename, no duplicate rename source/target per aggregate.
    guard("migrations", model, () => checkMigrations(model, accept));
    // `slot` is a UI-only param marker — reject anywhere
    // outside a component's parameter list with a clear error rather
    // than letting the backend emitter throw at generate time.
    guard("slot-type-position", model, () => checkSlotTypePosition(model, accept));
    // `action` is `slot`'s function-valued sibling (Tier 2) — same
    // position rule, plus no nested UI-marker as the callback arg.
    guard("action-type-position", model, () => checkActionTypePosition(model, accept));
    // Binary operand compatibility: every binary expression's
    // operands must agree with the operator's semantics.
    // Arithmetic uses the typing pass's fold (numeric widening, closed
    // money rules, string concat); comparison uses `comparable`
    // (same type / numeric-chain / money / optional-unwrap);
    // logical requires bool.  Replaces the per-feature suppression
    // pattern in `checkDerived` etc. — see the function's header
    // for the full rationale.
    guard("binary-operands", model, () => checkBinaryOperands(model, accept));
    // Ternary expressions (`cond ? a : b`): the condition must be `bool` and
    // the two branches must join (one assignable to the other, or a shared
    // numeric / optional / null supertype).  Without this a `string`
    // condition or two incompatible branches typecheck silently — `typeOf`
    // returns the join with no way to reject the ill-formed shape.
    guard("ternary-exprs", model, () => checkTernaryExprs(model, accept));
    // `avg(λ)` desugars to `sum/count` during lowering, so the IR validator
    // never sees it — gate the numeric-projection + UI-position rules here at
    // the AST level (loom.avg-non-numeric / loom.collection-op-in-ui).
    guard("avg-projection", model, () => checkAvgProjection(model, accept));
    // Slot member access: `heading.foo` on a `(heading: slot)` param
    // is meaningless — slots are opaque JSX, no addressable fields.
    // Emits a precise diagnostic at the member position instead of
    // letting the access cascade silently to `T.unknown`.
    guard("slot-member-access", model, () => checkSlotMemberAccess(model, accept));
    // Unknown member access: `order.totl` on an aggregate / value object /
    // event / payload receiver where no such member exists.  Without it the
    // typo cascades to `T.unknown` and every operand check on it is
    // suppressed — so the mistake produces no diagnostic at all.
    guard("unknown-member-access", model, () => checkUnknownMemberAccess(model, accept));
    // Scalar-intrinsic call-shape gate (src/util/intrinsics.ts): call form,
    // arity, positional-only args, argument primitive types.
    guard("intrinsic-calls", model, () => checkIntrinsicCalls(model, accept));
    // A member of a `T?` value read without narrowing it (loom.nullable-receiver).
    guard("nullable-receivers", model, () => checkNullableReceivers(model, accept));
    // A5 duration constructors (days/hours/minutes): arity + int amount.
    guard("duration-constructors", model, () => checkDurationConstructors(model, accept));
    // `matches(q, …fields)`: where it stands and what it takes.
    guard("word-search", model, () => checkWordSearch(model, accept));
    // An integer literal the `INT` terminal could not hold exactly — the
    // written digits are already lost by the time any emitter runs
    // (loom.integer-literal-imprecise).
    guard("integer-literal-precision", model, () => checkIntegerLiteralPrecision(model, accept));
    // A6 string-interpolation hole types (loom.interp-hole-type).
    guard("template-holes", model, () => checkTemplateHoles(model, accept));
    // `"hi ${name}"` is emitted as written (loom.string-dollar-placeholder).
    guard("string-placeholders", model, () => checkStringPlaceholders(model, accept));
    // Top-level functions: block-form rejection + recursion cycle
    // (loom.function-toplevel-block / loom.function-recursive).
    guard("toplevel-functions", model, () => checkTopLevelFunctions(model, accept));
    // `let x: T = e` — the value against the declared type.
    guard("let-annotations", model, () => checkLetAnnotations(model, accept));
    // Every hosted aggregate has its response record written down.
    guard("hosted-records", model, () => checkHostedRecords(model, accept));
    guard("page-links", model, () => checkPageLinks(model, accept));
    guard("api-routes", model, () => checkApiRoutes(model, accept));
    guard("gateway-apps", model, () => checkAppsPrimitive(model, accept));
    guard("page-elements", model, () => checkPageElements(model, accept));
    guard("page-routes", model, () => checkPageRoutes(model, accept));
    guard("state-persist", model, () => checkStatePersist(model, accept));
    // A `Table` over a paged read that shows no pager (loom.table-paged-read).
    guard("unpaged-tables", model, () => checkUnpagedTables(model, accept));
    guard("table-keys", model, () => checkTableKeys(model, accept));
    guard("use-handles", model, () => checkUseHandles(model, accept));
    guard("frames", model, () => checkFrames(model, accept));
    guard("let-rebindings", model, () => checkLetRebindings(model, accept));
    // The `extern` ↔ body pairing on commandHandler / queryHandler
    // (loom.extern-handler-has-body / loom.handler-missing-body).
    guard("handler-bodies", model, () => checkHandlerBodies(model, accept));
    // A gate lives in the declaration header (loom.requires-in-body).
    guard("requires-placement", model, () => checkRequiresPlacement(model, accept));
    // Every callable's `return`s against its declared result type, and the
    // expression checks for the bodies the aggregate statement walk never visits.
    guard("callable-bodies", model, () => checkCallableBodies(model, accept));
    guard("fail-statements", model, () => checkFailStatements(model, accept));
    // `can o.op(args)` names a bound aggregate, its operation and its arguments.
    guard("can-exprs", model, () => checkCanExprs(model, accept));
    // An `A or E` result dropped by a call statement or an unread `let`
    // (loom.unhandled-result).
    guard("unhandled-results", model, () => checkUnhandledResults(model, accept));
    // A port operation is `read` or `effect` (loom.port-op-kind).
    guard("port-op-kinds", model, () => checkPortOperationKinds(model, accept));
    // Unresolved bare-identifier heads (`total := amout`, `let x = amout`):
    // a `NameRef` is not a cross-reference, so an unresolvable head types as
    // `T.unknown` and every downstream gate suppresses on it — the finding-1
    // hole `checkUnknownMemberAccess` only closes for member *suffixes*.
    // Restores the "`unknown` implies already-reported" invariant its
    // siblings assume.  Needs `services` for cross-file / workspace names.
    guard("unknown-name-refs", model, () => checkUnknownNameRefs(model, accept, this.services));
    // Row 510: a declaration of another context is named `Context.Name`.
    guard("claim-type-names", model, () => checkClaimTypeNames(model, accept));
    guard("ui-id-names", model, () => checkUiIdNames(model, accept));
    guard("migration-owner-names", model, () => checkMigrationOwnerNames(model, accept));
    guard("exists-names", model, () => checkExistsNames(model, accept));
    guard("foreign-names", model, () => checkForeignNames(model, accept));
    guard("ui-foreign-types", model, () => checkUiForeignTypes(model, accept));
    // `published`: what a context opens to the others, and what it requires.
    guard("published", model, () => checkPublished(model, accept));
    guard("foreign-internal", model, () => checkForeignInternal(model, accept));
    // `currentTenant` — the operating-scope accessor admits `.tenant`
    // only, and never on a `ui` (no switch gate there).
    guard("current-tenant-surface", model, () => checkTenantContextSurface(model, accept));
    // Primitive conversion expressions (`string(x)`, `money(d)`):
    // restrict to the infallible (source, target) pairs.  Fallible
    // parses (`int("42")`) and narrowing (`int(longValue)`) are
    // deferred until we settle the failure model (`T?` vs throw);
    // an explicit error keeps the surface honest in the meantime.
    guard("primitive-conversions", model, () => checkPrimitiveConversions(model, accept));
    // Criterion declarations + use sites: candidate-type support,
    // body purity, reference cycles, and call arity.
    guard("criteria", model, () => checkCriteria(model, accept));
    // Named policy functions (auth): return-type = bool, use-site arity,
    // reference cycles.  See `src/language/validators/policy-fn.ts`.
    guard("policy-fns", model, () => checkPolicyFns(model, accept));
    // Channel + channelSource: key-field existence and the channel<->storage
    // transport compatibility matrix (channels.md).
    guard("channels", model, () => checkChannels(model, accept));
    // Order-free property blocks (missing / repeated clause) and the one-block
    // comma-consistency warning.
    guard("block-keys", model, () => checkBlockKeys(model, accept));
    // TimerSource cadence: exactly-one-of cron/every, cron range-check, every
    // floor + cron-expressibility (scheduling.md).
    guard("timers", model, () => checkTimers(model, accept));
    // `ignoring` capability-filter bypass written where nothing reads it back
    // — the clause rides `PostfixExpr`, so it parses on ANY
    // expression (`group by o.status ignoring softDeletable`) and is then
    // silently dropped.  See `validators/bypass-placement.ts`.
    guard("bypass-placement", model, () => checkBypassPlacement(model, accept));
    // Natural-key reads (`Repo.getBy(sku: s)`): the named arguments must equal
    // a declared `unique (…)` tuple.  See `validators/repo-key-lookup.ts`.
    guard("repo-key-lookups", model, () => checkRepoKeyLookups(model, accept));
    // The repository verbs' shape rules and the retired-verb cutover
    // (D-REPO-VERBS).  See `validators/repo-verbs.ts`.
    guard("repo-verbs", model, () => checkRepoVerbs(model, accept));
    guard("call-statements", model, () => checkCallStatements(model, accept));
    guard("ui-aggregate-calls", model, () => checkUiAggregateCalls(model, accept));
    // The callable legality table: the grammar's callable fragments
    // accept the whole modifier/clause surface at every site, so an excluded
    // modifier reports WHY (`CALLABLE_SITES`) instead of failing as an
    // unexplained parse error.  See `validators/callable-sites.ts`.
    guard("callable-sites", model, () => checkCallableSites(model, accept));
    guard("part-operations", model, () => checkPartOperations(model, accept));
    guard("rate-limit", model, () => checkRateLimits(model, accept));
    guard("page-macros", model, () => checkPageMacroRecords(model, accept));
    this.checkProject(model, accept, guard);
  }

  /** The per-declaration walk, over the project `model` composes into.
   *
   *  A deployment member written at file top level — in this file or an
   *  imported one — folds into the project's single `system { }`
   *  (implicit-system-composition.md), so it runs through the SAME per-System
   *  check family as a nested sibling.  Each document reports its own nodes
   *  and reads its siblings from every file of the project. */
  private checkProject(model: Model, accept: ValidationAcceptor, guard: Guard): void {
    for (const m of model.members) {
      if (m.$type === "BoundedContext") {
        guard("context", m, () => checkContext(m, accept));
      }
      // A value object at the model root is the one declaration `checkContext`
      // checks that may also stand outside a context.
      if (m.$type === "ValueObject") {
        guard("value-object", m, () => checkValueObject(m, accept));
      }
    }
    // Bare top-level `context` keeps its legacy loose meaning and is checked
    // above, so it is excluded from the fold (folding would double-check it).
    const foldableOf = (root: Model): AstNode[] =>
      root.members.filter((mm) => FOLDABLE_TOP_LEVEL.has(mm.$type));
    const localSystems = model.members.filter(isSystem);
    // One order for every document of the project, so a duplicate is charged
    // to the same file whichever of them is being validated.
    const roots = [model, ...composedRoots(model, this.services)].sort((a, b) => {
      const bySystem = Number(b.members.some(isSystem)) - Number(a.members.some(isSystem));
      return bySystem || documentKey(a).localeCompare(documentKey(b));
    });
    const projectSystems = roots.flatMap((r) => r.members.filter(isSystem));
    const host = projectSystems.length === 1 ? projectSystems[0] : undefined;
    if (host) {
      const own = [...(localSystems[0]?.members ?? []), ...foldableOf(model)];
      if (own.length === 0) return;
      // `user { … }` has no per-declaration check of its own, so it is not
      // foldable here, but `auth` looks for it wherever it is written.
      const composed = [
        ...host.members,
        ...roots.flatMap(foldableOf),
        ...roots.flatMap((r) => r.members.filter(isUserBlock)),
      ];
      this.checkSystem(model, host, own, composed, accept, guard);
      return;
    }
    // No single fold target (itself an error wherever something needs one):
    // each local system is checked alone.
    for (const system of localSystems) {
      const members = [...system.members, ...(localSystems.length === 1 ? foldableOf(model) : [])];
      this.checkSystem(model, system, members, members, accept, guard);
    }
    if (localSystems.length === 1) return;
    for (const m of model.members) {
      if (m.$type !== "Subdomain") continue;
      for (const ctx of m.contexts) guard("context", ctx, () => checkContext(ctx, accept));
    }
  }

  /** One system's checks.  `own` are the members this document declares and
   *  reports on; `composed` is every member of the system across the project,
   *  which the sibling lookups (uniqueness, `user`, registries) read. */
  private checkSystem(
    model: Model,
    system: System,
    own: AstNode[],
    composed: AstNode[],
    accept: ValidationAcceptor,
    guard: Guard,
  ): void {
    const mine = new Set(own);
    const localOnly = reportingOn(model, accept);
    const themeBlocks = own.filter((sm) => sm.$type === "ThemeBlock") as ThemeBlock[];
    if (themeBlocks.length > 1) {
      for (const tb of themeBlocks.slice(1)) {
        accept(
          "error",
          diagMessage("loom.duplicate-theme-block#system-scope", { name: system.name }),
          { node: tb, code: "loom.duplicate-theme-block" },
        );
      }
    }
    for (const tb of themeBlocks) guard("theme", tb, () => checkTheme(tb, accept));
    // i18n block: at most one per system, and its source tag must be a
    // canonicalizable BCP-47 language tag.
    const i18nBlocks = own.filter((sm) => sm.$type === "I18nBlock") as I18nBlock[];
    for (const ib of i18nBlocks.slice(1)) {
      accept("error", diagMessage("loom.i18n-duplicate", { name: system.name }), {
        node: ib,
        code: "loom.i18n-duplicate",
      });
    }
    for (const ib of i18nBlocks) guard("i18n-block", ib, () => checkI18nBlock(ib, accept));
    // Auth block (D-AUTH-OIDC).  At most one `auth { … }` per
    // system; flag the extras, semantic-check the first.
    const deployables = composed.filter((sm) => sm.$type === "Deployable");
    const authBlocks = composed.filter((sm) => sm.$type === "AuthBlock") as AuthBlock[];
    if (authBlocks.length > 1) {
      for (const ab of authBlocks.slice(1)) {
        if (!mine.has(ab)) continue;
        accept("error", diagMessage("loom.duplicate-auth-block", { name: system.name }), {
          node: ab,
          code: "loom.duplicate-auth-block",
        });
      }
    }
    for (const ab of authBlocks) {
      if (!mine.has(ab)) continue;
      guard("auth-block", ab, () =>
        checkAuthBlock(ab, { members: composed as System["members"] }, accept),
      );
    }
    if (authBlocks.length === 0 && composed.some(isUserBlock)) {
      for (const d of deployables as Deployable[]) {
        if (d.auth !== "required" || !mine.has(d)) continue;
        accept(
          "error",
          diagMessage("loom.auth-block-required", { name: d.name, system: system.name }),
          { node: d, property: "auth", code: "loom.auth-block-required" },
        );
      }
    }
    // Tenancy declaration (multi-tenancy).  Duplicate +
    // claim-exists checks; the registry/stance checks need the merged
    // multi-file IR and live in the phase-⑦ tenancy checks.
    guard("tenancy-decls", system, () =>
      checkTenancyDecls({ name: system.name, members: composed as System["members"] }, localOnly),
    );
    // Page metamodel.  Collect ui blocks first so per-
    // ui checks can see siblings (name uniqueness across uis), and
    // so per-deployable checks can cross-reference the system's
    // ui inventory.
    const uis = composed.filter((sm) => sm.$type === "Ui") as Ui[];
    const uiNamesSeen = new Map<string, Ui>();
    for (const ui of uis) {
      const prior = uiNamesSeen.get(ui.name);
      if (prior) {
        // Rule 1: UI name uniqueness within a system.  Flag the
        // duplicates (not the first declaration).
        localOnly("error", diagMessage("loom.duplicate-ui", { name: ui.name }), {
          node: ui,
          property: "name",
          code: "loom.duplicate-ui",
        });
      } else {
        uiNamesSeen.set(ui.name, ui);
      }
    }

    // Api declaration checks.
    //   - Names unique within the system (`api SalesApi from …` declared twice).
    //   - Source module cross-ref must resolve.
    const apis = composed.filter((sm) => sm.$type === "Api") as Api[];
    const apiNamesSeen = new Map<string, Api>();
    for (const api of apis) {
      const prior = apiNamesSeen.get(api.name);
      if (prior) {
        localOnly("error", diagMessage("loom.duplicate-api", { name: api.name }), {
          node: api,
          property: "name",
          code: "loom.duplicate-api",
        });
      } else {
        apiNamesSeen.set(api.name, api);
      }
      // An api with neither a `has` macro nor a route serves nothing.
      if (mine.has(api) && !api.header && api.routes.length === 0) {
        accept("error", diagMessage("loom.api-no-surface", { name: api.name }), {
          node: api,
          property: "name",
          code: "loom.api-no-surface",
        });
      }
    }
    // Storage declaration checks.
    //   - Names unique within the system.
    //   - Type is a registered sourceType (`checkStorageType`).
    const storages = composed.filter((sm) => sm.$type === "Storage") as Storage[];
    const storageNamesSeen = new Map<string, Storage>();
    for (const s of storages) {
      const prior = storageNamesSeen.get(s.name);
      if (prior) {
        localOnly("error", diagMessage("loom.duplicate-storage", { name: s.name }), {
          node: s,
          property: "name",
          code: "loom.duplicate-storage",
        });
      } else {
        storageNamesSeen.set(s.name, s);
      }
      if (mine.has(s)) guard("storage", s, () => checkStorageType(s, accept));
    }

    // Resource declaration checks.
    //   - Names unique within the system.
    //   - kind ↔ storage.type compatibility (e.g. kind: cache
    //     requires redis or inMemory).
    //   - per-kind config knobs (ttl, isolation-
    //     Level) match the declared kind.
    //   - storage-shaped knobs (schema, keyPrefix)
    //     match the resolved storage's type.
    // See `src/language/validators/resource.ts`.
    const resources = composed.filter((sm) => sm.$type === "Resource") as Resource[];
    const resourceNamesSeen = new Map<string, Resource>();
    for (const ds of resources) {
      const prior = resourceNamesSeen.get(ds.name);
      if (prior) {
        localOnly("error", diagMessage("loom.duplicate-resource", { name: ds.name }), {
          node: ds,
          property: "name",
          code: "loom.duplicate-resource",
        });
      } else {
        resourceNamesSeen.set(ds.name, ds);
      }
      if (mine.has(ds)) guard("resource", ds, () => checkResource(ds, accept));
    }

    for (const sm of own) {
      if (sm.$type === "Subdomain") {
        for (const ctx of (sm as Subdomain).contexts)
          guard("context", ctx, () => checkContext(ctx, accept));
      } else if (sm.$type === "BoundedContext") {
        guard("context", sm, () => checkContext(sm as BoundedContext, accept));
      } else if (sm.$type === "Deployable") {
        guard("deployable", sm, () =>
          checkDeployable(sm as Deployable, deployables as Deployable[], accept),
        );
      } else if (sm.$type === "Ui") {
        guard("ui", sm, () => checkUi(sm as Ui, system, accept));
      }
    }
  }
}

export function registerValidationChecks(services: DddServices): void {
  const registry = services.validation.ValidationRegistry;
  const validator = services.validation.DddValidator;
  const checks: ValidationChecks<DddAstType> = {
    Model: (model, accept) =>
      inLanguageOf(projectLanguage(model), () => validator.check(model, accept)),
  };
  registry.register(checks, validator);
}
