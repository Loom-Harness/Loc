import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IN_MEMORY_CACHE_MAX_ENTRIES } from "../../../src/ir/plan/cache.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

// The inMemory bound (`IN_MEMORY_CACHE_MAX_ENTRIES`, src/ir/plan/cache.ts),
// run, not read: the generated node `cache/by-id-cache.ts` is transpiled and
// driven directly, because no booted tier writes ten thousand ids.  A full
// store skips the write, so the read stays a miss and goes to the database;
// once entries expire, a write drops them and is stored again.  The other four
// backends render the same rule from the same constant
// (`test/system/cache-plan-census.test.ts`).

const SRC = `
system S {
  subdomain D { context C has handlers { aggregate Thing is optimisticallyConcurrent, has crud { label: string } } }
  api A has routes(of: D)
  storage primary { type: postgres }
  storage hot { type: inMemory }
  resource cState { for: C, kind: state, use: primary }
  resource cCache { for: C, kind: cache, use: hot, ttl: 30s }
  deployable d { platform: node, contexts: [C], dataSources: [cState, cCache], serves: A, port: 3000 }
}`;

type Module = {
  read(
    id: string,
    scope: string,
  ): Promise<{ answer: { wire: unknown } | undefined; mark: string | undefined }>;
  write(
    id: string,
    scope: string,
    mark: string | undefined,
    body: string,
    etag: string | null,
  ): Promise<void>;
  evict(id: string): Promise<void>;
};
type Cache = {
  read(id: string, scope: string): Promise<{ wire: unknown } | undefined>;
  write(id: string, scope: string, body: string, etag: string | null): Promise<void>;
  module: Module;
  install(): void;
};

/** The cache as a route uses it: an answer is stored under the mark of its read. */
const asRoute = (module: Module, install: () => void): Cache => ({
  module,
  install,
  read: async (id, scope) => (await module.read(id, scope)).answer,
  write: async (id, scope, body, etag) =>
    module.write(id, scope, (await module.read(id, scope)).mark, body, etag),
});

