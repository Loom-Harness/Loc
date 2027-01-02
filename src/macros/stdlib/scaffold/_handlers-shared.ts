import { contextMembers } from "../../../language/builtin-libraries.js";
import { takesCommand } from "../../../language/served-operation.js";
// Shared selection + naming logic for the explicit application/transport
// scaffold macros (unfoldable-api-derivation.md, A3).  `handlers`
// (context-targeted) emits a `commandHandler` / `queryHandler` per eligible
// source (aggregate operation / create / repository find / get-by-id) and
// `routes` (api-targeted) emits the `route` that binds to it — so the two
// MUST agree on (a) which sources are eligible and (b) the derived handler name
// / HTTP method / route path.  Both derive everything here, so a route can
// never target a handler the other macro didn't emit.
//
// A3.2 generalises the original A3 (operations only) to a DISCRIMINATED target
// set spanning three more source kinds:
//   - `create`  → commandHandler constructing the aggregate     → POST /<coll>
//   - `find`    → queryHandler running the repository find       → GET  /<coll>/<find>
//   - `getById` → queryHandler loading one aggregate by id       → GET  /<coll>/{id}
// plus the original `operation` (unchanged: POST /<coll>/{id}/<op>).
//
// `destroy` is deliberately NOT emitted here — see the note on `handlerTargets`.

import { type AstNode, AstUtils } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import { declaredInheritanceOf, declaredShapeOf } from "../../../language/binding-layout.js";
import { projectDeclarations, projectSystemMembers } from "../../../language/composed-roots.js";
import { isEventSourcedAst } from "../../../language/event-stream-ast.js";
import type {
  Aggregate,
  Api,
  BoundedContext,
  ContextMember,
  Create,
  Destroy,
  HttpMethod,
  Operation,
  Parameter,
  Projection,
  Property,
  Repository,
  TypeAtom,
  TypeRef,
  Workflow,
} from "../../../language/generated/ast.js";
import {
  isAggregate,
  isApply,
  isCommandHandler,
  isCreate,
  isDestroy,
  isEnumDecl,
  isOperation,
  isPayloadDecl,
  isProjection,
  isProjectionOn,
  isProperty,
  isQueryHandler,
  isRepository,
  isWorkflow,
  isWorkflowCreateDecl,
} from "../../../language/generated/ast.js";
import { originOf } from "../../../language/macro-origin.js";
import { hasWrittenPermissionQuery } from "../../../language/op-gate-params.js";
import { isGrammarKeyword, isSoftKeyword } from "../../../language/soft-keywords.js";
import { astProjectionReadShape } from "../../../language/typing/projection-shape.js";
import { aggregateServesHistory } from "../../../util/audit-ast.js";
import { builtinAggregate } from "../../../util/builtin-aggregates.js";
import { isNeverRead } from "../../../util/field-access.js";
import { instanceRecordName } from "../../../util/instance-record.js";
import { lowerFirst, plural, snake, upperFirst } from "../../../util/naming.js";
import { startRecordName } from "../../../util/start-record.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import type { MacroFacts } from "../../api/define.js";
import { createInputProperties, entityPartNames } from "../../api/index.js";
import { listFilterName } from "./_list-filters.js";
import {
  filtersList,
  handlersCalls,
  operationBaseName,
  recordSubject,
  writesHandlers,
  writtenNames,
} from "./_operation-names.js";
/** The id parameter name a generated handler takes, and the path parameter
 * its route binds: `id`, the spelling the derived surface serves, so a
 * scaffolded route and a frozen backend's derived route declare the same
 * contract.  Inside the
 * handler the declared `id` shadows the implicit entity id. */
export const ID_PARAM = "id";

/** The plural-snake collection path segment for an aggregate: `Order` →
 * `/orders`.  The base of every create / find / get-by-id route. */
export function collectionPath(aggName: string): string {
  return `/${routeSegmentFor(aggName)}`;
}

/** The context whose rows of `agg` a scaffolded read or act serves, where the
 *  aggregate is a built-in several contexts can hold (`BuiltinAggregate.perContext`).
 *  Its handlers, records and routes name that context, whether or not a second one
 *  holds it too, so a context added later renames nothing. */
function holderOf(agg: Pick<Aggregate, "name">, ctx: BoundedContext): string | undefined {
  return builtinAggregate(agg.name)?.perContext ? ctx.name : undefined;
}

/** The aggregate as a served name spells it: `Order`, `SalesAuditEntry`. */
const servedName = (aggName: string, holder: string | undefined): string =>
  `${holder === undefined ? "" : upperFirst(holder)}${upperFirst(aggName)}`;

/** `collectionPath`, under the holder: `/orders`, `/audit_entries/sales`. */
const servedPath = (aggName: string, holder: string | undefined): string =>
  holder === undefined ? collectionPath(aggName) : `${collectionPath(aggName)}/${snake(holder)}`;

/** Handler name for an operation on an aggregate: `<Op><Agg>` (`cancel` on
 * `Order` → `CancelOrder`).  Unchanged from A3. */
export function handlerName(opName: string, aggName: string): string {
  return `${upperFirst(opName)}${upperFirst(aggName)}`;
}

/** The route path for an operation on an aggregate:
 * `/<plural-snake-agg>/{id}/<snake-op>` (`cancel` on `Order` →
 * `/orders/{id}/cancel`). */
export function routePath(aggName: string, opName: string, holder?: string): string {
  return `${servedPath(aggName, holder)}/{${ID_PARAM}}/${snake(opName)}`;
}

/** One eligible source in a context, carrying the aggregate + the repository
 * that loads it by id.  Discriminated on `kind`: the kind-specific declaration
 * (`op` / `create` / `find`) rides alongside; `getById` is a synthetic per-
 * aggregate read with no source declaration. */
