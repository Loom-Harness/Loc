// The by-id cache plan (`src/ir/plan/cache.ts`): which reads are cached, the
// scope inputs their key carries, ttl / keyPrefix, and which writes evict.
// Pure IR facts, so pinned here; hits, eviction and isolation at run time are
// the `cache-by-id` corpus fixture's.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cachedHandlerRead,
  cachePlanFor,
  DEFAULT_CACHE_TTL_SECONDS,
} from "../../../src/ir/plan/cache.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const SRC = `
system C {
  roles { manager clerk admin }
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Plan is optimisticallyConcurrent, has crud { code: string }
      aggregate Note is tenantOwned, timestamped, attributed, optimisticallyConcurrent has crud {
        body: string
        secret: string mask unless currentUser.role == manager
      }
      aggregate Doc is tenantOwned, softDeletable, optimisticallyConcurrent has crud { title: string }
      aggregate Share is tenantOwned, optimisticallyConcurrent has crud { doc: Doc id  grantee: Org id }
      aggregate Shared is tenantOwned, optimisticallyConcurrent has crud { title: string }
      policy {
        allow own on Note when currentUser.role == clerk
        allow on Shared as s where exists Share as x where x.grantee == currentUser.tenantId
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
  storage hot { type: redis }
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource ca { for: Main, kind: cache, use: hot, keyPrefix: "app", ttl: 30s }
  deployable d { platform: node, contexts: [Main], dataSources: [st, ca], port: 3000, auth: required, serves: none tenant: user.tenantId }
}
`;

async function plan(src = SRC) {
  const loom = await buildLoomModel(src);
  const sys = theSystem(loom);
  const ctx = sys.subdomains[0]!.contexts[0]!;
  return cachePlanFor(sys, ctx, sys.deployables[0]);
}

describe("cache plan", () => {
  it("keys each cached read by every principal member its scope, rungs and masks read", async () => {
    const { cached } = await plan();
    const scopeOf = (agg: string) =>
      cached
        .find((c) => c.aggregate === agg)
        ?.scope.map((s) => (s.kind === "claim" ? s.claim : "*"));
    // A crossTenant aggregate with no restriction shares one answer.
    expect(scopeOf("Plan")).toEqual([]);
    // The tenant floor reads the operating tenant; the rungs read role and id;
    // the mask reads role.
    expect(scopeOf("Note")).toEqual(expect.arrayContaining(["operatingTenant", "role", "id"]));
    expect(scopeOf("Doc")).toEqual(["operatingTenant"]);
  });

  it("honours ttl and keyPrefix, and versions the prefix by wire shape", async () => {
    const note = (await plan()).cached.find((c) => c.aggregate === "Note")!;
    expect(note.ttlSeconds).toBe(30);
    expect(note.entryPrefix).toMatch(/^app:note:[0-9a-f]{8}:$/);
    expect(note.storageType).toBe("redis");
    expect(note.evictOn).toEqual(["save", "delete"]);
  });

  it("does not cache a read whose scope reads other rows", async () => {
    const { cached, uncached } = await plan();
    expect(cached.map((c) => c.aggregate)).not.toContain("Shared");
    expect(uncached).toEqual([
      expect.objectContaining({ aggregate: "Shared", reason: "scope-reads-other-rows" }),
    ]);
  });

  it("does not cache a read whose scope, mask or derived field reads the clock", async () => {
    const reasonFor = async (src: string) => {
      const { uncached } = await plan(src);
      return uncached.find((u) => u.aggregate === "Plan")?.reason;
    };
    const withPlan = (members: string, more = "") =>
      SRC.replace("{ code: string }", `{ code: string  ends: datetime  ${members} }  ${more}`);
    expect(await reasonFor(withPlan(""))).toBeUndefined();
    const clocked = [
      withPlan("derived over: bool = this.ends < now()"),
      withPlan("filter this.ends > now()"),
      withPlan("draft: string mask unless this.ends < now()"),
      // Reached through a function, a value object and a part.
      withPlan("function past(): bool = this.ends < now()  derived over: bool = past()"),
      withPlan("span: Span?", "valueObject Span { to: datetime  derived over: bool = to < now() }"),
      withPlan(
        "contains legs: Leg[]  entity Leg { to: datetime  derived over: bool = to < now() }",
      ),
    ];
    for (const src of clocked) expect(await reasonFor(src), src).toBe("reads-the-clock");
  });

  it("does not cache a read that holds another context's value object with a clock", async () => {
    const src = SRC.replace("{ code: string }", "{ code: string  term: Terms.Term }").replace(
      "context Main",
      "context Terms { published valueObject Term { ends: datetime  derived live: bool = ends > now() } }\n    context Main",
    );
    const sys = theSystem(await buildLoomModel(src));
    const main = sys.subdomains[0]!.contexts.find((c) => c.name === "Main")!;
    expect(cachePlanFor(sys, main, sys.deployables[0]).uncached).toContainEqual(
      expect.objectContaining({ aggregate: "Plan", reason: "reads-the-clock" }),
    );
  });

  it("answers one prefix however the backend renders the row scope", async () => {
    const sys = theSystem(await buildLoomModel(SRC));
    const ctx = sys.subdomains[0]!.contexts[0]!;
    const prefixes = (opts: { split?: boolean }) =>
      cachePlanFor(sys, ctx, sys.deployables[0], opts).cached.map((c) => c.entryPrefix);
    expect(prefixes({ split: true })).toEqual(prefixes({}));
  });

  it("shares no entry with a build whose rule, mask or derived field differs", async () => {
    const prefixOf = async (src: string) =>
      (await plan(src)).cached.find((c) => c.aggregate === "Plan")!.entryPrefix;
    const withPlan = (members: string, more = "") =>
      SRC.replace("role: string }", "role: string  level: int }").replace(
        "{ code: string }",
        `{ code: string  cost: int  ${members} }  ${more}`,
      );
    const pairs: [string, string][] = [
      [
        withPlan(
          "d: int mask unless Sees(3)",
          "policy Sees(n: int): bool = currentUser.level >= n",
        ),
        withPlan(
          "d: int mask unless Sees(5)",
          "policy Sees(n: int): bool = currentUser.level >= n",
        ),
      ],
      [
        withPlan(
          "d: int mask unless Sees(3)",
          "policy Sees(n: int): bool = currentUser.level >= n",
        ),
        withPlan("d: int mask unless Sees(3)", "policy Sees(n: int): bool = currentUser.level > n"),
      ],
      [withPlan("filter this.cost > 3"), withPlan("filter this.cost > 5")],
      [
        withPlan("derived dear: bool = this.cost > 3"),
        withPlan("derived dear: bool = this.cost > 5"),
      ],
      [
        withPlan("function big(): bool = this.cost > 3  derived dear: bool = big()"),
        withPlan("function big(): bool = this.cost > 5  derived dear: bool = big()"),
      ],
      // A value object the answer holds loses a field.
      [
        withPlan("size: Size", "valueObject Size { w: int  h: int }"),
        withPlan("size: Size", "valueObject Size { w: int }"),
      ],
    ];
    for (const [before, after] of pairs)
      expect(await prefixOf(before), after).not.toBe(await prefixOf(after));
    // Where the model says it changes nothing.
    const [same] = pairs[0]!;
    expect(await prefixOf(same)).toBe(await prefixOf(`\n\n${same}`));
  });

  it("does not cache a read that holds a list of ids, whose targets can go", async () => {
    const reasonFor = async (field: string) =>
      (
        await plan(SRC.replace("{ code: string }", `{ code: string  docs: ${field} }`))
      ).uncached.find((u) => u.aggregate === "Plan")?.reason;
    expect(await reasonFor("Org id[]")).toBe("holds-a-list-of-ids");
    // A target that is referenced cannot go, and an unchecked list keeps its ids.
    expect(await reasonFor("Org id")).toBeUndefined();
    expect(await reasonFor("Org id[] unchecked")).toBeUndefined();
  });

  it("does not cache a read that reaches other rows through a function", async () => {
    const { uncached } = await plan(
      SRC.replace(
        "{ title: string }\n      aggregate Share",
        "{ title: string  plan: Plan id  function planCode(): string = plan.code  derived label: string = planCode() }\n      aggregate Share",
      ),
    );
    expect(uncached).toContainEqual(
      expect.objectContaining({ aggregate: "Doc", reason: "scope-reads-other-rows" }),
    );
  });

  it("does not cache a read an observer records, and still caches its neighbours", async () => {
    const recorded = async (src: string) => {
      const { cached, uncached } = await plan(src);
      const skipped = uncached.filter((u) => u.reason === "reads-recorded");
      // The audit store the capability brings in is not what is asked about.
      const kept = cached.filter((c) => c.aggregate !== "AuditEntry");
      return [skipped.map((u) => u.aggregate), kept.map((c) => c.aggregate)];
    };
    const own = SRC.replace("aggregate Plan is", "aggregate Plan is readAudited,");
    expect(await recorded(own)).toEqual([["Plan"], ["Org", "Note", "Doc", "Share"]]);
    // Of a context that records disclosures, only a row that can make one.
    const context = SRC.replace(
      "context Main has handlers {",
      "context Main is disclosureAudited has handlers {",
    )
      .replace("subdomain Core {", "subdomain Core {\n    sensitivity { pii }")
      .replace(
        "code: string",
        "code: string sensitive(pii) of this mask unless currentUser.role == manager",
      );
    expect((await recorded(context))[0]).toEqual(["Plan"]);
  });

  it("defaults the ttl and the prefix", async () => {
    const loom = await buildLoomModel(
      SRC.replace(`, keyPrefix: "app", ttl: 30s`, "").replace("type: redis", "type: inMemory"),
    );
    const sys = theSystem(loom);
    const note = cachePlanFor(sys, sys.subdomains[0]!.contexts[0]!).cached.find(
      (c) => c.aggregate === "Note",
    )!;
    expect(note.ttlSeconds).toBe(DEFAULT_CACHE_TTL_SECONDS);
    expect(note.entryPrefix).toMatch(/^c:main:note:[0-9a-f]{8}:$/);
    expect(note.storageType).toBe("inMemory");
  });
});

describe("cached handler reads", () => {
  // The scaffolded twin of `cache-by-id`, plus hand-written query handlers that
  // load the same row but answer something the by-id read does not.
  const HANDLERS = `
      query NoteOf { id: Note id }
      queryHandler NoteOf(q: NoteOf): Note {
        let o = Note.get(q.id)
        return o
      }
      query GatedNote { id: Note id }
      queryHandler GatedNote(q: GatedNote): Note requires currentUser.role == manager {
        let o = Note.get(q.id)
        return o
      }
      query NoteBody { id: Note id }
      queryHandler NoteBody(q: NoteBody): string {
        let o = Note.get(q.id)
        return o.body
      }`;

  async function handlerReads() {
    const src = readFileSync(
      join(__dirname, "../../fixtures/corpus/cache-by-id-scaffolded.ddd"),
      "utf8",
    )
      .replace("__PLATFORM__", "node")
      .replace(
        "    context Catalog has handlers, multitenancy {",
        `    context Catalog has handlers, multitenancy {${HANDLERS}`,
      );
    const loom = await buildLoomModel(src);
    const sys = theSystem(loom);
    const ctx = sys.subdomains[0]!.contexts.find((c) => c.name === "Catalog")!;
    return new Map(
      ctx.queryHandlers.map((h) => [h.name, cachedHandlerRead(sys, ctx, h, sys.deployables[0])]),
    );
  }

  it("caches a query handler that answers the by-id load of its request id", async () => {
    const reads = await handlerReads();
    expect(reads.get("GetItemById")).toMatchObject({
      read: { aggregate: "Item" },
      id: { param: "query", field: "id" },
    });
    expect(reads.get("NoteOf")).toMatchObject({
      read: { aggregate: "Note" },
      id: { param: "q", field: "id" },
    });
  });

  it("reads the database for a gated body, a computed answer and a list", async () => {
    const reads = await handlerReads();
    expect(reads.get("GatedNote")).toBeUndefined();
    expect(reads.get("NoteBody")).toBeUndefined();
    expect(reads.get("ListItems")).toBeUndefined();
  });
});
