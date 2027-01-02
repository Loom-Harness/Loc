// One by-name declaration index over a compilation unit (M-T5.47 design §D5).
//
// Before this, the language layer resolved by-name lookups against the
// enclosing context only, while lowering added module-global indexes
// installed by `lowerProject` (`ambientDeclIndex`, the ambient enum and
// top-level-function indexes). The two then answered differently for a
// cross-file shared-kernel value object or a root enum. Here the index is
// DERIVED from the documents of the compilation unit: nobody installs it.
//
// Resolution order, written once: the enclosing context (whatever kind it
// declares the name as, `local-decl.ts`), then the same document's root (and its `system`), then the built-in declarations the
// context sees (`builtin-libraries.ts`), then any other document of the unit.

import { type AstNode, AstUtils } from "langium";
import { servedByLiveTargets } from "../../platform/reads-through-apis.js";
import {
  inLanguageOf,
  lowerFirst,
  type NamedInLanguage,
  plural,
  snake,
} from "../../util/naming.js";
import { camelId, listCallName, opHandler } from "../../util/openapi-ids.js";
import { TENANT_MEMBERSHIP_CAPABILITY } from "../../util/principal.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { builtinDecl, builtinEnumsDeclaring, builtinsUsedIn } from "../builtin-libraries.js";
import { headerCalls } from "../decl-header.js";
import type {
  Aggregate,
  Api,
  BoundedContext,
  CommandHandler,
  Component,
  Criterion,
  Deployable,
  DomainService,
  EntityPart,
  EnumDecl,
  EventDecl,
  ForStmt,
  FunctionDecl,
  Model,
  PayloadDecl,
  PolicyDecl,
  PortDecl,
  Projection,
  QueryHandler,
  Repository,
  Resource,
  Retrieval,
  RoleDecl,
  UserBlock,
  ValueObject,
  Workflow,
  WorkflowCreateDecl,
} from "../generated/ast.js";
import {
  isAggregate,
  isApi,
  isBoundedContext,
  isCommandHandler,
  isComponent,
  isCriterion,
  isDeployable,
  isDomainService,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isFunctionDecl,
  isModel,
  isPayloadDecl,
  isPolicyDecl,
  isPortDecl,
  isProjection,
  isQueryHandler,
  isRepository,
  isResource,
  isRetrieval,
  isRolesBlock,
  isSubdomain,
  isSystem,
  isTestE2E,
  isUi,
  isUserBlock,
  isValueObject,
  isWorkflow,
} from "../generated/ast.js";
import { languageOf } from "../language-terms.js";
import { localDeclarations } from "../local-decl.js";
import { routeContextRef, routeHandlerName, routeStartCreate } from "../route-target.js";
import {
  boundEntry,
  type TenancyDecl,
  tenancyAt,
  tenancyDecls,
  tenantLoopRegistry,
} from "../tenancy-scope.js";
import { seesRootFirst, servedContexts } from "../ui-hosts.js";

export interface DeclKinds {
  aggregate: Aggregate;
  part: EntityPart;
  valueobject: ValueObject;
  enum: EnumDecl;
  event: EventDecl;
  payload: PayloadDecl;
  workflow: Workflow;
  projection: Projection;
  criterion: Criterion;
  retrieval: Retrieval;
  policy: PolicyDecl;
  service: DomainService;
  port: PortDecl;
  repository: Repository;
  /** File-level (ambient) components — a ui's own are its members. */
  component: Component;
  /** Top-level (ambient) helper functions — at file root or in a `system`. */
  function: FunctionDecl;
}
export type DeclKind = keyof DeclKinds;

/** Whether `node` stands in a `test e2e` or a ui, which are in no context and read
 *  what several of them answer. */
const readsAnyContext = (node: AstNode): boolean =>
  AstUtils.getContainerOfType(
    node,
    (n): n is AstNode => isTestE2E(n) || isUi(n) || isComponent(n),
  ) !== undefined;