export type HandlerTarget = Held &
  (
    | {
        readonly kind: "operation";
        readonly agg: Aggregate;
        readonly repo: Repository;
        readonly op: Operation;
      }
    | {
        readonly kind: "create";
        readonly agg: Aggregate;
        readonly repo: Repository;
        readonly create: Create;
      }
    | { readonly kind: "getById"; readonly agg: Aggregate; readonly repo: Repository }
    | {
        readonly kind: "destroy";
        readonly agg: Aggregate;
        readonly repo: Repository;
        readonly destroy: Destroy;
      }
  );

/** What names the context a target's rows belong to (`holderOf`). */
interface Held {
  readonly holder?: string;
}

/** The aggregate's CANONICAL destroy — the unnamed `destroy { }` terminator
 * (`d.name == null`, matching `lowerDestroy`'s `canonical` rule).  This is the
 * exact source the repository's delete verb is gated on (`agg.canonicalDestroy`
 * → `delete`/`DeleteAsync`/… emission), so scaffolding a destroy handler only
 * when one is present keeps the handler body's `<Repo>.remove(o)` call bound to
 * a delete verb the repo actually emits.  `has crud` supplies one; an
 * explicit unnamed `destroy { }` does too. */
function canonicalDestroyOf(agg: Aggregate): Destroy | undefined {
  return (agg.members ?? []).filter(isDestroy).find((d) => d.name == null);
}

/** The aggregates of `ctx` that `handlers` / `routes` serve: each
 * paired with the repository that loads it by id.  Every concrete aggregate is
 * read through its repository node (`aggregate-repositories.ts`), so each is served.
 *
 * The ONE eligibility predicate both macros (and the contract records) route
 * through, so they can never disagree. */
function partitionAggregates(ctx: BoundedContext): {
  readonly served: readonly { readonly agg: Aggregate; readonly repo: Repository }[];
} {
  const members = contextMembers(ctx);
  const repos = members.filter(isRepository);
  const served: { agg: Aggregate; repo: Repository }[] = [];
  for (const agg of members.filter(isAggregate)) {
    const repo = repos.find((r) => r.aggregate?.$refText === agg.name);
    if (repo) served.push({ agg, repo });
  }
  return { served };
}

/** Every eligible source in `ctx`, one per `served` entry of `partitionAggregates`.
 *
 * Emitted kinds: `getById` (one per aggregate), `create` (every `create`
 * factory action), `operation` (public operations), `find` (every declared
 * repository find), `destroy` (only when the aggregate has a CANONICAL destroy).
 *
 * `destroy` is emitted only for an aggregate carrying a canonical (unnamed)
 * `destroy { }` terminator — the exact source the repository's delete verb is
 * gated on.  The handler body loads the aggregate by id then calls
 * `<Repo>.remove(o)`, a first-class `repo-delete` handler statement (added in
 * the repo-delete slice) that every domain-logic backend renders to its own
 * repository delete verb.  An aggregate with no canonical destroy silently skips
 * the destroy target — mirroring how an aggregate with no repository is skipped
 * entirely — so a `route DELETE ...` is never emitted for a delete verb the
 * backend didn't generate. */
export function handlerTargets(ctx: BoundedContext): HandlerTarget[] {
  const conflicts = new Set(scaffoldNameConflicts(ctx).map((c) => c.name));
  const out: HandlerTarget[] = [];
  for (const { agg, repo } of partitionAggregates(ctx).served) {
    // A target whose handler or request record an authored declaration holds
    // is dropped: `handlers` refuses the name, so no route may send a
    // record no scaffolded handler takes.
    out.push(
      ...selectedTargets(ctx, agg, repo).filter(
        (t) => !conflicts.has(targetHandlerName(t)) && !conflicts.has(targetRecordName(t)),
      ),
    );
  }
  return out;
}

/** The declarations of `ctx` that `has handlers` writes something for, in the order of
 *  the context: each is what one `has handlers(of: …)` names. */
export function handledDeclarations(
  ctx: BoundedContext,
): readonly (Aggregate | Workflow | Projection)[] {
  const own = new Set<AstNode>([
    ...(ctx.members ?? []).filter(isAggregate),
    ...partitionAggregates(ctx).served.map(({ agg }) => agg),
    ...instanceReadTargets(ctx).map(({ workflow }) => workflow),
    ...projectionReadTargets(ctx).map(({ projection }) => projection),
    ...queryProjectionReadTargets(ctx).map(({ projection }) => projection),
  ]);
  return contextMembers(ctx).filter(
    (m): m is Aggregate | Workflow | Projection => own.has(m) && !!(m as { name?: string }).name,
  );
}

/** One name the scaffold would generate that the model's author already holds. */
export interface ScaffoldNameConflict {
  /** The contested name. */
  readonly name: string;
  /** The aggregate, workflow or projection the scaffold writes it for. */
  readonly owner: string;
  /** The authored declaration holding it. */
  readonly authored: ContextMember;
  /** What the scaffold would generate under it, in words: `the handler for
   *  operation 'ship' of Order`. */
  readonly target: string;
}

/** The context's authored members by name — declarations written in source,
 *  not spliced in by a macro. */
function authoredMembers(ctx: BoundedContext): Map<string, ContextMember> {
  const out = new Map<string, ContextMember>();
  for (const m of ctx.members ?? []) {
    const name = (m as { name?: string }).name;
    if (name !== undefined && originOf(m) === undefined && !out.has(name)) out.set(name, m);
  }
  return out;
}

/** Whether `ctx` has the scaffold's handler `name` of its declaration `of`: `has handlers` writes it, or it
 *  stands in the source, which is where `unfold` puts it.  Who wrote it changes
 *  nothing the routes and the pages do. */
export function hasScaffoldHandler(ctx: BoundedContext, of: string, name: string): boolean {
  return (
    writesHandlers(ctx, of) ||
    (ctx.members ?? []).some((m) => (isCommandHandler(m) || isQueryHandler(m)) && m.name === name)
  );
}