/** `Redis`: what the module's redis client is, for a cache in a redis storage. */
async function loadThingCache(
  src = SRC,
  Redis?: new () => unknown,
  imports: Record<string, unknown> = {},
): Promise<Cache> {
  const source = (await generateSystemFiles(src)).get("d/platform/cache/by-id-cache.ts")!;
  // The module's imports (the request logger, the repositories its eviction
  // wraps) are stubbed: the store and the cache are what is under test.
  const body = source.replace(/^import [^;]*;$/gm, "");
  const stubs =
    "const requestLog = () => ({ warn() {} });\nlet minted = 0; const randomUUID = () => `m${++minted}`;\n";
  const js = ts.transpileModule(stubs + body, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("exports", "Redis", ...Object.keys(imports), js)(
    exports,
    Redis,
    ...Object.values(imports),
  );
  return asRoute(exports.thingCache as Module, exports.installByIdCacheEviction as () => void);
}

const fill = async (cache: Cache, from: number, to: number) => {
  for (let i = from; i < to; i++) await cache.write(`id-${i}`, "[]", `{"n":${i}}`, null);
};

describe("node inMemory by-id cache — the plan's bound", () => {
  afterEach(() => vi.useRealTimers());

  it("holds at most the bound: a write to a full store is skipped and the read falls open", async () => {
    const cache = await loadThingCache();
    await fill(cache, 0, IN_MEMORY_CACHE_MAX_ENTRIES);
    expect(await cache.read("id-0", "[]")).toEqual({ wire: { n: 0 }, etag: null });
    await cache.write("over", "[]", `{"n":-1}`, null);
    expect(await cache.read("over", "[]")).toBeUndefined();
    // A full store still updates an id it already holds.
    await cache.write("id-1", "[]", `{"n":1.5}`, null);
    expect(await cache.read("id-1", "[]")).toEqual({ wire: { n: 1.5 }, etag: null });
  });

  it("drops the expired entries when a write finds the store full", async () => {
    vi.useFakeTimers({ now: 0 });
    const cache = await loadThingCache();
    await fill(cache, 0, IN_MEMORY_CACHE_MAX_ENTRIES);
    vi.setSystemTime(31_000); // past the 30 s ttl
    await cache.write("fresh", "[]", `{"n":7}`, null);
    expect(await cache.read("fresh", "[]")).toEqual({ wire: { n: 7 }, etag: null });
    expect(await cache.read("id-0", "[]")).toBeUndefined();
  });
});

/** The redis the module dials, in memory; `down` refuses every command. */
class FakeRedis {
  static values = new Map<string, string>();
  static down = false;
  private answer<T>(value: () => T): Promise<T> {
    return FakeRedis.down
      ? Promise.reject(new Error("Command timed out"))
      : Promise.resolve(value());
  }
  get(key: string) {
    return this.answer(() => FakeRedis.values.get(key) ?? null);
  }
  set(key: string, value: string) {
    return this.answer(() => void FakeRedis.values.set(key, value));
  }
  del(key: string) {
    return this.answer(() => void FakeRedis.values.delete(key));
  }
}

describe.each([
  ["inMemory", SRC],
  ["redis", SRC.replace("type: inMemory", "type: redis")],
])("node %s by-id cache: a write", (_storage, src) => {
  beforeEach(() => {
    FakeRedis.values.clear();
    FakeRedis.down = false;
  });

  it("keeps out the answer of a read that loaded the row before it", async () => {
    const { module } = await loadThingCache(src, FakeRedis);
    const before = await module.read("a", "[]");
    await module.evict("a"); // the write commits while the old row is on its way
    await module.write("a", "[]", before.mark, `{"n":"old"}`, null);
    const after = await module.read("a", "[]");
    expect(after.answer).toBeUndefined();
    await module.write("a", "[]", after.mark, `{"n":"new"}`, null);
    expect((await module.read("a", "[]")).answer).toEqual({ wire: { n: "new" }, etag: null });
  });

  it("leaves the other ids alone", async () => {
    const cache = await loadThingCache(src, FakeRedis);
    await cache.write("b", "[]", `{"n":1}`, null);
    await cache.module.evict("a");
    expect(await cache.read("b", "[]")).toEqual({ wire: { n: 1 }, etag: null });
  });
});

describe("node redis by-id cache: an answer without a mark", () => {
  it("never counts: another backend on the same redis stores its answers so", async () => {
    FakeRedis.values.clear();
    FakeRedis.down = false;
    const { module } = await loadThingCache(
      SRC.replace("type: inMemory", "type: redis"),
      FakeRedis,
    );
    await module.write("a", "[]", (await module.read("a", "[]")).mark, `{"n":1}`, null);
    expect((await module.read("a", "[]")).answer).toBeDefined();
    const [[key, value]] = [...FakeRedis.values] as [[string, string]];
    FakeRedis.values.set(key, value.replace(/,?"mark":"[^"]*"/, ""));
    expect((await module.read("a", "[]")).answer).toBeUndefined();
  });
});

describe("node by-id cache: a repository's write", () => {
  it("drops the answer before the commit and once it has settled", async () => {
    const steps: string[] = [];
    let settle: (() => Promise<void>) | undefined;
    class ThingRepository {
      async insert() {}
      async save() {
        steps.push(`written, answer: ${await answered()}`);
      }
      async remove() {}
    }
    const { module, install } = await loadThingCache(SRC, undefined, {
      ThingRepository,
      onceSettled: async (_row: unknown, body: () => Promise<void>) => {
        settle = body;
      },
    });
    const answered = async () => (await module.read("a", "[]")).answer !== undefined;
    const fillFrom = async () =>
      module.write("a", "[]", (await module.read("a", "[]")).mark, `{"n":"old"}`, null);
    install();
    await fillFrom();
    await new (ThingRepository as unknown as new () => { save(row: object): Promise<void> })().save(
      {
        id: "a",
      },
    );
    // A process that died here would leave no old answer.
    steps.push(`saved, answer: ${await answered()}`);
    await fillFrom(); // a read in between: the commit is still to come
    await settle!();
    steps.push(`settled, answer: ${await answered()}`);
    expect(steps).toEqual([
      "written, answer: true",
      "saved, answer: false",
      "settled, answer: false",
    ]);
  });
});

describe("node inMemory by-id cache: more written ids than the bound", () => {
  it("forgets every answer rather than a mark", async () => {
    const cache = await loadThingCache();
    const early = await cache.module.read("late", "[]");
    await cache.write("kept", "[]", `{"n":1}`, null);
    await cache.module.evict("late");
    for (let i = 0; i < IN_MEMORY_CACHE_MAX_ENTRIES; i++) await cache.module.evict(`id-${i}`);
    expect(await cache.read("kept", "[]")).toBeUndefined();
    await cache.module.write("late", "[]", early.mark, `{"n":"old"}`, null);
    expect(await cache.read("late", "[]")).toBeUndefined();
  });
});

describe("node redis by-id cache: a write while the server is away", () => {
  afterEach(() => vi.useRealTimers());

  it("reads the row from the database until the old answer is dropped", async () => {
    vi.useFakeTimers();
    FakeRedis.values.clear();
    const cache = await loadThingCache(SRC.replace("type: inMemory", "type: redis"), FakeRedis);
    await cache.write("a", "[]", `{"n":"old"}`, null);
    FakeRedis.down = true;
    await cache.module.evict("a");
    await vi.advanceTimersByTimeAsync(3000);
    FakeRedis.down = false;
    // The server is back, and the old answer is still in it.
    expect(await cache.module.read("a", "[]")).toEqual({ answer: undefined, mark: undefined });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await cache.module.read("a", "[]")).answer).toBeUndefined();
    await cache.write("a", "[]", `{"n":"new"}`, null);
    expect(await cache.read("a", "[]")).toEqual({ wire: { n: "new" }, etag: null });
  });
});