const GUARDS: { [K in DeclKind]: (n: AstNode) => n is DeclKinds[K] } = {
  aggregate: isAggregate,
  part: isEntityPart,
  valueobject: isValueObject,
  enum: isEnumDecl,
  event: isEventDecl,
  payload: isPayloadDecl,
  workflow: isWorkflow,
  projection: isProjection,
  criterion: isCriterion,
  retrieval: isRetrieval,
  policy: isPolicyDecl,
  service: isDomainService,
  port: isPortDecl,
  repository: isRepository,
  component: isComponent,
  function: isFunctionDecl,
};

export class DeclIndex {
  private readonly byName = new Map<string, AstNode[]>();
  /** Every enum declaring a value of this name (bare enum-value references). */
  private readonly enumValueOwners = new Map<string, EnumDecl[]>();
  readonly users: UserBlock[] = [];
  readonly roleDecls: RoleDecl[] = [];
  /** The project's tenancies — composed like `users` (one system). */
  private readonly tenancies: readonly TenancyDecl[];
  /** Aggregates declared `has tenantMembership(...)`. */
  readonly membershipHosts: Aggregate[] = [];
  /** The aggregates a `membership using` entry binds. */
  private readonly membershipEntries = new Set<string>();
  readonly resources: Resource[] = [];
  readonly apis: Api[] = [];
  readonly contexts: BoundedContext[] = [];
  private readonly deployables: Deployable[] = [];

  /** Declarations of the rest of the project's import closure — consulted by
   *  `find` only when this unit declares no candidate, so a local name always
   *  wins.  (`Money { … }` in one file builds the value object another file
   *  declares; without it a name that is also a walker primitive types `slot`.) */
  private readonly composedIndex: DeclIndex | undefined;
  private readonly served = new Map<AstNode, ReadonlySet<string>>();
  private builtinEnums: readonly EnumDecl[] | undefined;

  /** `composed` — the other documents of the project's import closure.  Their
   *  `user { }` block folds into the project's single system wherever it is
   *  written (implicit-system-composition), so a `currentUser` in one file
   *  types against a claim block in another; their declarations back `find`. */
  constructor(
    readonly models: readonly Model[],
    composed: readonly Model[] = [],
    /** The whole project's dictionary, for the part of it `models` is not. */
    private readonly dictionary: NamedInLanguage = languageOf([...composed, ...models]),
  ) {
    for (const m of models) this.collect(m.members ?? []);
    for (const m of composed) this.collectUsers(m.members ?? []);
    this.tenancies = tenancyDecls([...models, ...composed].flatMap((m) => m.members ?? []));
    this.composedIndex = composed.length > 0 ? new DeclIndex(composed, [], dictionary) : undefined;
    // Infrastructure is the project's, wherever it is written: a resource may
    // bind a context, and an api cover a subdomain, of another file.  This
    // unit's own come first.
    if (this.composedIndex) {
      this.contexts.push(...this.composedIndex.contexts);
      this.apis.push(...this.composedIndex.apis);
      this.resources.push(...this.composedIndex.resources);
      this.deployables.push(...this.composedIndex.deployables);
    }
  }

  private collectUsers(members: readonly AstNode[]): void {
    for (const n of members) {
      if (isSystem(n)) this.collectUsers(n.members);
      else if (isUserBlock(n)) this.users.push(n);
      else if (isRolesBlock(n)) this.roleDecls.push(...n.decls);
    }
  }

  private add(name: string | undefined, node: AstNode): void {
    if (!name) return;
    const list = this.byName.get(name);
    if (list) list.push(node);
    else this.byName.set(name, [node]);
  }