/** One of the scaffold's routes that a context without its `has handlers` cannot take, as
 *  the route's record. */
export interface HandlerMismatch {
  readonly record: string;
  readonly message: string;
}

/** Where the handlers `ctx` has in its source do not answer for the scaffold's routes: a
 *  record of the route's name that addresses another aggregate, and two handlers that
 *  could both be the operation's. */
export function handlerMismatches(ctx: BoundedContext): HandlerMismatch[] {
  const inSource = ({ agg }: { readonly agg: Aggregate }) => !writesHandlers(ctx, agg.name);
  const targets = handlerTargets(ctx).filter((t) => targetCarriesId(t) && inSource(t));
  const addressed = [
    ...targets.map((t) => ({ record: targetRecordName(t), agg: t.agg })),
    ...permissionQueryTargets(ctx)
      .filter(inSource)
      .map(({ agg, op }) => ({
        record: canRecordName(operationBaseName(op.name, agg)),
        agg,
      })),
    ...historyReadTargets(ctx)
      .filter(inSource)
      .map(({ agg }) => ({
        record: queryRecordName(historyHandlerName(agg.name)),
        agg,
      })),
    ...eventStreamReadTargets(ctx)
      .filter(inSource)
      .map(({ agg }) => ({
        record: queryRecordName(eventStreamHandlerName(agg.name)),
        agg,
      })),
  ];
  const out: HandlerMismatch[] = addressed.flatMap(({ record, agg }) => {
    const subject = recordSubject(ctx, record);
    if (subject === undefined || subject === agg.name) return [];
    const message = diagMessage("loom.route-handler-mismatch", {
      context: ctx.name,
      record,
      aggregate: agg.name,
      subject,
    });
    return [{ record, message }];
  });
  for (const t of targets) {
    if (t.kind !== "operation") continue;
    const names = writtenNames(t.op.name, t.agg);
    if (names.length < 2) continue;
    const message = diagMessage("loom.route-handler-mismatch#ambiguous", {
      context: ctx.name,
      operation: t.op.name,
      aggregate: t.agg.name,
      names: names.map((n) => `'${n}'`).join(" and "),
      route: `route ${targetMethod(t)} "${targetPath(t)}" send ${ctx.name}.${names[0]}`,
    });
    out.push({ record: targetRecordName(t), message });
  }
  return out;
}

/** What kind of declaration a member is, as the author writes it: `command`,
 *  `queryHandler`, `aggregate`, … */
function declarationKind(m: ContextMember): string {
  if (isPayloadDecl(m)) return m.kind;
  if (isCommandHandler(m)) return "commandHandler";
  if (isQueryHandler(m)) return "queryHandler";
  return m.$type.charAt(0).toLowerCase() + m.$type.slice(1);
}

/** What a target is called in a diagnostic. */
function describeTarget(t: HandlerTarget | RequestTarget): string {
  switch (t.kind) {
    case "operation":
      return `operation '${t.op.name}' of ${t.agg.name}`;
    case "create":
      return t.create.name
        ? `create '${t.create.name}' of ${t.agg.name}`
        : `the create of ${t.agg.name}`;
    case "getById":
      return `the get-by-id read of ${t.agg.name}`;
    case "destroy":
      return `the destroy of ${t.agg.name}`;
  }
}

/** The names `handlers` would generate in `ctx` — a handler and a
 *  request record per target, a `<Agg>Response` per aggregate, the list read
 *  and the permission queries — that an authored declaration already holds.
 *  An authored name never gives way silently: the macro refuses it, so the
 *  author renames one of the two declarations.  A context without `has handlers`
 *  gets nothing generated, so nothing there is contested: a handler of the
 *  scaffold's name is the one its route reaches. */
export function scaffoldNameConflicts(ctx: BoundedContext): ScaffoldNameConflict[] {
  const said = handlersCalls(ctx);
  if (said.length === 0) return [];
  const written = ({ name }: { readonly name: string }) =>
    said.some((of) => of === undefined || of === name);
  const authored = authoredMembers(ctx);
  const out: ScaffoldNameConflict[] = [];
  const seen = new Set<string>();
  const claim = (of: { readonly name: string }, name: string, target: string): void => {
    const taken = authored.get(name);
    if (!taken || seen.has(name)) return;
    seen.add(name);
    out.push({ name, owner: of.name, authored: taken, target });
  };
  for (const { agg, repo } of partitionAggregates(ctx).served) {
    if (!written(agg)) continue;
    for (const t of selectedTargets(ctx, agg, repo)) {
      claim(agg, targetHandlerName(t), `the handler for ${describeTarget(t)}`);
    }
  }
  for (const t of requestTargets(ctx)) {
    if (!written(t.agg)) continue;
    claim(t.agg, targetRecordName(t), `the request record for ${describeTarget(t)}`);
  }
  // A part's name two aggregates have is the first one's record, whoever writes it.
  const parts = new Set<string>();
  for (const agg of (ctx.members ?? []).filter(isAggregate)) {
    if (written(agg)) claim(agg, `${agg.name}Response`, `the response record of ${agg.name}`);
    for (const part of entityPartNames(agg)) {
      if (written(agg) && !parts.has(part))
        claim(agg, `${part}Response`, `the response record of ${part}`);
      parts.add(part);
    }
  }
  for (const { agg } of listReadTargets(ctx, undefined)) {
    if (!written(agg)) continue;
    claim(agg, listHandlerName(agg, ctx), `the list read of ${agg.name}`);
  }
  for (const { agg } of [
    ...listReadTargets(ctx, undefined),
    ...unpagedListTargets(ctx, undefined),
  ]) {
    if (!written(agg) || !filtersList(ctx, agg.name)) continue;
    const target = `the filtered list read of ${agg.name}`;
    const list = listHandlerName(agg, ctx);
    for (const name of [list, queryRecordName(list), listFilterName(list)])
      claim(agg, name, target);
  }
  const queries = permissionQueryTargets(ctx);
  for (const { agg, op } of queries) {
    if (!written(agg)) continue;
    const target = `the permission query for '${op.name}' of ${agg.name}`;
    claim(agg, canHandlerName(operationBaseName(op.name, agg)), target);
    claim(agg, canRecordName(operationBaseName(op.name, agg)), target);
  }
  for (const { agg } of historyReadTargets(ctx)) {
    if (!written(agg)) continue;
    const target = `the history read of ${agg.name}`;
    claim(agg, historyHandlerName(agg.name), target);
    claim(agg, queryRecordName(historyHandlerName(agg.name)), target);
  }
  for (const { agg } of eventStreamReadTargets(ctx)) {
    if (!written(agg)) continue;
    claim(agg, eventStreamHandlerName(agg.name), `the event-stream read of ${agg.name}`);
  }
  for (const { projection } of projectionReadTargets(ctx)) {
    if (!written(projection)) continue;
    const target = `the reads of projection ${projection.name}`;
    claim(projection, projectionListHandlerName(projection.name), target);
    claim(projection, projectionGetHandlerName(projection.name), target);
    claim(projection, queryRecordName(projectionGetHandlerName(projection.name)), target);
  }
  for (const { projection, handler, params } of queryProjectionReadTargets(ctx)) {
    if (!written(projection)) continue;
    const target = `the read of projection ${projection.name}`;
    claim(projection, handler, target);
    if (params.length > 0) claim(projection, queryRecordName(handler), target);
  }
  for (const { workflow } of instanceReadTargets(ctx)) {
    if (!written(workflow)) continue;
    const target = `the instance reads of workflow ${workflow.name}`;
    claim(workflow, instanceRecordName(workflow.name), target);
    claim(workflow, instanceListHandlerName(workflow.name), target);
    claim(workflow, instanceGetHandlerName(workflow.name), target);
    claim(workflow, queryRecordName(instanceGetHandlerName(workflow.name)), target);
  }
  return out;
}

