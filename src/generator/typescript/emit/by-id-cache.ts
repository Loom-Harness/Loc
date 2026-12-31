// The node by-id read cache — `cache/by-id-cache.ts` and the read-through
// lines of a cached aggregate's `GET /{id}` route.
//
// Everything this file renders is decided by the cache plan
// (`src/ir/plan/cache.ts`): which aggregates are cached, the entry prefix, the
// ttl, the scope inputs of the fingerprint and the evicting writes.  This file
// only spells them in TypeScript:
//
//   - a `CacheStore` per cache resource — ioredis for a `redis` storage (the
//     `<RESOURCE>_URL` connection, valkey in the dev compose), a `Map` with
//     expiry bounded by the plan's entry limit for `inMemory`;
//   - the entry as the plan's `CACHE_ENTRY` envelope, so another backend on
//     the same redis reads it; an unreadable entry is a miss;
//   - one `ByIdCache` per cached aggregate;
//   - `evictOnWrite`, which wraps the repository class's `insert`, `save` and
//     `remove` — the only doors of a write, whichever persistence adapter built
//     the class, and named by its type, so a renamed one does not compile — so
//     the module is imported once, at app construction, and every repository
//     instance evicts;
//   - the route: fingerprint the caller, answer a hit from the entry, and
//     store a miss's wire answer under the fingerprint.  `x-cache-status` says
//     which one happened.
//
// A store that refuses a call, or does not answer it in time, never fails the
// request: a read falls back to the database, a failed write or eviction is
// logged, and the eviction is tried again until the store answers.

import {
  CACHE_COMMAND_TIMEOUT_MS,
  CACHE_ENTRY,
  CACHE_ETAG_HEADER,
  CACHE_MARK,
  CACHE_PAUSE_MS,
  CACHE_STATUS_HEADER,
  type CachedByIdRead,
  type CacheEvictingWrite,
  type CacheScopeInput,
  cacheStoragesOf,
  IN_MEMORY_CACHE_MAX_ENTRIES,
} from "../../../ir/plan/cache.js";
import type { DeployableIR, SystemIR } from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { builtinAggregate } from "../../../util/builtin-aggregates.js";
import { lowerFirst } from "../../../util/naming.js";
import { resourceEnvUrlVar, resourceSidecarUrl } from "../../../util/resource-env.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { renderHonoStoreLogCall } from "../../_obs/render-hono.js";
import { inContext, NODE_FILES, NODE_MODULES, obsModule, repositoryModule } from "../layout.js";
import { T } from "../ts-symbols.js";

/** Where the module lives, relative to the project root. */
export const BY_ID_CACHE_PATH = NODE_FILES.byIdCache;

/** The exported `ByIdCache` constant of one cached aggregate.  A built-in several
 *  contexts can hold has one per context, and its name says whose. */
function byIdCacheName(read: Pick<CachedByIdRead, "aggregate" | "context">): string {
  const name = `${lowerFirst(read.aggregate)}Cache`;
  return builtinAggregate(read.aggregate)?.perContext ? `${name}Of${read.context}` : name;
}

function storeName(resource: string): string {
  return `${lowerFirst(resource)}Store`;
}

/** One fingerprint input as TypeScript, of the caller of `work`. */
function scopeValue(input: CacheScopeInput, work: string): string {
  const user = `${T.userOf}(${work}.caller)`;
  return input.kind === "principal" ? user : `${user}.${input.claim}`;
}

/** The caller's scope fingerprint: the JSON array of the plan's inputs. */
function scopeFingerprintTs(read: CachedByIdRead, work: string): string {
  return read.scope.length === 0
    ? `"[]"`
    : `JSON.stringify([${read.scope.map((input) => scopeValue(input, work)).join(", ")}])`;
}

/** The lines that open a cached `GET /{id}` handler: a hit answers here.
 *  `idExpr` is the route's id, `indent` the handler body's indentation. */
function cacheRef(read: CachedByIdRead): string {
  return ref(tsNamed(NODE_MODULES.byIdCache, byIdCacheName(read)));
}

