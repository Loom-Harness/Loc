import {
  type AstNode,
  type AstNodeDescription,
  type AstNodeLocator,
  AstUtils,
  type Cancellation,
  DefaultScopeComputation,
  DefaultScopeProvider,
  EMPTY_SCOPE,
  type LangiumCoreServices,
  type LangiumDocument,
  type LangiumDocuments,
  MultiMapScope,
  type ReferenceInfo,
  type Scope,
  type Stream,
  stream,
  WorkspaceCache,
} from "langium";
import { apiContexts } from "./api-subdomain.js";
import { builtinDocumentOf, builtinsFor } from "./builtin-libraries.js";
import { composedFor, projectDeclarations, projectSystemMembers } from "./composed-roots.js";
import {
  type Aggregate,
  type EntityPart,
  isAggregate,
  isBoundedContext,
  isChannel,
  isColumnStep,
  isComponent,
  isDomainService,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isFunctionDecl,
  isModel,
  isPayloadDecl,
  isPortDecl,
  isProjection,
  isSystem,
  isTargetable,
  isUi,
  isUserBlock,
  isValueObject,
  isWorkflow,
  type Model,
  type PayloadDecl,
  type TenancyBlock,
  type Ui,
  type UiNotification,
} from "./generated/ast.js";
import { localDeclarations, systemEnums } from "./local-decl.js";
import { ownSubdomainAggregates } from "./tenancy-scope.js";
import { namedTypePosition, positionAdmits } from "./type-positions.js";
import { apisInScope } from "./ui-apis.js";
import { seesRootFirst } from "./ui-hosts.js";

/** An index manager that counts the changes to the symbols it holds. */
export interface VersionedIndex {
  readonly contentVersion: number;
}

/**
 * Custom scope provider that enforces aggregate-local visibility for
 * entity parts: a `Containment.partType` reference can only resolve to a
 * part declared in the same aggregate.  All other cross-references fall
 * back to the default global-scope behavior (which lets `X id`,
 * repository.aggregate, named types, etc. resolve across the bounded
 * context — and across modules / systems via the custom export below).
 */
export class DddScopeProvider extends DefaultScopeProvider {
  private readonly documents: LangiumDocuments;
  private readonly locator: AstNodeLocator;
  private readonly projectScopes: WorkspaceCache<string, Scope>;
  private indexVersion = -1;

  constructor(services: LangiumCoreServices) {
    super(services);
    this.documents = services.shared.workspace.LangiumDocuments;
    this.locator = services.workspace.AstNodeLocator;
    this.projectScopes = new WorkspaceCache(services.shared);
  }

  /** The workspace's exported declarations, nearest first: the referring
   *  document's, then its import closure's, then every other file's.  A
   *  workspace can hold a second declaration of a name (a copy of the model,
   *  another project), and linking into it leaves one project holding two
   *  declarations of one name.
   *
   *  A cached scope lives only as long as the index it was read from: an
   *  update removes a document's symbols and re-indexes it a build phase
   *  later, so a scope asked for in between is cached without them, and
   *  nothing else clears the cache before something links against it. */
  protected override getGlobalScope(referenceType: string, context: ReferenceInfo): Scope {
    const version = (this.indexManager as Partial<VersionedIndex>).contentVersion ?? 0;
    if (version !== this.indexVersion) {
      this.globalScopeCache.clear();
      this.projectScopes.clear();
      this.indexVersion = version;
    }
    const root = AstUtils.findRootNode(context.container) as Model;
    const own = root.$document?.uri.toString();
    if (own === undefined) return super.getGlobalScope(referenceType, context);
    return this.projectScopes.get(`${own} ${referenceType}`, () => {
      const imported = new Set(
        composedFor(root).map((r) => AstUtils.getDocument(r).uri.toString()),
      );
      const distance = (d: AstNodeDescription): number => {
        const uri = d.documentUri.toString();
        return uri === own ? 0 : imported.has(uri) ? 1 : 2;
      };
      const all = stream(this.indexManager.allElements(referenceType)).toArray();
      return new MultiMapScope(all.sort((a, b) => distance(a) - distance(b)));
    });
  }