/** `loom.scaffold-name-taken` for every name of `scaffoldNameConflicts`, with
 *  the name it is raised for. */
export function scaffoldNameTakenMessages(
  ctx: BoundedContext,
): { readonly name: string; readonly owner: string; readonly message: string }[] {
  return scaffoldNameConflicts(ctx).map((c) => ({
    name: c.name,
    owner: c.owner,
    message: diagMessage("loom.scaffold-name-taken", {
      context: ctx.name,
      name: c.name,
      kind: declarationKind(c.authored),
      target: c.target,
    }),
  }));
}

/** The targets of one served aggregate a handler can carry: an operation a
 *  handler cannot answer has no handler, and the derived operation route keeps
 *  serving it (none today: an operation whose gate reads a repository through
 *  `exists` is carried, the handler's call evaluates the gate
 *  (`guardedOpCalls`), and any inline union is answered). */
function selectedTargets(ctx: BoundedContext, agg: Aggregate, repo: Repository): HandlerTarget[] {
  return targetsOf(agg, repo, ctx);
}

/** True when `agg` `extends` an abstract base in an `ownTable` hierarchy: the
 *  AST twin of `isTpcConcrete` (`ir/util/inheritance.ts`). */
function isOwnTableSubtype(agg: Aggregate): boolean {
  if (!agg.superType || agg.isAbstract) return false;
  let root = agg;
  const seen = new Set<Aggregate>();
  while (root.superType?.ref && !seen.has(root)) {
    seen.add(root);
    root = root.superType.ref;
  }
  return (declaredInheritanceOf(agg) ?? declaredInheritanceOf(root)) === "ownTable";
}

/** The served aggregates whose every row a `List<Aggs>` query handler pages
 *  through (`let result = <Repo>.all()  return result`): the relational ones, `sharedTable`
 *  subtypes included, whose list read orders and slices in SQL — the ones
 *  enrichment pages `all` for.  An event-log, a non-relational saving shape or an
 *  abstract base is left out, and an `ownTable` subtype where a frozen backend
 *  serves the context. */
export function listReadTargets(
  ctx: BoundedContext,
  facts: MacroFacts | undefined,
): readonly { readonly agg: Aggregate; readonly repo: Repository }[] {
  return partitionAggregates(ctx).served.filter(
    ({ agg }) =>
      agg.persistedAs !== "eventLog" &&
      (declaredShapeOf(agg) ?? "relational") === "relational" &&
      (!isOwnTableSubtype(agg) || (facts?.servedLive?.(ctx.name) ?? true)),
  );
}

/** The served concrete aggregates whose list read is not paged in SQL — an
 *  event-log or document-shape one, or an `ownTable` subtype a frozen backend
 *  serves: its `List<Aggs>`
 *  handler answers every row unpaged (`let result = <Repo>.all()  return result`, returning `<Agg>[]`). */
export function unpagedListTargets(
  ctx: BoundedContext,
  facts: MacroFacts | undefined,
): readonly { readonly agg: Aggregate; readonly repo: Repository }[] {
  const paged = new Set(listReadTargets(ctx, facts).map(({ agg }) => agg));
  return partitionAggregates(ctx).served.filter(({ agg }) => !paged.has(agg));
}

/** One public operation whose permission query the scaffold serves: an op with
 *  a `when` guard whose gates read no parameter (`hasWrittenPermissionQuery`, the AST
 *  twin of the IR's `isPermissionQueryOp`).  An op whose gate reads a param has
 *  no answer before its arguments exist, so its button stays enabled and the
 *  submit answers 403/409.  So does an op whose gate holds an `exists`: a
 *  permission query answers from the row alone. */
export function permissionQueryTargets(
  ctx: BoundedContext,
): readonly { readonly agg: Aggregate; readonly repo: Repository; readonly op: Operation }[] {
  return partitionAggregates(ctx).served.flatMap(({ agg, repo }) =>
    (agg.members ?? [])
      .filter(isOperation)
      .filter(hasWrittenPermissionQuery)
      .map((op) => ({ agg, repo, op })),
  );
}