/** `responseType` is the route's declared 200 body type: the stored answer is
 *  that body, so the hit is answered as it, keeping the route's typed
 *  response contract.  `http` is the route's Hono context variable. */
export function renderCacheHit(
  read: CachedByIdRead,
  idExpr: string,
  responseType: string,
  indent: string,
  /** The variable that holds the request's `work`. */
  work: string,
  http = "c",
  /** The exit that answers the stored wire. */
  exit = (wire: string): string => `${http}.json(${wire}, 200)`,
): string[] {
  const cache = cacheRef(read);
  return [
    `${indent}const __scope = ${scopeFingerprintTs(read, work)};`,
    `${indent}const __hit = await ${cache}.read(${idExpr}, __scope, ${work});`,
    `${indent}if (__hit.answer) {`,
    `${indent}  if (__hit.answer.${CACHE_ENTRY.etag} !== null) ${http}.header("${CACHE_ETAG_HEADER}", __hit.answer.${CACHE_ENTRY.etag});`,
    `${indent}  ${http}.header("${CACHE_STATUS_HEADER}", "hit");`,
    `${indent}  return ${exit(`__hit.answer.wire as ${responseType}`)};`,
    `${indent}}`,
  ];
}

/** The lines that store a miss's wire answer `outExpr` before it is
 *  returned.  `etagExpr` is the version tag the route sends, or `null`. */
export function renderCacheStore(
  read: CachedByIdRead,
  idExpr: string,
  outExpr: string,
  etagExpr: string,
  indent: string,
  http = "c",
): string[] {
  return [
    `${indent}await ${cacheRef(read)}.write(${idExpr}, __scope, __hit.mark, JSON.stringify(${outExpr}), ${etagExpr});`,
    `${indent}${http}.header("${CACHE_STATUS_HEADER}", "miss");`,
  ];
}

/** Drops the answer for `idExpr`, for a write that goes past the repository. */
export function renderCacheEvict(read: CachedByIdRead, idExpr: string): string {
  return `${cacheRef(read)}.evict(${idExpr})`;
}

/** The methods of the repository class behind the writes that evict. */
function evictingMethods(sys: SystemIR, read: CachedByIdRead): string[] {
  const agg = sys.subdomains
    .flatMap((d) => d.contexts)
    .find((c) => c.name === read.context)
    ?.aggregates.find((a) => a.name === read.aggregate);
  const methods: Record<CacheEvictingWrite, readonly string[]> = {
    save: ["insert", "save"],
    delete: agg && canonicalDestroy(agg) ? ["remove"] : [],
  };
  return read.evictOn.flatMap((write) => methods[write]);
}