  override getScope(context: ReferenceInfo): Scope {
    if (!this.qualifiable(context)) return this.scopeOf(context);
    // `X id` takes an identity, so only a local aggregate or part claims the
    // name there.  A local declaration of another kind leaves the slot to find
    // the foreign aggregate, which is refused as `loom.foreign-name-unqualified`
    // with the spelling to write.
    const identityOnly = context.container.$type === "IdType";
    return new ContextQualifiedScope(
      this.scopeOf(context),
      (name) => {
        // A migration stands outside every context, where the name is the system's own.
        if (isColumnStep(context.container)) return systemEnums(context.container, name);
        const local = localDeclarations(context.container, name);
        return identityOnly ? local.filter((n) => isAggregate(n) || isEntityPart(n)) : local;
      },
      (d) => this.nodeOf(d),
      !identityOnly && seesRootFirst(context.container),
    );
  }

  /** The slots a declaration of another context is named in as
   *  `Context.Name`: a type (`NamedType` / `IdType`), a projection's `from`
   *  and `join`, and an event subscription (`on(e: …)` in a workflow or a
   *  projection fold). */
  private qualifiable(context: ReferenceInfo): boolean {
    const slot = `${context.container.$type}.${context.property}`;
    return QUALIFIABLE_SLOTS.has(slot);
  }

  private nodeOf(d: AstNodeDescription): AstNode | undefined {
    if (d.node) return d.node;
    const doc = this.documents.hasDocument(d.documentUri)
      ? this.documents.getDocument(d.documentUri)
      : undefined;
    return doc ? this.locator.getAstNode(doc.parseResult.value, d.path) : undefined;
  }

  private scopeOf(context: ReferenceInfo): Scope {
    const scope = this.ownScope(context);
    // A type position in a context also sees the built-in declarations of the
    // libraries it uses (`ParseError`, `ShareGranteeKind`, …;
    // `builtin-libraries.ts`).
    // An id position (`DeadLetter id`) sees a built-in aggregate the same way.
    if (
      (context.container.$type !== "NamedType" && context.container.$type !== "IdType") ||
      context.property !== "target"
    )
      return scope;
    const builtins = builtinsFor(AstUtils.getContainerOfType(context.container, isBoundedContext));
    if (builtins.length === 0) return scope;
    const descs = builtins.map((n) =>
      this.descriptions.createDescription(n, this.nameProvider.getName(n), builtinDocumentOf(n)),
    );
    return this.createScope(descs, scope);
  }