/** `can<Base>` — a permission query's handler name, over the operation's base
 *  name (`operationBaseName`: `canShipOrder`, `canAddLine`). */
export function canHandlerName(base: string): string {
  return `can${base}`;
}

/** The record a permission query takes (`CanShipOrder`, `CanAddLine`),
 *  carrying the aggregate's `id`. */
export function canRecordName(base: string): string {
  return queryRecordName(canHandlerName(base));
}

/** The record a scaffolded read handler takes, named like the handler
 *  (`ListOrdersByInRegion`, `GetOrderByCode`). */
export function queryRecordName(handlerName: string): string {
  return upperFirst(handlerName);
}

/** The parameter a scaffolded read handler names its query record by. */
export const QUERY_PARAM = "query";

/** `/<coll>/{id}/can_<op>` — a permission query's route path. */
export function canRoutePath(aggName: string, opName: string): string {
  return `${collectionPath(aggName)}/{${ID_PARAM}}/can_${snake(opName)}`;
}

/** `List<Aggs>` — the list read's handler name (the record-name scheme: the
 *  verb, then the plural aggregate): `ListOrders`, `ListSalesAuditEntries`. */
export function listHandlerName(agg: Pick<Aggregate, "name">, ctx: BoundedContext): string {
  return `List${servedName(plural(agg.name), holderOf(agg, ctx))}`;
}

/** The list read's route path. */
export function listRoutePath(agg: Pick<Aggregate, "name">, ctx: BoundedContext): string {
  return servedPath(agg.name, holderOf(agg, ctx));
}

/** A target as a request contract sees it: the same kinds, without the
 *  repository a handler body loads through. */
export type RequestTarget = Held &
  (
    | { readonly kind: "operation"; readonly agg: Aggregate; readonly op: Operation }
    | { readonly kind: "create"; readonly agg: Aggregate; readonly create: Create }
    | { readonly kind: "getById"; readonly agg: Aggregate }
    | { readonly kind: "destroy"; readonly agg: Aggregate; readonly destroy: Destroy }
  );

/** Every request the context's deployable serves, one per target kind of
 *  each concrete aggregate — served or not.  An aggregate with no
 *  `repository` in source is still served: enrichment gives every concrete
 *  aggregate a repository, so its create / operation / destroy / get-by-id
 *  routes exist, and so must their request contracts.  An `abstract` base with
 *  a repository is served too (its get-by-id reads the polymorphic table), so
 *  its handler's request record exists like any other. */
export function requestTargets(ctx: BoundedContext): RequestTarget[] {
  const out: RequestTarget[] = [];
  for (const agg of contextMembers(ctx).filter(isAggregate)) {
    out.push(...targetsOf(agg, undefined, ctx));
  }
  return out;
}

function targetsOf(agg: Aggregate, repo: Repository, ctx: BoundedContext): HandlerTarget[];
function targetsOf(agg: Aggregate, repo: undefined, ctx: BoundedContext): RequestTarget[];
function targetsOf(
  agg: Aggregate,
  repo: Repository | undefined,
  ctx: BoundedContext,
): (HandlerTarget | RequestTarget)[] {
  const out: (HandlerTarget | RequestTarget)[] = [];
  // Read side first: get-by-id.
  out.push(repo ? { kind: "getById", agg, repo } : { kind: "getById", agg });
  // Write side: each `create` factory action, an `internal` one included.
  for (const create of (agg.members ?? []).filter(isCreate)) {
    out.push(repo ? { kind: "create", agg, repo, create } : { kind: "create", agg, create });
  }
  // An internal operation has its command too; `routes` leaves it unrouted.
  for (const op of (agg.members ?? []).filter(isOperation)) {
    if (!takesCommand(op)) continue;
    out.push(repo ? { kind: "operation", agg, repo, op } : { kind: "operation", agg, op });
  }
  // Destroy: only when a canonical `destroy { }` is present (so the repo emits
  // the delete verb the handler body calls).  DELETE /<coll>/{id}.
  const destroy = canonicalDestroyOf(agg);
  if (destroy)
    out.push(repo ? { kind: "destroy", agg, repo, destroy } : { kind: "destroy", agg, destroy });
  const holder = holderOf(agg, ctx);
  return holder === undefined ? out : out.map((t) => ({ ...t, holder }));
}

/** The member a target runs; undefined for a read. */
export function targetAction(
  t: HandlerTarget | RequestTarget,
): Operation | Create | Destroy | undefined {
  switch (t.kind) {
    case "operation":
      return t.op;
    case "create":
      return t.create;
    case "destroy":
      return t.destroy;
    case "getById":
      return undefined;
  }
}

/** The members a create request carries, matching the IR input every
 *  backend's request DTO renders: an event-sourced aggregate's create takes its
 *  action's params (there is no field-derived factory), any other the
 *  create-input fields, the ones a concrete inherits from its `extends` chain
 *  included (root-most first) — the record the command carries and the
 *  factory-let its handler passes on. */
export function createRequestMembers(
  agg: Aggregate,
  create: Create,
): readonly (Property | Parameter)[] {
  if (agg.persistedAs === "eventLog") return create.params;
  const fields = createInputProperties(agg, { inherited: true });
  // Every declared param not among those fields travels too: an input-only one
  // (the create's body reads it, which `loom.create-param-not-a-field` holds),
  // and one naming a field a macro added, which the field list above leaves
  // out although the factory takes it.  The aggregate's own fields keep their
  // declaration order, as the derived route's request lists them; inherited
  // ones lead and input-only params trail.
  const listed = new Set(fields.map((f) => f.name));
  const all = [...fields, ...create.params.filter((p) => !listed.has(p.name))];
  const declared = agg.members.flatMap((m) =>
    m.$type === "Property" ? [(m as Property).name] : [],
  );
  const inherited = fields.filter((f) => !declared.includes(f.name));
  const own = all
    .filter((f) => declared.includes(f.name))
    .sort((x, y) => declared.indexOf(x.name) - declared.indexOf(y.name));
  const inputOnly = all.filter(
    (f) => !declared.includes(f.name) && !inherited.includes(f as Property),
  );
  return [...inherited, ...own, ...inputOnly];
}

