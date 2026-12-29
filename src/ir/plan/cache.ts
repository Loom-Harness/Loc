// The by-id read cache — `resource X { for: <Context>, kind: cache, use: <redis|inMemory storage> }`.
//
// One plan decides, for every backend, what is cached, under which key, for
// how long, and which writes evict it.  A backend renders this fact; it never
// composes a key, picks a ttl or chooses an eviction set of its own
// (`test/system/cache-plan-census.test.ts` refuses one that tries).
//
// WHAT.  The single-row read of an aggregate by id — the `GET /{id}` read —
// and nothing else: lists, `findAll`, criterion and paged reads always go to
// the database.  The cached value is that read's WIRE answer (the body every
// backend already serialises, plus its version tag), so whatever the read
// applied on the way out (the read scope, `mask unless`, derived fields) is
// already inside it.  How an entry is stored — `CACHE_ENTRY` — is part of
// the decision, because two backends on one redis read each other's entries.
//
// KEY.  One cache entry per aggregate id: `<entryPrefix><id>`.  The entry
// holds a map from a SCOPE FINGERPRINT to the wire answer that fingerprint
// was served.  The fingerprint is the JSON array of every principal input the
// read can depend on: each `currentUser.<member>` the read scope (the tenancy
// floor's operating tenant included), the policy ladder's rungs (`when` /
// `own`), the `mask unless` predicates and the derived fields read.  Two callers
// whose fingerprints are equal are served the same answer by construction,
// because every input that could make their answers differ is in it; scope
// isolation is therefore structural, not a re-check after a hit.  A scope that
// reads `currentUser` other than through one member keys on the whole
// principal: an extra input costs hit rate, a missing one leaks a row.
//
// A read whose answer depends on OTHER rows — an `exists` row rule, a policy
// function over a referenced row, a read through a resource or a domain
// service — cannot be keyed by principal inputs alone: a write to the other
// row would change the answer without evicting it.  Such an aggregate is not
// cached, and `loom.cache-read-uncached` says so.  Neither is one whose scope,
// mask or derived field reads the clock (`now()`): the answer changes with no
// write at all.  Nor is one that holds an `X id[]` list: deleting the target
// takes its row out of the join table, past the owner's repository.
// Event-sourced aggregates
// and inheritance hierarchies are not cached either (the same diagnostic).
//
// HANDLERS.  A query handler is the same read when its body is exactly the
// aggregate's by-id load of the request's id and it answers the loaded row
// (`let o = Repo.get(query.id)  return o` — the scaffolded `Get<Agg>ById`):
// its answer is then the by-id read's wire answer, so its route reads and
// fills the same entry the derived `GET /{id}` route does
// (`cachedHandlerRead`).  A body with any other statement — a gate, a second
// read, a computed answer — reads the database: a hit would skip the gate or
// serve an answer that depends on more than the fingerprint covers.  The
// cache sits at the request door only; an in-process dispatch of the same
// handler (a `send`) reads the database.
//
// EVICTION.  Every write of an aggregate reaches its repository's `save` (a
// create, an update, an operation, a workflow / handler / reactor write, a
// soft delete — which is an update) or `delete`.  Both evict the whole entry
// for that id, so every fingerprint's answer goes at once.  On node that follows
// the commit, and `CACHE_MARK` keeps out an answer read before it.
//
// The prefix carries a hash of the aggregate's wire shape and of the read's
// stance — the predicates of its restrictions (the tenancy floor,
// `softDeletable`, a deny) and masks, its derived expressions, and the functions
// these call — so an entry written under one model or stance is never read under
// another: a build that tightens a rule reads nothing an earlier one stored.