  private ownScope(context: ReferenceInfo): Scope {
    if (context.container.$type === "Containment" && context.property === "partType") {
      const aggregate = enclosingAggregate(context.container);
      if (!aggregate) return EMPTY_SCOPE;
      return this.createScopeForNodes(localParts(aggregate));
    }
    // `NamedType.target` is the bare-name slot in a type position.  Cross-
    // aggregate links must spell `X id` (handled by IdType, which scopes
    // globally via the default scope provider).  Bare names may only resolve
    // to: enums + value-objects (always global), entity-parts of the same
    // enclosing aggregate, and aggregates (so the validator below can give
    // a friendly "use 'X id'" diagnostic instead of "could not resolve").
    if (context.container.$type === "NamedType" && context.property === "target") {
      const localScope = this.localTypeScope(context);
      // A `match await <api>.<Agg>.<op>() { … }` arm in a UI page/component
      // action names union-variant types.  The success variant (an aggregate)
      // resolves globally, but a context-local `error` variant does NOT — context
      // payloads stay context-scoped (they are not globally exported, so they
      // don't leak across contexts).  So when the arm sits in a UI union-variant
      // position, add the payload/error decls of the bounded contexts the
      // enclosing ui's named apis serve — the page can only match errors
      // from contexts it actually talks to.  Additive over `localScope`, so the
      // `else` form and the success arm keep resolving exactly as before.
      if (namedTypePosition(context.container) === "union-variant") {
        const ui = AstUtils.getContainerOfType(context.container, isUi);
        if (ui) {
          const payloads = uiBoundContextPayloads(ui);
          if (payloads.length > 0) {
            const descs = payloads
              .map((p) => {
                const name = this.nameProvider.getName(p);
                return name ? this.descriptions.createDescription(p, name) : undefined;
              })
              .filter((d): d is AstNodeDescription => d !== undefined);
            return this.createScope(descs, localScope ?? super.getScope(context));
          }
        }
      }
      if (localScope) return localScope;
    }
    // `IdType.target` (`X id`) shares the `NamedDecl` cross-ref type.  Only an
    // aggregate or an entity part carries an identity, so those win a name
    // collision; any other declaration (value object, enum, event, payload,
    // workflow) still resolves, behind them, so `checkIdTargets` can report
    // `loom.id-target-not-identity` naming the kind actually written instead
    // of an unresolved reference.
    if (context.container.$type === "IdType" && context.property === "target") {
      const exported = super.getScope(context);
      // A page may link to a record of an aggregate a macro wrote
      // (`page Detail(id: MemberErasure id)`), which the export, computed
      // before macros run, does not list.
      const all = AstUtils.getContainerOfType(context.container, isUi)
        ? this.createScopeForNodes(
            projectDeclarations(context.container).filter(isAggregate),
            exported,
          )
        : exported;
      return this.createScope(
        Array.from(all.getAllElements()).filter(
          (d) => d.type === "Aggregate" || d.type === "EntityPart",
        ),
        all,
      );
    }
    // `aggregate Company extends Contact` — the base of the aggregate's own
    // context wins: two contexts may each declare a `Contact`.
    if (context.container.$type === "Aggregate" && context.property === "superType") {
      const own = AstUtils.getContainerOfType(context.container, isBoundedContext);
      const all = super.getScope(context);
      return own ? this.createScopeForNodes(own.members.filter(isAggregate), all) : all;
    }
    // `on Orders.OrderShipped(e) { … }` — the event resolves only within the
    // named context.
    if (context.container.$type === "UiNotification" && context.property === "event") {
      const ctx = (context.container as UiNotification).context?.ref;
      if (!ctx) return EMPTY_SCOPE;
      return this.createScopeForNodes(ctx.members.filter(isEventDecl));
    }
    // `on OrderBoard.updated(k) { … }` — a projection of any context of the
    // project, by name.
    if (context.container.$type === "UiReadModelUpdate" && context.property === "source") {
      return this.createScopeForNodes(
        projectDeclarations(context.container).filter((n) => isProjection(n) || isWorkflow(n)),
      );
    }
    // `tenancy using <Registry>` — the claim resolves against the project's
    // `user { … }` block fields, and ONLY in that position
    // (the same targeted-scoping trick that keeps EventDecl/PayloadDecl visible
    // only in workflow create params): user fields are not globally
    // exported, so without this arm the cross-ref could never link — and with
    // it a user-field name stays out of scope everywhere else.  The `registry`
    // is an aggregate of the block's own subdomain, in front of a namesake
    // elsewhere.
    if (context.container.$type === "TenancyBlock" && context.property === "registry") {
      const block = context.container as TenancyBlock;
      const own = ownSubdomainAggregates(block, projectSystemMembers(block));
      return this.createScopeForNodes(own, super.getScope(context));
    }
    if (context.container.$type === "TenantSource" && context.property === "claim") {
      const userBlock = projectDeclarations(context.container).find(isUserBlock);
      if (!userBlock) return EMPTY_SCOPE;
      return this.createScopeForNodes(userBlock.fields);
    }
    // `channelSource cs { for: Lifecycle, … }` — the `for:` channel resolves to
    // a channel of any context of the project.  Channels are context members
    // and never exported globally, and a channelSource is system-scope
    // infrastructure that may bind a channel of any context — including one
    // declared in another file.
    if (context.container.$type === "ChannelSource" && context.property === "channel") {
      return this.createScopeForNodes(projectDeclarations(context.container).filter(isChannel));
    }
    // An event subscription — `on(e: OrderPlaced)` in a workflow or a
    // projection fold, and `timerSource sweep { for: SweepTick }` — resolves to
    // an event of any context of the project: a Shipping reactor consumes
    // Orders' OrderPlaced, and a timerSource may fire an event of any context it
    // hosts.  Events are not globally exported, so the widening applies ONLY in
    // these positions.  Within one deployable the in-process dispatcher merges
    // hosted contexts' channels and workflows (`deriveEventSubscriptions`);
    // across deployables delivery needs a broker binding, gated by
    // `loom.channel-consumer-unwired`.
    if (
      (context.container.$type === "TimerSource" ||
        context.container.$type === "OnDecl" ||
        context.container.$type === "ProjectionOn") &&
      context.property === "event"
    ) {
      return this.createScopeForNodes(projectDeclarations(context.container).filter(isEventDecl));
    }
    return super.getScope(context);
  }