/** The derived handler name for a target — the single source of truth both
 * macros route through (the `commandHandler`/`queryHandler` name AND the
 * `route`'s handler segment), so a route always resolves to an emitted handler.
 *
 *   - operation → `operationBaseName`     (`cancel` on `Order` → `CancelOrder`,
 *                 `addLine` → `AddLine` while unambiguous)
 *   - create    → `Create<Agg>`, or `<Name><Agg>` for a named factory
 *                 (`create place(...)` → `PlaceOrder`)
 *   - getById   → `Get<Agg>ById`         (`Order` → `GetOrderById`, the
 *                 derived surface's `getOrderById` operationId)
 *   - destroy   → `Destroy<Agg>`         (`Order` → `DestroyOrder`)
 *
 * No two targets of a project mint the same handler name. */
export function targetHandlerName(t: HandlerTarget | RequestTarget): string {
  switch (t.kind) {
    case "operation":
      return t.holder === undefined
        ? operationBaseName(t.op.name, t.agg)
        : `${upperFirst(t.op.name)}${servedName(t.agg.name, t.holder)}`;
    case "create":
      return t.create.name
        ? `${upperFirst(t.create.name)}${upperFirst(t.agg.name)}`
        : `Create${upperFirst(t.agg.name)}`;
    case "getById":
      return `Get${servedName(t.agg.name, t.holder)}ById`;
    case "destroy":
      return `Destroy${upperFirst(t.agg.name)}`;
  }
}

/** The request record a target's handler takes and its route sends — the
 * single source of truth for the record name, which `_contracts-shared`
 * declares, the handler's one parameter types, and `routes` sends.  A record
 * and its handler share a name (`command CancelOrder` +
 * `commandHandler CancelOrder`). */
export function targetRecordName(t: HandlerTarget | RequestTarget): string {
  return targetHandlerName(t);
}

/** Whether a target's record carries the aggregate's `id`: every kind that
 * addresses one existing aggregate (all but `create`).  The route's `{id}`
 * placeholder binds to it. */
export function targetCarriesId(t: HandlerTarget | RequestTarget): boolean {
  return t.kind !== "create";
}

/** The HTTP method a target binds to: POST for writes (create / operation),
 * GET for the get-by-id read, DELETE for `destroy`. */
export function targetMethod(t: HandlerTarget): HttpMethod {
  switch (t.kind) {
    case "create":
    case "operation":
      return "POST";
    case "getById":
      return "GET";
    case "destroy":
      return "DELETE";
  }
}

/** The route path for a target:
 *   - operation → `/<coll>/{id}/<op>`
 *   - create    → `/<coll>`
 *   - getById   → `/<coll>/{id}`
 *   - destroy   → `/<coll>/{id}` (same resource, DELETE method) */
export function targetPath(t: HandlerTarget): string {
  switch (t.kind) {
    case "operation":
      return routePath(t.agg.name, t.op.name, t.holder);
    case "create":
      return collectionPath(t.agg.name);
    case "getById":
    case "destroy":
      return `${servedPath(t.agg.name, t.holder)}/{${ID_PARAM}}`;
  }
}

/** The names of the `error` records the project declares — the variants that
 * make an operation's union result an expected failure.  Read by name: a macro
 * expands before linking, so the result's references are still unresolved. */
export function errorNames(ctx: BoundedContext): Set<string> {
  const out = new Set<string>();
  for (const n of projectDeclarations(ctx)) {
    if (isPayloadDecl(n) && n.kind === "error") out.add(n.name);
  }
  return out;
}

/** Whether a union result names an `error` variant. */
export function carriesError(result: TypeRef, errors: ReadonlySet<string>): boolean {
  if (result.alternatives.length === 0) return false;
  return [result, ...result.alternatives].some((v) => isErrorVariant(v, errors));
}

/** Whether a union variant is an `error` record. */
export function isErrorVariant(v: TypeRef | TypeAtom, errors: ReadonlySet<string>): boolean {
  const b = v.base as { $type: string; target?: { $refText: string } };
  return b.$type === "NamedType" && !!b.target && errors.has(b.target.$refText);
}

/** The router slot a method + path occupies: every path parameter collapses to
 *  one placeholder, because every router matches `/orders/{orderId}` and
 *  `/orders/{id}` as the same route. */
export function routeSlotOf(method: string, path: string): string {
  return `${method.toLowerCase()} ${path.replace(/\{\w+\}/g, "{}")}`;
}

/** The slot the create of `agg` is served at. */
export const createSlotOf = (agg: Aggregate): string =>
  routeSlotOf("POST", collectionPath(agg.name));

/** The slot the destroy of `agg` is served at. */
export const destroySlotOf = (agg: Aggregate): string =>
  routeSlotOf("DELETE", `${collectionPath(agg.name)}/{${ID_PARAM}}`);

/** The operations, create and destroy of `agg` whose route the author of `api` gave to
 *  a record of their own (D-EXPLICIT-ROUTE-WINS).  The api serves no operation of the
 *  aggregate there, so no form can name one. */
export function replacedWrites(api: Api, agg: Aggregate): ReadonlySet<AstNode> {
  const sent = new Map((api.routes ?? []).map((r) => [routeSlotOf(r.method, r.path), r.sends]));
  const out = new Set<AstNode>();
  for (const t of handlerTargets(agg.$container)) {
    if (t.agg !== agg || t.kind === "getById") continue;
    const ref = sent.get(routeSlotOf(targetMethod(t), targetPath(t)));
    if (ref === undefined) continue;
    if (ref.record === targetRecordName(t) && ref.context.$refText === agg.$container.name)
      continue;
    out.add(t.kind === "operation" ? t.op : t.kind === "create" ? t.create : t.destroy);
  }
  return out;
}