  private collect(members: readonly AstNode[]): void {
    for (const n of members) {
      if (isSystem(n)) this.collect(n.members);
      else if (isSubdomain(n)) {
        // A `tenancy using` block's `membership using M(…)` makes M the
        // membership host, as `with tenantMembership` on M does.
        for (const t of n.tenancies)
          for (const e of t.entries)
            if (e.kind === "membership" && e.binding?.name)
              this.membershipEntries.add(e.binding.name);
        this.collect(n.contexts);
      } else if (isBoundedContext(n)) {
        this.contexts.push(n);
        this.collect(n.members);
      } else if (isUserBlock(n)) this.users.push(n);
      else if (isRolesBlock(n)) this.roleDecls.push(...n.decls);
      else if (isResource(n)) this.resources.push(n);
      else if (isApi(n)) this.apis.push(n);
      else if (isDeployable(n)) this.deployables.push(n);
      else if (isAggregate(n)) {
        this.add(n.name, n);
        if (headerCalls(n.header).some((c) => c.name === TENANT_MEMBERSHIP_CAPABILITY))
          this.membershipHosts.push(n);
        for (const p of n.members) if (isEntityPart(p)) this.add(p.name, p);
      } else if (isEnumDecl(n)) {
        this.add(n.name, n);
        for (const v of n.values) {
          const owners = this.enumValueOwners.get(v.name);
          if (owners) owners.push(n);
          else this.enumValueOwners.set(v.name, [n]);
        }
      } else if (isComponent(n)) {
        if (isModel(n.$container)) this.add(n.name, n);
      } else if (isFunctionDecl(n)) {
        // Only ROOT / system-level functions are ambient; member functions are
        // reached through their owner.
        this.add(n.name, n);
      } else if (
        isValueObject(n) ||
        isEventDecl(n) ||
        isPayloadDecl(n) ||
        isWorkflow(n) ||
        isProjection(n) ||
        isCriterion(n) ||
        isRetrieval(n) ||
        isPolicyDecl(n) ||
        isDomainService(n) ||
        isPortDecl(n) ||
        isRepository(n)
      ) {
        this.add((n as { name?: string }).name, n);
      }
    }
  }

  /** The declaration of `kind` named `name` visible from `from`: the enclosing
   *  context first, then the model root (from inside a context or a frontend), then the same
   *  document, then the rest of the unit.  A
   *  context that declares `name` as ANOTHER kind hides every declaration of
   *  `kind` outside it (`local-decl.ts`). */
  find<K extends DeclKind>(
    kind: K,
    name: string,
    from: AstNode | undefined,
  ): DeclKinds[K] | undefined {
    const dot = name.indexOf(".");
    if (dot > 0) {
      // `Context.Name`: the declaration of that name in that context.
      const context = name.slice(0, dot);
      const guard = GUARDS[kind];
      const hit = (this.byName.get(name.slice(dot + 1)) ?? []).find(
        (n): n is DeclKinds[K] =>
          guard(n) && AstUtils.getContainerOfType(n, isBoundedContext)?.name === context,
      );
      return hit ?? this.composedIndex?.find(kind, name, from);
    }
    const all = this.byName.get(name);
    const guard = GUARDS[kind];
    const local = localDeclarations(from, name);
    const own = local.find((n): n is DeclKinds[K] => guard(n));
    if (own) return own;
    if (local.length > 0) return undefined;
    const cands = (all ?? []).filter((n): n is DeclKinds[K] => guard(n));
    if (cands.length > 0 && from && seesRootFirst(from)) {
      const root = this.atRoot(kind, name);
      if (root) return root;
    }
    if (cands.length === 0) {
      const builtin = builtinDecl(name, from);
      if (builtin && guard(builtin)) return builtin;
      return this.composedIndex?.find(kind, name, from);
    }
    const served = from ? this.servedDecl(kind, name, from) : undefined;
    if (served) return served;
    if (cands.length === 1 || !from) return cands[0];
    const doc = AstUtils.getContainerOfType(from, isModel);
    const sameDoc = cands.find((c) => AstUtils.getContainerOfType(c, isModel) === doc);
    return sameDoc ?? cands[0];
  }

  /** Of two contexts' declarations of `name`, the one a backend of the frontend around
   *  `from` hosts: the only one the frontend knows. */
  private servedDecl<K extends DeclKind>(
    kind: K,
    name: string,
    from: AstNode,
  ): DeclKinds[K] | undefined {
    const all = this.findAll(kind, name);
    if (all.length < 2) return undefined;
    const frontend =
      AstUtils.getContainerOfType(from, isUi) ?? AstUtils.getContainerOfType(from, isComponent);
    if (!frontend) return undefined;
    const served = this.served.get(frontend) ?? servedContexts(frontend);
    this.served.set(frontend, served);
    return all.find((n) => {
      const home = AstUtils.getContainerOfType(n, isBoundedContext);
      return home !== undefined && served.has(home.name);
    });
  }