  private localTypeScope(context: ReferenceInfo): Scope | undefined {
    // Transport types (`event` / `payload` / `command` / `query` / `response` /
    // `error`) are offered in front of the ordinary types only in the positions
    // the type-position table admits them (`type-positions.ts`: a workflow
    // `create` parameter or result, a union variant, a `commandHandler` /
    // `queryHandler` contract).  Everywhere else they resolve BEHIND the
    // ordinary types — an enum / value object / aggregate of the same name wins
    // — so a stray event name in an aggregate field still links, and the
    // position check reports it with the table's code instead of "Unknown type".
    const createResult = workflowCreateResultOwner(context.container);
    const allowTransport = positionAdmits("transport-record", namedTypePosition(context.container));
    // A queryHandler return may name the projection whose rows it hands back.
    const allowProjection = namedTypePosition(context.container) === "query-handler-return";
    const aggregate = enclosingAggregate(context.container);
    const ownWorkflow = createResult
      ? AstUtils.getContainerOfType(createResult, isWorkflow)
      : undefined;
    const defaultScope = ownWorkflow
      ? this.createScope(
          [this.descriptions.createDescription(ownWorkflow, ownWorkflow.name)],
          super.getScope(context),
        )
      : super.getScope(context);
    // Event-triggered `create(e: X)` is a subscription position like `on(e: X)`
    // — its event may be any context's.  Events aren't globally exported, so
    // widen here as the subscription arm in `ownScope` does.  Payloads (command
    // params) and union variants deliberately stay context-local — the widening
    // gates on the create-param position itself, not the broader
    // `allowTransport`.
    const projectEventDescs = (): AstNodeDescription[] => {
      if (!inWorkflowCreateParam(context.container)) return [];
      return projectDeclarations(context.container)
        .filter(isEventDecl)
        .map((e) => this.descriptions.createDescription(e, e.name));
    };
    // A context's record carries what its aggregates' creates and operations
    // take and what their derived fields answer, parts included
    // (`command CreateOrder { lines: Line[] }`), so a record field names the
    // parts of the aggregates beside it.
    const recordPartDescs = (): AstNodeDescription[] => {
      if (namedTypePosition(context.container) !== "payload-field") return [];
      const own = AstUtils.getContainerOfType(context.container, isBoundedContext);
      return (own?.members ?? [])
        .filter(isAggregate)
        .flatMap(localParts)
        .map((part) => this.descriptions.createDescription(part, part.name));
    };
    if (!aggregate) {
      // Outside an aggregate (operation-param-on-page, event field, workflow
      // command param, etc.): restrict to enums + value-objects + aggregates
      // from the default scope.  Entity parts are not addressable from there.
      const filtered = this.filterScope(
        defaultScope,
        (d) =>
          d.type === "EnumDecl" ||
          d.type === "ValueObject" ||
          d.type === "Aggregate" ||
          (allowTransport && isTransportType(d.type)) ||
          (ownWorkflow !== undefined && d.type === "Workflow" && d.node === ownWorkflow) ||
          (d.type === "Projection" && allowProjection),
        allowTransport ? undefined : (d) => isTransportType(d.type),
      );
      // Behind the filtered scope, so what it already offers stays the winner
      // for a bare name; `Context.Event` picks among all of them.
      const extra = [...projectEventDescs(), ...recordPartDescs()];
      return extra.length > 0
        ? this.createScope(Array.from(filtered.getAllElements()), this.createScope(extra))
        : filtered;
    }
    // Inside an aggregate: filter out entity-parts owned by *other*
    // aggregates.  Same-aggregate parts and all enums/VOs/aggregates pass.
    return this.filterScope(
      defaultScope,
      (d) => {
        if (d.type === "EnumDecl" || d.type === "ValueObject" || d.type === "Aggregate") {
          return true;
        }
        if (allowTransport && isTransportType(d.type)) return true;
        if (d.type === "EntityPart") {
          const node = d.node;
          return !!node && AstUtils.getContainerOfType(node, isAggregate) === aggregate;
        }
        return false;
      },
      allowTransport ? undefined : (d) => isTransportType(d.type),
    );
  }

