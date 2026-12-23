import { type AstNode, AstUtils } from "langium";
import { apiCoveredSubdomain } from "../../language/api-subdomain.js";
import { type DeclaredLayout, layoutOfAggregate } from "../../language/binding-layout.js";
import { builtinsFor, contextMembers } from "../../language/builtin-libraries.js";
import { setComposedRoles } from "../../language/catalogue.js";
import { headerCalls } from "../../language/decl-header.js";
import type {
  Aggregate,
  Api,
  Apply,
  BoundedContext,
  Channel,
  ChannelSource,
  ConfigEntry,
  ConnectionSource,
  Create,
  Criterion,
  Deployable,
  Destroy,
  DomainService,
  EntityPart,
  EnumDecl,
  EventDecl,
  Expression,
  FunctionDecl,
  LoadPath,
  Model,
  ObjectLit,
  Operation,
  PayloadDecl,
  Projection,
  ProjectionFill,
  Property,
  Repository,
  Resource,
  Retrieval,
  Route,
  Seed,
  Statement,
  Storage,
  Subdomain,
  System,
  SystemMember,
  TestE2E,
  ThemeBlock,
  TimerSource,
  TypeRef,
  Ui,
  UserBlock,
  ValueObject,
} from "../../language/generated/ast.js";
import {
  isAdapter,
  isAggregate,
  isApi,
  isApply,
  isAuthBlock,
  isBoundedContext,
  isChannel,
  isChannelSource,
  isColumnStep,
  isCommandHandler,
  isComponent,
  isCreate,
  isCriterion,
  isDeployable,
  isDerivedProp,
  isDestroy,
  isDomainService,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isExpectStmt,
  isFunctionDecl,
  isI18nBlock,
  isInvariant,
  isLanguageDecl,
  isMigration,
  isNameRef,
  isObjectLit,
  isOperation,
  isPayloadDecl,
  isPortDecl,
  isProjection,
  isProjectionFill,
  isProperty,
  isQueryHandler,
  isRepository,
  isRequirement,
  isResource,
  isRetrieval,
  isRolesBlock,
  isSeed,
  isServicePrincipal,
  isSolution,
  isSqlStep,
  isStorage,
  isSubdomain,
  isSystem,
  isTestAdvance,
  isTestBlock,
  isTestCase,
  isTestE2E,
  isTestFailSend,
  isTestOrgContext,
  isTestPrincipal,
  isThemeBlock,
  isUi,
  isUnique,
  isUserBlock,
  isValueObject,
  isWorkflow,
  type TestBlock,
} from "../../language/generated/ast.js";
import { lowerLanguage } from "../../language/language-terms.js";
import { buildModelTextIndex } from "../../language/model-text.js";
import { isSettleLine, isSettleMatch } from "../../language/settle-line.js";
import { stdFunctions } from "../../language/stdlib.js";
import { menuValue } from "../../language/validators/value-menus.js";
import { descriptorFor } from "../../platform/metadata.js";
import { builtinAggregate } from "../../util/builtin-aggregates.js";
import { CAPABILITIES_TAG } from "../../util/capability-tag.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { parseDurationMs } from "../../util/timer.js";
import { enrichContext } from "../enrich/enrichments.js";
import type {
  AggregateIR,
  ApiIR,
  AuthIR,
  BackfillIntentIR,
  BoundedContextIR,
  ChannelIR,
  ChannelSourceIR,
  CommandHandlerIR,
  ComponentIR,
  ConfigEntryIR,
  ConnectionSourceIR,
  CriterionIR,
  DataSourceIR,
  DataSourceKind,
  DeployableIR,
  DomainServiceIR,
  EntityPartIR,
  EnumIR,
  EnumValueRenameIntentIR,
  EventIR,
  ExprIR,
  FieldIR,
  I18nIR,
  LanguageTermIR,
  LoadPlanIR,
  LoadSegmentIR,
  PayloadIR,
  PermissionDeclIR,
  PortIR,
  ProjectionFillIntentIR,
  ProjectionIR,
  QueryHandlerIR,
  RawLoomModel,
  RenameIntentIR,
  RepositoryIR,
  RequirementIR,
  RetrievalIR,
  RoleDeclIR,
  RouteBindIR,
  RouteIR,
  RouteNamedSource,
  RouteReplyIR,
  SeedIR,
  SeedRowIR,
  ServicePrincipalIR,
  SolutionIR,
  SortTermIR,
  SqlStepIR,
  StorageIR,
  StorageKind,
  SubdomainIR,
  SystemIR,
  TableRenameIntentIR,
  TenancyIR,
  TestCaseIR,
  TestE2EIR,
  TestStmtIR,
  ThemeIR,
  TimerSourceIR,
  UserIR,
  ValueObjectIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { DEFAULT_SOURCE_LOCALE, lit } from "../types/loom-ir.js";
import { macroNameOf } from "../types/origin.js";
import {
  type ApiOperationIR,
  deriveContextOperations,
  operationCallName,
  routeSlot,
} from "../util/api-surface.js";
import { emitsRestCreate } from "../util/canonical-lifecycle.js";
import { classifyPage, type PageKind, type PageNameCtx } from "../util/page-kind.js";
import { type RouteOperation, routeOperationsOf } from "../util/route-operations.js";
import { verifyLoweredModel } from "../verify/verify-lowered.js";
import { lowerAuth } from "./lower-auth.js";
import type { ContextLevelCapabilities } from "./lower-capabilities.js";
import {
  collectCapabilities,
  collectContextLevelCapabilities,
  collectFilters,
  collectObservers,
  collectSavePreconditions,
  collectStamps,
  EMPTY_CONTEXT_CAPABILITIES,
} from "./lower-capabilities.js";
import { lowerDeployable } from "./lower-deployment.js";
import { lowerDomainService } from "./lower-domain-service.js";
import {
  collectUnresolvedTypes,
  criterionRefOf,
  lowerExpr,
  lowerExprInContext,
  setAmbientEnumIndex,
  setModelTextIndex,
  setTopLevelFnIndex,
} from "./lower-expr.js";
import {
  lowerApply,
  lowerContainments,
  lowerCreate,
  lowerDerived,
  lowerDestroy,
  lowerEntityPart,
  lowerField,
  lowerFunction,
  lowerInvariant,
  lowerOperation,
  lowerPropertyChecks,
  lowerUnique,
  valueProperties,
} from "./lower-members.js";
import { lowerRoles, subdomainPermissions } from "./lower-permissions.js";
import { lowerPolicyRules } from "./lower-policy.js";
import { lowerAdapter, lowerPort } from "./lower-port.js";
import { lowerProjection } from "./lower-projection.js";
import { lowerRequirement, lowerSolution, lowerTestCase } from "./lower-requirements.js";
import { lowerStatement } from "./lower-stmt.js";
import {
  collectSubjectTests,
  expectStmtIR,
  indexHoistedTests,
  lowerTestAdvance,
  lowerTestFailSend,
  lowerTestOrgContext,
  lowerTestPrincipal,
} from "./lower-test.js";
import {
  cstText,
  type Env,
  findValueObjectByName,
  inAggregate,
  inValueObject,
  lowerAtom,
  lowerCandidate,
  lowerType,
  newEnv,
  setAmbientDeclIndex,
  withLocal,
} from "./lower-types.js";
import { lowerComponent, lowerUi } from "./lower-ui.js";
import { lowerCommandHandler, lowerQueryHandler, lowerWorkflow } from "./lower-workflow.js";
import { originFor } from "./origin.js";
import { buildExpandContext, type WalkerExpandContext } from "./walker-primitive-expander.js";
// ---------------------------------------------------------------------------
// Lowering — structure layer.
//
// Walks the AST top-down (Model → System → Module → Context →
// Aggregate / Part / VO / Event / Repository → members) producing
// IR shapes.  Expression / statement / type-inference machinery
// lives in `lower-expr.ts`; this file only deals with the
// hierarchical IR built around those expressions.
// ---------------------------------------------------------------------------

export function lowerModel(model: Model): RawLoomModel {
  // Single-document lowering = a one-element project (composes the file's
  // own `system` with any top-level domain members it declares).
  return lowerProject([model]);
}

/** Lower an entire project — every `.ddd` document in the import graph —
 *  composing the lone `system { }` block (its name + singletons +
 *  deployment) with top-level `subdomain` / `context` declarations from
 *  ANY file into one project system.  See
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/implicit-system-composition.md.
 *
 *  Resolution: exactly one `system` block in the project ⇒ fold every
 *  top-level domain member into it (the user / permission threading in
 *  `lowerSystem` then applies to them).  Zero or many systems ⇒ legacy
 *  behaviour: top-level `context`s stay loose (single-deployable mode);
 *  a stray top-level `subdomain` is a validation error
 *  (`loom.top-level-domain-needs-single-system`), but its contexts are
 *  still lowered loose here so nothing is silently dropped. */
export function lowerProject(models: ReadonlyArray<Model>): RawLoomModel {
  // Every read of an expression the typing pass left unresolved travels with
  // the model, for `validateLoomModel` to refuse it (`loom.unresolved-type`).
  const { result, sites } = collectUnresolvedTypes(() => lowerProjectBody(models));
  // The well-formedness verifier runs on every lowering; what it finds travels
  // with the model for `validateLoomModel` to refuse (`loom.ir-ill-formed`).
  const violations = verifyLoweredModel(result);
  return { ...result, unresolvedTypes: sites, loweringViolations: violations };
}

function lowerProjectBody(models: ReadonlyArray<Model>): RawLoomModel {
  const allMembers = models.flatMap((m) => m.members);
  // Index the project-global ambient root-level enums (value name → enum
  // name) so a bare enum-value reference (`priority: Normal`) resolves to
  // its qualified const even when the enum is declared in a sibling kernel
  // file.  Installed before any body is lowered; first declaration wins on
  // a cross-enum value-name collision (the validator owns the ambiguity).
  // See `setAmbientEnumIndex` in lower-expr.ts.
  // Index hoisted `test … for <Agg>` blocks (context/root) by home aggregate,
  // before any aggregate is lowered.  Reset per project so a re-run doesn't
  // leak the previous project's tests.
  indexHoistedTests(models);
  const ambientEnumIndex = new Map<string, string[]>();
  for (const m of allMembers) {
    if (!isEnumDecl(m)) continue;
    for (const v of m.values) {
      const owners = ambientEnumIndex.get(v.name);
      if (!owners) ambientEnumIndex.set(v.name, [m.name]);
      else if (!owners.includes(m.name)) owners.push(m.name);
    }
  }
  setAmbientEnumIndex(ambientEnumIndex);
  setComposedRoles(models);
  setModelTextIndex(buildModelTextIndex(models));
  // Project-global index of TOP-LEVEL (ambient) helper `function`s —
  // declared at file root or inside a `system { }`, visible
  // workspace-wide.  Expression-form functions INLINE at every call site
  // during lowering (`inlineTopLevelFn` in lower-expr.ts), so they need this
  // ambient index rather than an owning aggregate.  First declaration wins on
  // a name collision (the validator owns any ambiguity).  Local functions
  // (aggregate / VO / workflow members) are NOT indexed here — they keep the
  // emitted `this.<fn>` path via `resolveCallKind`.
  const topLevelFnIndex = new Map<string, FunctionDecl>();
  const addTopLevelFn = (m: { $type: string; name?: string }): void => {
    if (isFunctionDecl(m) && !topLevelFnIndex.has(m.name)) topLevelFnIndex.set(m.name, m);
  };
  for (const m of allMembers) {
    addTopLevelFn(m);
    if (isSystem(m)) for (const sm of m.members) addTopLevelFn(sm);
  }
  // Ambient std prelude (stdlib) — merge the built-in functions LAST,
  // and only for names the user did not declare, so a user top-level function
  // of the same name shadows the prelude (`addTopLevelFn` is first-wins).
  for (const [name, fn] of stdFunctions())
    if (!topLevelFnIndex.has(name)) topLevelFnIndex.set(name, fn);
  setTopLevelFnIndex(topLevelFnIndex);
  // Project-global name → decl index for every value object / enum / entity
  // across the import graph (recursing into systems / subdomains / contexts).
  // Backstops the `findXByName` lookups in lower-types so a macro-emitted
  // param type (e.g. a `crud` update field) or a VO literal pointing at a
  // sibling-file shared-kernel decl resolves instead of collapsing to
  // `string` / a `free` call.  First declaration wins on a name collision
  // (the validator owns the ambiguity diagnostic).
  const ambientVOs = new Map<string, ValueObject>();
  const ambientEnums = new Map<string, EnumDecl>();
  const ambientEntities = new Map<string, Aggregate | EntityPart>();
  const ambientDomainServices = new Map<string, DomainService>();
  const ambientProjections = new Map<string, Projection>();
  const indexMembers = (members: readonly AstNode[]): void => {
    for (const m of members) {
      if (isValueObject(m)) {
        if (!ambientVOs.has(m.name)) ambientVOs.set(m.name, m);
      } else if (isEnumDecl(m)) {
        if (!ambientEnums.has(m.name)) ambientEnums.set(m.name, m);
      } else if (isAggregate(m)) {
        if (!ambientEntities.has(m.name)) ambientEntities.set(m.name, m);
      } else if (isDomainService(m)) {
        if (!ambientDomainServices.has(m.name)) ambientDomainServices.set(m.name, m);
      }
      if ("members" in m && Array.isArray((m as { members?: unknown }).members)) {
        indexMembers((m as { members: AstNode[] }).members);
      }
      // A `subdomain` holds its bounded contexts in `contexts`, NOT in
      // `members` — so the `members` recursion above walks straight past
      // every declaration nested in `subdomain > context` and the index is
      // blind to it.  That made the backstop fire only for a context declared
      // DIRECTLY under `system`: the same model wrapped in a `subdomain` (the
      // README's own shape) collapsed a macro-emitted cross-context VO/enum
      // param type to `string` — `crud`'s `update(total: Money)` became
      // `update(total: string)`, which every backend then emitted as a
      // string-to-value-object assignment.
      if ("contexts" in m && Array.isArray((m as { contexts?: unknown }).contexts)) {
        indexMembers((m as { contexts: AstNode[] }).contexts);
      }
    }
  };
  indexMembers(allMembers);
  // A `subdomain`'s children hang off `contexts`, not `members`, so the walk
  // above never reaches a declaration under one — the overwhelmingly common
  // layout, for which the index was therefore EMPTY.  Aggregates are widened
  // here because a PAGE BODY needs them: a page-body read (`Sales.Order.all`)
  // is headed by a ui-local api alias that links to nothing and has no context
  // in scope, so the aggregate it NAMES is the only handle on the read's type
  // (`ofReadResultType`, lower-expr.ts).
  //
  // ONLY aggregates.  Widening the value-object / enum / domainService halves
  // the same way makes a user declaration project-globally SHADOW a same-named
  // page primitive — `valueObject Money` in any context would capture the
  // `Money` walker primitive in every page body, silently, on a model that
  // validated clean before.  That is a name-precedence ruling (which wins in a
  // ui body?), not a lookup fix, and it does not belong to this recursion.
  const indexAggregatesDeep = (nodes: readonly AstNode[]): void => {
    for (const m of nodes) {
      if (isAggregate(m)) {
        if (!ambientEntities.has(m.name)) ambientEntities.set(m.name, m);
      }
      // Projections ride the same recursion, for the same page-body reason
      // (M-T5.33): `QueryView { of: <apiHandle>.<Projection> }` names a
      // declaration no context in scope can resolve, and without it the
      // `data:` lambda binds at the `string` placeholder and every field read
      // off the row types as `string`.  The shadowing objection above does not
      // reach here — this map is never consulted to decide what a bare name in
      // a page body MEANS (see `AmbientDeclIndex.projections`).
      if (isProjection(m)) {
        if (!ambientProjections.has(m.name)) ambientProjections.set(m.name, m);
      }
      for (const key of ["members", "contexts"] as const) {
        const kids: unknown = key in m ? m[key as keyof typeof m] : undefined;
        if (Array.isArray(kids)) indexAggregatesDeep(kids as AstNode[]);
      }
    }
  };
  indexAggregatesDeep(allMembers);
  setAmbientDeclIndex({
    valueObjects: ambientVOs,
    enums: ambientEnums,
    entities: ambientEntities,
    domainServices: ambientDomainServices,
    projections: ambientProjections,
    apiOperations: new Map(),
    apiRouteOperations: new Map(),
  });
  // M-T4.8 structural pre-pass — the operation set of every `api` an
  // api-bound resource targets, so a typed remote call can resolve its
  // RESULT TYPE at the moment it lowers (`let o = orders.getById(id)` must be
  // typed before the next statement's `o.code` lowers).
  //
  // Runs AFTER the ambient decl index is installed (the pre-lowering below
  // resolves cross-document names through it) and BEFORE any body is lowered.
  // `lowerContext` is pure w.r.t. global state, so lowering a target context
  // twice is safe — the pre-pass result is discarded, and only contexts behind
  // a BOUND api pay for it.  A system with no api-bound resource skips this
  // entirely and lowers byte-identically.
  const { operations: apiOperations, routes: apiRouteOperations } =
    preLowerBoundApiOperations(allMembers);
  if (apiOperations.size > 0) {
    setAmbientDeclIndex({
      valueObjects: ambientVOs,
      enums: ambientEnums,
      entities: ambientEntities,
      domainServices: ambientDomainServices,
      projections: ambientProjections,
      apiOperations,
      apiRouteOperations,
    });
  }
  const systemNodes = allMembers.filter(isSystem);
  // Every top-level system-scoped declaration across the import graph —
  // domain (Tier 1: subdomain / context) plus deployment (Tier 2:
  // deployable / storage / resource / ui / theme / user / api / layout /
  // e2e).  These fold into the project's single system.
  const topLevelSystemMembers = allMembers.filter(
    (
      m,
    ): m is
      | Subdomain
      | BoundedContext
      | Deployable
      | Storage
      | Resource
      | ChannelSource
      | Ui
      | ThemeBlock
      | UserBlock
      | Api
      | TestE2E =>
      isSubdomain(m) ||
      isBoundedContext(m) ||
      isDeployable(m) ||
      isStorage(m) ||
      isResource(m) ||
      isChannelSource(m) ||
      isUi(m) ||
      isThemeBlock(m) ||
      isUserBlock(m) ||
      isApi(m) ||
      isTestE2E(m),
  );
  const compose = systemNodes.length === 1;

  const systems: SystemIR[] = [];
  const looseContexts: BoundedContextIR[] = [];
  const rootValueObjects: ValueObjectIR[] = [];
  const rootEnums: EnumIR[] = [];
  const rootPayloads: PayloadIR[] = [];
  const components: ComponentIR[] = [];
  const requirements: RequirementIR[] = [];
  const language: LanguageTermIR[] = [];
  const solutions: SolutionIR[] = [];
  const testCases: TestCaseIR[] = [];
  const renameIntents: RenameIntentIR[] = [];
  const tableRenameIntents: TableRenameIntentIR[] = [];
  const backfillIntents: BackfillIntentIR[] = [];
  const projectionFillIntents: ProjectionFillIntentIR[] = [];
  const sqlMigrationSteps: SqlStepIR[] = [];
  const enumValueRenameIntents: EnumValueRenameIntentIR[] = [];
  // Root-level VOs / enums have no enclosing context — pass an empty
  // env so `lowerValueObject`'s `inValueObject(env, vo)` still works.
  const rootEnv: Env = { locals: new Map() };
  for (const m of allMembers) {
    if (isSystem(m)) {
      systems.push(lowerSystem(m, compose ? topLevelSystemMembers : []));
    } else if (isBoundedContext(m)) {
      // Folded into the single system above when composing; otherwise a
      // legacy loose context (single-deployable mode).
      if (!compose) looseContexts.push(lowerContext(m));
    } else if (isSubdomain(m)) {
      // Folded when composing; otherwise a validation error — still lower
      // its contexts loose so the IR names them.
      if (!compose) for (const c of m.contexts) looseContexts.push(lowerContext(c));
    } else if (isValueObject(m))
      rootValueObjects.push({ ...lowerValueObject(m, rootEnv), systemLevel: true });
    else if (isEnumDecl(m)) rootEnums.push({ ...lowerEnum(m), systemLevel: true });
    else if (isPayloadDecl(m))
      rootPayloads.push({ ...lowerPayload(m, rootEnv), systemLevel: true });
    else if (isComponent(m)) components.push(lowerComponent(m));
    else if (isRequirement(m)) requirements.push(lowerRequirement(m));
    else if (isLanguageDecl(m)) language.push(...lowerLanguage(m));
    else if (isSolution(m)) solutions.push(lowerSolution(m));
    else if (isTestCase(m)) testCases.push(lowerTestCase(m));
    else if (isMigration(m)) {
      // Schema-evolution intents (M-T2.1 renames + M-T2.3 data steps): each
      // step becomes an intent the phase-⑨ migration builder folds into its
      // diff.  A column or backfill step's live aggregate is resolved to its
      // owning bounded context so the builder can pin the module + Postgres
      // schema.  Names stay RAW (the builder snake-cases them exactly as it
      // does aggregate fields / table names).
      m.steps.forEach((step, index) => {
        if (isSqlStep(step)) {
          sqlMigrationSteps.push({
            migration: m.name,
            index,
            sql: step.sql,
            before: step.placement === "before",
            origin: originFor(step),
          });
        } else if (isProjectionFill(step)) {
          projectionFillIntents.push(lowerProjectionFill(m.name, step));
        } else if (isColumnStep(step)) {
          const owner = step.owner.ref;
          if (isEnumDecl(owner)) {
            // Enum value rename (`Status.Draft -> Pending`).  The `=` form on an
            // enum is rejected by the AST validator, so it lowers to nothing.
            if (step.renamedTo !== undefined) {
              const ctx = AstUtils.getContainerOfType(owner, isBoundedContext)?.name;
              enumValueRenameIntents.push({
                migration: m.name,
                index,
                enum: owner.name,
                ...(ctx !== undefined ? { context: ctx } : {}),
                from: step.field,
                to: step.renamedTo,
                origin: originFor(step),
              });
            }
            return;
          }
          const agg = owner;
          const context = AstUtils.getContainerOfType(agg, isBoundedContext)?.name ?? "";
          if (step.value !== undefined) {
            // Backfill (`Agg.field := <expr>`, M-T2.3).  The expression lowers
            // in the aggregate's scope so sibling fields resolve as
            // `this-prop` refs — the SQL renderer's column references.
            backfillIntents.push({
              migration: m.name,
              aggregate: agg?.name ?? step.owner.$refText,
              context,
              field: step.field,
              value: lowerExpr(step.value, {
                ctx: AstUtils.getContainerOfType(agg, isBoundedContext),
                aggregate: agg,
                locals: new Map(),
              }),
              origin: originFor(step),
            });
          } else {
            // Column rename (`Agg.old -> new`, M-T2.1).  `field` is the OLD,
            // now-absent column; `renamedTo` the live one.
            renameIntents.push({
              migration: m.name,
              aggregate: agg?.name ?? step.owner.$refText,
              context,
              from: step.field,
              to: step.renamedTo ?? step.field,
              origin: originFor(step),
            });
          }
        } else {
          // Table step (`Old -> New`, or the qualified move `A.Old -> B.New`).
          // Names stay raw: the target may be declared in another file, so it
          // is resolved on the merged IR (`resolveTableStepTarget`).
          tableRenameIntents.push({
            migration: m.name,
            from: step.fromTable,
            to: step.to,
            ...(step.fromContext !== undefined
              ? { fromContext: step.fromContext, toContext: step.toContext }
              : {}),
            origin: originFor(step),
          });
        }
      });
    }
  }
  return {
    systems,
    contexts: looseContexts,
    rootValueObjects,
    rootEnums,
    rootPayloads,
    components,
    requirements,
    language,
    solutions,
    testCases,
    renameIntents,
    tableRenameIntents,
    backfillIntents,
    projectionFillIntents,
    sqlMigrationSteps,
    enumValueRenameIntents,
    // Filled by `lowerProject` once the body is lowered and verified.
    unresolvedTypes: [],
    loweringViolations: [],
  };
}

/** A projection's initial fill: the clause lowers in the source aggregate's
 *  scope, the alias standing for the row, as a query-time projection's does. */
function lowerProjectionFill(migration: string, step: ProjectionFill): ProjectionFillIntentIR {
  const base = { migration, projection: step.projection, origin: originFor(step) };
  const source = step.source?.ref;
  const ctx = source && AstUtils.getContainerOfType(source, isBoundedContext);
  if (!source || !ctx) return { ...base, word: step.emptyWord ?? "" };
  const env: Env = {
    ...inAggregate({ ctx, locals: new Map() }, source),
    candidateAlias: step.sourceAlias,
  };
  return {
    ...base,
    fill: {
      source: source.name,
      sourceContext: ctx.name,
      ...(step.filter ? { filter: lowerExpr(step.filter, env) } : {}),
      selects: step.selects.map((s) => ({ field: s.field, value: lowerExpr(s.expr, env) })),
    },
  };
}

/** Merge several lowered models — one per `.ddd` document in a
 *  multi-file project — into a single `LoomModel` that the rest of
 *  the pipeline (enrichments, validator, generators) consumes
 *  unchanged.  Used by the CLI's project loader after lowering each
 *  reachable document independently.  Concatenation is structurally
 *  safe because every nested IR node references its source AST and
 *  carries its own resolved cross-references; the merge is just an
 *  in-order union of the top-level slices.  Duplicate-name detection
 *  is left to the validator. */
export function mergeLoomModels(models: RawLoomModel[]): RawLoomModel {
  if (models.length === 1) return models[0]!;
  return {
    systems: models.flatMap((m) => m.systems),
    contexts: models.flatMap((m) => m.contexts),
    rootValueObjects: models.flatMap((m) => m.rootValueObjects),
    rootEnums: models.flatMap((m) => m.rootEnums),
    rootPayloads: models.flatMap((m) => m.rootPayloads),
    components: models.flatMap((m) => m.components),
    requirements: models.flatMap((m) => m.requirements),
    language: models.flatMap((m) => m.language),
    solutions: models.flatMap((m) => m.solutions),
    testCases: models.flatMap((m) => m.testCases),
    renameIntents: models.flatMap((m) => m.renameIntents),
    tableRenameIntents: models.flatMap((m) => m.tableRenameIntents),
    backfillIntents: models.flatMap((m) => m.backfillIntents),
    projectionFillIntents: models.flatMap((m) => m.projectionFillIntents),
    sqlMigrationSteps: models.flatMap((m) => m.sqlMigrationSteps),
    enumValueRenameIntents: models.flatMap((m) => m.enumValueRenameIntents),
    unresolvedTypes: models.flatMap((m) => m.unresolvedTypes),
    loweringViolations: models.flatMap((m) => m.loweringViolations),
  };
}

/** Lower a `system { … }` block.  `extraDomainMembers` are top-level
 *  `subdomain` / `context` declarations from sibling files (the import
 *  graph) that compose into THIS system — see `lowerProject` /
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/implicit-system-composition.md.  They are folded in
 *  alongside `sys.members` so the `user` / `permissions` threading below
 *  applies to them identically to a nested declaration. */
/** A `route`: the `->` form names its handler; the `send` form names the
 *  request record, whose one handler `routeHandler` (`src/ir/plan/
 *  route-handler.ts`) answers.  Phase ⑦ refuses a sent record with no
 *  handler, several, or a workflow `create` catching it, so no emitter meets a
 *  route that reaches nothing. */
function lowerRoute(r: Route): RouteIR {
  const origin = originFor(r);
  const macro = macroNameOf(origin) ? { origin } : {};
  if (r.target) {
    return {
      ...macro,
      method: r.method,
      path: r.path,
      binding: {
        kind: "handler",
        context: r.target.context?.$refText ?? "",
        handler: r.target.handler,
      },
    };
  }
  return {
    ...macro,
    method: r.method,
    path: r.path,
    binding: {
      kind: "send",
      context: r.sends?.context?.$refText ?? "",
      record: r.sends?.record ?? "",
      binds: r.binds.map(
        (b): RouteBindIR =>
          b.rawBody
            ? { field: b.field, source: "raw-body" }
            : { field: b.field, source: b.source as RouteNamedSource, wire: b.wire ?? "" },
      ),
      reply: r.replies.map(
        (b): RouteReplyIR =>
          b.rawBody
            ? { field: b.field, target: "raw-body", mediaType: b.mediaType ?? "" }
            : b.attachment
              ? { field: b.field, target: "attachment" }
              : { field: b.field, target: "header", header: b.header ?? "" },
      ),
    },
  };
}

function lowerSystem(sys: System, extraMembers: ReadonlyArray<SystemMember> = []): SystemIR {
  // `extraMembers` are top-level system-scoped declarations from sibling
  // files (the import graph) that compose into THIS system — subdomains
  // and contexts (Tier 1) plus the deployment shape (Tier 2: deployable /
  // storage / resource / ui / theme / user / api / layout / e2e).  Fold
  // them in alongside `sys.members` so every member-kind pass below treats
  // them identically to a nested declaration.
  const members: ReadonlyArray<SystemMember> =
    extraMembers.length > 0 ? [...sys.members, ...extraMembers] : sys.members;
  // Pre-pass over members: pull the user block out first so every
  // context lowering downstream sees the same shape.  At most one
  // block per system (validator enforces; we take the last one if
  // the parser somehow accepts more).  User fields use a separate
  // grammar rule (`UserField`) so the canonical JWT claim name `id`
  // (otherwise reserved for aggregate identity) is admissible.
  let user: UserIR | undefined;
  let theme: ThemeIR | undefined;
  let i18n: I18nIR = { source: DEFAULT_SOURCE_LOCALE };
  let i18nSeen = false;
  let auth: AuthIR | undefined;
  let tenancy: TenancyIR | undefined;
  const roles: RoleDeclIR[] = [];
  const servicePrincipals: ServicePrincipalIR[] = [];
  for (const m of members) {
    if (isRolesBlock(m)) {
      roles.push(...lowerRoles(m, members));
    } else if (isServicePrincipal(m)) {
      servicePrincipals.push({
        name: m.name,
        role: m.settings.find((st) => st.key === "role")?.value ?? "",
      });
    } else if (isUserBlock(m)) {
      user = {
        fields: m.fields.map(
          (f): FieldIR => ({
            name: f.name,
            type: lowerType(f.type),
            optional: !!f.type?.optional,
          }),
        ),
      };
    } else if (isAuthBlock(m)) {
      // System-level OIDC config (D-AUTH-OIDC).  At most one block per
      // system (validator enforces; last wins if the parser accepts
      // more).  Provider-preset resolution lives in `lowerAuth`.
      auth = lowerAuth(m);
    } else if (isI18nBlock(m)) {
      // At most one block (validator enforces); the first wins.
      if (m.source !== undefined && i18n.source === DEFAULT_SOURCE_LOCALE && !i18nSeen) {
        i18n = { source: m.source };
      }
      i18nSeen = true;
    } else if (isThemeBlock(m)) {
      // Theme props are name/value pairs; we lower into a typed
      // partial.  Validation (known names, hex colours, radius
      // enum, no duplicates) lives in validate.ts so the IR
      // doesn't have to carry a "rejected props" channel.
      theme = lowerTheme(m);
    }
  }
  // The tenancy block of the registry's subdomain names the registry; the
  // claim is the one every claim-source deployable's `tenant: user.<claim>`
  // names (the validator refuses two).
  for (const sub of members.filter(isSubdomain)) {
    for (const block of sub.tenancies) {
      if (!tenancy) {
        tenancy = {
          claimField:
            members
              .filter(isDeployable)
              .map((d) => d.tenant?.claim?.ref?.name ?? d.tenant?.claim?.$refText)
              .find((c): c is string => !!c) ?? "",
          registryName: block.registry?.ref?.name ?? block.registry?.$refText ?? "",
        };
      }
      for (const entry of block.entries) {
        const bound = entry.binding?.name;
        if (bound && (entry.kind === "membership" || entry.kind === "partnership")) {
          tenancy.bindings = { ...tenancy.bindings, [entry.kind]: bound };
        }
        const ttl = entry.binding?.args.find((a) => a.name === "inviteTtl")?.value;
        if (entry.kind === "membership" && ttl?.$type === "MacroArgInt") {
          tenancy.inviteTtlDays = ttl.int;
        }
        const founder = entry.binding?.args.find((a) => a.name === "founderRole")?.value;
        if (entry.kind === "membership" && founder?.$type === "MacroArgRef") {
          tenancy.founderRole = founder.ref;
        }
      }
    }
  }
  if (user && tenancy?.registryName) user.registry = tenancy.registryName;
  const subdomains: SubdomainIR[] = [];
  const deployables: DeployableIR[] = [];
  const e2eBlocks: TestE2E[] = [];
  // Bare `context` declarations directly under a `system` block live in
  // an implicit anonymous subdomain so we can index them like any other.
  const looseContexts: BoundedContextIR[] = [];
  // Fold sibling-file top-level `subdomain` / `context` declarations in
  // with this system's own members.  Only the Subdomain / BoundedContext
  // branches below match them; Deployable / TestE2E / Ui / … stay
  // system-block-only (Tier 1), so iterating the union is safe.
  for (const m of members) {
    if (isSubdomain(m)) {
      const permissions = subdomainPermissions(m);
      subdomains.push({
        name: m.name,
        contexts: m.contexts.map((c) => lowerContext(c, user, permissions, members)),
        permissions,
        ...(m.sensitivity.length > 0
          ? { sensitivityTags: [...new Set(m.sensitivity.flatMap((b) => b.tags))] }
          : {}),
      });
    } else if (isBoundedContext(m)) {
      // Loose contexts under a system don't sit inside a subdomain,
      // so `permissions.X` references inside them stay unresolved
      // (the validator will surface a friendly diagnostic).
      looseContexts.push(lowerContext(m, user, undefined, members));
    } else if (isDeployable(m)) {
      deployables.push(lowerDeployable(m));
    } else if (isTestE2E(m)) {
      e2eBlocks.push(m);
    }
  }
  if (looseContexts.length > 0) {
    subdomains.push({ name: "_default", contexts: looseContexts, permissions: [] });
  }
  // A frontend deployable's `contextNames` inheritance from `targets:` is
  // an enrichment, not a structural lowering — see
  // `src/ir/enrich/enrichments.ts`.
  // E2E test bodies reference the magic `api.<aggregate>.<method>(…)`
  // chain; resolution happens at render time against the target
  // deployable's IR.  The lowering env is minimal — bare-name lookups
  // would mostly be `unknown` anyway because e2e tests don't sit
  // inside a bounded context.  The `user` field carries the system's
  // user block down so that e2e bodies could reference `currentUser`
  // if auth handling is extended in the future; the auth validator
  // doesn't surface diagnostics from e2e because tests aren't user
  // input received by the system at runtime.
  const e2eEnv: Env = { locals: new Map(), user };
  // Test kind comes from the target deployable's platform: a frontend →
  // UI test (Playwright spec via page objects), anything else →
  // api test (vitest+fetch).  This avoids reserving a `'ui'` keyword
  // that would shadow the body's `ui.X.Y(...)` identifiers.
  const e2eTests: TestE2EIR[] = [];
  for (const b of e2eBlocks) {
    const targetName = b.deployable?.ref?.name ?? "";
    const target = deployables.find((d) => d.name === targetName);
    const targetPlatform = target?.platform;
    // Test-kind dispatch.
    //   - `react` / `static` are frontend-only → only `ui` (Playwright).
    //   - `dotnet` / `hono` are backend-only → only `api` (vitest+fetch).
    //   - a fullstack platform (Phoenix) can carry EITHER kind, so the
    //     block's own CALL ROOT decides: a body written against `ui.<agg>.…`
    //     lowers to the Playwright spec, one written against `api.<agg>.…` to
    //     the fetch spec.
    //
    // Emitting BOTH kinds from a fullstack block is never right: the two
    // renderers read DIFFERENT roots (`matchUiCall` wants `ui`, `matchApiCall`
    // wants `api`) and every call in a body has exactly one of them, so the
    // other half would be garbage — `.ui.spec.ts` files calling an undefined
    // `api`, and `.e2e.test.ts` files calling an undefined `ui`.  Not merely
    // cosmetic: a locator matcher (`toHaveText`, legal in a ui body) makes the
    // api renderer throw outright, which would fail `generate system` on a
    // perfectly valid ui block.
    const isFrontendOnly = !!targetPlatform && descriptorFor(targetPlatform).isFrontend;
    const isFullstack = !!targetPlatform && descriptorFor(targetPlatform).facts.fullstack;
    if (isFrontendOnly) {
      e2eTests.push(lowerE2E(b, e2eEnv, "ui"));
    } else if (isFullstack) {
      for (const kind of fullstackE2EKinds(lowerE2E(b, e2eEnv, "api"))) {
        e2eTests.push(lowerE2E(b, e2eEnv, kind));
      }
    } else {
      e2eTests.push(lowerE2E(b, e2eEnv, "api"));
    }
  }
  // Page metamodel.  `ui { ... }` blocks are SystemMembers;
  // lower each into a UiIR and attach to the system.  Order
  // preserves source order so the scaffold expander emits pages in a
  // stable sequence.  Lowering is shallow at this layer: pages,
  // components, scaffolds, and the optional menu block are each turned
  // into their literal IR shape.  Scaffold expansion and body type
  // inference happen in subsequent passes.
  // Thread the system user shape so a page's `requires` gate (and any other
  // page-scope `currentUser` reference) resolves to a `current-user` ref.
  //
  // …and the PERMISSIONS CATALOGUE with it.  `permissions { … }` is a subdomain
  // member while a `ui` is a system member, so a page gate spelling
  // `currentUser.permissions.contains(permissions.read)` — the exact form
  // `docs/auth.md` documents — had no catalogue in scope, `permissions` stayed
  // an unresolved ref, and `renderGateExpr` threw a raw Node stack trace out of
  // `ddd generate` on a model that had just validated `0 error(s), 0 warning(s)`
  // (F-011).  A ui is not scoped to one subdomain, so the catalogue is the
  // system-wide union; a bare name declared by TWO subdomains with different
  // runtime strings is genuinely ambiguous from a ui, so it is DROPPED rather
  // than resolved to whichever came first — an ambiguous gate must not silently
  // become one subdomain's permission.
  const uiPermissions = dedupePermissionsForUi(subdomains.flatMap((s) => s.permissions));
  const uis = members
    .filter((m): m is Ui => m.$type === "Ui")
    .map((u) => lowerUi(u, user, uiPermissions));
  // Api declarations — system-level peers to module / ui / deployable.
  const apis = members
    .filter((m): m is Api => m.$type === "Api")
    .map((a): ApiIR => {
      // A `httpStatus` line names either an error record or a command record
      // one of the api's routes sends; the two maps are read by different
      // consumers (error translation vs. the route's success answer).
      const sent = new Set((a.routes ?? []).flatMap((r) => (r.sends ? [r.sends.record] : [])));
      const entries = (a.statuses ?? []).map((s) => [s.error, s.code] as const);
      return {
        name: a.name,
        sourceModule: scaffoldApiSubdomain(a),
        urlStyle: a.urlStyle === "resource" ? "resource" : "literal",
        errorStatuses: Object.fromEntries(entries.filter(([n]) => !sent.has(n))),
        routeStatuses: Object.fromEntries(entries.filter(([n]) => sent.has(n))),
        routes: (a.routes ?? []).map(lowerRoute),
      };
    });
  const storages = members
    .filter((m): m is Storage => m.$type === "Storage")
    .map(
      (s): StorageIR => ({
        name: s.name,
        type: s.type as StorageKind,
        ...(s.instance ? { instance: s.instance } : {}),
        ...(s.connection ? { connection: lowerConnectionSource(s.connection) } : {}),
        config: s.config.map(lowerConfigEntry),
      }),
    );
  const dataSources = members
    // A resource of an unknown kind is already an error; it binds nothing.
    .filter((m): m is Resource => m.$type === "Resource" && menuValue(m, "kind") !== undefined)
    .map((d): DataSourceIR => {
      // `use:` binds a physical `storage` OR an in-system `api` (M-T4.8).
      // Discriminate here rather than writing the ref name into
      // `storageName` for both — a storage lookup keyed by an api's name
      // resolves to nothing, which every downstream consumer would read as
      // "no storage configured" instead of "bound to a sibling service".
      const useRef = d.use?.ref;
      const apiTarget = useRef !== undefined && isApi(useRef) ? useRef : undefined;
      return {
        name: d.name,
        origin: originFor(d),
        contextName: d.context?.ref?.name ?? "",
        kind: menuValue(d, "kind") as DataSourceKind,
        storageName: apiTarget ? "" : (useRef?.name ?? ""),
        ...(apiTarget ? { apiName: apiTarget.name } : {}),
        ...(d.schema ? { schema: d.schema } : {}),
        ...(d.tablePrefix ? { tablePrefix: d.tablePrefix } : {}),
        ...(d.keyPrefix ? { keyPrefix: d.keyPrefix } : {}),
        ...(d.ttl ? { ttl: Math.max(1, Math.round(parseDurationMs(d.ttl) / 1000)) } : {}),
        ...(menuValue(d, "isolationLevel")
          ? {
              isolationLevel: d.isolationLevel as DataSourceIR["isolationLevel"],
            }
          : {}),
        ...(d.readonly ? { readonly: true } : {}),
        ...(d.shapes.length === 0
          ? {}
          : {
              shapes: Object.fromEntries(
                d.shapes.flatMap((e) => (menuValue(e, "shape") ? [[e.aggregate, e.shape]] : [])),
              ) as NonNullable<DataSourceIR["shapes"]>,
            }),
        ...(d.layouts.length === 0
          ? {}
          : {
              inheritanceLayouts: Object.fromEntries(
                d.layouts.flatMap((e) => (menuValue(e, "layout") ? [[e.aggregate, e.layout]] : [])),
              ) as NonNullable<DataSourceIR["inheritanceLayouts"]>,
            }),
        manualIndexes: d.indexes.map((spec) => ({
          entity: spec.entity,
          columns: [...spec.columns],
        })),
        config: d.config.map(lowerConfigEntry),
      };
    });
  const channelSources = members
    .filter((m): m is ChannelSource => m.$type === "ChannelSource")
    .map(
      (cs): ChannelSourceIR => ({
        name: cs.name,
        channelName: cs.channel?.ref?.name ?? cs.channel?.$refText ?? "",
        storageName: cs.use?.ref?.name ?? "",
      }),
    );
  // TimerSource — time as an event source (scheduling.md, M-T4.1).  Resolve the
  // `for:` event to its declaring context (for owner derivation) and normalise
  // the cadence to the discriminated `TimerCadenceIR`.  A malformed `every:`
  // (rejected by `loom.timer-cadence`) lowers to `everyMs: 0`; validation, not
  // lowering, is where the user learns of it.
  const timerSources = members
    .filter((m): m is TimerSource => m.$type === "TimerSource")
    .map(
      (ts): TimerSourceIR => ({
        name: ts.name,
        event: ts.event?.ref?.name ?? "",
        context: ts.event?.ref
          ? (AstUtils.getContainerOfType(ts.event.ref, isBoundedContext)?.name ?? "")
          : "",
        cadence: ts.cron
          ? { kind: "cron", cron: ts.cron }
          : { kind: "every", everyMs: parseDurationMs(ts.every ?? "") },
        ...(ts.timezone ? { timezone: ts.timezone } : {}),
        ...(ts.overlap ? { overlap: true } : {}),
      }),
    );
  const adapters = members.filter(isAdapter).map((a) => lowerAdapter(a, { locals: new Map() }));
  const built: SystemIR = {
    name: sys.name,
    subdomains,
    deployables,
    e2eTests,
    user,
    ...(roles.length > 0 ? { roles } : {}),
    ...(servicePrincipals.length > 0 ? { servicePrincipals } : {}),
    auth,
    tenancy,
    theme,
    i18n,
    uis,
    apis,
    storages,
    dataSources,
    channelSources,
    timerSources,
    ...(adapters.length > 0 ? { adapters } : {}),
  };
  // Scaffold post-passes.  A page's kind (`<Agg>` list/new/detail, `<Wf>`
  // form/instances, `<View>`, the singleton dashboards, or `custom`) is derived
  // on demand from its role-scoped name + area via `classifyPage` — there is no
  // stamped `origin`.  These passes drop the create surface for
  // non-constructible aggregates and apply per-page side effects (emit path,
  // auto-`id` param for detail pages).  Every scaffold page — dashboards
  // included — carries its full body from the macro, so no pass expands inline
  // sentinels.
  dropNonConstructibleNewPages(built);
  stripNonConstructibleListCreate(built);
  applyPageSideEffects(built);
  return built;
}

/** A page's classification context for the given ui — the served aggregate /
 *  workflow names `classifyPage` matches role-scoped page names against. */
function nameCtxOf(ctx: WalkerExpandContext): PageNameCtx {
  return {
    aggregateNames: [...ctx.aggregatesByName.keys()],
    workflowNames: [...ctx.workflowsByName.keys()],
  };
}

/** Drop the scaffolded `<Agg>New` page for an aggregate with no REST create
 *  surface (`!emitsRestCreate` — no canonical `create`, or no creation event
 *  for an ES aggregate).  The backends emit no POST route for such an
 *  aggregate, so a scaffolded create form would submit to a route that
 *  doesn't exist; the matching list "New" button is suppressed in the list
 *  scaffolder.  Removing the page here (before the origin / expand passes)
 *  also drops it from the router and menu, which derive from `ui.pages` at
 *  emit time. */
function dropNonConstructibleNewPages(sys: SystemIR): void {
  for (const ui of sys.uis) {
    const ctx = buildExpandContext(sys, ui);
    const nameCtx = nameCtxOf(ctx);
    ui.pages = ui.pages.filter((page) => {
      const kind = classifyPage(page, nameCtx);
      if (kind.kind !== "aggregate-new") return true;
      const agg = ctx.aggregatesByName.get(kind.aggregateName);
      return !agg || emitsRestCreate(agg);
    });
  }
}

/** Suppress the list "New <agg>" button for an aggregate with no REST create
 *  surface — the backends emit no POST route, so the create surface must not
 *  appear.  The macro-emitted list body always carries the button, so we
 *  strip it here, where the create fact (`emitsRestCreate`) is available.
 *  Mirrors `dropNonConstructibleNewPages`, which drops the matching `New`
 *  page. */
function stripNonConstructibleListCreate(sys: SystemIR): void {
  for (const ui of sys.uis) {
    const ctx = buildExpandContext(sys, ui);
    const nameCtx = nameCtxOf(ctx);
    for (const page of ui.pages) {
      const kind = classifyPage(page, nameCtx);
      if (kind.kind !== "aggregate-list" || !page.body) continue;
      const agg = ctx.aggregatesByName.get(kind.aggregateName);
      if (!agg || emitsRestCreate(agg)) continue;
      page.body = stripCreateButton(page.body, `${routeSegmentFor(agg.name)}-list-create`);
    }
  }
}

/** Remove any `Button(…, testid: <testid>)` call node from `e`'s subtree
 *  (the scaffolded list's "New" button), keeping `args`/`argNames` aligned. */
function stripCreateButton(e: ExprIR, testid: string): ExprIR {
  if (e.kind !== "call") return e;
  const keep: number[] = [];
  e.args.forEach((a, i) => {
    if (!isButtonWithTestid(a, testid)) keep.push(i);
  });
  const args = keep.map((i) => stripCreateButton(e.args[i]!, testid));
  const argNames = e.argNames ? keep.map((i) => e.argNames![i]) : e.argNames;
  return { ...e, args, argNames };
}

function isButtonWithTestid(e: ExprIR, testid: string): boolean {
  if (e.kind !== "call" || e.name !== "Button") return false;
  return (e.argNames ?? []).some((n, i) => {
    if (n !== "testid") return false;
    const v = e.args[i];
    return v?.kind === "literal" && v.value === testid;
  });
}

function lowerConfigEntry(entry: ConfigEntry): ConfigEntryIR {
  return { key: entry.key, value: { kind: "string", value: entry.value.value } };
}

function lowerConnectionSource(node: ConnectionSource): ConnectionSourceIR {
  switch (node.$type) {
    case "ServiceConnectionSource":
      return { kind: "service", service: node.service };
    case "EnvConnectionSource":
      return { kind: "env", env: node.env };
    case "SecretConnectionSource":
      return { kind: "secret", secret: node.secret };
    case "LiteralConnectionSource":
      return { kind: "literal", literal: node.literal };
  }
}

/** Per-page side effects driven by the page's derived kind: compute the
 *  conventional emit path and synthesise the `id` route param on
 *  aggregate-/instance-detail pages. */
function applyPageSideEffects(sys: SystemIR): void {
  for (const ui of sys.uis) {
    const ctx = buildExpandContext(sys, ui);
    const nameCtx = nameCtxOf(ctx);
    for (const page of ui.pages) {
      const kind = classifyPage(page, nameCtx);
      if (kind.kind === "custom") continue;
      // `area` is authoritative for file placement: a page declared
      // inside an `area { … }` block already had its `emitPath` set from the
      // area containment path in `lowerUi` (`src/pages/orders/list.tsx`).  Only
      // fall back to the conventional path for area-less scaffold pages (the
      // Home / Workflows index singletons, workflow pages).
      if (!page.area || page.area.length === 0) {
        page.emitPath = conventionalEmitPath(kind, ctx);
      }
      // Detail page bodies reference `id` as a route param
      // (`api.Order.byId(id)`).  Scaffold emits the detail page with
      // route `/<plural>/:id` but no declarative `params` block, so
      // synthesise the typed param here for the walker to consume
      // when it emits `useParams<{id: string}>()`.
      if (
        (kind.kind === "aggregate-detail" || kind.kind === "workflow-instance-detail") &&
        !page.params.some((p) => p.name === "id")
      ) {
        page.params.push({
          name: "id",
          type: { kind: "primitive", name: "string" },
        });
      }
    }
  }
}

function conventionalEmitPath(kind: PageKind, ctx: WalkerExpandContext): string | undefined {
  if (
    kind.kind === "aggregate-list" ||
    kind.kind === "aggregate-new" ||
    kind.kind === "aggregate-detail"
  ) {
    const agg = ctx.aggregatesByName.get(kind.aggregateName);
    if (!agg) return undefined;
    const slug = routeSegmentFor(agg.name);
    const file =
      kind.kind === "aggregate-list" ? "list" : kind.kind === "aggregate-new" ? "new" : "detail";
    return `src/pages/${slug}/${file}.tsx`;
  }
  if (kind.kind === "workflow-form") {
    const wf = ctx.workflowsByName.get(kind.workflowName);
    if (!wf) return undefined;
    return `src/pages/workflows/${snakeOnly(wf.name)}.tsx`;
  }
  if (kind.kind === "workflow-instances-list" || kind.kind === "workflow-instance-detail") {
    const wf = ctx.workflowsByName.get(kind.workflowName);
    if (!wf) return undefined;
    const file = kind.kind === "workflow-instances-list" ? "instances" : "instance_detail";
    return `src/pages/workflows/${snakeOnly(wf.name)}/${file}.tsx`;
  }
  if (kind.kind === "home") return "src/pages/home.tsx";
  if (kind.kind === "workflows-index") return "src/pages/workflows/index.tsx";
  // `custom` pages emit at the default `src/pages/<page-snake>.tsx`
  // path — return undefined so the page-emitter falls back to its
  // default.
  return undefined;
}

function snakeOnly(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function lowerTheme(block: ThemeBlock): ThemeIR {
  const out: ThemeIR = {};
  for (const p of block.props) {
    const value = p.value;
    switch (p.name) {
      case "primary":
        out.primary = value;
        break;
      case "secondary":
        out.secondary = value;
        break;
      case "accent":
        out.accent = value;
        break;
      case "success":
        out.success = value;
        break;
      case "warning":
        out.warning = value;
        break;
      case "error":
        out.error = value;
        break;
      case "neutral":
        out.neutral = value;
        break;
      case "radius":
        if (
          value === "none" ||
          value === "sm" ||
          value === "md" ||
          value === "lg" ||
          value === "xl"
        ) {
          out.radius = value;
        }
        break;
      case "fontFamily":
        out.fontFamily = value;
        break;
      case "fontFamilyMono":
        out.fontFamilyMono = value;
        break;
      case "colorScheme":
        if (value === "light" || value === "dark" || value === "auto") {
          out.colorScheme = value;
        }
        break;
      // Unknown property names land in the validator's reject path;
      // we silently drop them here so the IR shape stays clean.
    }
  }
  return out;
}

/** Which spec kind(s) a `test e2e` block against a FULLSTACK deployable
 *  (`platform: elixir`) lowers to, decided by the call root its body uses.
 *
 *  `ui.<agg>.create(…)` is the Playwright/page-object surface, `api.<agg>
 *  .create(…)` the fetch surface; the two renderers each recognise only their
 *  own root, so a body belongs to exactly one of them. A body that names
 *  neither (or, pathologically, both) is left to emit both kinds — the
 *  pre-existing behaviour, and the only answer that cannot silently drop a
 *  test the author wrote. */
function fullstackE2EKinds(lowered: TestE2EIR): ("api" | "ui")[] {
  const roots = new Set<string>();
  const visitExpr = (e: ExprIR | undefined): void => {
    if (!e) return;
    if (e.kind === "ref" && (e.name === "ui" || e.name === "api")) roots.add(e.name);
    for (const child of exprChildren(e)) visitExpr(child);
  };
  for (const s of lowered.statements) {
    if (s.kind === "expect" || s.kind === "expect-throws" || s.kind === "let") visitExpr(s.expr);
    else if (s.kind === "expression") visitExpr(s.expr);
    else if (s.kind === "call") for (const a of s.args) visitExpr(a);
  }
  if (roots.has("ui") && !roots.has("api")) return ["ui"];
  if (roots.has("api") && !roots.has("ui")) return ["api"];
  return ["ui", "api"];
}

/** Every sub-expression of `e`, for the root scan above. Deliberately a plain
 *  structural walk rather than a shared visitor: it needs no types, no
 *  ordering and no completeness beyond "reaches every `ref`". */
function exprChildren(e: ExprIR): (ExprIR | undefined)[] {
  switch (e.kind) {
    case "method-call":
      return [e.receiver, ...e.args];
    case "member":
      return [e.receiver];
    case "binary":
      return [e.left, e.right];
    case "ternary":
      return [e.cond, e.then, e.otherwise];
    case "coalesce":
      return [e.left, e.fallback];
    case "unary":
      return [e.operand];
    case "paren":
      return [e.inner];
    case "call":
      return e.args;
    case "new":
    case "object":
      return e.fields.map((f) => f.value);
    case "list":
      return e.elements;
    case "lambda":
      return [e.body];
    case "convert":
      return [e.value];
    case "duration":
      return [e.amount];
    case "i18nFormat":
      return [e.inner];
    case "match":
      return [...e.arms.flatMap((a) => [a.cond, a.value]), e.otherwise];
    default:
      return [];
  }
}

function lowerE2E(block: TestE2E, env: Env, kind: "api" | "ui"): TestE2EIR {
  const principal = lowerTestPrincipal(block.principal);
  const inner = block.body;
  let curEnv = env;
  const statements: TestStmtIR[] = [];
  for (const s of inner) {
    if (isExpectStmt(s) && isSettleMatch(s.expr, "toPark")) {
      // Read off the syntax: `settle` names no value to type.
      statements.push({ kind: "expect-park" });
    } else if (isExpectStmt(s)) {
      statements.push(expectStmtIR(lowerExpr(s.expr, curEnv), cstText(s.expr), originFor(s)));
    } else if (isSettleLine(s)) {
      statements.push({ kind: "settle" });
    } else if (isTestFailSend(s)) {
      statements.push(lowerTestFailSend(s));
    } else if (isTestOrgContext(s)) {
      statements.push(lowerTestOrgContext(s));
    } else if (isTestAdvance(s)) {
      statements.push(lowerTestAdvance(s));
    } else if (isTestPrincipal(s)) {
      statements.push({ kind: "principal", principal: lowerTestPrincipal(s)! });
    } else {
      // `expect` and `as { … }` are filtered above; the remaining shapes are
      // exactly `Statement`.
      const r = lowerStatement(s as Statement, curEnv);
      statements.push(r.stmt);
      curEnv = r.envAfter;
    }
  }
  return {
    name: block.name,
    kind,
    deployableName: block.deployable?.ref?.name ?? "",
    statements,
    verifiesTestCase: block.verifies?.ref?.name,
    ...(principal ? { principal } : {}),
  };
}

/** M-T4.8 — operation sets for the apis that some `resource { kind: api,
 *  use: <Api> }` binds, keyed by api name.
 *
 *  Why a pre-pass at all: `deriveContextOperations` needs a lowered
 *  `BoundedContextIR`, but a typed remote call needs its result type DURING
 *  lowering — the callee may be lowered after the caller (or never, if it lives
 *  in another deployable's context), so there is no ordering that makes the
 *  single pass sufficient.  Pre-lowering the few target contexts is the cheap
 *  fix: `lowerContext` is pure, the IR here is thrown away, and only contexts
 *  behind a bound api are touched.
 *
 *  Returns an empty map when nothing binds an api — the gate that keeps every
 *  existing system on the original single-pass path. */
function preLowerBoundApiOperations(allMembers: readonly AstNode[]): {
  operations: Map<string, readonly ApiOperationIR[]>;
  routes: Map<string, readonly RouteOperation[]>;
} {
  const out = new Map<string, readonly ApiOperationIR[]>();
  const routeOps = new Map<string, readonly RouteOperation[]>();
  // Which apis are actually BOUND by a resource — not every api in the model.
  // An api nobody calls costs nothing.
  const boundApis = new Map<string, Api>();
  const apiDecls = new Map<string, Api>();
  const collectApis = (members: readonly AstNode[]): void => {
    for (const m of members) {
      if (isApi(m)) apiDecls.set(m.name, m);
      if ("members" in m && Array.isArray((m as { members?: unknown }).members))
        collectApis((m as { members: AstNode[] }).members);
    }
  };
  collectApis(allMembers);
  const visit = (members: readonly AstNode[]): void => {
    for (const m of members) {
      if (isResource(m) && m.kind === "api") {
        const target = m.use?.ref;
        if (target && isApi(target) && !boundApis.has(target.name)) {
          boundApis.set(target.name, target);
        }
      }
      // An api a ui page names as a call receiver (`SalesApi.shipOrder(…)`),
      // in an expression or at the head of a statement.
      // The source text finds a call at the head of a statement; the AST walk
      // finds the calls on pages a macro wrote (`has pages(of: [SalesApi])`),
      // which have no source text of their own.
      if (isUi(m)) {
        const text = m.$cstNode?.text ?? "";
        for (const api of apiDecls.values()) {
          if (!boundApis.has(api.name) && new RegExp(`\\b${api.name}\\s*\\.`).test(text)) {
            boundApis.set(api.name, api);
          }
        }
        for (const n of AstUtils.streamAllContents(m)) {
          const api = isNameRef(n) ? apiDecls.get(n.name) : undefined;
          if (api && !boundApis.has(api.name)) boundApis.set(api.name, api);
        }
      }
      if ("members" in m && Array.isArray((m as { members?: unknown }).members)) {
        visit((m as { members: AstNode[] }).members);
      }
    }
  };
  visit(allMembers);
  if (boundApis.size === 0) return { operations: out, routes: routeOps };

  for (const [name, api] of boundApis) {
    const contexts = boundApiContexts(api, allMembers);
    if (contexts.length === 0) continue;
    const ops: ApiOperationIR[] = [];
    const enrichedContexts: BoundedContextIR[] = [];
    for (const ctx of contexts) {
      // ENRICHED, not merely lowered.  This index is what the `remote-api-op`
      // resolver consults, and the client emitters derive their method set from
      // the enriched IR — so deriving here from an un-enriched context makes the
      // two halves disagree by exactly the enrichment-derived operations.
      //
      // Concretely: auto-`findAll` is an ENRICHMENT, so the un-enriched set had
      // 5 operations where the emitters saw 6.  Every backend shipped an
      // `allOrder` client method that no `.ddd` could call — `orders.listOrders()`
      // was rejected as "not a valid verb for a api resource", because it fell
      // past the typed path into the untyped verb registry.
      //
      // The previous comment here asserted that the derivation "does not read
      // enrichment output, so an un-enriched context is enough".  It does read
      // it (`deriveContextOperations` looks for the `all` find), and that
      // sentence is why the gap went unnoticed.
      //
      // Structural only in the sense that matters: no user shape and no module
      // permissions are threaded in, and `lowerContext`/`enrichContext` are both
      // pure, so the IR built here is discarded safely.
      const enriched = enrichContext(lowerContext(ctx));
      enrichedContexts.push(enriched);
      ops.push(...deriveContextOperations(enriched));
    }
    // An explicit route is named by the handler it reaches.  One at a derived
    // operation's slot under its name is that operation, not a second one; one
    // elsewhere takes the name, because the written route is what the api serves.
    const written = routeOperationsOf((api.routes ?? []).map(lowerRoute), enrichedContexts);
    // Without `routes(of:)` an api serves its written routes and nothing else, so
    // a derived operation is callable only where one of them is that operation.
    const writtenAt = new Set(written.map((o) => `${o.id} ${routeSlot(o.method, o.path)}`));
    const served = apiCoveredSubdomain(api)
      ? ops
      : ops.filter((o) => writtenAt.has(`${operationCallName(o)} ${routeSlot(o.method, o.path)}`));
    const derived = new Map(served.map((o) => [operationCallName(o), o]));
    const explicit = written.filter((o) => {
      const d = derived.get(o.id);
      return !d || routeSlot(d.method, d.path) !== routeSlot(o.method, o.path);
    });
    const taken = new Set(explicit.map((o) => o.id));
    out.set(
      name,
      served.filter((o) => !taken.has(operationCallName(o))),
    );
    if (explicit.length > 0) routeOps.set(name, explicit);
  }
  return { operations: out, routes: routeOps };
}

/** The contexts of the subdomain(s) a bound api serves — the AST twin of
 *  `apiSubdomains` (`src/ir/util/api-scope.ts`): `routes(of: S)` names
 *  one; an api without it is scoped by its own routes' target contexts'
 *  subdomains.
 *  A route a macro synthesised carries an unlinked context reference, so the
 *  context is found by name. */
function boundApiContexts(api: Api, allMembers: readonly AstNode[]): BoundedContext[] {
  const from = apiCoveredSubdomain(api);
  if (from) return [...from.contexts];
  const subdomains: Subdomain[] = [];
  const visit = (members: readonly AstNode[]): void => {
    for (const m of members) {
      if (isSubdomain(m)) subdomains.push(m);
      else if ("members" in m && Array.isArray((m as { members?: unknown }).members))
        visit((m as { members: AstNode[] }).members);
    }
  };
  visit(allMembers);
  const out: BoundedContext[] = [];
  for (const r of api.routes ?? []) {
    const name = (r.target ?? r.sends)?.context?.$refText;
    const sd = subdomains.find((x) => x.contexts.some((c) => c.name === name));
    for (const c of sd?.contexts ?? []) if (!out.includes(c)) out.push(c);
  }
  return out;
}

function lowerContext(
  ctx: BoundedContext,
  user?: UserIR,
  modulePermissions?: PermissionDeclIR[],
  systemMembers?: ReadonlyArray<AstNode>,
): BoundedContextIR {
  // Lowering produces a faithful AST projection only.  Auto-included
  // `findAll`, react `contextNames` inheritance, and wire-shape
  // derivation all live in `enrichLoomModel` (src/ir/enrich/enrichments.ts)
  // which runs after lowering.  `user` (when set) threads the
  // system's user-claim shape into every expression context so the
  // `currentUser` magic identifier resolves to a typed shape.
  // `modulePermissions` (when set) does the same for the
  // `permissions.<name>` magic-identifier resolution; loose contexts
  // not bundled in a module pass undefined.
  // Ambient resource handles in scope for this context:
  // system-level `resource X { for: <thisCtx>, kind, … }` declarations,
  // keyed by name → infra kind.  Workflow bodies resolve `files.put(…)`
  // against this map.  Empty for loose contexts (no enclosing system).
  // `systemMembers` is the COMPOSED member list of the project's system —
  // the `system { }` block plus the deployment members declared at the root
  // of any file — so a root-level `resource` binds exactly as a nested one;
  // without it (the structural pre-pass) the syntactic container is read.
  const resources = new Map<string, DataSourceKind>();
  // Which of those handles is an in-system api binding (M-T4.8) — the subset
  // whose `.op(...)` calls resolve against a served api's operation set rather
  // than the closed per-kind verb registry.
  const resourceApis = new Map<string, string>();
  const members = systemMembers ?? AstUtils.getContainerOfType(ctx, isSystem)?.members ?? [];
  for (const m of members) {
    if (isResource(m) && m.context?.ref === ctx && m.kind) {
      resources.set(m.name, m.kind as DataSourceKind);
      const target = m.use?.ref;
      if (m.kind === "api" && target && isApi(target)) {
        resourceApis.set(m.name, target.name);
      }
    }
  }
  const env: Env = {
    ...newEnv(ctx, user, modulePermissions, resources),
    ...(resourceApis.size > 0 ? { resourceApis } : {}),
  };
  const enums: EnumIR[] = [];
  const valueObjects: ValueObjectIR[] = [];
  const events: EventIR[] = [];
  const payloads: PayloadIR[] = [];
  const aggregates: AggregateIR[] = [];
  const repositories: RepositoryIR[] = [];
  const workflows: WorkflowIR[] = [];
  const commandHandlers: CommandHandlerIR[] = [];
  const queryHandlers: QueryHandlerIR[] = [];
  const criteria: CriterionIR[] = [];
  const domainServices: DomainServiceIR[] = [];
  const ports: PortIR[] = [];
  const channels: ChannelIR[] = [];
  const projections: ProjectionIR[] = [];
  const retrievals: RetrievalIR[] = [];
  const seeds: SeedIR[] = [];
  // Context-level capabilities propagate to every aggregate inside.
  // Lower them here in the context env (no `this` binding); each
  // aggregate's lowering re-uses the lowered IR directly.  The `this`
  // references inside a context-level filter resolve later when the
  // expression is rendered with a per-aggregate lambda binder.
  const ctxCaps = collectContextLevelCapabilities(ctx);
  // The built-in declarations a context sees lower after its own members, into
  // its own IR (`builtin-libraries.ts`).
  const builtins = new Set(builtinsFor(ctx));
  // A built-in type or record is the same declaration in every context that
  // sees it, so no one context owns it (`loom.hosted-type-name-collision`).
  const originOf = (m: AstNode): { builtin?: true } => (builtins.has(m) ? { builtin: true } : {});
  for (const m of contextMembers(ctx)) {
    if (isEnumDecl(m)) enums.push({ ...lowerEnum(m), ...originOf(m) });
    else if (isValueObject(m)) valueObjects.push({ ...lowerValueObject(m, env), ...originOf(m) });
    else if (isEventDecl(m)) events.push(lowerEvent(m, env));
    else if (isPayloadDecl(m)) payloads.push({ ...lowerPayload(m, env), ...originOf(m) });
    else if (isAggregate(m)) {
      const agg = lowerAggregate(
        m,
        env,
        ctxCaps,
        layoutOfAggregate(
          m,
          members.filter(
            (b): b is Resource => isResource(b) && b.kind === "state" && b.context?.ref === ctx,
          ),
        ),
      );
      aggregates.push(
        builtins.has(m) && builtinAggregate(m.name) ? { ...agg, builtin: true } : agg,
      );
    } else if (isRepository(m)) repositories.push(lowerRepository(m));
    else if (isDomainService(m)) domainServices.push(lowerDomainService(m, env));
    else if (isPortDecl(m)) ports.push(lowerPort(m, env));
    else if (isCriterion(m)) criteria.push(lowerCriterion(m, env));
    else if (isChannel(m)) channels.push(lowerChannel(m));
    else if (isProjection(m)) projections.push(lowerProjection(m, env));
    else if (isRetrieval(m)) retrievals.push(lowerRetrieval(m, env));
    else if (isSeed(m)) seeds.push(lowerSeed(m, env, ctx.name));
  }
  // Workflows lower in a SECOND pass so they can see the context's already-
  // lowered `aggregates` + `domainServices` (domain-services.md rev. 4, the
  // `mutating` tier): a workflow's exit-saves must include the aggregates a
  // called `mutating` service writes (`computeSaves` derives WHICH args are
  // mutated from the resolved service op + aggregate ops).  Aggregates and
  // domain services never reference workflows, so deferring is safe.
  for (const m of ctx.members) {
    if (isWorkflow(m)) workflows.push(lowerWorkflow(m, env, ctx, { aggregates, domainServices }));
    // Application-layer handlers (unfoldable-api-derivation.md, Layer 3) lower in
    // this same second pass — like workflows, their exit-saves must see the
    // context's already-lowered aggregates + domain services.
    else if (isCommandHandler(m))
      commandHandlers.push(lowerCommandHandler(m, env, ctx, { aggregates, domainServices }));
    else if (isQueryHandler(m))
      queryHandlers.push(lowerQueryHandler(m, env, ctx, { aggregates, domainServices }));
  }
  // `policy {}` rules — a pure structural projection (`lower-policy.ts`);
  // composition is enrichment, validation phase ⑦.
  const {
    policyReadLevels,
    policyWriteLevels,
    policyRowRules,
    policyDenies,
    policyReadGates,
    policyShareGates,
    policyWriteGates,
  } = lowerPolicyRules(ctx, env);
  // Context-scoped integration tests (test-placement.md): a `test`
  // nested directly in the `context` (no `for` — subject inferred as this
  // context) plus any hoisted `test … for <this context>` routed here.  Lowered
  // under the context env (no `this`; every aggregate/service resolvable).
  const contextTests = collectSubjectTests(
    ctx.members.filter((m): m is TestBlock => isTestBlock(m) && !m.target),
    ctx,
    env,
  );
  return {
    name: ctx.name,
    enums,
    valueObjects,
    events,
    // Unified payload-family view: the context's `event`s projected in as
    // `kind: "event"` payloads, then the author-declared `PayloadDecl`s.
    // `events` above stays populated so existing event emission is
    // untouched.  The synthesized generic / union payloads are appended in
    // enrichment, not here.
    payloads: [...events.map(eventToPayload), ...payloads],
    aggregates,
    repositories,
    workflows,
    commandHandlers,
    queryHandlers,
    criteria,
    domainServices,
    ports,
    channels,
    projections,
    retrievals,
    seeds,
    tests: contextTests,
    origin: originFor(ctx),
    policyReadLevels,
    policyWriteLevels,
    policyRowRules,
    policyDenies,
    policyReadGates,
    policyShareGates,
    policyWriteGates,
  };
}

/** Lower a `channel <Name> { carries: … }` declaration (channels.md)
 *  to its IR record.  Structural only — no expressions.  `delivery`
 *  defaults to broadcast; `retention` has no default. */
function lowerChannel(c: Channel): ChannelIR {
  return {
    name: c.name,
    carries: c.carries.map((r) => r.$refText).filter((n) => n.length > 0),
    delivery: (menuValue(c, "delivery") as ChannelIR["delivery"]) ?? "broadcast",
    // Required (`loom.channel-retention-missing` stops the pipeline without it).
    retention: menuValue(c, "retention") as ChannelIR["retention"],
    ...(c.key ? { key: c.key } : {}),
  };
}

/** Lower a `seed [dataset] [raw] { Aggregate { … } … }` declaration to its
 *  IR record (database-seeding.md, declarative form).  Each row's value is
 *  an `ObjectLit` shaped like the aggregate's create parameters; its field
 *  initialisers are lowered as ordinary expressions in the context scope
 *  (enum values, value-object object-literals, and pure stdlib builtins like
 *  `now()` all resolve there).  No `this` binding — seed rows construct fresh
 *  instances, they do not operate on an existing aggregate. */
function lowerSeed(s: Seed, env: Env, context: string): SeedIR {
  const rows: SeedRowIR[] = s.rows.map((row) => {
    const agg = row.aggregate.ref;
    // Per-field declared type, so a bare object literal in a value-object-
    // typed create field (`contact: { email: … }`) coerces to a VO ctor
    // instead of an unassignable plain object.
    const fieldTypes = new Map<string, TypeRef | undefined>();
    if (agg) for (const m of agg.members) if (isProperty(m)) fieldTypes.set(m.name, m.type);
    // `SeedRow: aggregate=[Aggregate:ID] value=ObjectLit` — so the AST type
    // says `value` is always present, and on a CLEAN parse it is.  Error
    // recovery is the exception: `seed Party { name: "x" }` reads `Party` as
    // the DATASET name (the grammar's optional `dataset=ID`) and then `name`
    // as a row's aggregate reference, leaving that row with no `value` at the
    // `:` which follows.  The parser and the linker BOTH describe that source
    // correctly (`loom.parse-error` + `loom.linking-error`); dereferencing
    // `row.value.fields` threw a `TypeError` that replaced both of them with a
    // stack trace.  The lowerer must not out-shout the diagnostics that
    // already explain the mistake — a recovered row lowers to zero fields, and
    // the errors stop the pipeline long before anything consumes it.
    const rowFields = (row.value as ObjectLit | undefined)?.fields ?? [];
    return {
      aggregate: agg?.name ?? "Unknown",
      ...(row.label ? { label: row.label } : {}),
      fields: rowFields.map((f) => ({
        name: f.name,
        value: lowerSeedValue(f.value, fieldTypes.get(f.name), env),
      })),
    };
  });
  return {
    dataset: s.dataset ?? "default",
    context,
    path: s.raw ? "raw" : "domain",
    rows,
  };
}

/** Lower a seed field value, coercing a bare object literal written in a
 *  value-object-typed position (`contact: { email: … }`) into a value-object
 *  ctor call.  The seed grammar allows the unprefixed object form, but the
 *  backends construct value objects as classes — a plain object literal isn't
 *  assignable to the VO type (missing its derived getters / methods).  Other
 *  values lower normally.  Nested value objects coerce recursively. */
function lowerSeedValue(value: Expression, expected: TypeRef | undefined, env: Env): ExprIR {
  if (!expected) return lowerExpr(value, env);
  const t = lowerType(expected, env);
  if (isObjectLit(value) && t.kind === "valueobject") {
    const vo = findValueObjectByName(env, t.name);
    if (vo) return objectLitToVoCtor(value, vo, env);
  }
  // A bare numeric literal promotes against the declared slot (`amount:
  // 50000.00` in a `money` slot), as every other typed position does.
  return lowerExprInContext(value, t, env);
}

/** Build a `value-object-ctor` call IR from a bare object literal and its
 *  target value object.  Args are emitted in the VO's declared field order
 *  (positional backends ignore `argNames`); an omitted entry — a skipped
 *  optional field like `Address.line2` — fills with `null` so the positional
 *  argument list stays aligned with the ctor signature. */
function objectLitToVoCtor(obj: ObjectLit, vo: ValueObject, env: Env): ExprIR {
  const props = vo.members.filter(isProperty) as Property[];
  const byName = new Map(obj.fields.map((f) => [f.name, f.value] as const));
  const args = props.map((p) => {
    const v = byName.get(p.name);
    return v ? lowerSeedValue(v, p.type, env) : lit("null", "null");
  });
  return {
    kind: "call",
    callKind: "value-object-ctor",
    name: vo.name,
    args,
    argNames: props.map((p) => p.name),
  };
}

/** Lower a `criterion <Name>(params) of <T> = <expr>` declaration to
 *  its IR record.  The predicate body is lowered in the criterion's own
 *  scope: an aggregate candidate binds `this` (and bare field names) to
 *  the candidate aggregate; parameters become `param` locals.  Use-sites
 *  do not read this body — they inline a freshly-substituted copy via
 *  `lower-expr.ts` — but it is retained for tooling, traceability and the
 *  forthcoming `Repo.all(criterion, …)` surface. */
function lowerCriterion(c: Criterion, env: Env): CriterionIR {
  const { type: targetType, aggregate: candidate } = lowerCandidate(env, c);
  let bodyEnv: Env = { ...env, locals: new Map() };
  if (candidate) bodyEnv = inAggregate(bodyEnv, candidate);
  // `of T as o` — the author's alias for the candidate; a bare `o` resolves as
  // `this` (read-path-architecture.md, "Aligned with criterion").
  if (c.alias) bodyEnv = { ...bodyEnv, candidateAlias: c.alias };
  for (const p of c.params) {
    bodyEnv = withLocal(bodyEnv, p.name, "param", lowerType(p.type));
  }
  return {
    name: c.name,
    params: c.params.map((p) => ({ name: p.name, type: lowerType(p.type) })),
    targetType,
    body: lowerExpr(c.body, bodyEnv),
  };
}

/** Lower a `retrieval <Name>(params) of <T> { where … sort: … loads: … }`
 *  declaration to RetrievalIR.  The `where` predicate is lowered in the
 *  retrieval's own scope exactly like a criterion body (aggregate
 *  candidate binds `this` + bare field names; parameters become `param`
 *  locals), so it composes criteria and bare predicates the same way a
 *  `find … where` does.  `sort` / `loads` are structural paths, not
 *  expressions — lowered to segment lists.  No `page` (call-site only). */
function lowerRetrieval(r: Retrieval, env: Env): RetrievalIR {
  const { type: targetType, aggregate: candidate } = lowerCandidate(env, r);
  let bodyEnv: Env = { ...env, locals: new Map() };
  if (candidate) bodyEnv = inAggregate(bodyEnv, candidate);
  for (const p of r.params) {
    bodyEnv = withLocal(bodyEnv, p.name, "param", lowerType(p.type));
  }
  const sort: SortTermIR[] = r.sort.map((s) => ({
    path: lowerLoadPath(s.path),
    direction: (s.direction ?? "asc") as "asc" | "desc",
  }));
  const loadPlan: LoadPlanIR =
    r.loads.length > 0
      ? { kind: "explicit", paths: r.loads.map(lowerLoadPath) }
      : { kind: "whole" };
  return {
    name: r.name,
    params: r.params.map((p) => ({ name: p.name, type: lowerType(p.type) })),
    targetType,
    where: lowerExpr(r.where, bodyEnv),
    criterionRef: criterionRefOf(r.where, bodyEnv),
    sort,
    loadPlan,
    origin: originFor(r),
  };
}

/** Lower a structural `LoadPath` AST node (`this.lines[].product`) to its
 *  candidate-rooted segment list (`this` already stripped by the grammar
 *  optionality). */
function lowerLoadPath(p: LoadPath): LoadSegmentIR[] {
  return p.segments.map((seg) => ({ name: seg.name, collection: !!seg.collection }));
}

function lowerEnum(e: EnumDecl): EnumIR {
  return {
    name: e.name,
    values: e.values.map((v) => v.name),
    systemLevel: false,
    ...(e.published ? { declaredPublished: true as const } : {}),
    origin: originFor(e),
  };
}

function lowerValueObject(vo: ValueObject, env: Env): ValueObjectIR {
  const inner = inValueObject(env, vo);
  const props = vo.members.filter(isProperty) as Property[];
  return {
    name: vo.name,
    systemLevel: false,
    ...(vo.published ? { declaredPublished: true as const } : {}),
    fields: props.map((p) => lowerField(p, inner)),
    derived: vo.members.filter(isDerivedProp).map((d) => lowerDerived(d, inner)),
    invariants: [
      ...vo.members.filter(isInvariant).map((i) => lowerInvariant(i, inner)),
      ...lowerPropertyChecks(props, inner),
    ],
    functions: vo.members.filter(isFunctionDecl).map((f) => lowerFunction(f, inner)),
    tests: collectSubjectTests(vo.members.filter(isTestBlock), vo, inner),
    origin: originFor(vo),
  };
}

/** The capabilities the expander recorded on an event (`tagCapability`),
 *  deduped and sorted. */
function eventCapabilities(e: EventDecl): string[] {
  const names = (e as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];
  return [...new Set(names)].sort();
}

function lowerEvent(e: EventDecl, env: Env): EventIR {
  return {
    name: e.name,
    // A field lowers in the context env: its default is what a stored payload
    // lacking the field reads, and `mask unless` resolves `currentUser` /
    // `permissions.<name>` for every read that answers the stored payload
    // (`eventPayloadMasks`).
    fields: e.fields.map((f) => lowerField(f, env)),
    ...(eventCapabilities(e).length > 0 ? { capabilities: eventCapabilities(e) } : {}),
    ...(e.published ? { declaredPublished: true as const } : {}),
    origin: originFor(e),
  };
}

/** Lower a `PayloadDecl` (payload / command / query / response / error) to the
 *  unified `PayloadIR`.  Two forms (the grammar `kind` token doubles as the IR
 *  discriminator in both):
 *    - record:  `payload X { … }`  → `fields`, no `variants`.
 *    - named union (P4):  `payload Foo = A or B`  → `variants` (each arm lowered
 *      as a type atom), empty `fields`.  The variant set is canonicalized only
 *      for identity/duplicate checks; the lowered list preserves source order. */
function lowerPayload(p: PayloadDecl, env?: Env): PayloadIR {
  if (p.variants.length > 0) {
    return {
      name: p.name,
      kind: p.kind as PayloadIR["kind"],
      fields: [],
      variants: p.variants.map((v) => lowerAtom(v, env)),
      synthesized: false,
      ...(p.published ? { declaredPublished: true as const } : {}),
    };
  }
  // Pass `env` so a field's NamedType reference resolves against the context
  // (or root) namespace.  Macro-spliced records (M-T5.10 `handlers`
  // `response`/`command`/`query`) carry refs the Linker skips — a VO field
  // (`total: Money`) or a sibling `<Part>Response` containment would otherwise
  // collapse to `string`; the env-name fallback in `lowerBase` recovers the
  // real `valueObject`/`entity` type (crud-param precedent).
  return {
    name: p.name,
    kind: p.kind as PayloadIR["kind"],
    fields: p.fields.map((f) => lowerField(f, env)),
    synthesized: false,
    ...(p.published ? { declaredPublished: true as const } : {}),
  };
}

/** Project a lowered `event` into the unified payload view as a
 *  `kind: "event"` payload (payload-transport-layer.md P1 — "event is a
 *  payload subtype").  Shares the underlying `FieldIR[]`; no copy needed
 *  since both views are read-only downstream. */
function eventToPayload(e: EventIR): PayloadIR {
  return { name: e.name, kind: "event", fields: e.fields, synthesized: false };
}

function lowerAggregate(
  agg: Aggregate,
  env: Env,
  contextLevelCaps: ContextLevelCapabilities = EMPTY_CONTEXT_CAPABILITIES,
  layout: DeclaredLayout = {},
): AggregateIR {
  const inner = inAggregate(env, agg);
  const props = valueProperties(agg.members);
  const containments = lowerContainments(agg.members);
  const parts: EntityPartIR[] = [];
  for (const m of agg.members) {
    if (isEntityPart(m)) parts.push(lowerEntityPart(m, agg, inner));
  }
  const derived = agg.members.filter(isDerivedProp).map((d) => lowerDerived(d, inner));
  const invariants = [
    ...agg.members.filter(isInvariant).map((i) => lowerInvariant(i, inner)),
    ...lowerPropertyChecks(props, inner),
  ];
  const uniqueKeys = agg.members.filter(isUnique).map(lowerUnique);
  const functions = agg.members.filter(isFunctionDecl).map((f) => lowerFunction(f, inner));
  const operations = (agg.members.filter(isOperation) as Operation[]).map((op) =>
    lowerOperation(op, inner),
  );
  // Lifecycle actions — kept in their own arrays so `operations`
  // (consumed by every route/OpenAPI/page-object emitter) stays mutate-only.
  const creates = (agg.members.filter(isCreate) as Create[]).map((c) => lowerCreate(c, inner));
  const destroys = (agg.members.filter(isDestroy) as Destroy[]).map((d) => lowerDestroy(d, inner));
  // `aggregate X audited { … }` — the aggregate-wide form, RESOLVED HERE into
  // the per-command flags.  `op.audited` is read directly at ~30 sites across
  // the five backends with no chokepoint; resolving at lowering means every one
  // of them keeps working unchanged, and — crucially — a site that forgot to
  // consult an aggregate-level flag cannot silently drop coverage.  That
  // failure mode is precisely what this feature exists to prevent, so it must
  // not be reintroduced by the feature's own plumbing.
  //
  // PUBLIC commands only: private operations are not API surface and are never
  // audited (matching the per-op gates the backends already apply), which is
  // also the opt-out for an internal high-churn command.
  if (agg.audited) {
    for (const op of operations) if (op.visibility === "public") op.audited = true;
    for (const c of creates) c.audited = true;
    for (const d of destroys) d.audited = true;
  }
  const appliers = (agg.members.filter(isApply) as Apply[]).map((a) => lowerApply(a, inner));
  const tests = collectSubjectTests(agg.members.filter(isTestBlock), agg, inner);
  // Capability source nodes — read structurally from agg.members,
  // concatenated with anything propagated from the enclosing context.
  // Context-level capabilities lower in the context's env (which
  // doesn't bind `this` to any aggregate), then re-bind here.
  const filters = collectFilters(agg, inner, contextLevelCaps);
  const stamps = collectStamps(agg, inner, contextLevelCaps);
  const savePreconditions = collectSavePreconditions(agg, inner, contextLevelCaps);
  const observers = collectObservers(agg, inner, contextLevelCaps);
  const capabilities = collectCapabilities(agg);
  return {
    name: agg.name,
    fields: props.map((p) => lowerField(p, inner)),
    contains: containments,
    derived,
    invariants,
    uniqueKeys,
    functions,
    operations,
    creates,
    destroys,
    parts,
    tests,
    contextFilters: filters.map((f) => f.predicate),
    contextFilterRefs: filters.map((f) => f.criterionRef),
    contextFilterOrigins: filters.map((f) => f.capabilityOrigin),
    contextStamps: stamps,
    savePreconditions,
    ...(observers.length > 0 ? { observers } : {}),
    capabilities,
    persistedAs: menuValue(agg, "persistedAs") as "state" | "eventLog" | undefined,
    savingShape: layout.shape as import("../types/loom-ir.js").SavingShape | undefined,
    appliers,
    isAbstract: agg.isAbstract,
    extendsAggregate: agg.superType?.ref?.name ?? agg.superType?.$refText ?? undefined,
    inheritanceUsing: layout.inheritanceUsing as
      | import("../types/loom-ir.js").InheritanceLayout
      | undefined,
    origin: originFor(agg),
  };
}

/** A repository declares no reads of its own: its `finds` start empty, and
 *  enrichment adds the ones the contract and the context's reads imply (the
 *  auto `all`, key lookups, widened reads, paged-run finds, `history`). */
function lowerRepository(repo: Repository): RepositoryIR {
  return {
    name: repo.name,
    aggregateName: repo.aggregate?.ref?.name ?? "Unknown",
    finds: [],
    origin: originFor(repo),
  };
}

/** The permission catalogue a `ui` sees: the system-wide union, minus any bare
 *  name two subdomains define differently.
 *
 *  A `permissions { read }` block is subdomain-scoped and its runtime string is
 *  namespaced (`sales.read`), so the bare name a ui page writes
 *  (`permissions.read`) is only unambiguous when exactly one runtime string
 *  answers to it.  Dropping the ambiguous ones keeps the resolution HONEST:
 *  an unresolved name is reported, where a first-wins pick would silently gate
 *  the page on the wrong subdomain's permission. */
function dedupePermissionsForUi(all: readonly PermissionDeclIR[]): PermissionDeclIR[] {
  const byName = new Map<string, PermissionDeclIR[]>();
  for (const p of all) {
    const bucket = byName.get(p.name);
    if (bucket) bucket.push(p);
    else byName.set(p.name, [p]);
  }
  const out: PermissionDeclIR[] = [];
  for (const [, bucket] of byName) {
    const distinct = new Set(bucket.map((p) => p.runtimeString));
    if (distinct.size === 1) out.push(bucket[0]!);
  }
  return out;
}

/** The subdomain `has routes(of: S)` covers whole — `S`, the scope an
 *  api's per-subdomain facts read (`apiSubdomains`); empty when the api has no
 *  such call. */
function scaffoldApiSubdomain(a: Api): string {
  const call = headerCalls(a.header).find((c) => c.name === "routes");
  const of = call?.args?.find((arg) => arg.name === "of")?.value;
  return of?.$type === "MacroArgRef" ? of.ref : "";
}