import { snake } from "../../util/naming.js";
import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import {
  type ReadRestriction,
  readFilterRestrictions,
  readScopeFor,
} from "../enrich/read-scope.js";
import type {
  AggregateIR,
  BoundedContextIR,
  CommandHandlerIR,
  DataSourceIR,
  DeclaredSystemIR,
  DeployableIR,
  EntityPartIR,
  ExprIR,
  FieldIR,
  FunctionIR,
  PayloadIR,
  QueryHandlerIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { loweredDataSource } from "../types/lowered.js";
import { declaredResponseFor } from "../util/declared-response.js";
import { fieldMask } from "../util/mask-of.js";
import { foreignValueObjects } from "../util/reachable-types.js";
import { aggregateIsEventSourced } from "../util/resolve-datasource.js";
import { responseWireFor } from "../util/response-wire.js";
import { walkExprDeep, walkStmtExprsDeep } from "../util/walk.js";
import { recordedRow } from "./disclosures.js";
import { outsideCallClass } from "./ports.js";

/** The response header a cached by-id read sets: `hit` when the answer came
 *  from the cache, `miss` when it was read from the database and stored.  The
 *  e2e matcher `toBeCached()` reads it. */
export const CACHE_STATUS_HEADER = RUNTIME_HEADERS.cacheStatus;

/** The ttl a cache resource without `ttl:` applies, in seconds. */
export const DEFAULT_CACHE_TTL_SECONDS = 60;

/**
 * The stored ENTRY, identical on every backend, so backends sharing one redis
 * keyspace read each other's entries: the value under `<entryPrefix><id>` is
 * the JSON text of an object mapping each scope fingerprint to one ANSWER, an
 * object of exactly these two fields:
 *
 *   - `body` — the read's wire answer, as the JSON text the route sent (a
 *     string, so no backend re-serialises another's answer);
 *   - `etag` — the entity-tag the route sent with it, or `null` (a missing
 *     field reads as `null`).  A hit sends a non-null tag back in the `etag`
 *     header.
 *
 * An entry that is not a JSON object, or a scope's answer that is not such a
 * pair or whose `body` is not JSON text, is UNREADABLE: the read is a miss and goes to the database, and the
 * miss's write replaces the unreadable value (a whole entry that does not
 * parse is replaced by a fresh one).  An unreadable entry never fails a
 * request.
 *
 * A node backend adds two fields that another backend leaves alone: `mark`
 * (`CACHE_MARK`) and `until`, the epoch milliseconds the answer expires at.  The
 * entry's own ttl starts again whenever any scope's answer is stored, so it says
 * nothing about the age of the others.
 */
export const CACHE_ENTRY = {
  body: "body",
  etag: "etag",
  mark: "mark",
  until: "until",
} as const;

/**
 * How a node backend keeps an old answer from coming back.  Dropping the entry on
 * a write is not enough: a read that loaded the row before the write committed
 * may store its answer after the drop.  So each id has a MARK, a value of its own
 * under `<markPrefix><id><suffix>` that every write replaces once it has committed.  The
 * key leaves out the hash of the model, so while two builds run side by side a write by
 * one puts an end to the other's answers as well.  A
 * read takes the mark before it loads the row and stores it in its answer; an
 * answer counts only while its mark is the id's.  A mark is never used twice, and an
 * id without one gets a new one from the read that finds it missing: whatever the
 * server dropped, or when, an answer from before the drop has no mark to match.  It
 * is kept `ttlFactor` times the ttl.  An answer without the field, as another
 * backend stores it, never counts.
 *
 * When the repository has written, before the commit, the mark is set to `closed`: no
 * answer counts and none is stored until the commit replaces it.  A process that dies
 * in between leaves the id closed, and its reads go to the database, until the mark
 * expires.
 */
export const CACHE_MARK = { suffix: ":mark", ttlFactor: 2, closed: "closed" } as const;

/** How long a node backend waits for the cache server to answer a command.  One
 *  that is frozen or cut off is then treated like one that is away. */
export const CACHE_COMMAND_TIMEOUT_MS = 500;

/** How long a node backend leaves the cache server alone after a command failed or
 *  was not answered in time.  Without it every row of a transaction would wait for
 *  a frozen server while the transaction holds its locks. */
export const CACHE_PAUSE_MS = 5000;

/** The response header a hit replays a stored non-null tag on. */
export const CACHE_ETAG_HEADER = "etag";

/**
 * The bound of an `inMemory` store, the same on every backend.  It holds at
 * most this many entries (one per id).  A write that finds the store full
 * first drops every expired entry; when it is still full the write is
 * skipped, so the next read is a miss and goes to the database.  A read drops
 * the expired entry it finds.  No backend runs a timer: the bound is what
 * keeps a long-running process's memory finite.
 */
export const IN_MEMORY_CACHE_MAX_ENTRIES = 10_000;

/** One principal input of the scope fingerprint, in fingerprint order. */
export type CacheScopeInput =
  /** `currentUser.<member>` — a token claim, or a member the auth middleware
   *  derives per request (`operatingTenant`, the operating tenant the tenancy
   *  floor reads). */
  | { kind: "claim"; claim: string }
  /** The whole principal: a scope reads `currentUser` other than through one
   *  claim (passes it to a function, calls a method on it). */
  | { kind: "principal" };

/** The repository methods whose completion evicts an entry.  Every write of
 *  an aggregate goes through one of them. */
export type CacheEvictingWrite = "save" | "delete";

const CACHE_EVICTING_WRITES: readonly CacheEvictingWrite[] = ["save", "delete"];

/** The cached by-id read of one aggregate on one deployable. */
export interface CachedByIdRead {
  aggregate: string;
  context: string;
  /** The `kind: cache` resource that caches it. */
  resource: string;
  /** The storage behind the resource. */
  storage: string;
  storageType: "redis" | "inMemory";
  ttlSeconds: number;
  /** The entry key is this prefix followed by the id. */
  entryPrefix: string;
  /** The key of an id's mark is this prefix, the id and `CACHE_MARK.suffix`. */
  markPrefix: string;
  /** The fingerprint inputs, in order.  Empty: every caller shares one answer. */
  scope: readonly CacheScopeInput[];
  /** Repository writes that evict the id's entry. */
  evictOn: readonly CacheEvictingWrite[];
}

/** Why an aggregate under a cache resource is read from the database. */
export type CacheSkipReason =
  | "event-sourced"
  | "inheritance"
  | "scope-reads-other-rows"
  // The answer changes with time alone, which evicts nothing.
  | "reads-the-clock"
  // Deleting a target of an `X id[]` list changes the answer, past the owner's writes.
  | "holds-a-list-of-ids"
  // A hit answers a stored body, which no observer sees.
  | "reads-recorded";

export interface UncachedRead {
  aggregate: string;
  context: string;
  resource: string;
  reason: CacheSkipReason;
}

/** The storage types a cache resource can use. */
function cacheStorageType(
  sys: DeclaredSystemIR,
  ds: DataSourceIR,
): "redis" | "inMemory" | undefined {
  const type = sys.storages.find((s) => s.name === ds.storageName)?.type;
  return type === "redis" || type === "inMemory" ? type : undefined;
}

/** The cache resources `deployable` wires, keyed by context.  The validator
 *  admits at most one per context. */
function cacheResourcesOf(
  sys: DeclaredSystemIR,
  deployable: Pick<DeployableIR, "dataSourceNames"> | undefined,
): DataSourceIR[] {
  return sys.dataSources.filter(
    (ds) =>
      ds.kind === "cache" &&
      (deployable === undefined || deployable.dataSourceNames.includes(ds.name)),
  );
}

/** FNV-1a, 32-bit, hex. */
function shapeHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The read wire a cached entry holds — the declared response records of the
 *  aggregate and its parts — so an entry written under one shape is never read
 *  under another. */
function wireShapeOf(payloads: readonly PayloadIR[], agg: AggregateIR): string {
  const fields = (fs: readonly { name: string; type: unknown; optional: boolean }[]) =>
    fs.map((f) => [f.name, f.type, f.optional]);
  // A model without the record is refused, and this still runs on it.
  const rows = (e: AggregateIR | EntityPartIR) =>
    declaredResponseFor(payloads, e) ? fields(responseWireFor(payloads, e)) : [];
  return JSON.stringify([rows(agg), agg.parts.map((p) => [p.name, rows(p)])]);
}

/** The read's stance: everything that decides the answer to a caller besides the row
 *  and the fingerprint — the restrictions and masks with their predicates, the
 *  derived fields, the value objects the answer holds, and the functions these call.
 *  It goes into the prefix, so an entry written under one stance is never read under
 *  another.  Where an expression was written is left out: a blank line in the model
 *  empties no cache. */
function stanceOf(stance: {
  restrictions: readonly ReadRestriction[];
  masks: readonly MaskedField[];
  owners: readonly (AggregateIR | EntityPartIR | ValueObjectIR)[];
  functions: readonly FunctionIR[];
}): string {
  const { restrictions, masks, owners, functions } = stance;
  return JSON.stringify(
    [
      restrictions,
      masks,
      owners.map((o) => [
        o.name,
        o.fields.map((f) => [f.name, f.type, f.optional, f.access ?? null]),
        o.derived.map((d) => [d.name, d.expr]),
      ]),
      functions.map((f) => [f.name, f.params, f.body]),
    ],
    (key, value) => (key === "origin" ? undefined : value),
  );
}

/** Where the keys of one aggregate's rows start: the marks right there, which every
 *  build shares, the entries under the hash of the model. */
function keyPrefixesFor(
  sys: SystemIR,
  ds: DataSourceIR,
  agg: AggregateIR,
  stance: string,
): Pick<CachedByIdRead, "entryPrefix" | "markPrefix"> {
  const base = loweredDataSource(ds).keyPrefix ?? `${snake(sys.name)}:${snake(ds.contextName)}:`;
  const sep = base.length === 0 || base.endsWith(":") ? "" : ":";
  const home = sys.subdomains.flatMap((sd) => sd.contexts).find((c) => c.name === ds.contextName);
  const shape = wireShapeOf(home?.payloads ?? [], agg);
  const markPrefix = `${base}${sep}${snake(agg.name)}:`;
  return { markPrefix, entryPrefix: `${markPrefix}${shapeHash(shape + stance)}:` };
}

/** `<owner>.<field>` of a masked field, and the predicate that shows it. */
type MaskedField = readonly [field: string, seenWhen: ExprIR];

/** Every `mask unless` the aggregate's wire answer applies. */
function maskedFields(
  agg: AggregateIR,
  valueObjects: ReadonlySet<ValueObjectIR>,
): readonly MaskedField[] {
  return [agg, ...agg.parts, ...valueObjects].flatMap((o) =>
    o.fields.flatMap((f) => {
      const seenWhen = fieldMask(f);
      return seenWhen ? [[`${o.name}.${f.name}`, seenWhen] as const] : [];
    }),
  );
}

/** The value objects the aggregate's wire answer holds, through its parts and
 *  through one another. */
function heldValueObjects(
  agg: AggregateIR,
  valueObjects: readonly ValueObjectIR[],
): ValueObjectIR[] {
  const held = new Set<ValueObjectIR>();
  const enter = (type: TypeIR): void => {
    if (type.kind === "optional") enter(type.inner);
    if (type.kind === "array") enter(type.element);
    const vo =
      type.kind === "valueobject" ? valueObjects.find((v) => v.name === type.name) : undefined;
    if (!vo || held.has(vo)) return;
    held.add(vo);
    for (const f of [...vo.fields, ...vo.derived]) enter(f.type);
  };
  for (const owner of [agg, ...agg.parts])
    for (const f of [...owner.fields, ...owner.derived]) enter(f.type);
  return [...held];
}

/** Every expression `roots` evaluate: their own, and those of the functions of
 *  `owners` they call.  A function is matched by name alone: one too many costs
 *  hit rate, one too few serves an old answer. */
function evaluated(
  roots: readonly ExprIR[],
  owners: readonly { functions: readonly FunctionIR[] }[],
): { exprs: ExprIR[]; functions: FunctionIR[] } {
  const exprs: ExprIR[] = [];
  const entered = new Set<FunctionIR>();
  const visit = (x: ExprIR): void => {
    exprs.push(x);
    const called =
      x.kind === "call" && x.callKind === "function"
        ? x.name
        : x.kind === "method-call"
          ? x.member
          : undefined;
    if (called === undefined) return;
    for (const fn of owners.flatMap((o) => o.functions)) {
      if (fn.name !== called || entered.has(fn)) continue;
      entered.add(fn);
      if ("expr" in fn.body) walkExprDeep(fn.body.expr, visit);
      else for (const s of fn.body.stmts) walkStmtExprsDeep(s, visit);
    }
  };
  for (const root of roots) walkExprDeep(root, visit);
  // In their own order, not the one `roots` reach them in.
  const functions = owners.flatMap((o) => o.functions).filter((fn) => entered.has(fn));
  return { exprs, functions };
}

/** True when the value of `x` can depend on rows other than the one read. */
function readsOtherRows(x: ExprIR): boolean {
  if (x.kind === "exists") return true;
  if (outsideCallClass(x)) return true;
  if (x.kind === "call") return x.callKind === "repo-read" || x.callKind === "domain-service";
  // A member read through an `X id` follows the reference to another row.
  return x.kind === "member" && x.receiverType.kind === "id";
}

/** An `X id[]` field, whose join rows go with their target.  An `unchecked` list names
 *  its targets without a constraint, so nothing takes an id out of it. */
function linksToDeletable({ type }: FieldIR): boolean {
  const list = type.kind === "optional" ? type.inner : type;
  return list.kind === "array" && list.element.kind === "id" && !list.element.unchecked;
}

function readsTheClock(x: ExprIR): boolean {
  return x.kind === "literal" && x.lit === "now";
}

/** The principal inputs the `evaluated` expressions read, in first-read order,
 *  de-duplicated. */
function principalInputs(exprs: readonly ExprIR[]): CacheScopeInput[] {
  const claims: string[] = [];
  const memberReceivers = new Set<ExprIR>();
  for (const x of exprs) {
    if (x.kind === "member" && x.receiver.kind === "ref" && x.receiver.refKind === "current-user") {
      memberReceivers.add(x.receiver);
      if (!claims.includes(x.member)) claims.push(x.member);
    }
  }
  const whole = exprs.some(
    (x) => x.kind === "ref" && x.refKind === "current-user" && !memberReceivers.has(x),
  );
  if (whole) return [{ kind: "principal" }];
  return claims.map((claim) => ({ kind: "claim" as const, claim }));
}

/** The by-id cache decision for `agg` under the cache resource `ds`. */
function decide(
  sys: SystemIR,
  ctx: BoundedContextIR,
  ds: DataSourceIR,
  agg: AggregateIR,
  opts: { split?: boolean } = {},
): CachedByIdRead | UncachedRead | undefined {
  if (agg.isAbstract && agg.extendsAggregate === undefined && !hasSubtypes(agg, ctx)) {
    // An abstract aggregate with no concrete is never read.
    return undefined;
  }
  const storageType = cacheStorageType(sys, ds);
  if (!storageType) return undefined;
  const skip = (reason: CacheSkipReason): UncachedRead => ({
    aggregate: agg.name,
    context: ctx.name,
    resource: ds.name,
    reason,
  });
  if (aggregateIsEventSourced(agg)) return skip("event-sourced");
  if (agg.isAbstract || agg.extendsAggregate !== undefined) return skip("inheritance");
  if (recordedRow(agg, ctx)) return skip("reads-recorded");
  const restrictions = readFilterRestrictions(readScopeFor(agg, ctx.aggregates, opts));
  const whole = readFilterRestrictions(readScopeFor(agg, ctx.aggregates));
  // One published by another context is held the same way.
  const held = heldValueObjects(agg, [...ctx.valueObjects, ...foreignValueObjects(ctx)]);
  const masks = maskedFields(agg, new Set([...ctx.valueObjects, ...held]));
  const owners = [agg, ...agg.parts, ...held];
  const derived = owners.flatMap((o) => o.derived.map((d) => d.expr));
  const { exprs: inputs, functions } = evaluated(
    [...restrictions.map((r) => r.predicate), ...masks.map(([, seenWhen]) => seenWhen), ...derived],
    owners,
  );
  if (agg.fields.some(linksToDeletable)) return skip("holds-a-list-of-ids");
  if (inputs.some(readsOtherRows)) return skip("scope-reads-other-rows");
  if (inputs.some(readsTheClock)) return skip("reads-the-clock");
  return {
    aggregate: agg.name,
    context: ctx.name,
    resource: ds.name,
    storage: ds.storageName,
    storageType,
    ttlSeconds: loweredDataSource(ds).ttl ?? DEFAULT_CACHE_TTL_SECONDS,
    // Of the whole row scope, whether the backend renders it split or not: a write by
    // either then drops the one entry.
    ...keyPrefixesFor(sys, ds, agg, stanceOf({ restrictions: whole, masks, owners, functions })),
    scope: principalInputs(inputs),
    evictOn: CACHE_EVICTING_WRITES,
  };
}

function hasSubtypes(agg: AggregateIR, ctx: BoundedContextIR): boolean {
  return ctx.aggregates.some((a) => a.extendsAggregate === agg.name);
}

/** The cache plan of one context on one deployable (`undefined`: every
 *  deployable that wires the context's cache resource).  `split`: the backend
 *  renders the split row scope, so what an entry varies by includes
 *  `isSystem`. */
export function cachePlanFor(
  sys: SystemIR,
  ctx: BoundedContextIR,
  deployable?: Pick<DeployableIR, "dataSourceNames">,
  opts: { split?: boolean } = {},
): { cached: CachedByIdRead[]; uncached: UncachedRead[] } {
  const cached: CachedByIdRead[] = [];
  const uncached: UncachedRead[] = [];
  const ds = cacheResourcesOf(sys, deployable).find((r) => r.contextName === ctx.name);
  if (!ds) return { cached, uncached };
  for (const agg of ctx.aggregates) {
    const d = decide(sys, ctx, ds, agg, opts);
    if (!d) continue;
    if ("reason" in d) uncached.push(d);
    else cached.push(d);
  }
  return { cached, uncached };
}

/** The cached by-id read of `aggregate`, or undefined when its reads go to
 *  the database. */
export function cachedByIdRead(
  sys: SystemIR,
  ctx: BoundedContextIR,
  aggregate: string,
  deployable?: Pick<DeployableIR, "dataSourceNames">,
): CachedByIdRead | undefined {
  return cachePlanFor(sys, ctx, deployable).cached.find((c) => c.aggregate === aggregate);
}

/** Where a handler's request carries the id it loads: the sole param itself
 *  (`id: Item id`), or one field of the sole request record (`query.id`). */
export interface CachedHandlerId {
  param: string;
  field?: string;
}

/** A query handler whose route answers the cached by-id read. */
export interface CachedHandlerRead {
  read: CachedByIdRead;
  id: CachedHandlerId;
}

/** The id a by-id load reads, when it is the handler's sole request input. */
function requestId(h: QueryHandlerIR, arg: ExprIR, aggregate: string): CachedHandlerId | undefined {
  const only = h.params.length === 1 ? h.params[0] : undefined;
  if (!only) return undefined;
  if (arg.kind === "ref" && arg.refKind === "param" && arg.name === only.name) {
    return only.type.kind === "id" && only.type.targetName === aggregate
      ? { param: only.name }
      : undefined;
  }
  if (
    arg.kind === "member" &&
    arg.receiver.kind === "ref" &&
    arg.receiver.refKind === "param" &&
    arg.receiver.name === only.name &&
    arg.memberType.kind === "id" &&
    arg.memberType.targetName === aggregate
  ) {
    return { param: only.name, field: arg.member };
  }
  return undefined;
}

/** The cached by-id read the query handler `h` answers, or undefined when its
 *  route reads the database.  The one decision every backend's handler route
 *  reads — no emitter matches a handler body against the cache plan itself. */
export function cachedHandlerRead(
  sys: SystemIR,
  ctx: BoundedContextIR,
  h: QueryHandlerIR | CommandHandlerIR,
  deployable?: Pick<DeployableIR, "dataSourceNames">,
): CachedHandlerRead | undefined {
  if (!(ctx.queryHandlers ?? []).includes(h as QueryHandlerIR)) return undefined;
  const q = h as QueryHandlerIR;
  if (q.extern || q.returnTags.length > 0 || q.statements.length !== 1) return undefined;
  const load = q.statements[0]!;
  if (load.kind !== "repo-let" || load.op !== "load" || load.args.length !== 1) return undefined;
  const answer = q.returnValue;
  if (answer?.kind !== "ref" || answer.refKind !== "let" || answer.name !== load.name) {
    return undefined;
  }
  const ret = q.returnType;
  if (
    ret.kind !== "entity" ||
    !(
      ret.name === load.aggName ||
      (ret.declKind === "response" && ret.name === `${load.aggName}Response`)
    )
  ) {
    return undefined;
  }
  const id = requestId(q, load.args[0]!, load.aggName);
  if (!id) return undefined;
  const read = cachedByIdRead(sys, ctx, load.aggName, deployable);
  return read ? { read, id } : undefined;
}

/** Every storage a deployable's cache resources use, de-duplicated — the
 *  clients the deployable opens. */
export function cacheStoragesOf(
  sys: DeclaredSystemIR,
  deployable: Pick<DeployableIR, "dataSourceNames">,
): { storage: string; storageType: "redis" | "inMemory"; resource: string }[] {
  const out: { storage: string; storageType: "redis" | "inMemory"; resource: string }[] = [];
  for (const ds of cacheResourcesOf(sys, deployable)) {
    const storageType = cacheStorageType(sys, ds);
    if (!storageType || out.some((o) => o.storage === ds.storageName)) continue;
    out.push({ storage: ds.storageName, storageType, resource: ds.name });
  }
  return out;
}

/** A deployable that writes a cached context's rows but evicts nothing: it
 *  hosts the context on the database the caching deployables read, without
 *  listing the cache resource, so its writes leave their answers stale. */
export interface UnevictedWriter {
  resource: string;
  context: string;
  deployable: string;
  /** The deployables that list the cache resource. */
  cachedBy: string[];
}

/** An `inMemory` cache resource listed by more than one deployable: each
 *  process keeps its own map, so a write in one evicts nothing in another. */
export interface SharedInMemoryCache {
  resource: string;
  deployables: string[];
}

/** The state storage `deployable` reads `context` from ("" when it lists no
 *  state resource for it). */
function stateStorageOf(sys: SystemIR, deployable: DeployableIR, context: string): string {
  const ds = sys.dataSources.find(
    (d) =>
      d.kind === "state" &&
      d.contextName === context &&
      deployable.dataSourceNames.includes(d.name),
  );
  return ds?.storageName ?? "";
}

/**
 * The topologies in which "every write evicts" cannot hold, because eviction
 * runs in the process that writes and an entry is shared only through its
 * store.  Every deployable that hosts a cached context on the database the
 * cache is filled from must list the cache resource (it then evicts on each
 * write), and an `inMemory` store, which is per process, may be listed by one
 * deployable only.  The validator refuses both (`loom.cache-writer-not-evicting`,
 * `loom.cache-in-memory-shared`).
 */
export function cacheTopologyGaps(sys: SystemIR): {
  unevictedWriters: UnevictedWriter[];
  sharedInMemory: SharedInMemoryCache[];
} {
  const unevictedWriters: UnevictedWriter[] = [];
  const sharedInMemory: SharedInMemoryCache[] = [];
  for (const ds of cacheResourcesOf(sys, undefined)) {
    const listers = sys.deployables.filter((d) => d.dataSourceNames.includes(ds.name));
    if (listers.length === 0) continue;
    if (cacheStorageType(sys, ds) === "inMemory" && listers.length > 1) {
      sharedInMemory.push({ resource: ds.name, deployables: listers.map((d) => d.name) });
    }
    const filledFrom = new Set(listers.map((d) => stateStorageOf(sys, d, ds.contextName)));
    for (const d of sys.deployables) {
      if (listers.includes(d) || !d.contextNames.includes(ds.contextName)) continue;
      if (!filledFrom.has(stateStorageOf(sys, d, ds.contextName))) continue;
      unevictedWriters.push({
        resource: ds.name,
        context: ds.contextName,
        deployable: d.name,
        cachedBy: listers.map((l) => l.name),
      });
    }
  }
  return { unevictedWriters, sharedInMemory };
}