  /** `scope` narrowed to `keep`, with the elements `behind` selects reachable
   *  only when no kept element has the name. */
  private filterScope(
    scope: Scope,
    keep: (d: AstNodeDescription) => boolean,
    behind?: (d: AstNodeDescription) => boolean,
  ): Scope {
    const elems = Array.from(scope.getAllElements());
    const kept = elems.filter(keep);
    const outer = behind ? elems.filter((d) => !keep(d) && behind(d)) : [];
    return outer.length > 0
      ? this.createScope(kept, this.createScope(outer))
      : this.createScope(kept);
  }
}

/**
 * Exports every named, top-level-ish declaration to the document's
 * global scope, no matter how deeply it sits inside system / module
 * / context wrappers.  Without this, `Product id` inside one module
 * cannot reach an `aggregate Product` declared in another module —
 * Langium's default only exports direct children of the document root.
 *
 * The set of exportable types is intentionally narrow: aggregates,
 * entity parts, value objects, and enums.  `Module`, `Deployable`, and
 * `BoundedContext` themselves stay scoped to the document so a
 * cross-module reference must point at a *declaration*, not a wrapper.
 */
const QUALIFIABLE_SLOTS = new Set([
  "NamedType.target",
  "IdType.target",
  "ProjectionJoin.aggregate",
  "Projection.source",
  "OnDecl.event",
  "ProjectionOn.event",
  "Adapter.port",
  "ExistsExpr.aggregate",
  "TenancyBlock.registry",
  "TimerSource.event",
  "ColumnStep.owner",
]);

/** A slot's scope with the two name rules of a declaration reference.  A bare
 *  name means the enclosing context's declaration when it has one, whatever
 *  else the slot's scope offers under that name (`local-decl.ts`); it resolves
 *  to nothing when the slot does not offer the local one.  With no local one it
 *  means the model root's, which every context sees, before another context's,
 *  so the order of the declarations decides nothing.  `Context.Name` resolves
 *  to the declaration of that name in that context. */
class ContextQualifiedScope implements Scope {
  constructor(
    private readonly inner: Scope,
    private readonly localTo: (name: string) => AstNode[],
    private readonly nodeOf: (d: AstNodeDescription) => AstNode | undefined,
    /** The reference takes a type, where the model root's comes first. */
    private readonly rootFirst: boolean,
  ) {}

  getElement(name: string): AstNodeDescription | undefined {
    const dot = name.indexOf(".");
    if (dot >= 0) return this.qualified(name.slice(0, dot), name.slice(dot + 1)).head();
    const local = this.localTo(name);
    return local.length === 0 ? this.offered(name).head() : this.among(local, name).head();
  }

  getElements(name: string): Stream<AstNodeDescription> {
    const dot = name.indexOf(".");
    if (dot >= 0) return this.qualified(name.slice(0, dot), name.slice(dot + 1));
    const local = this.localTo(name);
    return local.length === 0 ? this.offered(name) : this.among(local, name);
  }

  getAllElements(): Stream<AstNodeDescription> {
    return this.inner.getAllElements();
  }

  /** What the slot offers under a name the enclosing context does not declare. */
  private offered(name: string): Stream<AstNodeDescription> {
    const all = this.inner.getElements(name).toArray();
    if (!this.rootFirst || all.length < 2) return stream(all);
    const atRoot = (d: AstNodeDescription): boolean => {
      const node = this.nodeOf(d);
      return !!node && isModel(node.$container);
    };
    return stream([...all.filter(atRoot), ...all.filter((d) => !atRoot(d))]);
  }

  private among(nodes: readonly AstNode[], name: string): Stream<AstNodeDescription> {
    return this.inner
      .getAllElements()
      .filter((d) => d.name === name)
      .filter((d) => {
        const node = this.nodeOf(d);
        return !!node && nodes.includes(node);
      });
  }

  private qualified(context: string, name: string): Stream<AstNodeDescription> {
    return this.inner
      .getAllElements()
      .filter((d) => d.name === name)
      .filter((d) => {
        const node = this.nodeOf(d);
        return !!node && AstUtils.getContainerOfType(node, isBoundedContext)?.name === context;
      })
      .map((d) => ({ ...d, name: `${context}.${name}` }));
  }
}

