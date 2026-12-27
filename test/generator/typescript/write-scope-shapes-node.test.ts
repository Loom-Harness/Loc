// The WRITE-scope guard on ALL FOUR node saving shapes, on BOTH node adapters.
//
// `policy { deny write on X }` must be enforced on `shape: embedded`,
// `shape: document` and `persistedAs: eventLog` as well as on the relational
// shape, on the default drizzle adapter and on MikroORM.
// `policy-write-scope.test.ts` asserts only node's relational shape, so this
// file is node's pin.  A regression on any blob shape here is an authorization
// hole that type-checks, so each shape is asserted on its own — and the
// REFUSAL is asserted, not merely that a `getById` exists.
//
// `deny write` is the one narrowing write scope (D-TENANCY-FLAT): its predicate
// collapses to `false`, so the command load must refuse without loading.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const DRIZZLE = "node";
const MIKRO = "node { persistence: mikroorm }";

/** All four saving shapes under `policy { deny write on … }`. */
const denySystem = (platform: string) => `
  system WriteScopeShapesNode {
    user { id: guid  tenantId: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain S {
      tenancy using Org
      context C has handlers {
        aggregate Rel is tenantOwned has crud { balance: int }
        aggregate Doc is tenantOwned, has crud { balance: int }
        aggregate Emb is tenantOwned, has crud { balance: int }
        event EsOpened is tenantOwned { es: Es id, balance: int }
        aggregate Es persistedAs: eventLog {
          balance: int
          create open(balance: int) { emit EsOpened { es: id, balance: balance } }
          destroy { }
          apply(e: EsOpened) { balance := e.balance }
        }
        aggregate Org has crud { name: string }
        policy {
          deny write on Rel
          deny write on Doc
          deny write on Emb
          deny write on Es
        }
        policy { write Org requires currentUser.isSystem }
      }
    }
    api ShapesApi has routes(of: S)
    storage primarySql { type: postgres }
    resource shapesState { for: C, kind: state, use: primarySql, shape: { Doc: document, Emb: embedded } }
    resource shapesLog { for: C, kind: eventLog, use: primarySql }
    deployable d {
      platform: ${platformSource(platform)}
      contexts: [C]
      dataSources: [shapesState, shapesLog]
      serves: ShapesApi
      port: 4000
      auth: required tenant: user.tenantId
    }
  }
`;

async function repoFile(source: string, agg: string): Promise<string> {
  const files = await generateSystemFiles(source);
  const suffix = `/${agg}.repository.ts`;
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  if (!hit) {
    throw new Error(
      `no generated file ends with ${suffix}; got:\n${[...files.keys()].sort().join("\n")}`,
    );
  }
  return hit[1];
}

/** The `async getById(...)` body — the command load every mutation route goes
 *  through.  Sliced so an assertion cannot be satisfied by the read path
 *  (`findById`, `findManyByIds`) further down the file. */
function getByIdBody(text: string): string {
  const start = text.indexOf("  async getById(");
  expect(start, "the repository emits no getById (the command load)").toBeGreaterThanOrEqual(0);
  const end = text.indexOf("\n  }", start);
  return text.slice(start, end + 4);
}

for (const [adapter, platform] of [
  ["drizzle", DRIZZLE],
  ["mikroorm", MIKRO],
] as const) {
  describe(`F2-ADP-5 — node/${adapter}: deny write is enforced on every saving shape`, () => {
    it("relational: the command load probes the write scope before hydrating", async () => {
      const body = getByIdBody(await repoFile(denySystem(platform), "rel"));
      // `deny` lowers to the unsatisfiable id IS NULL AND id IS NOT NULL pair,
      // so the pre-guard can never match and the load answers not-found.
      expect(body).toContain(
        adapter === "drizzle" ? "const inScope = await this.#work.run(" : "em.count(",
      );
      expect(body).toContain("if (inScope");
      expect(body).toContain("throw new AggregateNotFoundError(`Rel ${id} not found`)");
    });

    it("embedded: the queryable root gets the same pre-guard the relational root has", async () => {
      const body = getByIdBody(await repoFile(denySystem(platform), "emb"));
      expect(body).toContain(
        adapter === "drizzle" ? "const inScope = await this.#work.run(" : "em.count(",
      );
      expect(body).toContain("if (inScope");
      expect(body).toContain("throw new AggregateNotFoundError(`Emb ${id} not found`)");
    });

    it("document: the blob command load refuses without loading", async () => {
      const body = getByIdBody(await repoFile(denySystem(platform), "doc"));
      expect(body).toContain("// policy { deny write on Doc } — no row is in write scope.");
      expect(body).toContain("throw new AggregateNotFoundError(`Doc ${id} not found`)");
      // The refusal is unconditional — no path returns the row.
      expect(body).not.toContain("return found;");
    });

    it("event-sourced: same refusal on the folded stream", async () => {
      const body = getByIdBody(await repoFile(denySystem(platform), "es"));
      expect(body).toContain("// policy { deny write on Es } — no row is in write scope.");
      expect(body).toContain("throw new AggregateNotFoundError(`Es ${id} not found`)");
      expect(body).not.toContain("return found;");
    });

    it("deny WRITE leaves the READ path alone", async () => {
      // The read routes must still serve the row: this is a write-ladder
      // guard, not a read filter.
      const doc = await repoFile(denySystem(platform), "doc");
      expect(doc).toContain("async findById(");
    });

    it("a registry with no write rule keeps the bare command load (no guard)", async () => {
      const body = getByIdBody(await repoFile(denySystem(platform), "org"));
      expect(body).not.toContain("inScope");
      expect(body).not.toContain("no row is in write scope");
      // The registry's rows are tenants of their own, so its acts ask this load.
      expect(body).toContain("return admitted(this.#work, found);");
    });
  });
}