  /** The declaration of `kind` the model root holds, in this unit or its import
   *  closure: every context sees it, before another context's. */
  private atRoot<K extends DeclKind>(kind: K, name: string): DeclKinds[K] | undefined {
    const guard = GUARDS[kind];
    const own = (this.byName.get(name) ?? []).find(
      (n): n is DeclKinds[K] => guard(n) && isModel(n.$container),
    );
    return own ?? this.composedIndex?.atRoot(kind, name);
  }

  /** Every declaration of `kind` named `name` across the whole compilation
   *  unit — this unit's documents first, then the rest of the import closure —
   *  with no scoping.  For checks that must see a declaration wherever it is
   *  written, such as a context-local one reached from the wrong context. */
  findAll<K extends DeclKind>(kind: K, name: string): DeclKinds[K][] {
    const guard = GUARDS[kind];
    const own = (this.byName.get(name) ?? []).filter((n): n is DeclKinds[K] => guard(n));
    return this.composedIndex ? [...own, ...this.composedIndex.findAll(kind, name)] : own;
  }

  /** What a `test e2e` `ui.<handle>` may name, by the spellings the generated
   *  page objects accept (`ui-e2e-render.ts`): an aggregate as
   *  `lowerFirst(name)`, its route segment or `lowerFirst(plural(name))`; a
   *  workflow as `lowerFirst(name)` or `snake(name)`. */
  e2eHandle(
    slug: string,
    /** The contexts the deployable under test hosts: of two namesakes, its own. */
    hosted: ReadonlySet<string> | undefined,
  ): { aggregate?: Aggregate; workflow?: Workflow } {
    if (!this.e2eHandles) {
      const m = new Map<string, (Aggregate | Workflow)[]>();
      const put = (keys: string[], n: Aggregate | Workflow) => {
        for (const key of new Set(keys)) m.set(key, [...(m.get(key) ?? []), n]);
      };
      const spellings = (name: string): string[] =>
        inLanguageOf(this.dictionary, () => [
          lowerFirst(name),
          routeSegmentFor(name),
          lowerFirst(plural(name)),
        ]);
      for (const list of this.byName.values()) {
        for (const n of list) {
          if (isAggregate(n)) put(spellings(n.name), n);
          else if (isWorkflow(n)) put([lowerFirst(n.name), snake(n.name)], n);
        }
      }
      this.e2eHandles = m;
    }
    const own = this.e2eHandles.get(slug);
    // The rest of the import closure declares the deployable's other models.
    if (!own) return this.composedIndex?.e2eHandle(slug, hosted) ?? {};
    const isHosted = (n: AstNode): boolean =>
      hosted?.has(AstUtils.getContainerOfType(n, isBoundedContext)?.name ?? "") ?? false;
    const meant = [...own.filter(isHosted), ...own];
    const aggregate = meant.find(isAggregate);
    const workflow = meant.find(isWorkflow);
    return { ...(aggregate ? { aggregate } : {}), ...(workflow ? { workflow } : {}) };
  }

  /** Whether the reads of `context` answer the live shapes (`servedByLiveTargets`). */
  servedLive(context: string): boolean {
    return servedByLiveTargets(
      this.deployables
        .filter((d) => d.contextRefs.some((r) => r.$refText === context))
        .map((d) => d.platform ?? ""),
    );
  }

  /** The name a `.ddd` caller writes for `aggregate`'s list read, spelled in
   *  the project's dictionary. */
  listCall(aggregate: string): string {
    return inLanguageOf(this.dictionary, () => listCallName(aggregate));
  }

  private e2eHandles: Map<string, (Aggregate | Workflow)[]> | undefined;