export class DddScopeComputation extends DefaultScopeComputation {
  override async collectExportedSymbols(
    document: LangiumDocument,
    cancelToken?: Cancellation.CancellationToken,
  ): Promise<AstNodeDescription[]> {
    const exports: AstNodeDescription[] = [];
    for (const node of AstUtils.streamAllContents(document.parseResult.value)) {
      if (cancelToken?.isCancellationRequested) break;
      if (isAggregate(node) || isEntityPart(node) || isValueObject(node) || isEnumDecl(node)) {
        const name = this.nameProvider.getName(node);
        if (name) {
          exports.push(this.descriptions.createDescription(node, name, document));
        }
      }
      // Domain services and ports get a bare-name export so a member call
      // `Pricing.quote(...)` / `PaymentGateway.charge(...)` from an operation /
      // workflow / handler body resolves its receiver to the declaration
      // (lowered to a Call with `callKind: "domain-service"` / `"port-op"`).
      if (isDomainService(node) || isPortDecl(node)) {
        const name = this.nameProvider.getName(node);
        if (name) {
          exports.push(this.descriptions.createDescription(node, name, document));
        }
      }
      // Root-level payloads (`payload`/`error`/… declared at file scope, outside
      // any context — exception-less.md A1) are the ambient shared kernel for
      // transport types: exported globally so a `find`/operation `or`-union can
      // name an ambient `NotFound` from any context.  Context-local payloads
      // stay context-scoped (NOT exported here) so they don't leak across
      // contexts.
      if (isPayloadDecl(node) && isModel(node.$container)) {
        const name = this.nameProvider.getName(node);
        if (name) {
          exports.push(this.descriptions.createDescription(node, name, document));
        }
      }
      // D-STORAGE-SPLIT: bounded contexts are exported by bare name so
      // a `deployable.contexts: [Catalog]` cross-reference (declared as
      // `[BoundedContext:ID]`) resolves without forcing the source to
      // spell the qualified path.  The Targetable export below also
      // produces a qualified-name entry — that one stays for
      // traceability `covers`/`entitles` references.
      if (isBoundedContext(node)) {
        const name = this.nameProvider.getName(node);
        if (name) {
          exports.push(this.descriptions.createDescription(node, name, document));
        }
      }
      // Top-level components — declared as a `ModelMember` rather than
      // inside a `ui { … }` — are visible globally so any page in any ui
      // in any system in the workspace can invoke them by bare name.
      // Ui-scoped components stay local and intentionally shadow on
      // collision (resolved at the call site, not here).
      if (isComponent(node) && isModel(node.$container)) {
        const name = this.nameProvider.getName(node);
        if (name) {
          exports.push(this.descriptions.createDescription(node, name, document));
        }
      }
      // Top-level (ambient) helper `function`s (stdlib) — declared at
      // file root or directly inside a `system { }`, visible workspace-wide so
      // a call from any context/file resolves by bare name (they inline at
      // lowering).  Local aggregate/VO/workflow functions stay member-scoped
      // (NOT exported here) so they keep the emitted `this.<fn>` path.
      if (isFunctionDecl(node) && (isModel(node.$container) || isSystem(node.$container))) {
        const name = this.nameProvider.getName(node);
        if (name) {
          exports.push(this.descriptions.createDescription(node, name, document));
        }
      }
      // Traceability code references: every `Targetable` (each named
      // declaration of the model) is exported under its qualified
      // dotted name so a Solution's `entitles: [...]` / TestCase's
      // `covers: [...]` cross-references resolve through Langium's
      // standard machinery.  Most of these (operations, fields, pages,
      // …) are not exported by the default computation at all, so there
      // is no duplication; aggregates / value-objects also keep their
      // bare-name export above for `X id` / named-type resolution.  A
      // node whose name is optional and absent (an unnamed `invariant`,
      // `create`, `precondition`) is not exported: its qualified name
      // would be its container's.
      if (isTargetable(node) && typeof (node as { name?: unknown }).name === "string") {
        const qn = qualifiedNameOf(node);
        if (qn) {
          exports.push(this.descriptions.createDescription(node, qn, document));
        }
      }
    }
    // Also include the default exports (Module, Deployable, etc.) so
    // local references like `repository ... for Order` keep working.
    const defaults = await super.collectExportedSymbols(document, cancelToken);
    for (const d of defaults) {
      // Avoid duplicating the named-decl exports we just emitted.
      if (!exports.some((e) => e.name === d.name && e.path === d.path)) {
        exports.push(d);
      }
    }
    return exports;
  }
}