/** Every served aggregate whose repository carries the history read
 *  (`aggregateServesHistory`).  The scaffold reads the trail with
 *  `Orders.history(id)` and routes it at `GET /orders/{id}/history`. */
export function historyReadTargets(
  ctx: BoundedContext,
): readonly { readonly agg: Aggregate; readonly repo: Repository }[] {
  return partitionAggregates(ctx).served.filter(({ agg }) => aggregateServesHistory(agg));
}

/** `Get<Agg>History` — the history read's handler name. */
export function historyHandlerName(aggName: string): string {
  return `Get${upperFirst(aggName)}History`;
}

/** `/<coll>/{id}/history` — the history read's route path. */
export function historyRoutePath(aggName: string): string {
  return `${collectionPath(aggName)}/{${ID_PARAM}}/history`;
}

/** Every served event-sourced aggregate whose stream the scaffold reads: one
 *  that folds at least one event, so its built-in `<Agg>Event` union exists.
 *  The scaffold reads the stream with `Accounts.events(id)` and routes it at
 *  `GET /accounts/{id}/events`. */
export function eventStreamReadTargets(
  ctx: BoundedContext,
): readonly { readonly agg: Aggregate; readonly repo: Repository }[] {
  return partitionAggregates(ctx).served.filter(
    ({ agg }) => isEventSourcedAst(agg) && (agg.members ?? []).some(isApply),
  );
}

/** `<Agg>Events` — the event-stream read's handler name. */
export function eventStreamHandlerName(aggName: string): string {
  return `${upperFirst(aggName)}Events`;
}

/** `/<coll>/{id}/events` — the event-stream read's route path. */
export function eventStreamRoutePath(aggName: string): string {
  return `${collectionPath(aggName)}/{${ID_PARAM}}/events`;
}

/** Every folded projection of the context (a `key:` key and an `on`
 *  fold), with its key property.  Its rows are read with `P.all()` and
 *  `P.get(key)`; a query-time projection has no handler read and keeps its
 *  derived route. */
export function projectionReadTargets(
  ctx: BoundedContext,
): readonly { readonly projection: Projection; readonly key: Property }[] {
  const out: { projection: Projection; key: Property }[] = [];
  for (const projection of (ctx.members ?? []).filter(isProjection)) {
    if ((projection.params ?? []).length > 0) continue;
    if (!projection.members.some(isProjectionOn)) continue;
    const key = projection.members.filter(isProperty).find((m) => m.name === projection.key);
    if (key?.type) out.push({ projection, key });
  }
  return out;
}

/** A `key:` query-time projection (a source, no fold): rows, read with
 *  `P.all()`. */
function isKeyedQueryTime(p: Projection): boolean {
  return p.key !== undefined && p.source !== undefined && !p.members.some(isProjectionOn);
}

/** Every query-time projection of the context a body can read, with
 *  parameters of a kind the query string carries (`isQueryStringParam`).  A projection answering rows is read with
 *  `P.all()` by `List<P>`, one answering a single aggregate row with `P.get()`
 *  by `Get<P>`; a parameterised one takes its parameters from a
 *  record named like the handler.  Both are routed at the derived path
 *  (`/projections/<p>`), which the derived surface yields to them. */
export function queryProjectionReadTargets(ctx: BoundedContext): readonly {
  readonly projection: Projection;
  readonly shape: "one" | "many";
  readonly handler: string;
  readonly params: readonly Parameter[];
}[] {
  const out: {
    projection: Projection;
    shape: "one" | "many";
    handler: string;
    params: readonly Parameter[];
  }[] = [];
  const enums = new Set((ctx.members ?? []).filter(isEnumDecl).map((e) => e.name));
  for (const projection of (ctx.members ?? []).filter(isProjection)) {
    const shape = isKeyedQueryTime(projection) ? "many" : astProjectionReadShape(projection);
    if (shape === undefined) continue;
    const params = projection.params ?? [];
    if (!params.every((p) => p.type && isQueryStringParam(p.type, enums))) continue;
    out.push({
      projection,
      shape,
      handler:
        shape === "many"
          ? projectionListHandlerName(projection.name)
          : projectionGetHandlerName(projection.name),
      params,
    });
  }
  return out;
}

/** The primitives a query-string value carries as one scalar, the set the
 *  derived projection route checks (`queryParamCheck`). */
const QUERY_STRING_PRIMITIVES = [
  "string",
  "int",
  "long",
  "bool",
  "decimal",
  "money",
  "date",
  "datetime",
  "guid",
];

/** A parameter type the query string carries: a primitive of
 *  `QUERY_STRING_PRIMITIVES`, an `X id`, or an enum of the context, or a list of
 *  one of those, optionally `T?`.  A value-object parameter has no query-string
 *  spelling.  The AST twin of `isQueryStringType`. */
function isQueryStringParam(t: TypeRef, enums: ReadonlySet<string>): boolean {
  if ((t.alternatives ?? []).length > 0 || (t.ctors ?? []).length > 0) return false;
  if (t.base.$type === "IdType") return true;
  if (t.base.$type === "NamedType") {
    const target = (t.base as { target?: { $refText: string } }).target;
    return target !== undefined && enums.has(target.$refText);
  }
  return (
    t.base.$type === "PrimitiveType" &&
    QUERY_STRING_PRIMITIVES.includes((t.base as { name: string }).name)
  );
}

/** `List<P>` — a folded projection's list read. */
export function projectionListHandlerName(name: string): string {
  return `List${upperFirst(name)}`;
}

/** `Get<P>` — a folded projection's by-key read. */
export function projectionGetHandlerName(name: string): string {
  return `Get${upperFirst(name)}`;
}