/** `cache/by-id-cache.ts`, or null when the deployable caches nothing. */
export function renderByIdCacheModule(
  sys: SystemIR,
  deployable: Pick<DeployableIR, "dataSourceNames">,
  reads: readonly CachedByIdRead[],
): string | null {
  if (reads.length === 0) return null;
  const stores = cacheStoragesOf(sys, deployable).filter((s) =>
    reads.some((r) => r.storage === s.storage),
  );
  const usesRedis = stores.some((s) => s.storageType === "redis");
  const randomUUID = ref(tsNamed("node:crypto", "randomUUID"));
  const warn = (op: string) =>
    renderHonoStoreLogCall(
      "cacheUnavailable",
      `aggregate: this.aggregate, op: "${op}", error: String(err)`,
    );
  const storeLines = stores.flatMap((s) => {
    const resource = reads.find((r) => r.storage === s.storage)!.resource;
    if (s.storageType === "inMemory") {
      return [`const ${storeName(s.storage)}: CacheStore = new MemoryStore();`];
    }
    const url = resourceSidecarUrl("redis", s.storage)!;
    const env = resourceEnvUrlVar(resource);
    return [
      `const ${storeName(s.storage)}: CacheStore = new RedisStore(process.env.${env} ?? ${JSON.stringify(url)});`,
    ];
  });
  return [
    "// Auto-generated.  Do not edit by hand.",
    "//",
    "// The by-id read cache: a `GET /{id}` answer per caller scope, evicted by",
    "// every write of the aggregate.",
    `import { requestLog } from "${obsModule("als")}";`,
    `import { onceSettled } from "${NODE_MODULES.gate}";`,
    `import { type HandedWork, hasOpened } from "${NODE_MODULES.work}";`,
    "",
    "/** The keys of one row: its entry, and its mark. */",
    "type RowKeys = { entry: string; mark: string };",
    "",
    "/** The key-value store the entries live in. */",
    "interface CacheStore {",
    "  get(key: string): Promise<string | null>;",
    "  set(key: string, value: string, ttlSeconds: number): Promise<void>;",
    "  /** The mark of `key`: an answer counts only while it carries the current one.  A",
    "   *  key without one gets a new one; undefined when another caller was first. */",
    "  mark(key: RowKeys, ttlSeconds: number): Promise<string | undefined>;",
    "  /** Drop the entry; no answer counts or is stored until `renew`. */",
    "  close(key: RowKeys, ttlSeconds: number): Promise<void>;",
    "  /** Drop the entry and give `key` a mark it never had. */",
    "  renew(key: RowKeys, ttlSeconds: number): Promise<void>;",
    "}",
    "",
    ...(usesRedis
      ? [
          "class RedisStore implements CacheStore {",
          `  private readonly client: ${T.Redis};`,
          "  constructor(url: string) {",
          "    // Connects on the first command; a command fails after one retry while the",
          "    // server is away, or when it does not answer in time, and the caller then reads",
          "    // the database.  The client uses GET, SET … EX [NX] and DEL only.",
          `    this.client = new ${T.Redis}(url, { lazyConnect: true, maxRetriesPerRequest: 1, commandTimeout: ${CACHE_COMMAND_TIMEOUT_MS} });`,
          "  }",
          "  async get(key: string): Promise<string | null> {",
          "    return this.client.get(key);",
          "  }",
          "  async set(key: string, value: string, ttlSeconds: number): Promise<void> {",
          `    await this.client.set(key, value, "EX", ttlSeconds);`,
          "  }",
          "  async mark(key: RowKeys, ttlSeconds: number): Promise<string | undefined> {",
          "    const mark = await this.client.get(key.mark);",
          `    if (mark !== null) return mark === "${CACHE_MARK.closed}" ? undefined : mark;`,
          "    // Never written, expired, or dropped by the server: no answer may count.",
          `    const fresh = ${randomUUID}();`,
          `    return (await this.client.set(key.mark, fresh, "EX", ttlSeconds * ${CACHE_MARK.ttlFactor}, "NX")) === "OK" ? fresh : undefined;`,
          "  }",
          "  async close(key: RowKeys, ttlSeconds: number): Promise<void> {",
          `    await this.drop(key, "${CACHE_MARK.closed}", ttlSeconds);`,
          "  }",
          "  async renew(key: RowKeys, ttlSeconds: number): Promise<void> {",
          `    await this.drop(key, ${randomUUID}(), ttlSeconds);`,
          "  }",
          "  private async drop(key: RowKeys, mark: string, ttlSeconds: number): Promise<void> {",
          `    const marked = this.client.set(key.mark, mark, "EX", ttlSeconds * ${CACHE_MARK.ttlFactor});`,
          "    await Promise.all([marked, this.client.del(key.entry)]);",
          "  }",
          "}",
          "",
        ]
      : []),
    "/** The most entries an in-process store holds. */",
    `const MEMORY_MAX_ENTRIES = ${IN_MEMORY_CACHE_MAX_ENTRIES};`,
    "",
    "/** An in-process map with expiry, holding at most `MEMORY_MAX_ENTRIES` entries: a",
    " *  write that finds it full drops the expired entries, and is skipped when it",
    " *  is still full. */",
    "class MemoryStore implements CacheStore {",
    "  private readonly entries = new Map<string, { value: string; expiresAt: number }>();",
    "  private readonly marks = new Map<string, string>();",
    "  private last = 0;",
    "  /** The mark of a key without one of its own. */",
    '  private base = "0";',
    "  async get(key: string): Promise<string | null> {",
    "    const entry = this.entries.get(key);",
    "    if (!entry) return null;",
    "    if (entry.expiresAt <= Date.now()) {",
    "      this.entries.delete(key);",
    "      return null;",
    "    }",
    "    return entry.value;",
    "  }",
    "  async set(key: string, value: string, ttlSeconds: number): Promise<void> {",
    "    if (!this.entries.has(key) && this.entries.size >= MEMORY_MAX_ENTRIES) {",
    "      const now = Date.now();",
    "      for (const [k, e] of this.entries) if (e.expiresAt <= now) this.entries.delete(k);",
    "      if (this.entries.size >= MEMORY_MAX_ENTRIES) return;",
    "    }",
    "    this.entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });",
    "  }",
    "  async mark(key: RowKeys): Promise<string> {",
    "    return this.marks.get(key.mark) ?? this.base;",
    "  }",
    "  /** The map goes with the process, so nothing stays open behind it. */",
    "  async close(key: RowKeys): Promise<void> {",
    "    await this.renew(key);",
    "  }",
    "  async renew(key: RowKeys): Promise<void> {",
    "    this.entries.delete(key.entry);",
    "    const mark = String(++this.last);",
    "    if (this.marks.size >= MEMORY_MAX_ENTRIES) {",
    "      // One mark for every key: each answer stored so far stops counting.",
    "      this.marks.clear();",
    "      this.base = mark;",
    "    } else this.marks.set(key.mark, mark);",
    "  }",
    "}",
    "",
    "/** One scope's answer as stored: the wire body's JSON text and its tag. */",
    "interface StoredAnswer {",
    `  ${CACHE_ENTRY.body}: string;`,
    `  ${CACHE_ENTRY.etag}: string | null;`,
    "  /** The id's mark when the row was read. */",
    `  ${CACHE_ENTRY.mark}: string | undefined;`,
    "  /** When this answer expires; the entry's ttl restarts with every scope's. */",
    `  ${CACHE_ENTRY.until}: number;`,
    "}",
    "",
    "/** An entry: each scope fingerprint's answer.  Every service on the same",
    " *  store writes this shape. */",
    "type Entry = Record<string, unknown>;",
    "",
    "/** The stored entry, or an empty one when it is not a JSON object. */",
    "function entryOf(raw: string | null): Entry {",
    "  if (raw === null) return {};",
    "  try {",
    "    const parsed: unknown = JSON.parse(raw);",
    '    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Entry) : {};',
    "  } catch {",
    "    return {};",
    "  }",
    "}",
    "",
    "/** `answer` when it is a readable answer, else undefined. */",
    "function readable(answer: unknown): StoredAnswer | undefined {",
    '  if (typeof answer !== "object" || answer === null) return undefined;',
    "  const a = answer as Record<string, unknown>;",
    `  const body = a.${CACHE_ENTRY.body};`,
    `  const etag = a.${CACHE_ENTRY.etag} ?? null;`,
    '  if (typeof body !== "string" || !(etag === null || typeof etag === "string")) return undefined;',
    `  const mark = typeof a.${CACHE_ENTRY.mark} === "string" ? a.${CACHE_ENTRY.mark} : undefined;`,
    `  const until = typeof a.${CACHE_ENTRY.until} === "number" ? a.${CACHE_ENTRY.until} : 0;`,
    `  return { ${CACHE_ENTRY.body}: body, ${CACHE_ENTRY.etag}: etag, ${CACHE_ENTRY.mark}: mark, ${CACHE_ENTRY.until}: until };`,
    "}",
    "",
    "/** `answer` when it still counts: stored under the mark `mark`, and not expired. */",
    "function current(answer: unknown, mark: string): StoredAnswer | undefined {",
    "  const stored = readable(answer);",
    `  return stored?.${CACHE_ENTRY.mark} === mark && stored.${CACHE_ENTRY.until} > Date.now() ? stored : undefined;`,
    "}",
    "",
    "/** One by-id answer as the route serves it on a hit. */",
    "export interface CachedAnswer {",
    "  wire: unknown;",
    `  ${CACHE_ENTRY.etag}: string | null;`,
    "}",
    "",
    "/** What the cache says of one id: its answer, if there is one, and the mark the",
    " *  answer read instead is stored under.  Without a mark nothing is stored. */",
    "export interface CacheLookup {",
    "  answer: CachedAnswer | undefined;",
    "  mark: string | undefined;",
    "}",
    "",
    "/** The cached by-id reads of one aggregate: one entry per id, holding each",
    " *  caller scope's answer. */",
    "export class ByIdCache {",
    "  private readonly aggregate: string;",
    "  private readonly store: CacheStore;",
    "  private readonly entryPrefix: string;",
    "  private readonly markPrefix: string;",
    "  private readonly ttlSeconds: number;",
    "  /** Ids whose answers could not be dropped yet: the store was away. */",
    "  private readonly owed = new Set<string>();",
    "  /** When the store is asked again after it failed. */",
    "  private pausedUntil = 0;",
    "  constructor(aggregate: string, store: CacheStore, entryPrefix: string, markPrefix: string, ttlSeconds: number) {",
    "    this.aggregate = aggregate;",
    "    this.store = store;",
    "    this.entryPrefix = entryPrefix;",
    "    this.markPrefix = markPrefix;",
    "    this.ttlSeconds = ttlSeconds;",
    "  }",
    "",
    "  private keysOf(id: string): RowKeys {",
    `    return { entry: this.entryPrefix + id, mark: this.markPrefix + id + "${CACHE_MARK.suffix}" };`,
    "  }",
    "",
    "  /** The answer stored for `id` under `scope`; an unreadable one is a miss, and so is",
    "   *  one read before the last write of the row.  There is no mark once the transaction",
    "   *  of `work` is open: its snapshot may be of before a write the mark is of. */",
    "  async read(id: string, scope: string, work: HandedWork<unknown>): Promise<CacheLookup> {",
    "    const key = this.keysOf(id);",
    "    let raw: string | null;",
    "    let mark: string | undefined;",
    "    if (this.owed.has(id) || Date.now() < this.pausedUntil) return { answer: undefined, mark: undefined };",
    "    try {",
    "      // The mark is asked for last: an answer that carries it was current then.",
    "      [raw, mark] = await Promise.all([this.store.get(key.entry), this.store.mark(key, this.ttlSeconds)]);",
    "    } catch (err) {",
    "      this.pause();",
    `      ${warn("read")}`,
    "      return { answer: undefined, mark: undefined };",
    "    }",
    "    const stored = mark === undefined ? undefined : current(entryOf(raw)[scope], mark);",
    "    if (hasOpened(work)) mark = undefined;",
    "    if (!stored) return { answer: undefined, mark };",
    "    try {",
    `      return { answer: { wire: JSON.parse(stored.${CACHE_ENTRY.body}) as unknown, ${CACHE_ENTRY.etag}: stored.${CACHE_ENTRY.etag} }, mark };`,
    "    } catch {",
    "      return { answer: undefined, mark };",
    "    }",
    "  }",
    "",
    "  /** Store `body` (the wire answer's JSON text) under `scope`, with the `mark` its",
    "   *  `read` answered and beside the other scopes' answers that still count; an entry",
    "   *  that does not parse is replaced. */",
    "  async write(id: string, scope: string, mark: string | undefined, body: string, etag: string | null): Promise<void> {",
    "    if (mark === undefined || Date.now() < this.pausedUntil) return;",
    "    try {",
    "      const key = this.entryPrefix + id;",
    "      const others = Object.entries(entryOf(await this.store.get(key))).filter(([, a]) => current(a, mark));",
    `      const answer: StoredAnswer = { ${CACHE_ENTRY.body}: body, ${CACHE_ENTRY.etag}: etag, ${CACHE_ENTRY.mark}: mark, ${CACHE_ENTRY.until}: Date.now() + this.ttlSeconds * 1000 };`,
    "      await this.store.set(key, JSON.stringify({ ...Object.fromEntries(others), [scope]: answer }), this.ttlSeconds);",
    "    } catch (err) {",
    "      this.pause();",
    `      ${warn("write")}`,
    "    }",
    "  }",
    "",
    "  /** The row of `id` was written, and the write is not committed yet. */",
    "  async close(id: string): Promise<void> {",
    "    await this.drop(id, () => this.store.close(this.keysOf(id), this.ttlSeconds));",
    "  }",
    "",
    "  /** The row of `id` was written, and the write can be read. */",
    "  async evict(id: string): Promise<void> {",
    "    await this.drop(id, () => this.store.renew(this.keysOf(id), this.ttlSeconds));",
    "  }",
    "",
    "  private async drop(id: string, ask: () => Promise<void>): Promise<void> {",
    "    if (Date.now() < this.pausedUntil) return this.owe(id);",
    "    try {",
    "      await ask();",
    "      this.owed.delete(id);",
    "    } catch (err) {",
    "      this.pause();",
    `      ${warn("evict")}`,
    "      this.owe(id);",
    "    }",
    "  }",
    "",
    "  private owe(id: string): void {",
    "    if (this.owed.size === 0) this.retry();",
    "    // Past the bound an answer stays until it expires.",
    "    if (this.owed.size < MEMORY_MAX_ENTRIES) this.owed.add(id);",
    "  }",
    "",
    "  /** The store failed: a transaction that writes many rows waits for it once. */",
    "  private pause(): void {",
    `    this.pausedUntil = Date.now() + ${CACHE_PAUSE_MS};`,
    "  }",
    "",
    "  /** Drop what is owed once the store answers again: until then this process reads",
    "   *  those ids from the database. */",
    "  private retry(): void {",
    "    const timer = setTimeout(async () => {",
    "      try {",
    "        for (const id of [...this.owed]) {",
    "          await this.store.renew(this.keysOf(id), this.ttlSeconds);",
    "          this.owed.delete(id);",
    "          this.pausedUntil = 0;",
    "        }",
    "      } catch {",
    "        this.pause(); // Still away.",
    "      }",
    "      if (this.owed.size > 0) this.retry();",
    "    }, 1000);",
    "    timer.unref?.();",
    "  }",
    "}",
    "",
    "/** Every write of an aggregate is one of `methods` of its repository, called with",
    " *  the row: each evicts the row's id once the outermost transaction has settled.  Before",
    " *  that a read still sees the old row, so the id is closed until then: a process that",
    " *  dies right after the commit leaves no old answer behind. */",
    "function evictOnWrite<Repository>(repository: { prototype: Repository }, cache: ByIdCache, methods: readonly (keyof Repository & string)[]): void {",
    "  const proto = repository.prototype as Record<string, (row: { id: unknown }, ...rest: unknown[]) => Promise<unknown>>;",
    "  for (const method of methods) {",
    "    const write = proto[method]!;",
    "    proto[method] = async function (this: unknown, row, ...rest) {",
    "      const result = await write.call(this, row, ...rest);",
    "      const id = String(row.id);",
    "      await cache.close(id);",
    "      await onceSettled(row, () => cache.evict(id));",
    "      return result;",
    "    };",
    "  }",
    "}",
    "",
    ...storeLines,
    "",
    ...reads.map(
      (r) =>
        `export const ${byIdCacheName(r)} = new ByIdCache(${JSON.stringify(r.aggregate)}, ${storeName(r.storage)}, ${JSON.stringify(r.entryPrefix)}, ${JSON.stringify(r.markPrefix)}, ${r.ttlSeconds});`,
    ),
    "",
    "let installed = false;",
    "",
    "/** Wrap every cached aggregate's repository writes with its eviction.  Called",
    " *  once, by `createApp`, before any repository is written through. */",
    "export function installByIdCacheEviction(): void {",
    "  if (installed) return;",
    "  installed = true;",
    ...reads.map(
      (r) =>
        `  evictOnWrite(${ref(tsNamed(inContext(repositoryModule(r.aggregate), r.context), `${r.aggregate}Repository`))}, ${byIdCacheName(r)}, ${JSON.stringify(evictingMethods(sys, r))});`,
    ),
    "}",
    "",
  ].join("\n");
}