/**
 * Qualified dotted name for a `Targetable` code symbol — the path of
 * named structural ancestors from just below the enclosing `system`
 * down to the node itself, e.g. `Identity.Auth.LoginSession.start`
 * for `operation start` in `aggregate LoginSession` in `context Auth`
 * in `module Identity`.  The `system` wrapper is intentionally excluded
 * so references read the same regardless of which system ships the
 * symbol; deployables / apis (direct children of `system`) resolve to
 * their bare name.  Returns undefined if any path segment is unnamed.
 */
export function qualifiedNameOf(node: AstNode): string | undefined {
  const segments: string[] = [];
  let cur: AstNode | undefined = node;
  while (cur && !isSystem(cur) && !isModel(cur)) {
    const name = (cur as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) {
      segments.unshift(name);
    }
    cur = cur.$container;
  }
  return segments.length > 0 ? segments.join(".") : undefined;
}

/** A transport-type declaration kind — `event` (EventDecl) or a payload
 *  (`command`/`query`/`response`/`error`, all PayloadDecl).  These resolve as a
 *  type only in a workflow command-parameter position (see `localTypeScope`). */
function isTransportType(type: string): boolean {
  return type === "EventDecl" || type === "PayloadDecl";
}

/** True when `namedType` (a `NamedType` AST node) sits directly in a workflow
 *  `create` parameter's type — `create(e: Event)` / `create(c: Command)`.  The
 *  container chain is NamedType → TypeRef → Parameter → WorkflowCreateDecl; we
 *  match it positionally so a `NamedType` elsewhere inside the workflow (a
 *  `let x: T` annotation, say) does not also pull transport types into scope.
 *  It is also the event-subscription position the M-T4.4 system-wide event
 *  widening applies to. */
function inWorkflowCreateParam(namedType: AstNode | undefined): boolean {
  const typeRef = namedType?.$container;
  const param = typeRef?.$container;
  if (param?.$type !== "Parameter") return false;
  return param.$container?.$type === "WorkflowCreateDecl";
}

/** The workflow `create` whose declared result type `namedType` sits in — the
 *  head of `create(…): T` or one of its `or` alternatives — else undefined.  A
 *  create's result is a transport boundary like a handler's return, so payloads
 *  resolve there, and so does the create's own workflow (`return this`). */
function workflowCreateResultOwner(namedType: AstNode | undefined): AstNode | undefined {
  let typeRef = namedType?.$container;
  if (typeRef?.$type === "TypeAtom") typeRef = typeRef.$container;
  if (typeRef?.$type !== "TypeRef" || typeRef.$containerProperty !== "returnType") return undefined;
  const owner = typeRef.$container;
  return owner?.$type === "WorkflowCreateDecl" ? owner : undefined;
}

/** Every payload/error decl a UI's pages reach: a page names any api of its
 *  system (`SalesApi.shipOrder`), and the contexts that api routes, by
 *  `has routes(of: …)` or by a written `route`, declare the context-local
 *  `error`/`payload` types a `match await` or `onResult:` arm may name.  Used to widen the union-variant
 *  arm scope without exporting context payloads globally (they must not leak
 *  across contexts — see `collectExportedSymbols`). */
function uiBoundContextPayloads(ui: Ui): PayloadDecl[] {
  const out: PayloadDecl[] = [];
  for (const api of apisInScope(ui)) {
    for (const context of apiContexts(api)) {
      for (const node of AstUtils.streamAllContents(context)) {
        if (isPayloadDecl(node) && !out.includes(node)) out.push(node);
      }
    }
  }
  return out;
}

export function enclosingAggregate(node: AstNode | undefined): Aggregate | undefined {
  let cur: AstNode | undefined = node;
  while (cur) {
    if (isAggregate(cur)) return cur;
    cur = cur.$container;
  }
  return undefined;
}

function localParts(agg: Aggregate): EntityPart[] {
  const out: EntityPart[] = [];
  for (const m of agg.members) {
    if (isEntityPart(m)) out.push(m);
  }
  return out;
}

export function getModel(node: AstNode | undefined): Model | undefined {
  let cur: AstNode | undefined = node;
  while (cur) {
    if (isModel(cur)) return cur;
    cur = cur.$container;
  }
  return undefined;
}