/** `/projections/<p>` — a folded projection's list route path; its by-key read
 *  is `<path>/{key}`. */
export function projectionRoutePath(name: string): string {
  return `/projections/${snake(name)}`;
}

/** The path parameter (and record field) a by-key projection read binds. */
export const PROJECTION_KEY_PARAM = "key";

/** Every workflow of the context with instances to read: exactly one `X id`
 *  state field, its correlation field.  Its instances are read with
 *  `W.instances()` and `W.instance(k)`, answered as the scaffolded
 *  `<W>Instance` record, and routed at `/workflows/<w>/instances[/{id}]`. */
export function instanceReadTargets(
  ctx: BoundedContext,
): readonly { readonly workflow: Workflow; readonly key: Property }[] {
  const out: { workflow: Workflow; key: Property }[] = [];
  for (const workflow of (ctx.members ?? []).filter(isWorkflow)) {
    const ids = workflow.members
      .filter(isProperty)
      .filter((p) => p.type && isCorrelationCandidate(p));
    if (ids.length === 1) out.push({ workflow, key: ids[0]! });
  }
  return out;
}

/** A state field that can key a workflow's instances: exactly `X id`.  An
 *  optional one lowers to `optional`, not `id`, so phase ⑦'s correlation rule
 *  (`workflow-checks.ts`) does not count it, and neither does the scaffold. */
export function isCorrelationCandidate(p: Property): boolean {
  const t = p.type;
  return (
    t.base.$type === "IdType" && !t.array && !t.optional && (t.alternatives ?? []).length === 0
  );
}

export { instanceRecordName };

/** The fields of `<W>Instance`: the workflow's state fields a read discloses. */
export function instanceRecordFields(
  workflow: Workflow,
  key: Property,
): readonly { readonly name: string; readonly type: TypeRef }[] {
  const rest = workflow.members
    .filter(isProperty)
    .filter((p) => p !== key && p.type && !isNeverRead(p.access));
  return [key, ...rest].map((p) => ({ name: p.name, type: p.type! }));
}

/** `List<W>Instances` — a workflow's instance list read. */
export function instanceListHandlerName(workflow: string): string {
  return `List${upperFirst(workflow)}Instances`;
}

/** `Get<W>Instance` — a workflow's by-correlation instance read. */
export function instanceGetHandlerName(workflow: string): string {
  return `Get${upperFirst(workflow)}Instance`;
}

/** `/workflows/<w>/instances` — the instance list route; the by-correlation
 *  read is `<path>/{id}`. */
export function instanceRoutePath(workflow: string): string {
  return `/workflows/${snake(workflow)}/instances`;
}

/** Every `create` a route can start (not an event's `by` start), with the
 *  record it catches: the implicit record of a positional create, or the
 *  declared `command` record of `create(cmd: StartX)`.  The scaffold routes the
 *  workflow's own at `POST /workflows/<w>` and each further named one at
 *  `POST /workflows/<w>/<name>`. */
export function workflowStartTargets(ctx: BoundedContext): readonly {
  readonly workflow: Workflow;
  readonly record: string;
  readonly createName: string | undefined;
  /** The workflow's own start, the one its page submits. */
  readonly primary: boolean;
}[] {
  const out: {
    workflow: Workflow;
    record: string;
    createName: string | undefined;
    primary: boolean;
  }[] = [];
  for (const workflow of (ctx.members ?? []).filter(isWorkflow)) {
    const creates = workflow.members.filter(isWorkflowCreateDecl);
    // The create the command route serves: the unnamed command create, else the
    // first create when it is a named command create.
    const primary =
      creates.find((c) => !c.name && !c.correlation) ??
      (creates[0]?.name && !creates[0].correlation ? creates[0] : undefined);
    // Each further named command create has its own route beside it.
    const beside = creates.filter((c) => c !== primary && c.name && !c.correlation);
    for (const create of [...(primary ? [primary] : []), ...beside]) {
      const sole = create.params.length === 1 ? create.params[0]!.type : undefined;
      const named = sole?.base.$type === "NamedType" ? sole.base.target.$refText : undefined;
      const declared =
        named !== undefined && namesCommand(ctx, named) && !sole?.array && !sole?.optional
          ? named
          : undefined;
      out.push({
        workflow,
        record: declared ?? startRecordName(workflow.name, create.name),
        createName: create.name || undefined,
        primary: create === primary,
      });
    }
  }
  return out;
}

/** Whether `name`, written in `ctx`, names a `command` record: the context's
 *  own declaration of that name, else one of the project's system or root
 *  level, which every context sees.  Read by name, as a macro expands before
 *  linking. */
function namesCommand(ctx: BoundedContext, name: string): boolean {
  const named = (m: AstNode): boolean => (m as { name?: unknown }).name === name;
  const local = (ctx.members ?? []).find(named);
  const decl = local ?? projectSystemMembers(ctx).find((m) => isPayloadDecl(m) && named(m));
  return decl !== undefined && isPayloadDecl(decl) && decl.kind === "command";
}

/** `/workflows/<w>` — a workflow's command route path. */
export function workflowStartRoutePath(workflow: string, createName?: string): string {
  return `/workflows/${snake(workflow)}${createName ? `/${snake(createName)}` : ""}`;
}

/** The names a generated handler function declares itself. */
const HANDLER_NAMES: ReadonlySet<string> = new Set([
  "cmd",
  "query",
  "result",
  "work",
  "db",
  "events",
]);

/** The name a handler binds the record it works on to: the aggregate's own
 *  (`order.confirm()`).  An aggregate called like a word `let` refuses, or like a
 *  name the generated handler function declares itself (its parameters, its
 *  transaction, its `result`), binds `record`. */
export function recordLocal(aggName: string): string {
  const name = lowerFirst(aggName);
  const refused = isGrammarKeyword(name) && !isSoftKeyword(name);
  return HANDLER_NAMES.has(name) || refused ? "record" : name;
}