  /** The declaration answering the operation `operation` of `api`: the
   *  `commandHandler` / `queryHandler` a route reaches, or the workflow
   *  `create` it starts (`own`: on the workflow's own command route, which is
   *  named by the start record).  The first route of a name is the operation. */
  routedOperation(
    api: Api,
    operation: string,
  ):
    | { decl: CommandHandler | QueryHandler; own: false }
    | { decl: WorkflowCreateDecl; own: boolean }
    | undefined {
    const named = (name: string) => camelId(opHandler(name)) === operation;
    for (const route of api.routes) {
      // A macro-spliced route (`getRoute`) carries a never-linked
      // `{ $refText }` reference: resolve it by name.
      const ctxRef = routeContextRef(route);
      const ctx = ctxRef?.ref ?? this.contexts.find((c) => c.name === ctxRef?.$refText);
      if (!ctx) continue;
      const handlerName = routeHandlerName(route, ctx);
      const h = ctx.members.find(
        (m): m is CommandHandler | QueryHandler =>
          (isCommandHandler(m) || isQueryHandler(m)) && m.name === handlerName,
      );
      if (h) {
        if (named(h.name)) return { decl: h, own: false };
        continue;
      }
      const start = routeStartCreate(route, ctx);
      if (start && named(start.own ? route.sends!.record : start.workflow.name))
        return { decl: start.create, own: start.own };
    }
    return undefined;
  }

  /** The enums of the project declaring a value named `name`, nearest level
   *  first, as lowering ranks them (`enumCandidatesFor`): the enclosing
   *  context's, else the model root's in any file, else another context's. */
  enumsDeclaringValue(name: string, from: AstNode | undefined): EnumDecl[] {
    // A context's built-in enums count as its own.
    const builtins = builtinEnumsDeclaring(name, from).filter(isEnumDecl);
    const declared = [this, this.composedIndex].flatMap((i) => i?.enumValueOwners.get(name) ?? []);
    const owners = [...declared, ...builtins];
    if (owners.length === 0 && from && readsAnyContext(from))
      return this.usedBuiltinEnums().filter((e) => e.values.some((v) => v.name === name));
    if (owners.length <= 1 || !from) return owners;
    const ctx = AstUtils.getContainerOfType(from, isBoundedContext);
    const local = owners.filter(
      (e) =>
        builtins.includes(e) || (ctx && AstUtils.getContainerOfType(e, isBoundedContext) === ctx),
    );
    if (local.length > 0) return local;
    const ambient = owners.filter((e) => !AstUtils.getContainerOfType(e, isBoundedContext));
    return ambient.length > 0 ? ambient : owners;
  }

  /** The built-in enums the model's contexts use. */
  private usedBuiltinEnums(): readonly EnumDecl[] {
    this.builtinEnums ??= builtinsUsedIn(this.contexts).filter(isEnumDecl);
    return this.builtinEnums;
  }

  /** The principal's claim block for `from`'s compilation unit (first wins;
   *  more than one is a validator error). */
  userBlock(): UserBlock | undefined {
    return this.users[0];
  }

  /** A role of the compilation unit's `roles { }` catalogue. */
  hasRole(name: string): boolean {
    return this.roleDecls.some((r) => r.name === name);
  }

  /** The project declares a `tenantMembership` aggregate, so `currentUser.role`
   *  is the caller's membership role (`src/ir/plan/membership-role.ts`) whether
   *  or not the `user { }` block declares a `role` claim. */
  hasTenantMembership(from: AstNode): boolean {
    // With several tenancies the role is the one of the reader's own tenancy.
    if (this.tenancies.length > 1 && AstUtils.getContainerOfType(from, isBoundedContext))
      return boundEntry(tenancyAt(from, this.tenancies), "membership") !== undefined;
    return (
      this.membershipHosts.length > 0 ||
      this.membershipEntries.size > 0 ||
      (this.composedIndex?.hasTenantMembership(from) ?? false)
    );
  }

  /** The registry a `for` lists every tenant of (`for o in Org.all()`). */
  tenantLoopRegistry(loop: ForStmt): Aggregate | undefined {
    return tenantLoopRegistry(loop, this.tenancies);
  }

  /** The ambient resource handles serving `ctx` (`resource X { for: ctx }`). */
  resourcesFor(ctx: BoundedContext | undefined): Resource[] {
    if (!ctx) return [];
    return this.resources.filter((r) => r.context?.ref === ctx && r.kind);
  }
}
