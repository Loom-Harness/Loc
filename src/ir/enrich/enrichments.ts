import { descriptorFor, factsFor } from "../../platform/metadata.js";
import { defaultErrorStatus, STRUCTURAL_CONFLICT_ERRORS } from "../../util/error-defaults.js";
import { eventStreamUnionName } from "../../util/event-stream.js";
import { instanceRecordName } from "../../util/instance-record.js";
import { plural, pluralsOf, repositoryName, setDeclaredPlurals } from "../../util/naming.js";
import { PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import { isKeyLookupOp, retrievalBaseName } from "../../util/repository-contract.js";
import { defaultInterfaceFor } from "../../util/source-types.js";
import { fieldTableName } from "../../util/storage-names.js";
import {
  forEachGenericInstance,
  genericInstanceName,
  genericShape,
  pagedReturn,
} from "../stdlib/generics.js";
import { forEachUnion, unionInstanceName } from "../stdlib/unions.js";
import type {
  AggregateIR,
  ApiIR,
  AssociationIR,
  BoundedContextIR,
  ChannelIR,
  CodeRefKind,
  CommandHandlerIR,
  ContextStampIR,
  CriterionIR,
  DataSourceKind,
  DeclaredSystemIR,
  DeployableIR,
  DerivedIR,
  DomainServiceIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedDeclaredSystemIR,
  EnrichedEntityPartIR,
  EnrichedLoomModel,
  EnrichedSubdomainIR,
  EnrichedSystemIR,
  EnrichedValueObjectIR,
  EntityPartIR,
  EnumIR,
  EventSubscriptionIR,
  ExprIR,
  FieldIR,
  FindIR,
  FunctionIR,
  GenericCtorName,
  InvariantIR,
  LanguageTermIR,
  LoadPlanIR,
  LoomInterface,
  LoomModel,
  NeedIR,
  OperationIR,
  PayloadIR,
  PolicyReadGateIR,
  ProjectionIR,
  QueryHandlerIR,
  RawLoomModel,
  RepositoryIR,
  RetrievalIR,
  SortTermIR,
  StmtIR,
  SystemIR,
  TraceabilityIR,
  TypeIR,
  UniqueKeyIR,
  UntestedEntitlement,
  ValueObjectIR,
  WireField,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isShorthandProjection, PLAIN_FIND_FLAGS } from "../types/loom-ir.js";
import type { LoweredAggregateIR } from "../types/lowered.js";
import {
  loweredAggregate,
  loweredFind,
  loweredUniqueKey,
  loweredWorkflow,
} from "../types/lowered.js";
import { apiSubdomains } from "../util/api-scope.js";
import { explicitRouteSlot } from "../util/api-surface.js";
import { aggServesHistory, buildHistoryFind } from "../util/audit-history.js";
import { ownerKeyColumn } from "../util/column-name.js";
import { declaredResponseFor } from "../util/declared-response.js";
import { isTpcConcrete, isTphConcrete } from "../util/inheritance.js";
import { fieldMask } from "../util/mask-of.js";
import { membershipActiveKey, membershipAggregateOf } from "../util/membership-aggregate.js";
import { nullSafeFilter } from "../util/null-safe-filter.js";
import { pagedRunFindName, pagedRunReadsList, pagedRunStmt } from "../util/paged-run.js";
import { responseWireFor } from "../util/response-wire.js";
import { composeRowScope, rowScope, tenancySlot } from "../util/row-scope.js";
import { refuseTenancyRead, tenancyOfContext, tenancyViews } from "../util/tenancy-view.js";
import {
  buildDenyFilter,
  buildRegistryMemberRead,
  buildRegistrySelfScopeFilter,
  buildRegistrySystemRead,
  isDenyFilter,
  TENANCY_SELF_SCOPE_ORIGIN,
  tenancyClaimBinding,
} from "../util/tenant-stance.js";
import { readsTokenPermissionsOnly } from "../util/tenantless-gate.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkTestStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import { forApiRead } from "../util/wire-access.js";
import { applyBaseReadGates } from "./base-read-gates.js";
import {
  liveHostedContexts,
  withBuiltinsWhereLive,
  withoutDroppedBuiltinRoutes,
} from "./builtin-hosting.js";
import { type BypassRead, synthesizeBypassReadFinds } from "./bypass-read-finds.js";
import { applyDefaultDenyReads } from "./default-deny-reads.js";
import { applyDemoTenantSeed } from "./demo-tenant.js";
import { applyExistsDerivations } from "./exists-reads.js";
import { foldTenancyVerdict, sharedFoldEvents } from "./fold-tenancy.js";
import { inheritBaseCapabilities } from "./inherited-capabilities.js";
import { type KeyLookupRead, synthesizeKeyLookupFinds } from "./key-lookup-finds.js";
import { applyMaskReadGates, applyMaskWriteGates } from "./mask-gates.js";
import { conjoinPredicates, fieldRedactedInInspect } from "./mask-members.js";
import {
  applyHandlerInstanceReadGates,
  applyHandlerProjectionReadGates,
  applyHandlerReadGates,
  applyPolicyReadGates,
  applyWorkflowReadGates,
  auditTrailGate,
  withBuiltinReadDenials,
} from "./policy-read-gates.js";
import { applyPolicyScopes } from "./policy-scopes.js";
import { applyPolicyWriteGates } from "./policy-write-gates.js";
import { applyShareGates } from "./share-gates.js";

// ---------------------------------------------------------------------------
// Loom IR enrichments — pure derivations layered on top of the IR
// produced by Layer ③ (lowering).  Lowering produces a faithful AST
// projection; this module computes the cross-cutting derivations
// every backend needs.
//
// Why not in lowering: a derivation done there (auto-`findAll` injection,
// a frontend deployable's `moduleNames` copy from its target) is a hidden
// side-effect on a structure callers think is a faithful AST projection.
// Keeping them here makes the IR read-only after lowering and gives
// downstream layers a single "fully computed" entry point:
// `enrichLoomModel(lowerModel(ast))`.
//
// Derivations applied (in order):
//
//   1. Wire-shape on every aggregate / part / value object.
//   2. Auto-included `findAll` on every aggregate's repository.
//   3. Associations per aggregate from `X id[]` reference-collection
//      fields (computed during `enrichAggregate`).
//   4. Frontend deployable `moduleNames` ← target deployable's modules
//      (in `enrichDeployables`).
//   5. Per-module `migrationsOwner` — picks one backend deployable
//      per module to own schema migrations (`assignMigrationsOwner`,
//      after deployables are enriched).
//
// Idempotent: `enrich(enrich(m))` deep-equals `enrich(m)`.  Pinned
// by `test/ir/enrichments.test.ts`.
// ---------------------------------------------------------------------------

export function enrichLoomModel(loom: RawLoomModel): EnrichedLoomModel {
  // The merged model carries every file's dictionary.  It stays installed for a
  // caller that asks a naming helper directly; every entry point handed a model
  // scopes the registry itself (`inLanguageOf`).
  setDeclaredPlurals(pluralsOf(loom));
  // Root-level VOs / enums are visible from every context as an
  // implicit shared kernel (see docs/multi-file-source.md).  We fold
  // them into each context's effective VO / enum list so every
  // downstream consumer (backends, OpenAPI document, validators) sees them
  // uniformly through the existing per-context surface.  Output
  // duplicates root types across contexts inside a single deployable
  // — acceptable for Stage A; a future stage may centralise emission
  // into a shared module per deployable.
  const enrichedRootVOs = loom.rootValueObjects.map(enrichValueObject);
  const rootEnums = loom.rootEnums;
  const rootPayloads = loom.rootPayloads;
  return {
    systems: loom.systems.map((s) =>
      enrichDeclaredSystem(s, loom.language, enrichedRootVOs, rootEnums, rootPayloads),
    ),
    contexts: attachSiblingValueObjects(
      applyMaskReadGates(
        loom.contexts.map((c) =>
          enrichContext(
            withBuiltinsWhereLive(c, false),
            enrichedRootVOs,
            rootEnums,
            "literal",
            rootPayloads,
          ),
        ),
      ),
    ),
    rootValueObjects: enrichedRootVOs,
    rootEnums,
    rootPayloads,
    components: loom.components,
    requirements: loom.requirements,
    language: loom.language,
    solutions: loom.solutions,
    testCases: loom.testCases,
    renameIntents: loom.renameIntents,
    tableRenameIntents: loom.tableRenameIntents,
    backfillIntents: loom.backfillIntents,
    projectionFillIntents: loom.projectionFillIntents,
    sqlMigrationSteps: loom.sqlMigrationSteps,
    enumValueRenameIntents: loom.enumValueRenameIntents,
    unresolvedTypes: loom.unresolvedTypes,
    loweringViolations: loom.loweringViolations,
    traceability: computeTraceability(loom),
  } as EnrichedLoomModel;
}

/** App-wide fold of the structural-conflict statuses (expressible-builtins.md
 * §3 / M-T3.4a). Unlike user `error` payloads (per-subdomain), the structural
 * conflicts (unique / version / when / FK / event-store) surface in
 * app-GLOBAL exception handlers with no per-context tag, so their status is
 * resolved once across EVERY api (first-declared api wins on a conflicting
 * code, mirroring urlStyle / errorStatuses), defaulting to 409. Consumed
 * uniformly by every backend at both the runtime arm and the OpenAPI
 * declaration so the two cannot drift.
 *
 * The fold covers more than the four structural conflicts: the rest of the
 * denial ladder (`DomainError` domain floor, `Forbidden`, `NotFound`)
 * surfaces in the SAME app-global handlers, so its status has to resolve the
 * same app-wide way. Rather than enumerate a second name list here, fold
 * EVERY name any api maps — a name nobody overrides simply isn't in the map
 * and `resolveErrorStatus` falls back to its stdlib default, so output is
 * byte-identical unless an `httpStatus` line actually asked for a move. */
function foldStructuralStatuses(apis: readonly ApiIR[]): Record<string, number> {
  const structuralErrorStatuses: Record<string, number> = {};
  const appWideErrorNames = new Set<string>(STRUCTURAL_CONFLICT_ERRORS);
  for (const a of apis)
    for (const name of Object.keys(a.errorStatuses)) appWideErrorNames.add(name);
  for (const name of appWideErrorNames) {
    let code = defaultErrorStatus(name);
    for (const a of apis) {
      if (name in a.errorStatuses) {
        code = a.errorStatuses[name];
        break;
      }
    }
    structuralErrorStatuses[name] = code;
  }
  return structuralErrorStatuses;
}

/** Enrich `sys` once per tenancy that sees it (`tenancyViews`), so every
 *  derivation below reads a system with one tenancy.  With at most one tenancy
 *  that is the whole system, enriched once.
 *
 *  With several, the enriched system keeps its views, and its own contexts are
 *  theirs: a context of a tenancy is the one its view enriched, and a shared
 *  context the one the shared view did.  What is derived over the whole system
 *  (an error's status, a resource's needs) is gathered from the views too, so
 *  nothing here reads a tenant fact without a tenancy. */
function enrichDeclaredSystem(
  sys: DeclaredSystemIR,
  language: LanguageTermIR[],
  rootValueObjects: EnrichedValueObjectIR[],
  rootEnums: EnumIR[],
  rootPayloads: PayloadIR[] = [],
): EnrichedDeclaredSystemIR {
  const enrich = (view: SystemIR): EnrichedSystemIR => ({
    ...enrichSystem(view, rootValueObjects, rootEnums, rootPayloads),
    language,
  });
  if (sys.tenancies.length <= 1) {
    const { tenancy: _tenancy, ...enriched } = enrich(tenancyViews(sys)[0]!);
    return refuseTenancyRead(enriched);
  }
  // A second pass over an enriched system starts from its declared contexts.
  const { tenancyViews: _views, ...declared } = sys as EnrichedDeclaredSystemIR;
  const views = tenancyViews(declared as DeclaredSystemIR).map(enrich);
  const home = (name: string): EnrichedSystemIR => {
    const t = tenancyOfContext(sys, name);
    return views.find((v) => v.tenancy?.registryName === t?.registryName) ?? views[0]!;
  };
  const enrichedContext = (name: string): EnrichedBoundedContextIR[] =>
    home(name)
      .subdomains.flatMap((s) => s.contexts)
      .filter((c) => c.name === name);
  const deployables = enrichDeployables(sys.deployables);
  return refuseTenancyRead({
    ...declared,
    language,
    deployables,
    // A view drops the routes to built-ins no live backend serves.
    apis: sys.apis.map((a) => views.flatMap((v) => v.apis).find((x) => x.name === a.name) ?? a),
    subdomains: sys.subdomains.map((m) =>
      assignMigrationsOwner(
        { ...m, contexts: m.contexts.flatMap((c) => enrichedContext(c.name)) },
        deployables,
      ),
    ),
    needs: sys.subdomains.flatMap((m) =>
      m.contexts.flatMap((c) => home(c.name).needs.filter((n) => n.contextName === c.name)),
    ),
    resourceInterfaces: Object.assign({}, ...views.map((v) => v.resourceInterfaces)),
    structuralErrorStatuses: foldStructuralStatuses(sys.apis),
    tenancyViews: views,
  });
}

function enrichSystem(
  sys: SystemIR,
  rootValueObjects: EnrichedValueObjectIR[],
  rootEnums: EnumIR[],
  rootPayloads: PayloadIR[] = [],
): Omit<EnrichedSystemIR, "language"> {
  // Resolve each subdomain's lifecycle URL style from the api(s) that
  // surface it (`api X has routes(of: <subdomain>)`).  An aggregate belongs to one
  // subdomain, so this uniquely determines its actions' route slugs.
  // First-declared api wins if two surface the same subdomain with
  // differing styles (the validator warns — see checkApiUrlStyle).
  const urlStyleBySubdomain = new Map<string, "literal" | "resource">();
  for (const a of sys.apis) {
    for (const sd of apiSubdomains(a, sys.subdomains))
      if (!urlStyleBySubdomain.has(sd)) urlStyleBySubdomain.set(sd, a.urlStyle);
  }
  // Merge each subdomain's per-error HTTP status overrides from every api that
  // surfaces it (`httpStatus <Error> -> <Code>`).  First-declared api wins on a
  // conflicting code for the same error (mirrors urlStyle).  Consumed by the
  // route translator as `ctx.errorStatusOverrides` (exception-less.md A1).
  const errorStatusesBySubdomain = new Map<string, Record<string, number>>();
  for (const a of sys.apis) {
    for (const sd of apiSubdomains(a, sys.subdomains)) {
      const merged = errorStatusesBySubdomain.get(sd) ?? {};
      for (const [err, code] of Object.entries(a.errorStatuses))
        if (!(err in merged)) merged[err] = code;
      errorStatusesBySubdomain.set(sd, merged);
    }
  }
  // The slots the explicit `route`s occupy, keyed by the subdomain of each
  // route's TARGET context — the auto-derived surface over that subdomain
  // yields them (D-EXPLICIT-ROUTE-WINS).  Keyed by target rather than by the
  // api's subdomain because a hand-written route can target any context, and
  // its routes still sit beside the derived routes of the contexts they
  // dispatch into.
  const subdomainOfContext = new Map<string, string>();
  for (const m of sys.subdomains)
    for (const c of m.contexts) subdomainOfContext.set(c.name, m.name);
  const explicitRouteSlotsBySubdomain = new Map<string, string[]>();
  for (const a of sys.apis) {
    for (const r of a.routes) {
      const sub = subdomainOfContext.get(r.binding.context);
      if (sub === undefined) continue;
      const slots = explicitRouteSlotsBySubdomain.get(sub) ?? [];
      const s = explicitRouteSlot(r);
      if (!slots.includes(s)) slots.push(s);
      explicitRouteSlotsBySubdomain.set(sub, slots);
    }
  }
  const structuralErrorStatuses = foldStructuralStatuses(sys.apis);
  // First enrich each subdomain's contexts (auto-findAll, wire-shape,
  // routeSlug).
  const live = liveHostedContexts(sys);
  const ungated: EnrichedSubdomainIR[] = sys.subdomains.map((m) => ({
    ...m,
    contexts: m.contexts.map((c) => ({
      ...enrichContext(
        withBuiltinsWhereLive(c, live.has(c.name)),
        rootValueObjects,
        rootEnums,
        urlStyleBySubdomain.get(m.name) ?? "literal",
        rootPayloads,
      ),
      errorStatusOverrides: errorStatusesBySubdomain.get(m.name),
      ...(explicitRouteSlotsBySubdomain.has(m.name)
        ? { explicitRouteSlots: explicitRouteSlotsBySubdomain.get(m.name) }
        : {}),
      structuralErrorStatuses,
    })),
  }));
  // A read that filters or orders by a masked field inherits the mask as a
  // gate (`mask-gates.ts`), ahead of the handler's own `policy { read … }` one.
  const gated = applyMaskReadGates(ungated.flatMap((m) => m.contexts));
  const subdomains = ungated.map((m) => ({ ...m, contexts: gated.splice(0, m.contexts.length) }));
  // A `valueobject` declared in one context and referenced from another is
  // legal (README Quick Example shape), but the DECLARATION stays where it
  // was written — so hand every context the pool of its siblings' VOs.  See
  // `BoundedContextIR.siblingValueObjects`.
  const systemValueObjects = dedupeValueObjectsByName(
    subdomains.flatMap((m) => m.contexts.flatMap((c) => c.valueObjects)),
  );
  // The enum twin.  An enum declared in one context and referenced from
  // another is legal exactly as a VO is, but only the VO half had a pool — so
  // a cross-context enum resolved to nothing and the emitters that MATERIALISE
  // one (the node route file's `const <E>Schema = z.enum([...])`, the migration
  // `CHECK (<col> IN (...))`) silently emitted neither.
  const systemEnums = dedupeEnumsByName(
    subdomains.flatMap((m) => m.contexts.flatMap((c) => c.enums)),
  );
  const everyContext = subdomains.flatMap((m) => m.contexts);
  const subdomainsWithSiblings: EnrichedSubdomainIR[] = subdomains.map((m) => ({
    ...m,
    contexts: m.contexts.map((c) =>
      withSiblingEvents(
        withSiblingEnums(withSiblingValueObjects(c, systemValueObjects), systemEnums),
        everyContext,
      ),
    ),
  }));
  // Derive the registry's self-scope filter from the tenancy.  See `applyRegistrySelfScope` below.
  const subdomainsScopedInContext = subdomainsWithSiblings
    .map((m) => applyRegistrySelfScope(m, sys))
    .map((m) => applyFoldTenancy(m, sys))
    .map((m) => applyWorkflowTenancy(m, sys))
    // Level rules (`own`, `when`) and row rules compose each aggregate's read
    // and write scope (`policy-scopes.ts`); deny then ANDs on top, so it wins.
    .map((m) => applyPolicyScopes(m, sys))
    .map((m) => applyRegistryMemberRead(m, sys))
    .map((m) => applyMembershipActiveKey(m, sys))
    .map((m) => applyPolicyDenies(m))
    // The bundled dev Keycloak's demo tenant gets a first-boot registry row
    // whose id is the demo user's tenancy claim (#26).  See `demo-tenant.ts`.
    .map((m) => applyDemoTenantSeed(m, sys))
    // M-T3.19: under denyByDefault the undeclared list / by-id reads of a
    // context served by an `auth: required` backend fail closed (403).
    .map((m) => applyDefaultDenyReads(m, sys))
    // A handler reading an abstract base passes each subtype's list gate, so it
    // takes the gates the passes above put on their finds.
    .map((m) => ({ ...m, contexts: m.contexts.map(applyBaseReadGates) }));
  // `exists … for write` takes the write scope composed above, and an in-app
  // `exists` its synthesized repository read (`exists-reads.ts`), over the
  // whole system: the quantified aggregate may sit in another context.
  const subdomainsScoped = applyExistsDerivations(subdomainsScopedInContext);
  // Then propagate frontend deployables' context sets from their targets.
  // Done after subdomain enrichment so frontends see the same enriched
  // contexts every other consumer sees.
  const deployables = enrichDeployables(sys.deployables);
  // Derive `migrationsOwner` per subdomain — the deployable responsible
  // for emitting schema migrations.  Runs last because it consults
  // the (now enriched) deployable list.  See `assignMigrationsOwner`.
  const subdomainsWithOwner = subdomainsScoped.map((m) => assignMigrationsOwner(m, deployables));
  // Derive the implicit logical needs (RFC §3.3): one per (context,
  // required kind), read off how each context's aggregates persist.
  const needs = deriveNeeds(subdomainsWithOwner);
  // Resolve each resource's default access interface (RFC §3.5) from
  // its sourceType + kind.  Per-operation overrides land with the
  // consumption surface.
  const resourceInterfaces = deriveResourceInterfaces(sys);
  // Scaffold expansion now runs at the AST
  // level via `src/language/ddd-scaffold-ast-expander.ts` (a
  // `DocumentState.IndexedContent` hook on the shared
  // DocumentBuilder).  By the time lowering runs, every page is
  // already an explicit AST node, so `ui.pages` carries the full
  // canonical set straight from `lowerUi` — no IR-level pass
  // needed.  The IR-level expander remains as a no-op shim for
  // any caller that constructs a `LoomModel` outside the standard
  // `parseHelper` / `DocumentBuilder` pipeline (it just returns
  // the existing pages unchanged).
  return {
    ...sys,
    apis: withoutDroppedBuiltinRoutes(
      sys.apis,
      sys.subdomains.flatMap((m) => m.contexts),
      live,
    ),
    subdomains: subdomainsWithOwner,
    deployables,
    needs,
    resourceInterfaces,
    structuralErrorStatuses,
  };
}

// Resolve the default access interface for every resource from its
// sourceType (via the storage it `use:`s) and kind.  RFC §3.5.
function deriveResourceInterfaces(sys: SystemIR): Record<string, LoomInterface> {
  const storeType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  const out: Record<string, LoomInterface> = {};
  for (const r of sys.dataSources) {
    const sourceType = storeType.get(r.storageName);
    if (!sourceType) continue;
    const iface = defaultInterfaceFor(sourceType, r.kind);
    if (iface) out[r.name] = iface;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Need derivation — the implicit "need" layer (RFC §3.3).
//
// A context's aggregates determine which data kinds it requires:
//   - `state`    when at least one aggregate is persistedAs: state (the
//                default) — it needs a primary state store;
//   - `eventLog` when at least one aggregate is persistedAs: eventLog —
//                it needs an event stream.
// (snapshot / cache / replica are optional secondary stores, never
// *required* by an aggregate, so they are not needs.)  Capabilities are
// the base set each kind implies; a `resource`'s sourceType must offer
// them (checked in IR validation).  Mirrors `coverageGapReason` in
// `src/ir/validate/validate.ts`.
// ---------------------------------------------------------------------------

function deriveNeeds(subdomains: EnrichedSubdomainIR[]): NeedIR[] {
  const needs: NeedIR[] = [];
  for (const sub of subdomains) {
    for (const ctx of sub.contexts) {
      if (ctx.aggregates.length > 0) {
        const hasState = ctx.aggregates.some((a) => (a.persistedAs ?? "state") === "state");
        const hasEventLog = ctx.aggregates.some((a) => a.persistedAs === "eventLog");
        if (hasState) {
          needs.push({
            contextName: ctx.name,
            kind: "state",
            capabilities: ["state", "crud", "query"],
          });
        }
        if (hasEventLog) {
          needs.push({ contextName: ctx.name, kind: "eventLog", capabilities: ["append", "read"] });
        }
      }
      // Usage-derived needs: a resource-op `files.put(...)` means the
      // context requires the verb's capability of its `(context, kind)` resource.
      // Union per kind so a context using several verbs of one resource needs all
      // their capabilities.  Scan every place a resource-op can appear, walking
      // DEEP through each expression (a resource-op nested inside an `assign`
      // value / `emit` field / call arg — not just a bare `resource-call` /
      // `expr-let` — must still derive its need) so `validateNeedCapabilities`
      // never misses one (audit finding: this walked only two statement shapes,
      // and only workflow bodies — not command/query handlers or domain services).
      const byKind = new Map<DataSourceKind, Set<string>>();
      const noteResourceOp = (e: ExprIR): void => {
        if (e.kind === "call" && e.callKind === "resource-op" && e.resourceOp) {
          const { resourceKind, capability } = e.resourceOp;
          if (!capability) return;
          const set = byKind.get(resourceKind) ?? new Set<string>();
          set.add(capability);
          byKind.set(resourceKind, set);
        }
      };
      // Workflow bodies (creates / handlers / reactors, descending into nested
      // for-each / if-let via `allWorkflowStmts`; the deep walk over each is
      // idempotent for the re-visited nested statements).
      for (const wf of ctx.workflows) {
        for (const st of allWorkflowStmts(wf)) walkWorkflowStmtExprsDeep(st, noteResourceOp);
      }
      // Command / query handler bodies — separate context fields, same
      // `WorkflowStmtIR` shape (+ a `return <expr>` value).
      for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
        for (const st of h.statements) walkWorkflowStmtExprsDeep(st, noteResourceOp);
        if (h.returnValue) walkExprDeep(h.returnValue, noteResourceOp);
      }
      // Domain-service operation bodies (`StmtIR`).  Phase ⑦ REJECTS a
      // resource-op here (`loom.resource-op-outside-workflow` — no
      // domain-service emitter threads the client in), so in a model that
      // validates this scan finds nothing.  It stays because enrichment runs
      // BEFORE validation: dropping it would make an invalid model derive an
      // under-specified need set and trade the honest placement error for a
      // confusing capability-coverage one.
      for (const ds of ctx.domainServices ?? []) {
        for (const op of ds.operations)
          for (const st of op.body) walkStmtExprsDeep(st, noteResourceOp);
      }
      for (const [kind, caps] of byKind) {
        needs.push({ contextName: ctx.name, kind, capabilities: [...caps].sort() });
      }
    }
  }
  return needs;
}

// ---------------------------------------------------------------------------
// Migrations ownership — which deployable is responsible for emitting
// schema migrations against a given subdomain.
//
// Rule (walk `sys.deployables` in declaration order): the first deployable
// that hosts any context belonging to the subdomain AND whose platform
// owns a database wins.  Failing that, leave `migrationsOwner` undefined —
// no backend emits migrations for the subdomain (frontend-only
// subdomains, etc.).
//
// Database-bearing platforms are read from `PlatformSurface.needsDb` via
// `descriptorFor()` — single source of truth, mirrors the `isFrontend` check
// in `applyTargetsInheritance` below.
// ---------------------------------------------------------------------------

function assignMigrationsOwner(
  m: EnrichedSubdomainIR,
  deployables: DeployableIR[],
): EnrichedSubdomainIR {
  const contextNames = m.contexts.map((c) => c.name);
  const owner = deployables.find(
    (d) =>
      descriptorFor(d.platform).needsDb && contextNames.some((c) => d.contextNames.includes(c)),
  );
  if (owner) return { ...m, migrationsOwner: owner.name };
  return m;
}

// ---------------------------------------------------------------------------
// Registry self-scope (tenancy.md).
//
// Under `tenancy using <Registry>`, the registry aggregate is
// self-keyed: its "tenant" IS its own primary key (`tenantId ≡ <Registry>.id`).
// Every read of the registry must therefore be scoped to the caller's own
// tenant — `this.id == currentUser.<claim>` — a predicate the author never
// writes; it falls out of the tenancy declaration as a DERIVED type link.
//
// Derived here (the auto-`findAll` analog: a synthesized addition in the one
// pure pass) as an appended `contextFilters` entry with origin
// `TENANCY_SELF_SCOPE_ORIGIN`, so it rides the exact capability-filter
// pipeline `tenantOwned`'s filter uses on all five backends (drizzle read
// conjunction / EF HasQueryFilter / JPQL SpEL principal / SQLAlchemy
// conjunction / pinned Ecto `where:`).  Filters never gate creates, so the
// claim-less signup bootstrap (`POST /<registries>` with no or a foreign
// tenant claim) stays open by construction.
//
// The id-vs-claim type link is enforced by `tenancyClaimBinding`: same-typed
// claims compare directly; a `string` claim against an a guid id registry is
// bound as a guid at each backend's accessor site; anything else derives NO
// filter here and errors in IR validation (`loom.tenancy-claim-type-mismatch`).
//
// Idempotent: the origin marker makes a second enrichment pass a no-op.
// ---------------------------------------------------------------------------

/** Record the principal claim a tenant-scoped folded projection's rows are
 *  scoped by (`ProjectionIR.foldTenantClaim`).  The verdict reads the producers
 *  of the folded events across the whole system, which a backend emitting one
 *  context cannot see — see `fold-tenancy.ts`. */
function applyFoldTenancy(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const tenancy = sys.tenancy;
  if (!tenancy) return m;
  return {
    ...m,
    contexts: m.contexts.map((c) => ({
      ...c,
      projections: c.projections.map((p) =>
        foldTenancyVerdict(p, sys) === "scoped"
          ? { ...p, foldTenantClaim: tenancy.claimField, ...sharedFoldEvents(p, sys) }
          : p,
      ),
    })),
  };
}

/** Under a tenancy a workflow's instance rows carry the tenant that started them
 *  and are keyed by (tenant, correlation key) (`workflowInstanceRowScope`,
 *  `src/ir/plan/route-scope.ts`).  Recorded here because a backend emitting one
 *  context sees neither the system's `tenancy` nor its role catalogue.  A
 *  context a frozen backend hosts is left alone: its emitters key an instance
 *  by the correlation column, and the two share one migration chain. */
function applyWorkflowTenancy(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  if (!sys.tenancy) return m;
  const frozen = new Set(
    sys.deployables
      .filter((d) => !descriptorFor(d.platform).isFrontend && factsFor(d.platform)?.frozen === true)
      .flatMap((d) => d.contextNames),
  );
  return {
    ...m,
    contexts: m.contexts.map((c) =>
      frozen.has(c.name)
        ? c
        : {
            ...c,
            workflows: c.workflows.map((w) => ({
              ...w,
              instanceTenancy: {
                tenantlessReadable: readsTokenPermissionsOnly(
                  loweredWorkflow(w).instanceReadGate,
                  sys,
                ),
              },
            })),
          },
    ),
  };
}

function applyRegistrySelfScope(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const tenancy = sys.tenancy;
  if (!tenancy) return m;
  // A tenancy whose deployables all name the tenant by header or path has no
  // claim: the registry is scoped to the operating tenant instead.
  const member = tenancy.claimField || PRINCIPAL_OPERATING_TENANT;
  const claimType: TypeIR | undefined = tenancy.claimField
    ? sys.user?.fields.find((f) => f.name === tenancy.claimField)?.type
    : { kind: "primitive", name: "string" };
  // No user block / unknown claim → the AST validator already errors
  // (`loom.tenancy-unknown-claim`); nothing to derive from.
  if (!claimType) return m;
  const hasRegistry = m.contexts.some((c) =>
    c.aggregates.some((a) => a.name === tenancy.registryName),
  );
  if (!hasRegistry) return m;
  return {
    ...m,
    contexts: m.contexts.map((ctx) => ({
      ...ctx,
      aggregates: ctx.aggregates.map((agg) => {
        if (agg.name !== tenancy.registryName) return agg;
        // Already scoped (second enrichment pass) — keep byte-identical.
        if (loweredAggregate(agg).contextFilterOrigins.includes(TENANCY_SELF_SCOPE_ORIGIN))
          return agg;
        // Incompatible claim type: derive nothing — IR validation rejects
        // the model (`loom.tenancy-claim-type-mismatch`).
        if (tenancy.claimField && tenancyClaimBinding(claimType) === "mismatch") return agg;
        // The system principal in a frame with no tenant reads (and writes) every
        // registry row (#7368 Q14); it renders where every host of the registry
        // is a live target, so a frozen host keeps the scope it was locked with.
        const selfScope = (r: typeof agg, ctxName: string): ExprIR => {
          const own = buildRegistrySelfScopeFilter(r, member, claimType);
          const hosts = sys.deployables.filter((d) => d.contextNames.includes(ctxName));
          const live =
            hosts.length > 0 && hosts.every((d) => factsFor(d.platform)?.frozen === false);
          if (!live) return own;
          return {
            kind: "binary",
            op: "||",
            left: own,
            right: buildRegistrySystemRead(member, claimType),
            leftType: { kind: "primitive", name: "bool" },
            rightType: { kind: "primitive", name: "bool" },
            resultType: { kind: "primitive", name: "bool" },
          };
        };
        return {
          ...agg,
          contextFilters: [...loweredAggregate(agg).contextFilters, selfScope(agg, ctx.name)],
          contextFilterRefs: [...loweredAggregate(agg).contextFilterRefs, undefined],
          contextFilterOrigins: [
            ...loweredAggregate(agg).contextFilterOrigins,
            TENANCY_SELF_SCOPE_ORIGIN,
          ],
        } satisfies Partial<LoweredAggregateIR>;
      }),
    })),
  };
}

/** The membership table's partial unique key: one active membership of a
 *  person in a tenant. */
function applyMembershipActiveKey(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const membership = membershipAggregateOf(sys);
  if (!membership) return m;
  return {
    ...m,
    contexts: m.contexts.map((c) =>
      c.name !== membership.context.name
        ? c
        : {
            ...c,
            aggregates: c.aggregates.map((a) =>
              a.name === membership.aggregate.name
                ? { ...a, activeUniqueKey: membershipActiveKey(a) }
                : a,
            ),
          },
    ),
  };
}

/** With a membership, a caller also READS the registry row of every tenant they
 *  hold an active membership in, from any operating tenant (#7368 Q12): the
 *  registry's tenancy slot gains `|| exists <Member> …`
 *  (`buildRegistryMemberRead`).  A write still loads only the operating tenant's
 *  row (or one the write rung admits): the write scope is the slot as it stood
 *  before the widening, so a gate reading `currentUser.role` reads the role in
 *  that row's tenant (Q8).  Runs after the policy composition, which leaves the
 *  slot holding the floor and any rung, and before `deny`, whose write
 *  sentinel it keeps. */
function applyRegistryMemberRead(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const registry = sys.tenancy?.registryName;
  const membership = membershipAggregateOf(sys)?.aggregate;
  if (!registry || !membership) return m;
  const principalId: TypeIR = sys.user?.fields.find((f) => f.name === "id")?.type ?? {
    kind: "primitive",
    name: "string",
  };
  const bool: TypeIR = { kind: "primitive", name: "bool" };
  return {
    ...m,
    contexts: m.contexts.map((ctx) => ({
      ...ctx,
      aggregates: ctx.aggregates.map((agg) => {
        if (agg.name !== registry) return agg;
        const slot = tenancySlot(agg);
        const prior = slot === undefined ? undefined : loweredAggregate(agg).contextFilters[slot];
        if (slot === undefined || prior === undefined) return agg;
        // Already widened (second enrichment pass) — keep byte-identical.
        let widened = false;
        walkExprDeep(prior, (x) => {
          if (x.kind === "exists" && x.ignoring !== undefined) widened = true;
        });
        if (widened) return agg;
        const or = (left: ExprIR, right: ExprIR): ExprIR => ({
          kind: "binary",
          op: "||",
          left,
          right,
          leftType: bool,
          rightType: bool,
          resultType: bool,
        });
        const member = membership && buildRegistryMemberRead(agg, membership, principalId);
        if (!member) return agg;
        const filters = [...loweredAggregate(agg).contextFilters];
        if (agg.tenancyFloor !== undefined) {
          // A policy-shaped registry: the member read widens the floor the row
          // scope composes from, so the read composite is the fact's rendering
          // of the widened floor; the write composite keeps the bare floor
          // (`rowScope` strips the widening for a write).
          const widened = { ...agg, tenancyFloor: or(agg.tenancyFloor, member) };
          const policy = {
            policyReadLevels: ctx.policyReadLevels ?? [],
            policyWriteLevels: ctx.policyWriteLevels ?? [],
            policyRowRules: ctx.policyRowRules ?? [],
            policyDenies: ctx.policyDenies ?? [],
          };
          filters[slot] = composeRowScope(rowScope(widened, "read", policy, principalId))!;
          return { ...widened, contextFilters: filters } satisfies Partial<LoweredAggregateIR>;
        }
        filters[slot] = or(prior, member);
        return {
          ...agg,
          contextFilters: filters,
          writeScopeFilter: loweredAggregate(agg).writeScopeFilter ?? prior,
        } satisfies Partial<LoweredAggregateIR>;
      }),
    })),
  };
}

// ---------------------------------------------------------------------------
// `policy { deny [write] on X }` — the DENY-WINS carve-out.  For each denied
// aggregate:
//   - deny READ  → append the always-false `buildDenyFilter` sentinel to the
//     aggregate's read `contextFilters` (every backend ANDs these into every
//     read, so the read set is empty → findAll `[]`, findById 404; and because
//     the write command load reuses the read filter, writes fail too).
//   - deny WRITE → overwrite the aggregate's `writeScopeFilter` with the
//     sentinel (all 5 backends already consume it → `GetByIdForWrite` loads
//     nothing → mutation 404).  Reads are untouched.
// The appended always-false term dominates every other read term, so deny WINS
// over any `allow` on the same target.  Deny is NOT restricted to tenant-owned aggregates — the seams it uses exist on every
// aggregate.  Byte-neutral when no context declares a deny.
// ---------------------------------------------------------------------------

function applyPolicyDenies(m: EnrichedSubdomainIR): EnrichedSubdomainIR {
  const anyDeny = m.contexts.some((c) => (c.policyDenies ?? []).length > 0);
  if (!anyDeny) return m;
  return {
    ...m,
    contexts: m.contexts.map((ctx) => {
      const denies = ctx.policyDenies ?? [];
      if (denies.length === 0) return ctx;
      const readDenied = new Set(denies.filter((d) => d.access === "read").map((d) => d.aggregate));
      const writeDenied = new Set(
        denies.filter((d) => d.access === "write").map((d) => d.aggregate),
      );
      return {
        ...ctx,
        aggregates: ctx.aggregates.map((agg) => {
          const readHit = readDenied.has(agg.name);
          const writeHit = writeDenied.has(agg.name);
          if (!readHit && !writeHit) return agg;
          let next = agg;
          // Idempotence: at most ONE deny term per aggregate.  `readDenied` is
          // a Set of aggregate names, so a single pass can only ever add one —
          // but the append below was unconditional, and enrichment re-run over
          // an already-enriched model added a second identical term (and a
          // second `contextFilterOrigins` slot with it).  Found by running the
          // idempotence property over the CORPUS rather than the four examples
          // `properties.test.ts` could afford: `policy-deny` and
          // `policy-document` are the only fixtures carrying a `deny`, and
          // neither example set has one.  Harmless in the pipeline (enrichment
          // runs once) and harmless in meaning (an AND of a term with itself),
          // but the contract it violated is the one every re-entrant caller —
          // the playground re-enriching an edited model, a cached IR — is
          // entitled to rely on.  `buildDenyFilter` has exactly one call site
          // that touches `contextFilters` (this one), so the guard is a no-op
          // on a first pass by construction.
          if (readHit && !loweredAggregate(next).contextFilters.some(isDenyFilter)) {
            // Append the always-false term to the read filter list (deny wins:
            // it dominates every other term in the list).  Its
            // ref and origin slots are `undefined`: the deny is a bare filter,
            // never `ignoring`-bypassable — the desired semantics for a
            // carve-out.
            const denied: Partial<LoweredAggregateIR> = {
              contextFilters: [...loweredAggregate(next).contextFilters, buildDenyFilter(agg)],
              contextFilterRefs: [...loweredAggregate(next).contextFilterRefs, undefined],
              contextFilterOrigins: [...loweredAggregate(next).contextFilterOrigins, undefined],
            };
            next = { ...next, ...denied };
          }
          // A denied read denies writes too.  The read term above already does
          // that wherever the command load reuses the read scope; an explicit
          // write scope (a policy rule's) must say it itself.
          if (writeHit || (readHit && loweredAggregate(next).writeScopeFilter !== undefined)) {
            // The carve-out is the aggregate's whole write scope.
            const denyWrite: Partial<LoweredAggregateIR> = {
              writeScopeFilter: buildDenyFilter(agg),
            };
            next = { ...next, ...denyWrite };
          }
          return next;
        }),
      };
    }),
  };
}

/** `withSiblingValueObjects` over a flat list of peer contexts (the legacy
 *  top-level, no-`system` lowering shape). */
function attachSiblingValueObjects(
  contexts: EnrichedBoundedContextIR[],
): EnrichedBoundedContextIR[] {
  const pool = dedupeValueObjectsByName(contexts.flatMap((c) => c.valueObjects));
  const enumPoolAll = dedupeEnumsByName(contexts.flatMap((c) => c.enums));
  return contexts.map((c) =>
    withSiblingEvents(withSiblingEnums(withSiblingValueObjects(c, pool), enumPoolAll), contexts),
  );
}

/** First-declaration-wins de-dup of a VO list by name — the same rule the
 *  lowering-time ambient decl index uses for a cross-context name collision. */
function dedupeValueObjectsByName(vos: EnrichedValueObjectIR[]): EnrichedValueObjectIR[] {
  const seen = new Set<string>();
  const out: EnrichedValueObjectIR[] = [];
  for (const v of vos) {
    if (seen.has(v.name)) continue;
    seen.add(v.name);
    out.push(v);
  }
  return out;
}

/** Attach the pool of value objects declared in the OTHER contexts of the same
 *  system, so an emitter that must MATERIALISE a referenced VO (a .NET DTO
 *  record, a frontend zod schema) can resolve a cross-context name.  Own names
 *  shadow.  Set to `undefined` (dropped) when there is nothing to add, so a
 *  single-context model's IR is unchanged and `enrich(enrich(m))` still
 *  deep-equals `enrich(m)`. */
function withSiblingValueObjects(
  ctx: EnrichedBoundedContextIR,
  systemValueObjects: EnrichedValueObjectIR[],
): EnrichedBoundedContextIR {
  const own = new Set(ctx.valueObjects.map((v) => v.name));
  const siblings = systemValueObjects.filter((v) => !own.has(v.name));
  const { siblingValueObjects: _previous, ...rest } = ctx;
  return siblings.length > 0 ? { ...rest, siblingValueObjects: siblings } : rest;
}

/** Attach the events of the other contexts of the same system.  All of them,
 *  same names included: a reader joins what each declaration says
 *  (`eventsNamed`). */
function withSiblingEvents(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly BoundedContextIR[],
): EnrichedBoundedContextIR {
  const siblings = contexts.filter((c) => c.name !== ctx.name).flatMap((c) => c.events);
  const { siblingEvents: _previous, ...rest } = ctx;
  return siblings.length > 0 ? { ...rest, siblingEvents: siblings } : rest;
}

/** First-declaration-wins de-dup of an enum list by name — the enum twin of
 *  `dedupeValueObjectsByName`, and the same rule the lowering-time ambient
 *  decl index uses for a cross-context name collision. */
function dedupeEnumsByName(enums: EnumIR[]): EnumIR[] {
  const seen = new Set<string>();
  const out: EnumIR[] = [];
  for (const e of enums) {
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    out.push(e);
  }
  return out;
}

/** Attach the pool of enums declared in the OTHER contexts of the same system —
 *  the enum twin of `withSiblingValueObjects`, with the same shadowing rule and
 *  the same `undefined`-when-empty discipline so a single-context model's IR is
 *  unchanged and `enrich(enrich(m))` still deep-equals `enrich(m)`. */
function withSiblingEnums(
  ctx: EnrichedBoundedContextIR,
  systemEnums: EnumIR[],
): EnrichedBoundedContextIR {
  const own = new Set(ctx.enums.map((e) => e.name));
  const siblings = systemEnums.filter((e) => !own.has(e.name));
  const { siblingEnums: _previous, ...rest } = ctx;
  return siblings.length > 0 ? { ...rest, siblingEnums: siblings } : rest;
}

export function enrichContext(
  ctx: BoundedContextIR,
  rootValueObjects: EnrichedValueObjectIR[] = [],
  rootEnums: EnumIR[] = [],
  urlStyle: "literal" | "resource" = "literal",
  rootPayloads: PayloadIR[] = [],
): EnrichedBoundedContextIR {
  // Fold the ambient root-level VOs / enums into the context's
  // effective set so every per-context emitter sees them as if they
  // were declared locally.  A root-level VO / enum with the same
  // name as a context-local one would shadow; the validator should
  // reject collisions before we get here (Stage A check).
  const ownVoNames = new Set(ctx.valueObjects.map((v) => v.name));
  const ownEnumNames = new Set(ctx.enums.map((e) => e.name));
  const valueObjects: EnrichedValueObjectIR[] = [
    ...ctx.valueObjects.map(enrichValueObject),
    ...rootValueObjects.filter((v) => !ownVoNames.has(v.name)),
  ];
  const enums = [...ctx.enums, ...rootEnums.filter((e) => !ownEnumNames.has(e.name))];
  // Aggregate-inheritance (I2 foundation): a concrete `extends Base` inherits
  // the abstract base's declared fields into its own field list — base fields
  // first (after id), then own — so its `wireShape` and every backend DTO
  // carry the shared shape.  Backend-neutral: both `sharedTable` (TPH) and
  // `ownTable` (TPC) need the merged shape.  Resolved within the context (the
  // common case); a cross-context base is left to the emission slice.  Own
  // fields shadow a like-named base field (no overriding semantics; a
  // redeclaration validator can tighten this later).  Storage emission of the
  // hierarchy itself (table strategy, discriminator, polymorphic queries) is
  // not wired yet — see the `inheritance-storage-unwired` IR-validate warning.
  const byName = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  // Walk the FULL transitive `extends` chain (Dog → Pet → Animal), merging
  // every ancestor's declared fields — not just the direct base — so a
  // grandparent's fields reach the concrete's wireShape / DTO and stay
  // consistent with the TPH table that carries their columns.  Root-most
  // fields come first (`[...grandbase, ...base, ...own]`); a nearer field
  // shadows a like-named ancestor field.  `seen` guards a malformed cycle
  // (a language-side `extends`-cycle validator may reject these upstream —
  // this just keeps the walk finite if one slips through).
  const mergedFieldsFor = (a: AggregateIR, seen: Set<string>): FieldIR[] => {
    if (!a.extendsAggregate || seen.has(a.name)) return a.fields;
    seen.add(a.name);
    const base = byName.get(a.extendsAggregate);
    if (!base) return a.fields;
    const baseFields = mergedFieldsFor(base, seen);
    const ownNames = new Set(a.fields.map((f) => f.name));
    const inherited = baseFields.filter((f) => !ownNames.has(f.name));
    return inherited.length > 0 ? [...inherited, ...a.fields] : a.fields;
  };
  // A base's `derived` getters are members of every concrete below it: they
  // ride its wire after the containments and may be read by its own bodies.
  // Same order and shadowing as the fields; `apiReadFields` (macros) builds the
  // scaffolded response record by the same rule.
  const mergedDerivedFor = (a: AggregateIR, seen: Set<string>): DerivedIR[] => {
    if (!a.extendsAggregate || seen.has(a.name)) return a.derived;
    seen.add(a.name);
    const base = byName.get(a.extendsAggregate);
    if (!base) return a.derived;
    const ownNames = new Set([...a.fields, ...a.derived, ...a.contains].map((m) => m.name));
    const inherited = mergedDerivedFor(base, seen).filter((d) => !ownNames.has(d.name));
    return inherited.length > 0 ? [...inherited, ...a.derived] : a.derived;
  };
  // `a`'s ancestors, root-most first.
  const ancestorsOf = (a: AggregateIR): AggregateIR[] => {
    const chain: AggregateIR[] = [];
    const seen = new Set<string>([a.name]);
    for (let next = a.extendsAggregate; next && !seen.has(next); ) {
      seen.add(next);
      const base = byName.get(next);
      if (!base) break;
      chain.unshift(base);
      next = base.extendsAggregate;
    }
    return chain;
  };
  // A base's functions are members of every concrete below it, so its getters,
  // its rules and the concrete's own bodies can call them.  A nearer function
  // of the name wins.
  const inheritedFunctionsFor = (a: AggregateIR): FunctionIR[] => {
    const byFn = new Map(ancestorsOf(a).flatMap((b) => b.functions.map((f) => [f.name, f])));
    for (const f of a.functions) byFn.delete(f.name);
    return [...byFn.values()];
  };
  // A base's rules bind every concrete below it.  None shadows another: a rule
  // is keyed by the aggregate that declares it, so two of one name both hold.
  // A model enriched before already holds them: the same rule counts once.
  const inheritedInvariantsFor = (a: AggregateIR): InvariantIR[] => {
    const own = new Set(a.invariants);
    return [...new Set(ancestorsOf(a).flatMap((b) => b.invariants))].filter((i) => !own.has(i));
  };
  // A concrete's writes are bound by every `unique (…)` key an ancestor
  // declares, so the keys land on the concrete too.  Root-most keys first.
  //   * TPC (`ownTable`): the concrete is a standalone table — without the copy
  //     the key reaches no table at all (an abstract TPC base owns none) and
  //     every per-table derivation keyed on `agg.uniqueKeys` (the migration's
  //     `<table>_<cols>_uq` index on all five backends + Dapper's DbSchema)
  //     silently drops it.  The keys are per TABLE, so duplicates ACROSS
  //     sibling concretes are not prevented — `loom.unique-tpc-not-hierarchy-
  //     wide` says so on the base.
  //   * TPH (`sharedTable`): the base's shared table already carries the ONE
  //     index (`tphTableForAggregate` reads the base's keys; a TPH concrete
  //     emits no table), but the concrete's WRITE surface still has to map the
  //     23505 it raises — the Hono per-router 409 arm and the Ecto
  //     `unique_constraint` (named for the shared table) gate on the
  //     concrete's own `uniqueKeys`, so without the copy a duplicate answered 500.
  const inheritedUniqueKeysFor = (a: AggregateIR, seen: Set<string>): UniqueKeyIR[] => {
    if (!a.extendsAggregate || seen.has(a.name)) return [];
    seen.add(a.name);
    const base = byName.get(a.extendsAggregate);
    if (!base) return [];
    return [...inheritedUniqueKeysFor(base, seen), ...(base.uniqueKeys ?? [])];
  };
  // Filters and capability tags inherit the same way (`inheritBaseCapabilities`).
  const withInheritance = inheritBaseCapabilities(ctx.aggregates).map((a) => {
    if (!a.extendsAggregate) return a;
    const merged = mergedFieldsFor(a, new Set<string>());
    const fieldsChanged = merged !== a.fields;
    const derived = mergedDerivedFor(a, new Set<string>());
    const functions = inheritedFunctionsFor(a);
    const invariants = inheritedInvariantsFor(a);
    const own = a.uniqueKeys ?? [];
    const ownKeys = new Set(own.map((uk) => loweredUniqueKey(uk).columns.join(",")));
    const inherited =
      isTpcConcrete(a, ctx.aggregates) || isTphConcrete(a, ctx.aggregates)
        ? inheritedUniqueKeysFor(a, new Set<string>()).filter(
            (uk) => !ownKeys.has(loweredUniqueKey(uk).columns.join(",")),
          )
        : [];
    if (
      !fieldsChanged &&
      derived === a.derived &&
      [inherited, functions, invariants].every((m) => m.length === 0)
    ) {
      return a;
    }
    return {
      ...a,
      fields: merged,
      derived,
      functions: [...functions, ...a.functions],
      invariants: [...invariants, ...a.invariants],
      ...(inherited.length > 0 ? { uniqueKeys: [...inherited, ...own] } : {}),
    };
  });
  // A `mask unless` field's write sinks inherit its predicate as a hoisted
  // gate (`mask-gates.ts`).
  // `allow share on X` gates the lifecycle of X's share (`share-gates.ts`).
  // `write X requires` gates every write of X (`policy-write-gates.ts`).
  const aggregates = applyPolicyWriteGates(
    applyShareGates(
      withInheritance.map((a) => applyMaskWriteGates(enrichAggregate(a, valueObjects, urlStyle))),
      ctx.policyShareGates,
    ),
    ctx.policyWriteGates,
  );
  // paged-run (paged-queryHandler): a paged `queryHandler` over
  // `Repo.all(<Criterion>)` needs the #1904 paged FIND repo-method synthesized
  // onto its aggregate's repository so the Hono handler can call it.  Layered
  // on top of the auto-`findAll` repositories; the synthesized find is flagged
  // so the aggregate router does NOT auto-expose it (the queryHandler's own
  // route is the exposure).
  const repositories = synthesizeBypassReadFinds(
    synthesizeKeyLookupFinds(
      synthesizePagedQueryHandlerFinds(
        // `ensureHistoryFind` layers on top of `ensureFindAll` — it reads the `all`
        // find's gate + `ignoring` stance, so the implicit `all` must exist first.
        // `applyPolicyReadGates` sits between them: it puts the
        // `policy { read X requires … }` gate on the injected `all`, which
        // history then copies.
        ensureHistoryFind(
          aggregates,
          applyPolicyReadGates(
            // An abstract base's repository node types and lowers its reads
            // and ends here: its subtypes' own repositories answer them.
            ensureFindAll(
              aggregates,
              ctx.repositories.filter(
                (r) => !aggregates.some((a) => a.isAbstract && a.name === r.aggregateName),
              ),
            ),
            ctx.policyReadGates,
          ),
          ctx.payloads,
          ctx.policyReadGates,
        ),
        ctx.queryHandlers,
        ctx.criteria,
        ctx.retrievals,
      ),
      aggregates,
      keyLookupReads(ctx),
    ),
    aggregates,
    ctx.criteria,
    bypassReads(ctx),
  );
  // Idempotent: drop any synthesized payloads from a prior enrichment pass
  // before re-appending, so `enrich(enrich(m))` deep-equals `enrich(m)`.
  // Author-declared payloads (no `synthesized` flag) are preserved.  The
  // `?? []` tolerates IR hand-constructed outside the standard lowering
  // pipeline (test fixtures, the IR-level expander shim) that predate the
  // `payloads` field — lowering always populates it for real sources.
  // Ambient root-level payloads (exception-less.md A1) fold in like root VOs:
  // a context-local payload of the same name shadows.  Folded before generic /
  // union monomorphization so an `or`-union naming an ambient `NotFound`
  // resolves its fields here.
  const ownPayloadNames = new Set(
    (ctx.payloads ?? []).filter((p) => !p.synthesized).map((p) => p.name),
  );
  const basePayloads = [
    ...(ctx.payloads ?? []).filter((p) => !p.synthesized),
    ...rootPayloads.filter((p) => !ownPayloadNames.has(p.name)),
  ];
  // P3b (payload-transport-layer.md): monomorphize every distinct generic
  // carrier instantiation (`string paged`, `Customer envelope`) reachable from
  // a type position into a concrete, named `PayloadIR`.  Backends map a `genericInstance` reference to
  // this payload's name and emit its DTO.  Deduped per context by name.
  const mono = monomorphizeGenericInstances(aggregates, valueObjects, repositories, basePayloads);
  const withGenerics = [...basePayloads, ...mono];
  // P4 (payload-transport-layer.md): monomorphize every distinct *anonymous*
  // union (`A or B`) reachable from a type position into a named
  // `PayloadIR` carrying `variants` — sibling to the generic monomorphization
  // above.  Named unions (`payload Foo = A or B`) already carry `variants` from
  // lowering, so they pass through `withGenerics` and are skipped here by name.
  const unions = monomorphizeUnions(aggregates, valueObjects, withGenerics);
  const payloads = [...withGenerics, ...unions];
  // Derive each workflow's tail-position success type once, so the backends
  // can narrow `{:ok, term()}` to a concrete `{:ok, T}` instead of re-walking
  // the body per emitter (static-analysis-followups.md).
  const workflows = ctx.workflows
    .map(enrichWorkflowReturnType)
    .map((wf) => enrichWorkflowInstanceShape(wf, ctx.payloads));
  // In-process dispatch slice: the channel-routed subscription join.
  const eventSubscriptions = deriveEventSubscriptions(ctx.channels, workflows);
  // criterion.md, use site 3: materialise the synthetic retrievals that back
  // the `Repo.all(<Criterion>)` calls lowered into this context's
  // workflows, so they ride the existing retrieval pipeline on every backend.
  const retrievals = synthesizeFindAllRetrievals(
    ctx.retrievals,
    workflows,
    ctx.criteria,
    ctx.domainServices,
    ctx.queryHandlers,
    ctx.commandHandlers,
  );
  const projections = ctx.projections.map((p) => enrichProjection(p, aggregates, ctx.payloads));
  // The gates a hand-written body answers to: the author's `read` lines, and a
  // deny gate for each built-in none of them names.
  const bodyReadGates = withBuiltinReadDenials(ctx.policyReadGates, aggregates);
  const reads = {
    aggregates,
    repositories,
    criteria: ctx.criteria,
    retrievals,
    domainServices: ctx.domainServices,
  };
  const queryHandlers = applyHandlerProjectionReadGates(
    applyHandlerInstanceReadGates(
      applyHandlerReadGates(ctx.queryHandlers, bodyReadGates, reads),
      ctx.workflows,
    ),
    ctx.projections ?? [],
  );
  const commandHandlers = applyHandlerReadGates(ctx.commandHandlers, bodyReadGates, reads);
  // One null rule for an ordinary query predicate (`nullSafeFilter`): a
  // negated or inequality filter on an optional column answers what the same
  // criterion answers in memory, on every SQL path.  Applied to the ordinary
  // reads only — never to a capability / policy / tenancy scope or a write
  // scope, whose absent-claim rule is their own.
  return {
    ...ctx,
    queryHandlers,
    commandHandlers,
    valueObjects,
    enums,
    aggregates,
    repositories: repositories.map((r) => ({
      ...r,
      finds: r.finds.map((f) => (f.filter ? { ...f, filter: nullSafeFilter(f.filter) } : f)),
    })),
    payloads,
    workflows: applyWorkflowReadGates(workflows, bodyReadGates, ctx.domainServices),
    projections: projections.map((p) =>
      p.query?.filter ? { ...p, query: { ...p.query, filter: nullSafeFilter(p.query.filter) } } : p,
    ),
    retrievals: retrievals.map((r) => ({ ...r, where: nullSafeFilter(r.where) })),
    criteria: ctx.criteria.map((c) => ({ ...c, body: nullSafeFilter(c.body) })),
    eventSubscriptions,
  };
}

/** Walk every workflow statement body (creates / handlers / reactors / event
 *  folds), descending into every nested body (`for-each` / `if-let` /
 *  `match` arms). */
function allWorkflowStmts(wf: WorkflowIR): WorkflowStmtIR[] {
  // `appliers` are pure event folds over workflow state (StmtIR, no repo
  // calls), so they carry no `Repo.findAll` — excluded from the walk.
  const roots: WorkflowStmtIR[][] = [
    ...(wf.creates ?? []).map((c) => c.statements),
    ...(wf.subscriptions ?? []).map((s) => s.statements),
  ];
  const out: WorkflowStmtIR[] = [];
  for (const r of roots) for (const st of r) walkWorkflowStmtsDeep(st, (n) => out.push(n));
  return out;
}

/** Every natural-key read (`Repo.getBy(…)` / `Repo.findBy(…)`) the context's
 *  bodies make — workflows, explicit handlers and domain-service operations,
 *  the three bodies a repository read lowers in.  Each names the method
 *  `synthesizeKeyLookupFinds` adds to its repository. */
function keyLookupReads(ctx: BoundedContextIR): KeyLookupRead[] {
  const out: KeyLookupRead[] = [];
  const noteStmt = (st: WorkflowStmtIR): void => {
    if (st.kind === "repo-let" && st.key && isKeyLookupOp(st.op)) {
      out.push({ repoName: st.repoName, op: st.op, method: st.method, key: st.key });
    } else if (st.kind === "if-let" && st.key && st.findMethod) {
      out.push({
        repoName: st.repoName,
        op: st.op as KeyLookupRead["op"],
        method: st.findMethod,
        key: st.key,
      });
    }
  };
  for (const wf of ctx.workflows) for (const st of allWorkflowStmts(wf)) noteStmt(st);
  for (const h of [...(ctx.queryHandlers ?? []), ...(ctx.commandHandlers ?? [])]) {
    for (const st of flattenHandlerStmts(h.statements)) noteStmt(st);
  }
  for (const svc of ctx.domainServices ?? []) {
    for (const op of svc.operations) {
      for (const stmt of op.body) {
        walkStmtExprsDeep(stmt, (e) => {
          const read = e.kind === "call" && e.callKind === "repo-read" ? e.repoRead : undefined;
          if (read?.key && isKeyLookupOp(read.op)) {
            out.push({ repoName: read.repo, op: read.op, method: read.method, key: read.key });
          }
        });
      }
    }
  }
  return out;
}

/** Every widened single-row read (`Repo.find(<Criterion>) ignoring …` /
 *  `Repo.find(id) ignoring …`) the context's bodies make — an `if let`
 *  source in a workflow or explicit handler, or a read in a domain-service
 *  operation.  Each names the method `synthesizeBypassReadFinds` adds to its
 *  repository. */
function bypassReads(ctx: BoundedContextIR): BypassRead[] {
  const out: BypassRead[] = [];
  const noteStmt = (st: WorkflowStmtIR): void => {
    if ((st.kind === "if-let" || st.kind === "repo-let") && st.bypassRead) {
      out.push({ repoName: st.repoName, read: st.bypassRead });
    }
  };
  for (const wf of ctx.workflows) for (const st of allWorkflowStmts(wf)) noteStmt(st);
  for (const h of [...(ctx.queryHandlers ?? []), ...(ctx.commandHandlers ?? [])]) {
    for (const st of flattenHandlerStmts(h.statements)) noteStmt(st);
  }
  for (const svc of ctx.domainServices ?? []) {
    for (const op of svc.operations) {
      for (const stmt of op.body) {
        walkStmtExprsDeep(stmt, (e) => {
          const read = e.kind === "call" && e.callKind === "repo-read" ? e.repoRead : undefined;
          if (read?.bypassRead) out.push({ repoName: read.repo, read: read.bypassRead });
        });
      }
    }
  }
  // A context integration test reads through the aggregate's repository by
  // aggregate name (`let o = Order.find(id) ignoring …`).
  const noteTestExpr = (e: ExprIR): void => {
    if (e.kind !== "method-call" || !e.bypassRead || e.receiver.kind !== "ref") return;
    const aggName = e.receiver.name;
    const repo = ctx.repositories.find((r) => r.aggregateName === aggName);
    if (repo) out.push({ repoName: repo.name, read: e.bypassRead });
  };
  for (const t of ctx.tests ?? []) {
    for (const st of t.statements) {
      walkTestStmtExprsDeep(st, noteTestExpr);
    }
  }
  return out;
}

/** criterion.md, use site 3: materialise the synthetic `findAllBy<Criterion>`
 *  RetrievalIR for every `Repo.all(<Criterion>)` a workflow body lowered to
 *  a `synthCriterion`-marked `repo-run`.  The criterion's lowered `body` is
 *  already in the retrieval's own scope (params as `param` refs, candidate
 *  fields as `this-prop`), so it drops straight into `where`; the
 *  `criterionRef` (criterion params passed through as the retrieval's own
 *  params) keeps reifying backends calling the predicate fn.  Deduped by
 *  retrieval name, so many call sites share one retrieval. */
function synthesizeFindAllRetrievals(
  existing: RetrievalIR[] | undefined,
  workflows: WorkflowIR[],
  criteria: CriterionIR[] | undefined,
  domainServices: DomainServiceIR[] | undefined,
  queryHandlers?: QueryHandlerIR[],
  commandHandlers?: CommandHandlerIR[],
): RetrievalIR[] {
  const base = existing ?? [];
  const crits = criteria ?? [];
  const out = [...base];
  const seen = new Set(base.map((r) => r.name));
  // One materialisation step, shared by the workflow and domain-service scans:
  // build the `findAllBy<Criterion>` RetrievalIR from `{name, retrievalName,
  // sort?, loadPlan?}`, deduped by retrieval name so many call sites (and both
  // scan kinds) share one retrieval.
  const materialise = (synth: {
    name: string;
    retrievalName: string;
    sort?: SortTermIR[];
    loadPlan?: LoadPlanIR;
    stance?: ReadStance;
  }): void => {
    if (!synth.retrievalName || seen.has(synth.retrievalName)) return;
    const crit = crits.find((c) => c.name === synth.name);
    if (!crit) return; // a missing criterion is reported by the IR validator
    seen.add(synth.retrievalName);
    out.push({
      name: synth.retrievalName,
      params: crit.params,
      targetType: crit.targetType,
      where: crit.body,
      criterionRef: {
        name: crit.name,
        args: crit.params.map(
          (p): ExprIR => ({ kind: "ref", name: p.name, refKind: "param", type: p.type }),
        ),
      },
      // `sort:` / `loads:` shaping from an anonymous retrieval (criterion.md
      // use site 3); the retrieval emitters apply `.orderBy(...)` + the load
      // shape.  Default to no sort / whole-load for a bare `findAll` / `find`.
      sort: synth.sort ?? [],
      loadPlan: synth.loadPlan ?? { kind: "whole" },
      ...stanceOf(synth.stance),
    });
  };
  // A widened read of a DECLARED retrieval (`Repo.all(R) ignoring …`) runs
  // its own copy of `R`, named for the stance (`widenedRetrievalName`).
  const widen = (retrievalName: string, stance: ReadStance): void => {
    if (seen.has(retrievalName)) return;
    const baseName = retrievalBaseName(retrievalName, stance);
    const shared = base.find((r) => r.name === baseName);
    if (!shared || baseName === retrievalName) return; // refused by the IR validator
    seen.add(retrievalName);
    out.push({ ...shared, name: retrievalName, ...stanceOf(stance) });
  };
  // `Repo.all(<Criterion>)` (repo-run), the `if let` / `Repo.find(<Criterion>)`
  // (if-let) source and a `let`-bound `Repo.find(<Criterion>)` (repo-let) ride
  // a `findAllBy<Criterion>` retrieval; the single-result two carry no
  // sort/loads (they take the first row).  Collect the criterion + shaping
  // from whichever shape.
  const noteStmt = (st: WorkflowStmtIR): void => {
    if (st.kind === "repo-run" && st.synthCriterion) {
      materialise({
        name: st.synthCriterion.name,
        retrievalName: st.retrievalName,
        sort: st.synthSort,
        loadPlan: st.synthLoadPlan,
        stance: st,
      });
    } else if (st.kind === "repo-run" && hasStance(st)) {
      widen(st.retrievalName, st);
    } else if (st.kind === "if-let" && st.synthCriterion.name) {
      materialise({ name: st.synthCriterion.name, retrievalName: st.retrievalName });
    } else if (st.kind === "repo-let" && st.synthCriterion && st.retrievalName) {
      // `let c = Repo.find(<Criterion>)` — the same single-result run.
      materialise({ name: st.synthCriterion.name, retrievalName: st.retrievalName });
    }
  };
  for (const wf of workflows) for (const st of allWorkflowStmts(wf)) noteStmt(st);
  // Domain-service `reading`-tier bodies ride the SAME synthetic retrievals: a
  // `Repo.all(<Criterion>)` in a `domainService` operation lowers to a
  // `repo-read` Call carrying `synthCriterion` + `retrievalName` (mirror of the
  // workflow `repo-run`).  Walk every operation body so the retrieval the read
  // renders against actually exists on the generated repository — without this
  // the criterion is dropped and the read hits the whole-table `findAll`.
  for (const svc of domainServices ?? []) {
    for (const op of svc.operations) {
      for (const stmt of op.body) {
        collectRepoReadCriteria(stmt, materialise, widen);
      }
    }
  }
  // Explicit application-layer handlers (`queryHandler` / `commandHandler`) run
  // the SAME workflow-statement bodies, so a `Repo.all(<Criterion>)` inside
  // one materialises its `findAllBy<Criterion>`
  // retrieval exactly like a workflow — without this the criterion is dropped
  // and the read hits the whole-table `findAll` (or references a missing
  // method of it).  Underpins the paged-run queryHandler.
  for (const h of [...(queryHandlers ?? []), ...(commandHandlers ?? [])]) {
    for (const st of flattenHandlerStmts(h.statements)) noteStmt(st);
  }
  return out;
}

/** A read's `ignoring` stance, as a repo-run / find / retrieval carries it. */
type ReadStance = { bypassAll?: boolean; bypassCaps?: string[] };

function hasStance(s: ReadStance): boolean {
  return !!s.bypassAll || (s.bypassCaps?.length ?? 0) > 0;
}

/** The stance fields to spread onto a derived find / retrieval — none for a
 *  plain read, so its IR stays byte-identical. */
function stanceOf(s: ReadStance | undefined): ReadStance {
  if (s?.bypassAll) return { bypassAll: true };
  return s?.bypassCaps?.length ? { bypassCaps: [...s.bypassCaps] } : {};
}

/** Walk a flat handler statement body (`queryHandler` / `commandHandler`),
 *  descending into every nested body — the handler-body twin of
 *  `allWorkflowStmts` (handlers carry a flat `WorkflowStmtIR[]`, not the
 *  create/subscribe roots a workflow does). */
function flattenHandlerStmts(statements: WorkflowStmtIR[]): WorkflowStmtIR[] {
  const out: WorkflowStmtIR[] = [];
  for (const st of statements) walkWorkflowStmtsDeep(st, (n) => out.push(n));
  return out;
}

/** paged-run (paged-queryHandler): a `queryHandler H(...): <Agg> paged { let r =
 *  Repo.all(<Criterion>(args)); return r }` needs the #1904 paged FIND repo
 *  method emitted so the Hono handler can call it (COUNT + LIMIT/OFFSET + the
 *  `{items,page,pageSize,total,totalPages}` envelope).  Synthesize a paged
 *  `FindIR` named `findAllBy<Criterion>` onto the target aggregate's repository
 *  — `filter` = the criterion body, `returnType` = the handler's `<Agg> paged`,
 *  `criterionRef` = the criterion reified against its own params — flagged
 *  `synthesized` so the aggregate router skips its route / query-schema / DTO
 *  (the queryHandler owns the HTTP exposure).  Deduped by find name per repo. */
function synthesizePagedQueryHandlerFinds(
  repositories: RepositoryIR[],
  queryHandlers: QueryHandlerIR[] | undefined,
  criteria: CriterionIR[] | undefined,
  retrievals: RetrievalIR[] | undefined,
): RepositoryIR[] {
  const handlers = (queryHandlers ?? []).filter((h) => pagedReturn(h.returnType));
  if (handlers.length === 0) return repositories;
  const crits = criteria ?? [];
  const out = repositories.map((r) => ({ ...r, finds: [...r.finds] }));
  for (const h of handlers) {
    // The returned value must be a plain `let`-ref bound to a top-level
    // `Repo.all(<Criterion | Retrieval>)` statement — the only paged-run body
    // shape the five backends emit (`pagedRunStmt`).  Any other shape is left
    // un-synthesized: phase ⑦ refuses it (`loom.paged-query-handler-shape`)
    // before any emitter runs.
    const run = pagedRunStmt(h);
    // The whole collection pages through the repository's own list read.
    if (!run || pagedRunReadsList(run)) continue;
    const repo = out.find((r) => r.aggregateName === run.aggName);
    if (!repo) continue;
    if (repo.finds.some((f) => f.name === pagedRunFindName(run))) continue;
    if (run.synthCriterion) {
      const crit = crits.find((c) => c.name === run.synthCriterion!.name);
      if (!crit) continue;
      repo.finds.push({
        ...PLAIN_FIND_FLAGS,
        name: run.retrievalName,
        params: crit.params,
        returnType: h.returnType,
        filter: crit.body,
        criterionRef: {
          name: crit.name,
          args: crit.params.map(
            (p): ExprIR => ({ kind: "ref", name: p.name, refKind: "param", type: p.type }),
          ),
        },
        // The call site's `sort:` orders the page unless the caller picks a
        // whitelisted `sort` column, as a named retrieval's does.
        ...(run.synthSort && run.synthSort.length > 0 ? { defaultSort: run.synthSort } : {}),
        // A widened read (`… ignoring …`) pages past the filters it names;
        // its find is named for the stance, so it is never the shared one.
        ...stanceOf(run),
        synthesized: true,
      });
      continue;
    }
    // A named retrieval: its `where` filters the page, its `sort:` orders it
    // unless the caller picks a whitelisted `sort` column.  A widened read
    // pages the shared retrieval's `where` past the filters it names.
    const baseName = retrievalBaseName(run.retrievalName, run);
    const r = (retrievals ?? []).find((x) => x.name === baseName);
    if (!r) continue;
    repo.finds.push({
      ...PLAIN_FIND_FLAGS,
      name: pagedRunFindName(run),
      params: r.params,
      returnType: h.returnType,
      filter: r.where,
      ...(r.criterionRef ? { criterionRef: r.criterionRef } : {}),
      ...(r.sort.length > 0 ? { defaultSort: r.sort } : {}),
      ...stanceOf(run),
      synthesized: true,
    });
  }
  return out;
}

/** Walk an operation-body statement's expressions and materialise the synthetic
 *  retrieval behind every `repo-read` Call that carries a `synthCriterion`
 *  (`Repo.all(<Criterion>)` in a `domainService` reading op), or derive the
 *  widened copy of a declared retrieval a `Repo.all(R) ignoring …` read runs. */
function collectRepoReadCriteria(
  stmt: StmtIR,
  materialise: (synth: { name: string; retrievalName: string; stance?: ReadStance }) => void,
  widen: (retrievalName: string, stance: ReadStance) => void,
): void {
  walkStmtExprsDeep(stmt, (e) => {
    if (e.kind !== "call" || e.callKind !== "repo-read") return;
    const read = e.repoRead;
    if (!read?.retrievalName) return;
    if (read.synthCriterion) {
      materialise({
        name: read.synthCriterion.name,
        retrievalName: read.retrievalName,
        stance: read,
      });
    } else if (hasStance(read)) {
      widen(read.retrievalName, read);
    }
  });
}

/** Attach `returnType` (the tail-position success type) to a workflow, idempotently. */
function enrichWorkflowReturnType(wf: WorkflowIR): WorkflowIR {
  const returnType = computeWorkflowReturnType(wf);
  return returnType ? { ...wf, returnType } : wf;
}

/** Attach `instanceWireShape` (the persisted correlation-state row's wire
 *  shape) to a correlation-bearing workflow, idempotently — the
 *  workflow-instance analogue of an aggregate's `wireShape`
 *  (workflow-instance-visibility.md).  No-op for stateless workflows (no
 *  correlation field ⇒ no instance to read).  Event-sourced workflows DO carry
 *  it: `workflowInstanceWire` reads only `correlationField` + `stateFields`
 *  (both present on ES workflows), and the read body folds the per-correlation
 *  event stream instead of selecting a `<wf>_state` row.
 *
 *  A `response <W>Instance` record the author wrote is what an instance is
 *  answered as, so the shape is the state that record lists: state it leaves out
 *  reaches no caller. */
function enrichWorkflowInstanceShape(wf: WorkflowIR, payloads: readonly PayloadIR[]): WorkflowIR {
  if (!wf.correlationField) return wf;
  const whole = workflowInstanceWire(wf);
  const name = instanceRecordName(wf.name);
  const record = payloads.find((p) => p.kind === "response" && p.name === name);
  const listed = record?.fields.flatMap((f) => {
    const row = whole.find((w) => w.name === f.name);
    return row ? [{ ...row, type: f.type, optional: f.optional }] : [];
  });
  return { ...wf, instanceWireShape: listed ?? whole };
}

/** Derive a projection's canonical wire shape (projection.md) — the correlation
 *  field as the id token, then the remaining state fields a read discloses
 *  (`forApiRead`) as properties.
 *  Structurally identical to a workflow instance's `instanceWireShape`, so the
 *  read endpoint + query-time projection read reuse the same DTO machinery.
 *
 *  SHORTHAND (`view X = A where P` replacement): a query-time projection with a
 *  `from <Aggregate>` source and no declared fields / no `select` exposes the
 *  SOURCE aggregate's own read rows — so its `wireShape` is the source's
 *  declared response record (the `<Proj>Row` then equals `<Agg>Response`, and each
 *  backend returns the filtered source rows via the aggregate's `toWire`). */
function enrichProjection(
  proj: ProjectionIR,
  aggregates: EnrichedAggregateIR[],
  payloads: readonly PayloadIR[],
): ProjectionIR {
  if (isShorthandProjection(proj)) {
    const src = aggregates.find((a) => a.name === proj.query?.source);
    // The source's declared response record is the shape its rows serve; a
    // context no deployable hosts has none and serves no projection.
    if (src) {
      const wireShape = declaredResponseFor(payloads, src) ? responseWireFor(payloads, src) : [];
      return { ...proj, wireShape };
    }
    // A non-aggregate shorthand source (workflow / projection) is validator-
    // gated (`loom.projection-shorthand-nonaggregate`); fall through to the
    // empty-shape default, which never reaches emission.
  }
  // A query-time projection may declare its columns ONLY in its `select` —
  // `projection P { from X group by X.s  select s = X.s, n = count() }` is
  // legal, validates clean, and its READ path derives the columns from
  // `query.selects`.  Its WIRE path read `stateFields`, which is filled from
  // declared PROPERTY MEMBERS (`lower-projection.ts`) and is therefore empty
  // for that spelling — so the row schema came out with no columns at all:
  // node emitted `z.object({})` (and a `Record<string, never>[]` cast that
  // fails `tsc`), java emitted `record PRow()` and then constructed it with N
  // arguments, which does not compile.  The two paths had two sources of truth;
  // this makes the wire path fall back to the same one the read path uses.
  //
  // Only a FALLBACK: a projection that declares property members keeps them as
  // authoritative (a `select` then FILLS those declared fields), so no model
  // that works today changes shape.
  const fields: readonly FieldIR[] =
    proj.stateFields.length > 0 ? proj.stateFields : selectDerivedFields(proj);
  const corr = proj.correlationField;
  const corrField = fields.find((f) => f.name === corr);
  const wireShape: WireField[] = [];
  if (corrField) {
    wireShape.push({
      name: corrField.name,
      type: corrField.type,
      optional: corrField.optional,
      source: "id",
      access: "token",
    });
  }
  for (const f of forApiRead(fields)) {
    if (f.name === corr) continue;
    const mask = fieldMask(f);
    wireShape.push({
      name: f.name,
      type: f.type,
      optional: f.optional,
      source: "property",
      access: f.access ?? "editable",
      // The row's read contract: a masked column is null for a caller the
      // mask refuses, so every consumer of the shape types it nullable.
      ...(mask ? { maskUnless: mask } : {}),
    });
  }
  return { ...proj, wireShape };
}

/** The row columns a query-time projection declares in its `select` alone,
 *  shaped as the `FieldIR`s `enrichProjection` would have read off
 *  `stateFields`.  The lowered select already carries the resolved `type` per
 *  column, so nothing is re-derived here.
 *
 *  An aggregating column (`count()`, `sum(...)`) is NOT optional on the wire:
 *  every backend coalesces the empty-group case at the read site (`?? 0`), so
 *  the column is always present in the response. */
function selectDerivedFields(proj: ProjectionIR): readonly FieldIR[] {
  return (proj.query?.selects ?? []).map((s) => ({
    name: s.field,
    type: s.type,
    optional: false,
  })) as readonly FieldIR[];
}

/** The wire shape of a persisted workflow instance, without the state no read
 *  discloses (`forApiRead`): the correlation field as
 *  the `id`-shaped `token` row (mirroring an aggregate's synthetic `id`),
 *  then the remaining `stateFields` as `property` rows in declaration order.
 *  Order is the contract, exactly like an aggregate's read rows.  The
 *  correlation field keeps its declared name (it is a real column on the
 *  state table `workflowStateTableShape` derives), unlike an aggregate's
 *  always-`"id"` key. */
function workflowInstanceWire(wf: WorkflowIR): WireField[] {
  const corr = wf.correlationField;
  const fields = wf.stateFields ?? [];
  const corrField = fields.find((f) => f.name === corr);
  const out: WireField[] = [];
  if (corrField) {
    out.push({
      name: corrField.name,
      type: corrField.type,
      optional: corrField.optional,
      source: "id",
      access: "token",
    });
  }
  for (const f of forApiRead(fields)) {
    if (f.name === corr) continue;
    out.push({
      name: f.name,
      type: f.type,
      optional: f.optional,
      source: "property",
      access: f.access ?? "editable",
    });
  }
  return out;
}

/** The value a workflow's primary `run` body yields on the happy path — the
 *  result of its last value-binding statement, mirroring the `last-bind` rule
 *  the backends use to pick the `{:ok, <bind>}` return.  Returns `undefined`
 *  (keep the conservative `{:ok, term()}`) when the body has no value bind,
 *  ends in a loop/sequence whose tail type isn't a single bind, or the bound
 *  type isn't a safely-renderable leaf.  Pure — testable on synthetic IR. */
export function computeWorkflowReturnType(wf: WorkflowIR): TypeIR | undefined {
  const stmts = wf.statements;
  // A `repo-run` / `for-each` makes the body a sequence/loop, not a `with`-
  // chain — its tail is the loop's own `{:ok, _}`, not a named bind — so the
  // success type can't be pinned precisely.  Stay conservative.
  if (stmts.some((s) => s.kind === "repo-run" || s.kind === "for-each")) return undefined;
  // The return value is the LAST statement that binds a usable value, in
  // declaration order: `factory-let` / `repo-let` / `expr-let` (an `op-call`
  // binds `_`, so it never becomes the return — matching the emitter, which
  // only tracks statements carrying a `bindName`).
  for (let i = stmts.length - 1; i >= 0; i--) {
    const t = tailBindType(stmts[i]!);
    if (t) return isNarrowableType(t) ? t : undefined;
  }
  return undefined;
}

/** The type a binding statement contributes as a `with`-chain return value, or
 *  `undefined` if it binds nothing returnable. */
function tailBindType(stmt: WorkflowStmtIR): TypeIR | undefined {
  switch (stmt.kind) {
    case "factory-let":
      return { kind: "entity", name: stmt.aggName, declKind: "aggregate" };
    case "repo-let":
      // The `{:ok, name} <-` clause unwraps the loaded aggregate; strip any
      // declared `optional` so the success arm is the non-nil value.
      return stmt.returnType.kind === "optional" ? stmt.returnType.inner : stmt.returnType;
    case "expr-let":
      return stmt.type;
    case "instance-let":
      return stmt.read.op === "all"
        ? {
            kind: "array",
            element: { kind: "entity", name: stmt.workflowName, declKind: "workflow" },
          }
        : { kind: "entity", name: stmt.workflowName, declKind: "workflow" };
    case "projection-let":
      return stmt.read.op === "all" && !stmt.single
        ? {
            kind: "array",
            element: { kind: "entity", name: stmt.projectionName, declKind: "projection" },
          }
        : { kind: "entity", name: stmt.projectionName, declKind: "projection" };
    case "history-let":
      return { kind: "array", element: { kind: "primitive", name: "AuditEntry" } };
    case "event-stream-let":
      return {
        kind: "genericInstance",
        ctor: "paged",
        arg: { kind: "entity", name: eventStreamUnionName(stmt.aggName), declKind: "payload" },
      };
    // The kinds that bind no tail value.  `undefined` here means "this
    // statement contributes no return shape", which is what the workflow's
    // return-shape derivation wants for a guard, a write, a delete, a bare
    // call or a nesting statement.  Named rather than left to a `default:` so
    // a new BINDING `WorkflowStmtIR` kind is a `tsc` error here instead of
    // silently producing a workflow whose declared return type is `undefined`.
    case "assign":
    case "domain-service-call":
    case "emit":
    case "for-each":
    case "if-let":
    case "if":
    case "variant-match":
    case "fail":
    case "not-found":
    case "op-call":
    case "precondition":
    case "repo-delete":
    case "repo-run":
    case "requires":
    case "resource-call":
    case "send":
    case "with-user":
    case "with-tenant":
      return undefined;
    default: {
      const _exhaustive: never = stmt;
      void _exhaustive;
      return undefined;
    }
  }
}

/** Whether a type renders to a precise, non-widening backend typespec.  The
 *  transport-only carriers (`union` / `none` / `genericInstance`) and the
 *  UI-only `slot` collapse to `map()` — too loose to be worth narrowing to —
 *  so they fall back to the conservative `term()` arm. */
function isNarrowableType(t: TypeIR): boolean {
  switch (t.kind) {
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
    case "entity":
      return true;
    case "array":
      return isNarrowableType(t.element);
    case "optional":
      return isNarrowableType(t.inner);
    default:
      return false;
  }
}

/** Join workflow consumers (`on(e: Event)` reactors and event-triggered
 *  `create(e: Event) by` starters) — and projection folds — against the
 *  channels that `carries:` each event (channels.md; the in-process dispatch
 *  slice).
 *
 *  EVERY consumer yields a subscription, carried or not
 *  (**D-PROJECTION-IMPLICIT-SUB**): `on(e: E)` IS the subscription, and a
 *  `channel` is what makes delivery cross-deployable or durable, not what makes
 *  a handler run.  This function used to open with
 *  `if (!channels || channels.length === 0) return []` and then keep only
 *  events some channel `carries:` — so a projection fold (or reactor) on an
 *  uncarried event produced NO subscription on any backend, and the read-model
 *  row it folds was never written anywhere.  An uncarried consumer now carries
 *  `channel: undefined`, and every dispatcher builder treats that as in-process
 *  delivery.  When several channels carry one event the first by declaration
 *  order wins; diagnosing the ambiguity is a deferred validation rule.
 *
 *  Takes `channels` + `workflows` rather than a whole context so a backend can
 *  re-derive over its *merged* deployable context (every hosted context's
 *  channels ∪ workflows) — that union is what makes cross-context choreography
 *  fall out for free, since a reactor in one context can match a channel in
 *  another within the same deployable. */
export function deriveEventSubscriptions(
  channels: ChannelIR[],
  workflows: WorkflowIR[],
  projections: ProjectionIR[] = [],
): EventSubscriptionIR[] {
  // Tolerate hand-built IR fixtures that predate the `channels` / `creates`
  // fields (the real lowering pipeline always populates them).
  const carrier = (event: string): string | undefined =>
    (channels ?? []).find((ch) => ch.carries.includes(event))?.name;
  const subs: EventSubscriptionIR[] = [];
  // Projection folds subscribe like reactors, but every handler is an upsert
  // (load-or-allocate) — the dispatcher reads the `projection` discriminant.
  for (const proj of projections ?? []) {
    for (const on of proj.handlers) {
      subs.push({
        event: on.event,
        channel: carrier(on.event),
        workflow: proj.name,
        trigger: "on",
        param: on.param,
        projection: proj.name,
      });
    }
  }
  for (const wf of workflows ?? []) {
    for (const on of wf.subscriptions ?? []) {
      subs.push({
        event: on.event,
        channel: carrier(on.event),
        workflow: wf.name,
        trigger: "on",
        param: on.param,
      });
    }
    for (const create of wf.creates ?? []) {
      if (create.triggerKind !== "event" || !create.eventRef || !create.eventBinding) continue;
      subs.push({
        event: create.eventRef,
        channel: carrier(create.eventRef),
        workflow: wf.name,
        trigger: "create",
        param: create.eventBinding,
      });
    }
  }
  return subs;
}

/** Collect every distinct anonymous-union shape reachable from the context's
 *  type positions and synthesize a named `PayloadIR` (with `variants`) for each
 *  (deduped by `unionInstanceName`).  The union analogue of
 *  `monomorphizeGenericInstances`: backends map an inline-union reference to
 *  this payload's name and emit its tagged-wire `z.discriminatedUnion` DTO. */
function monomorphizeUnions(
  aggregates: EnrichedAggregateIR[],
  valueObjects: EnrichedValueObjectIR[],
  existing: PayloadIR[],
): PayloadIR[] {
  const found = new Map<string, TypeIR[]>();
  const scan = (type: TypeIR): void =>
    forEachUnion(type, (variants) => {
      found.set(unionInstanceName(variants), variants);
    });
  const scanAggregateLike = (node: {
    fields: FieldIR[];
    derived: DerivedIR[];
    functions: { params: { type: TypeIR }[]; returnType: TypeIR }[];
  }): void => {
    for (const f of node.fields) scan(f.type);
    for (const d of node.derived) scan(d.type);
    for (const fn of node.functions) {
      scan(fn.returnType);
      for (const p of fn.params) scan(p.type);
    }
  };
  for (const agg of aggregates) {
    scanAggregateLike(agg);
    for (const op of agg.operations) for (const p of op.params) scan(p.type);
    for (const part of agg.parts) scanAggregateLike(part);
  }
  for (const vo of valueObjects) scanAggregateLike(vo);
  for (const p of existing) {
    for (const f of p.fields) scan(f.type);
    for (const v of p.variants ?? []) scan(v);
  }

  const taken = new Set(existing.map((p) => p.name));
  const out: PayloadIR[] = [];
  for (const [name, variants] of found) {
    if (taken.has(name)) continue;
    taken.add(name);
    out.push({ name, kind: "payload", fields: [], variants, synthesized: true });
  }
  return out;
}

/** Collect every distinct generic-carrier instantiation reachable from the
 *  context's type positions and synthesize a concrete `PayloadIR` for each
 *  (deduped by monomorphized name).  Purely additive: the returned payloads
 *  name the instantiated shapes so backends can emit them as DTOs and resolve
 *  a `genericInstance` reference to the concrete name. */
function monomorphizeGenericInstances(
  aggregates: EnrichedAggregateIR[],
  valueObjects: EnrichedValueObjectIR[],
  repositories: RepositoryIR[],
  existing: PayloadIR[],
): PayloadIR[] {
  const found = new Map<string, { ctor: GenericCtorName; arg: TypeIR }>();
  const scan = (type: TypeIR): void =>
    forEachGenericInstance(type, (inst) => {
      found.set(genericInstanceName(inst.ctor, inst.arg), inst);
    });
  const scanAggregateLike = (node: {
    fields: FieldIR[];
    derived: DerivedIR[];
    functions: { params: { type: TypeIR }[]; returnType: TypeIR }[];
  }): void => {
    for (const f of node.fields) scan(f.type);
    for (const d of node.derived) scan(d.type);
    for (const fn of node.functions) {
      scan(fn.returnType);
      for (const p of fn.params) scan(p.type);
    }
  };
  for (const agg of aggregates) {
    scanAggregateLike(agg);
    for (const op of agg.operations) for (const p of op.params) scan(p.type);
    for (const part of agg.parts) scanAggregateLike(part);
  }
  for (const vo of valueObjects) scanAggregateLike(vo);
  for (const repo of repositories) {
    for (const find of repo.finds) {
      scan(find.returnType);
      for (const p of find.params) scan(p.type);
    }
  }
  for (const p of existing) for (const f of p.fields) scan(f.type);

  const taken = new Set(existing.map((p) => p.name));
  const out: PayloadIR[] = [];
  for (const [name, inst] of found) {
    if (taken.has(name)) continue;
    taken.add(name);
    out.push({
      name,
      kind: "payload",
      fields: genericShape(inst.ctor).fields(inst.arg),
      synthesized: true,
      generic: { ctor: inst.ctor, arg: inst.arg },
    });
  }
  return out;
}

/** Derive an action's HTTP path segment from the surfacing api's
 * urlStyle (D-URLSTYLE).  Canonical (unnamed) actions resolve to the
 * bare collection / canonical-id URL, signalled by `undefined`. */
function routeSlugFor(op: OperationIR, urlStyle: "literal" | "resource"): string | undefined {
  if (op.canonical) return undefined;
  return urlStyle === "resource" ? plural(op.name) : op.name;
}

function enrichAggregate(
  agg: AggregateIR,
  contextVOs: ValueObjectIR[],
  urlStyle: "literal" | "resource" = "literal",
): EnrichedAggregateIR {
  const parts = agg.parts.map(enrichPart);
  const fields = promoteStampTargets(agg.fields.map(resolveFieldAccess), agg.contextStamps);
  // Synthesize a `derived inspect: string = <structural>` when the user
  // didn't declare one, for the backends' `ToString()` / `Inspect` /
  // `util.inspect.custom` hooks.
  //
  // The VO lookup gives synth visibility into nested fields so a
  // `price: Money` field can expand to `price: <Money(amount: ...,
  // currency: '...')>` rather than the opaque `[Money]` placeholder
  // the first cut emitted.
  const voLookup = new Map(contextVOs.map((v) => [v.name, v] as const));
  const userInspect = agg.derived.find((d) => d.name === "inspect");
  const inspectDerived = userInspect ?? synthesizeInspect(agg, voLookup);
  // A member of the author's own called `inspect` keeps the name: the class
  // then has no synthesized getter, and no debug hook reads one.
  const inspectTaken =
    userInspect !== undefined ||
    [agg.fields, agg.contains, agg.functions, agg.operations].some((ms) =>
      ms.some((m) => m.name === "inspect"),
    );
  const derived = inspectTaken ? agg.derived : [...agg.derived, inspectDerived];
  // Resolve `derived`/`fields` on the post-synthesis, post-access-resolution
  // agg so enrichment is idempotent (second enrichment finds the synthesized
  // inspect already in `derived` and doesn't double-add, and
  // `resolveFieldAccess` skips fields that already carry access).  The canonical
  // read rows are NOT stamped — every consumer reads them on demand from the
  // declared response record via `responseWireFor` (see CLAUDE.md "Derive, don't stamp").
  // Stamp routeSlug on every lifecycle action.  New objects (don't
  // mutate shared refs).
  const stamp = (o: OperationIR): OperationIR => ({ ...o, routeSlug: routeSlugFor(o, urlStyle) });
  const operations = agg.operations.map(stamp);
  const creates = agg.creates?.map(stamp);
  const destroys = agg.destroys?.map(stamp);
  const resolved: AggregateIR = { ...agg, derived, fields };
  return {
    ...resolved,
    operations,
    creates,
    destroys,
    parts,
    associations: associationsForAggregate(resolved),
    displayDerived: derived.find((d) => d.name === "display"),
    inspectDerived,
  };
}

/** Build a default `derived inspect: string` expression for an aggregate
 * that didn't declare one.  Shape: `"User(id: " + id + ", name: '" + name
 * + "', ssn: <redacted>)"` — structural form with field names + values,
 * sensitive fields redacted by literal text rather than value reference.
 *
 * Built directly in IR (no AST roundtrip) to avoid threading a new
 * factory through the macro layer.  Composes `binary` nodes with
 * `lit("string", ...)` left/right ends and `ref`/`id` field accesses
 * in between; the existing `string + X` implicit-concat rule lowers
 * non-string operands via `convert` IR for us if needed, but because
 * we control the structure we emit the conversion explicitly so
 * downstream backends see a fully-typed tree from the start. */
function synthesizeInspect(agg: AggregateIR, voLookup: Map<string, ValueObjectIR>): DerivedIR {
  const STRING: TypeIR = { kind: "primitive", name: "string" };
  const lit = (value: string): ExprIR => ({ kind: "literal", lit: "string", value });
  const concat = (left: ExprIR, right: ExprIR): ExprIR => ({
    kind: "binary",
    op: "+",
    left,
    right,
    leftType: STRING,
    resultType: STRING,
  });
  const redacted = lit("<redacted>");

  /** The rendered form of a single primitive/id/enum/string LEAF, or `null`
   * when the type is not a stringifiable leaf (entity refs, arrays, VOs — the
   * caller falls back to the type shorthand).  Takes the UNWRAPPED type: an
   * optional's presence check is {@link stringifyLeaf}'s job. */
  const leafText = (access: ExprIR, t: TypeIR): ExprIR | null => {
    if (t.kind === "primitive" && t.name === "string") {
      // Wrap as `'<value>'` — open quote, value, close quote.
      return concat(concat(lit("'"), access), lit("'"));
    }
    if (t.kind === "primitive" || t.kind === "id" || t.kind === "enum") {
      const fromPrimitive = t.kind === "primitive" ? t.name : t.kind === "id" ? "guid" : undefined;
      return { kind: "convert", target: "string", from: fromPrimitive, value: access };
    }
    return null;
  };

  /** Stringify a single LEAF access node.  Caller picks the access (top-level
   * `ref` to a stored property, or `member` access through a containing VO).
   *
   * An OPTIONAL leaf renders as a presence ternary rather than the type
   * shorthand.  It used to fall through to the shorthand with everything else,
   * so `nickname: string?` printed the literal text `[string?]` on all five
   * backends — and `inspect` is what `toString()` / `Inspect` delegate to, i.e.
   * the string a developer reads out of an exception or a log line.  An
   * optional scalar is a LEAF: it has a value or it does not, and both are
   * printable.  (The shorthand stays right for arrays, entity refs and
   * containments — those are unbounded or cyclic, which is what it is for.)
   *
   * The absent branch is a LITERAL the emitter controls, deliberately: letting
   * a null ride the `convert`-to-string arm renders `"null"` on node/java,
   * `"None"` on python and `""` on .NET/elixir, so the five backends would
   * disagree on the same model.  A quoted string's quotes belong to the PRESENT
   * branch only, so an absent one reads `nickname: null`, never `''`. */
  const stringifyLeaf = (
    access: ExprIR,
    fieldType: TypeIR,
    sensitive: boolean,
    optional = false,
  ): ExprIR => {
    if (sensitive) return redacted;
    const isOptional = optional || fieldType.kind === "optional";
    const inner = fieldType.kind === "optional" ? fieldType.inner : fieldType;
    const leaf = leafText(access, inner);
    if (!leaf) return lit(`[${typeShorthand(fieldType)}]`);
    if (!isOptional) return leaf;
    // PARENTHESISED, and that is load-bearing.  Every use of this result is an
    // operand of the surrounding `+` concat chain, and in C#/Java/TS `+` binds
    // TIGHTER than `==` and `?:` — so a bare ternary reassociates into
    // `("nickname: " + this.Nickname) == null ? … : …`, which still COMPILES
    // (comparing a string to null is legal) and silently prints the wrong
    // string.  Measured on the first build of this change, on .NET and Java.
    const guarded: ExprIR = {
      kind: "ternary",
      cond: {
        kind: "binary",
        op: "==",
        left: access,
        right: { kind: "literal", lit: "null", value: "null" },
        leftType: fieldType,
        resultType: { kind: "primitive", name: "bool" },
      },
      // biome-ignore lint/suspicious/noThenProperty: the ternary IR node's branch field is named `then` across the IR
      then: lit("null"),
      otherwise: leaf,
    };
    return { kind: "paren", inner: guarded };
  };

  /** Inline a VO field's structural inspect: each VO field becomes a
   * `member` access through `parentRef`, formatted as `VOName(f1:
   * <v1>, f2: <v2>)`.  Nested VOs / arrays / optionals inside the
   * inlined VO fall back to a placeholder (depth-1 — keeps the
   * expression bounded and avoids cycles for self-recursive VO
   * shapes, which are rare but possible). */
  const inlineVO = (
    parentFieldName: string,
    voType: TypeIR & { kind: "valueobject" },
    vo: ValueObjectIR,
  ): ExprIR => {
    const parentRef: ExprIR = {
      kind: "ref",
      name: parentFieldName,
      refKind: "this-prop",
      type: voType,
    };
    const pieces: ExprIR[] = [lit(`${vo.name}(`)];
    let first = true;
    for (const f of vo.fields) {
      if (!first) pieces.push(lit(", "));
      pieces.push(lit(`${f.name}: `));
      const isSensitive = fieldRedactedInInspect(f);
      const access: ExprIR = {
        kind: "member",
        receiver: parentRef,
        member: f.name,
        receiverType: voType,
        memberType: f.type,
      };
      pieces.push(stringifyLeaf(access, f.type, isSensitive, f.optional === true));
      first = false;
    }
    pieces.push(lit(")"));
    let expr: ExprIR = pieces[0]!;
    for (let i = 1; i < pieces.length; i++) {
      expr = concat(expr, pieces[i]!);
    }
    return expr;
  };

  const valueForField = (
    fieldName: string,
    fieldType: TypeIR,
    sensitive: boolean,
    optional = false,
  ): ExprIR => {
    if (sensitive) return redacted;
    // Single (non-array, non-optional) VO with a known definition →
    // inline the VO's structural form so debug strings show the
    // contents rather than `[Money]`.  Sensitive marker on the field
    // itself was already handled above (redact wholesale); per-VO-
    // field sensitivity is honoured inside `inlineVO`.
    if (fieldType.kind === "valueobject") {
      const vo = voLookup.get(fieldType.name);
      if (vo) return inlineVO(fieldName, fieldType, vo);
    }
    // Plain `ref` to a stored property — same shape `lower-expr` would
    // produce for a bare property name inside a derived body.
    const ref: ExprIR = {
      kind: "ref",
      name: fieldName,
      refKind: "this-prop",
      type: fieldType,
    };
    return stringifyLeaf(ref, fieldType, false, optional);
  };

  const pieces: ExprIR[] = [lit(`${agg.name}(`)];
  let first = true;

  const pushField = (label: string, value: ExprIR) => {
    if (!first) pieces.push(lit(", "));
    pieces.push(lit(`${label}: `));
    pieces.push(value);
    first = false;
  };

  // ID first.
  pushField("id", {
    kind: "convert",
    target: "string",
    from: "guid",
    value: { kind: "id" },
  });

  // Stored properties.
  for (const f of agg.fields) {
    // A `mask unless` or `secret` field is as sensitive as a declared one: `inspect` is what
    // `toString()` / `Inspect` delegate to — the text a log line or an
    // exception carries, which no principal check guards.
    const isSensitive = fieldRedactedInInspect(f);
    pushField(f.name, valueForField(f.name, f.type, isSensitive, f.optional === true));
  }

  // Containments: short structural placeholder.  Not recursed into —
  // keeps the inspect string compact and avoids cycles for
  // self-containing parts (rare but possible).
  for (const c of agg.contains) {
    pushField(c.name, lit(`[${c.partName}${c.collection ? "[]" : ""}]`));
  }

  pieces.push(lit(")"));

  // Fold the pieces into a left-leaning binary chain: ((((p0 + p1) + p2) + p3) ...)
  let expr: ExprIR = pieces[0]!;
  for (let i = 1; i < pieces.length; i++) {
    expr = concat(expr, pieces[i]!);
  }

  return {
    name: "inspect",
    type: STRING,
    expr,
  };
}

/** Short structural name for a TypeIR — used as the placeholder text
 * for non-stringifiable field types in the synthesized inspect form. */
function typeShorthand(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "id":
      return `${t.targetName} id`;
    case "enum":
      return t.name;
    case "valueobject":
      return t.name;
    case "entity":
      return t.name;
    case "array":
      return `${typeShorthand(t.element)}[]`;
    case "optional":
      return `${typeShorthand(t.inner)}?`;
    case "action":
    case "slot":
      return "slot";
    case "genericInstance":
      // Enrichment runs before the IR-validate gate, so a `paged` /
      // `envelope` instance can legitimately reach here; render readable
      // postfix text rather than throwing.
      return `${typeShorthand(t.arg)} ${t.ctor}`;
    case "union":
      // Likewise reachable pre-gate (`A or B`) — readable text.
      return t.variants.map(typeShorthand).join(" or ");
    case "none":
      return "none";
  }
}

/** Derive a join-table association for every field whose type is a
 * collection of references to another aggregate (`field: T id[]`).
 * Containment collections never reach here — they are `ContainmentIR`,
 * not `FieldIR`. */
function associationsForAggregate(agg: AggregateIR): AssociationIR[] {
  const out: AssociationIR[] = [];
  for (const f of agg.fields) {
    if (f.type.kind !== "array" || f.type.element.kind !== "id") continue;
    const target = f.type.element;
    let ownerFk = ownerKeyColumn(agg.name);
    let targetFk = ownerKeyColumn(target.targetName);
    // Self-referential collection (`Self id[]`): both FKs would
    // collapse to the same column name.  Disambiguate generically.
    if (ownerFk === targetFk) {
      ownerFk = "owner_id";
      targetFk = "target_id";
    }
    out.push({
      fieldName: f.name,
      ownerAgg: agg.name,
      targetAgg: target.targetName,
      joinTable: fieldTableName(agg.name, f.name),
      ownerFk,
      targetFk,
      ...(target.unchecked ? { unchecked: true as const } : {}),
    });
  }
  return out;
}

function enrichPart(part: EntityPartIR): EnrichedEntityPartIR {
  const fields = part.fields.map(resolveFieldAccess);
  return { ...part, fields };
}

function enrichValueObject(vo: ValueObjectIR): EnrichedValueObjectIR {
  const fields = vo.fields.map(resolveFieldAccess);
  return { ...vo, fields };
}

/** Resolve a field's access role.  Precedence:
 *   1. Declared modifier in the source (`lowerField` carried it through).
 *   2. Default — `editable`.
 *
 * NOTE: there is intentionally no type-driven inference for `X id`
 * fields.  A declared `X id` is a foreign-key reference — the client
 * supplies it (e.g. `holder: Customer id` on `Account.create(holder)`)
 * so it must default to editable, not `token`.  The aggregate's own
 * synthetic identity is added separately by `responseWireFor`
 * with `access: "token"` hardcoded.  Explicit token semantics for a
 * declared field (e.g. `version: int token` for optimistic concurrency)
 * are opt-in via the `token` modifier in source.
 *
 * Idempotent: a field that already carries `access` (set on a previous
 * enrichment pass or by a declared modifier) is returned unchanged. */
function resolveFieldAccess(f: FieldIR): FieldIR {
  if (f.access) return f;
  return { ...f, access: "editable", accessSource: "default" };
}

/** Fields written by a `stamp onCreate`/`onUpdate` are server-populated at
 *  persist time (and overwritten there), so they must not be client-writable
 *  create/update inputs — a mass-assignment surface.  Promote a stamp target
 *  that's still create-writable (`editable`/`immutable`) to `managed`: dropped
 *  from create/update input by `forCreateInput`/`forUpdateInput` yet kept in
 *  reads (`forApiRead` includes `managed`).  The `timestamped` / `attributed` macro
 *  already declares its columns `managed`; this closes the gap for a
 *  hand-declared field targeted by a hand-written / capability `stamp`.  A
 *  field the user already narrowed (`internal`/`secret`/`token`/`managed`) is
 *  left untouched. */
function promoteStampTargets(fields: FieldIR[], stamps: ContextStampIR[] | undefined): FieldIR[] {
  if (!stamps || stamps.length === 0) return fields;
  const targets = new Set(stamps.flatMap((s) => s.assignments.map((a) => a.field)));
  if (targets.size === 0) return fields;
  return fields.map((f) =>
    targets.has(f.name) && (f.access === "editable" || f.access === "immutable")
      ? { ...f, access: "managed", accessSource: "stamp" }
      : f,
  );
}

/** Every aggregate gets a repository with an implicit `find all():
 * T[]` query, mirroring how `findById` is implicit.  If the user
 * already declared a `find all(...)` of any shape, theirs wins. */
function ensureFindAll(
  aggregates: EnrichedAggregateIR[],
  existing: RepositoryIR[],
): RepositoryIR[] {
  const out = existing.map((r) => ({ ...r, finds: [...r.finds] }));
  for (const agg of aggregates) {
    // Abstract bases (aggregate-inheritance.md) are never instantiated and
    // own no repository — `loom.abstract-repository` rejects an explicit one,
    // and we must not synthesise an implicit `findAll` repo for them either
    // (it would dangle against a base that emits no table). Concretes carry
    // the base's fields via the wireShape merge and keep their own findAll.
    if (agg.isAbstract) continue;
    let repo = out.find((r) => r.aggregateName === agg.name);
    if (!repo) {
      repo = { name: repositoryName(agg.name), aggregateName: agg.name, finds: [] };
      out.push(repo);
    }
    if (!repo.finds.some((f) => f.name === "all")) {
      // Paged-by-default (M-T2.6, DEBT-28): the implicit `all` returns the
      // bounded `Paged<T>` envelope, not an unbounded `T[]` — the scaling
      // failure mode of every generated list endpoint.  Every backend already
      // emits the paged path (route page/pageSize/sort/dir + repo count +
      // limit/offset + ORDER BY); the scaffold list consumes it server-side.
      //
      // EXCEPTION — the implicit `all` stays an unbounded `T[]` for the
      // aggregate shapes whose read path can't be a plain SQL `LIMIT/OFFSET`
      // page over one queryable table, so the paged route/repo emission doesn't
      // apply.  DEBT-28 targets the unbounded *relational* findAll; bounding the
      // exotic shapes is a separate projection concern (tracked as follow-up):
      //   - `persistedAs: eventLog` — `all` folds every event stream, not a
      //     `LIMIT/OFFSET` query.
      //   - `shape: document` — the whole aggregate is one opaque JSONB blob
      //     loaded by id and rehydrated in memory; there's no queryable column
      //     to page/ORDER BY server-side.
      //   - `shape: embedded` — parts fold into JSONB; backends' support for
      //     paging its queryable root diverges, so keep it uniform (bare) across
      //     every backend rather than paged on some and not others.
      //   - a TPC (`ownTable`) subtype — the polymorphic base reader merges
      //     each subtype's whole `all()` in one global order and pages the
      //     merge, so a subtype read already cut to a page would drop rows.
      //     A TPH (`sharedTable`) subtype is one `kind`-scoped query over the
      //     shared table, and pages like any relational aggregate; the TPH
      //     base reader reads the shared table itself.
      // Keeping these an unbounded `T[]` keeps the IR honest against what the
      // emitters actually produce (a paged flag no controller honoured would be
      // a lie — e.g. an unused `page_param/3` that fails `--warnings-as-errors`).
      const paged =
        agg.persistedAs !== "eventLog" &&
        (agg.savingShape ?? "relational") === "relational" &&
        !isTpcConcrete(agg, aggregates);
      const all: FindIR = {
        ...PLAIN_FIND_FLAGS,
        name: "all",
        params: [],
        returnType: paged
          ? {
              kind: "genericInstance",
              ctor: "paged",
              arg: { kind: "entity", name: agg.name, declKind: "aggregate" },
            }
          : { kind: "array", element: { kind: "entity", name: agg.name, declKind: "aggregate" } },
      };
      repo.finds = [all, ...repo.finds];
    }
  }
  return out;
}

/** Every AUDITED aggregate additionally gets an implicit `history(id):
 *  AuditEntry[]` read — the per-entity read over the module's `audit_records`
 *  rows (docs/audit.md).  Same slot as the auto-`findAll` above: a synthesized
 *  addition in the one pure pass.
 *
 *  ── The gate it inherits ────────────────────────────────────────────────
 *  History is a read of the SAME rows the entity read covers, only replayed
 *  over time, so it must be no easier to reach than that read.  It therefore
 *  copies the aggregate's canonical list read (`all`) wholesale:
 *
 *    - `requires`   — the read gate, evaluated pre-query → 403.
 *    - `bypassAll` / `bypassCaps` — the `ignoring` stance, so every capability
 *      query-filter (`tenantOwned`'s tenant floor included) scopes history
 *      exactly as it scopes the list, and an `ignoring` that widens the list
 *      widens history identically rather than diverging silently.
 *
 *  The rows are `AuditEntry` rows, so whoever may not read that store may not read
 *  them here either: the gate of `policy { read AuditEntry requires … }` joins the
 *  list read's (`auditTrailGate`).
 *
 *  Copying `all` rather than deriving a gate of its own is what keeps the two
 *  surfaces from drifting: there is one place an author writes the aggregate's
 *  read gate, and history is downstream of it by construction.  A frozen
 *  backend has no `AuditEntry` store and so no trail gate: when `all` carries
 *  none either, history is ungated there, which `denyByDefault` refuses
 *  (`loom.audit-history-ungated`). */
function ensureHistoryFind(
  aggregates: EnrichedAggregateIR[],
  existing: RepositoryIR[],
  payloads: readonly PayloadIR[],
  gates: PolicyReadGateIR[] | undefined,
): RepositoryIR[] {
  const out = existing.map((r) => ({ ...r, finds: [...r.finds] }));
  const trail = auditTrailGate(aggregates, gates);
  for (const agg of aggregates) {
    // Abstract bases own no repository and emit no table (see `ensureFindAll`);
    // they also carry no audited command of their own to trail.
    if (agg.isAbstract) continue;
    if (!aggServesHistory(payloads, agg)) continue;
    const repo = out.find((r) => r.aggregateName === agg.name);
    // `ensureFindAll` runs first and creates a repository for every concrete
    // aggregate, so this is defensive rather than reachable.
    if (!repo) continue;
    const listRead = repo.finds.find((f) => f.name === "all");
    // Its own node: IR nodes are not shared (a pass that rewrites one gate in
    // place must not rewrite the other).
    const history = buildHistoryFind(
      agg,
      conjoinPredicates(
        [listRead && loweredFind(listRead).requires, trail].filter((g) => g !== undefined),
      ),
    );
    if (listRead?.bypassAll) history.bypassAll = true;
    if (listRead?.bypassCaps) history.bypassCaps = [...listRead.bypassCaps];
    repo.historyFind = history;
  }
  return out;
}

/** Frontend deployables inherit their context set from `targets:` so every
 * place that walks `contextNames` sees the same surface the backend
 * exposes.  No-op if the target isn't found (validator already
 * rejects that case). */
function enrichDeployables(deployables: DeployableIR[]): DeployableIR[] {
  return deployables.map((d) => {
    // Frontend deployables serve a built bundle and need to know about
    // every context the target backend exposes (so the page-IR emitter
    // has every aggregate's wire shape in scope).
    //
    // Routed through `PlatformSurface.isFrontend` so there is one
    // source of truth.  The registry import is safe: `registry.ts`
    // only imports per-platform `Surface` impls (none of which
    // import back into `ir/`), so no cycle.  The `needsDb` check in
    // `assignMigrationsOwner` above is routed through the same
    // registry — no hardcoded platform-name lists remain.
    if (!descriptorFor(d.platform).isFrontend || !d.targetName) return d;
    const target = deployables.find((t) => t.name === d.targetName);
    if (!target) return d;
    return { ...d, contextNames: [...target.contextNames] };
  });
}

// ---------------------------------------------------------------------------
// Traceability index — derived in one pure pass, exactly
// like wireShape.  Every report generator reads these maps rather than
// recomputing coverage.
// ---------------------------------------------------------------------------

/** One executable test (aggregate `test` / system `test e2e`) flattened
 *  out of the model with its optional `verifies <TestCase>` back-link. */
interface ExecTest {
  name: string;
  /** Runner-reported suite: aggregate name (unit) or `"<System> e2e"`. */
  suite: string;
  kind: "unit" | "api" | "ui";
  verifiesTestCase?: string;
}

function collectExecTests(loom: LoomModel): ExecTest[] {
  const out: ExecTest[] = [];
  // Aggregate `test "..."` blocks → `describe("<agg>")` in the
  // generated `domain/<agg>.test.ts`, so the runner reports
  // `suite = agg.name`.
  const pushAll = (tests: BoundedContextIR["tests"], suite: string): void => {
    for (const t of tests) {
      out.push({ name: t.name, suite, kind: "unit", verifiesTestCase: t.verifiesTestCase });
    }
  };
  // Value-object and domain-service tests report their subject's name as the
  // `describe` title; context-level integration tests report
  // `"<ctx> (integration)"`.
  const fromContext = (ctx: BoundedContextIR): void => {
    for (const agg of ctx.aggregates) pushAll(agg.tests, agg.name);
    for (const vo of ctx.valueObjects) pushAll(vo.tests, vo.name);
    for (const svc of ctx.domainServices) pushAll(svc.tests, svc.name);
    pushAll(ctx.tests, `${ctx.name} (integration)`);
  };
  for (const sys of loom.systems) {
    for (const mod of sys.subdomains) for (const ctx of mod.contexts) fromContext(ctx);
    // System `test e2e "..."` → `describe("<System> e2e")`, so the
    // runner reports `suite = "<sys.name> e2e"`.
    for (const t of sys.e2eTests) {
      out.push({
        name: t.name,
        suite: `${sys.name} e2e`,
        kind: t.kind,
        verifiesTestCase: t.verifiesTestCase,
      });
    }
  }
  for (const ctx of loom.contexts) fromContext(ctx);
  return out;
}

function computeTraceability(loom: LoomModel): TraceabilityIR {
  const childrenOf: Record<string, string[]> = {};
  for (const r of loom.requirements) childrenOf[r.id] ??= [];
  for (const r of loom.requirements) {
    // biome-ignore lint/suspicious/noAssignInExpressions: `(map[k] ??= []).push(v)` is the canonical bucket-push idiom used throughout this file
    if (r.parentId) (childrenOf[r.parentId] ??= []).push(r.id);
  }

  // Transitive descendants of every requirement (id included excluded).
  const descendantsOf = (id: string): string[] => {
    const acc: string[] = [];
    const stack = [...(childrenOf[id] ?? [])];
    const seen = new Set<string>();
    while (stack.length) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue; // guard against accidental cycles
      seen.add(cur);
      acc.push(cur);
      stack.push(...(childrenOf[cur] ?? []));
    }
    return acc;
  };

  // TestCases keyed by the requirement they directly verify.
  const directTests: Record<string, string[]> = {};
  for (const tc of loom.testCases) {
    // biome-ignore lint/suspicious/noAssignInExpressions: `(map[k] ??= []).push(v)` is the canonical bucket-push idiom used throughout this file
    (directTests[tc.verifies] ??= []).push(tc.id);
  }

  const testsByRequirement: Record<string, string[]> = {};
  for (const r of loom.requirements) {
    const ids = new Set<string>(directTests[r.id] ?? []);
    for (const d of descendantsOf(r.id)) {
      for (const t of directTests[d] ?? []) ids.add(t);
    }
    testsByRequirement[r.id] = [...ids];
  }

  const solutionByRequirement: Record<string, string | null> = {};
  for (const r of loom.requirements) solutionByRequirement[r.id] = null;
  for (const s of loom.solutions) {
    if (
      s.forRequirement in solutionByRequirement &&
      solutionByRequirement[s.forRequirement] === null
    ) {
      solutionByRequirement[s.forRequirement] = s.id;
    }
  }

  const codeElements: Record<string, CodeRefKind> = {};
  for (const s of loom.solutions)
    for (const c of s.entitles) codeElements[c.qualifiedName] = c.kind;
  for (const tc of loom.testCases)
    for (const c of tc.covers) codeElements[c.qualifiedName] = c.kind;

  const testsByCodeElement: Record<string, string[]> = {};
  for (const tc of loom.testCases) {
    for (const c of tc.covers) {
      // biome-ignore lint/suspicious/noAssignInExpressions: `(map[k] ??= []).push(v)` is the canonical bucket-push idiom used throughout this file
      (testsByCodeElement[c.qualifiedName] ??= []).push(tc.id);
    }
  }

  // Executable-test back-links: TestCase id → exec test names, plus a
  // flat provenance list (suite + kind) for the verification join.
  const allExecTests = collectExecTests(loom);
  const execTestsByTestCase: Record<string, string[]> = {};
  for (const tc of loom.testCases) execTestsByTestCase[tc.id] = [];
  for (const ex of allExecTests) {
    if (ex.verifiesTestCase && ex.verifiesTestCase in execTestsByTestCase) {
      execTestsByTestCase[ex.verifiesTestCase].push(ex.name);
    }
  }
  const execTests = allExecTests.map((ex) => ({
    name: ex.name,
    suite: ex.suite,
    kind: ex.kind,
    testCaseId: ex.verifiesTestCase ?? null,
  }));

  // Propagate exec tests to the code elements their TestCase covers.
  const execTestsByCodeElement: Record<string, string[]> = {};
  for (const tc of loom.testCases) {
    const execs = execTestsByTestCase[tc.id] ?? [];
    if (execs.length === 0) continue;
    for (const c of tc.covers) {
      // biome-ignore lint/suspicious/noAssignInExpressions: bind the bucket once before the inner loop dedupes-and-pushes
      const bucket = (execTestsByCodeElement[c.qualifiedName] ??= []);
      for (const e of execs) if (!bucket.includes(e)) bucket.push(e);
    }
  }

  // Per requirement: what each solution entitles that no test case verifying
  // that requirement (or a descendant) covers.  A test of an unrelated
  // requirement covering the same code does not clear it.
  const coversByTestCase = new Map(
    loom.testCases.map((tc) => [tc.id, new Set(tc.covers.map((c) => c.qualifiedName))]),
  );
  const untestedEntitlements: UntestedEntitlement[] = [];
  for (const s of loom.solutions) {
    const tcs = testsByRequirement[s.forRequirement] ?? [];
    for (const c of s.entitles) {
      if (tcs.some((tc) => coversByTestCase.get(tc)?.has(c.qualifiedName))) continue;
      untestedEntitlements.push({
        requirement: s.forRequirement,
        solution: s.id,
        target: c.qualifiedName,
        kind: c.kind,
      });
    }
  }

  return {
    childrenOf,
    testsByRequirement,
    solutionByRequirement,
    codeElements,
    testsByCodeElement,
    untestedEntitlements,
    execTestsByCodeElement,
    execTestsByTestCase,
    execTests,
  };
}
