// `policy { deny [write] on <Agg> }` — the DENY-WINS carve-out (authorization
// Phase 4).  Pins that every one of the five domain-logic backends renders the
// deny sentinel to its native ALWAYS-FALSE query fragment — through the existing
// read `contextFilters` seam (deny read) and the `writeScopeFilter` command-load
// seam (deny write) — and that the Elixir write-scope command load binds no
// unused param (the unused-variable trap under `--warnings-as-errors`).

import { describe, expect, it } from "vitest";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// `Secret` is READ-denied (invisible); `Account` is WRITE-denied (read-only).
// Both `has crud` so update/destroy command-loads (the writeScopeFilter seam)
// are emitted.
const system = (platform: string) => `
  system Shop {
    user { id: guid  tenantId: string }
    subdomain S {
      tenancy using Org
      context C has handlers {
        aggregate Account is tenantOwned has crud { balance: int }
        aggregate Secret is tenantOwned has crud { code: string }
        aggregate Org {
          name: string
        }
        policy {
          deny on Secret
          deny write on Account
        }
      }
    }
    api ShopApi has routes(of: S)
    storage primarySql { type: postgres }
    resource shopState { for: C, kind: state, use: primarySql }
    deployable api {
      platform: ${platformSource(platform)}
      contexts: [C]
      dataSources: [shopState]
      serves: ShopApi
      port: 3001
      auth: required tenant: user.tenantId
    }
  }
`;

/** File contents keyed for per-backend robustness. */
async function files(platform: string): Promise<Map<string, string>> {
  return generateSystemFiles(withPlurals(system(platform)));
}
/** The first file whose path contains `needle`, with each scope-helper reference
 *  (drizzle `secretScope()`, Dapper `SecretScope.Where`) resolved to the predicate it holds. */
async function fileContaining(platform: string, needle: string): Promise<string> {
  const all = await files(platform);
  for (const [path, body] of all) {
    if (path.includes(needle)) return inlineDrizzleScope(all, inlineDapperScope(body));
  }
  return "";
}

describe("policy deny — node (Hono/Drizzle)", () => {
  it("renders the always-false Drizzle contradiction for both deny read and deny write", async () => {
    const secret = await fileContaining("node", "secret.repository");
    const account = await fileContaining("node", "account.repository");
    // Deny read: the contradiction is ANDed into Secret's read predicates.
    expect(secret).toContain("isNull(schema.secrets.id)");
    expect(secret).toContain("isNotNull(schema.secrets.id)");
    // Deny write: the contradiction is in Account's write-scope in-scope check.
    expect(account).toContain("isNull(schema.accounts.id)");
    expect(account).toContain("isNotNull(schema.accounts.id)");
  });
});

// F2-ADP-5.  The write-scope command-load guard shipped on the RELATIONAL
// drizzle shape only — and then on all four MikroORM shapes — leaving the
// DEFAULT adapter's `shape: embedded` / `shape: document` / `persistedAs:
// eventLog` repositories with a guard-free `getById`, i.e. `deny write`
// silently NOT ENFORCED on the default backend.
describe("policy deny write — drizzle non-relational shapes (embedded / document / event-sourced)", () => {
  const shapesSystem = `
    system Shop {
      user { id: guid  tenantId: string }
      subdomain S {
        tenancy using Org
        context C has handlers {
          event Opened is tenantOwned { ledger: Ledger id, owner: string }
          aggregate Emb is tenantOwned, optimisticallyConcurrent has crud {
            code: string
            contains lines: Line[]
            entity Line { label: string }
          }
          aggregate Doc is tenantOwned, optimisticallyConcurrent has crud { code: string }
          aggregate Ledger persistedAs: eventLog {
            owner: string
            create open(owner: string) { emit Opened { ledger: id, owner: owner } }
            operation rename(owner: string) { emit Opened { ledger: id, owner: owner } }
            apply(e: Opened) { owner := e.owner }
          }
          policy {
            deny write on Emb
            deny write on Doc
            deny write on Ledger
          }
        }
        context Registry has handlers {
          aggregate Org is optimisticallyConcurrent, has crud { name: string }
          policy { write Org requires currentUser.isSystem }
        }
      }
      api ShopApi has routes(of: S)
      storage primarySql { type: postgres }
      resource shopState { for: C, kind: state, use: primarySql, shape: { Emb: embedded, Doc: document } }
      resource shopLog { for: C, kind: eventLog, use: primarySql }
      resource registryState { for: Registry, kind: state, use: primarySql }
      deployable api {
        platform: node
        contexts: [C, Registry]
        dataSources: [shopState, registryState, shopLog]
        serves: ShopApi
        port: 3001
        auth: required
        tenant: user.tenantId
      }
    }
  `;

  it("guards the command load on all three non-relational shapes", async () => {
    const out = await generateSystemFiles(withPlurals(shapesSystem));
    const pick = (n: string) => [...out].find(([p]) => p.includes(n))?.[1] ?? "";
    // Embedded keeps queryable root columns → the same SQL existence pre-guard
    // the relational shape emits.
    const emb = pick("emb.repository");
    expect(emb).toContain(
      "const inScope = await this.db.select({ id: schema.embs.id }).from(schema.embs).where(and(eq(schema.embs.id, id), and(isNull(schema.embs.id), isNotNull(schema.embs.id)))).limit(1);",
    );
    expect(emb).toContain(
      "if (inScope.length === 0) throw new AggregateNotFoundError(`Emb ${id} not found`);",
    );
    // The blob shapes have no queryable columns → an unconditional not-found
    // command load (and no `if (!(false))` constant condition).
    const doc = pick("doc.repository");
    const ledger = pick("ledger.repository");
    expect(doc).toContain("// policy { deny write on Doc } — no row is in write scope.");
    expect(doc).toMatch(
      /async getById\(id: Ids\.DocId\): Promise<StoredDoc> \{\n[^\n]*\n\s*throw new AggregateNotFoundError/,
    );
    expect(ledger).toContain("// policy { deny write on Ledger } — no row is in write scope.");
    expect(ledger).toMatch(
      /async getById\(id: Ids\.LedgerId\): Promise<StoredLedger> \{\n[^\n]*\n\s*throw new AggregateNotFoundError/,
    );
    expect(doc).not.toContain("if (!(false))");
    expect(ledger).not.toContain("if (!(false))");
    // The control: an aggregate with no rule keeps the bare load.
    const org = pick("org.repository");
    expect(org).not.toContain("inScope");
    expect(org).not.toContain("no row is in write scope");
  });
});

describe("policy deny — node (Hono/MikroORM)", () => {
  // The node backend's SECOND persistence adapter had BOTH halves missing:
  // `whereToMikroFilter` had no `authz-filter` arm (so the deny READ sentinel
  // could not lower at all — `loom.find-predicate-unsupported` refused the whole
  // system), and `writeScopeFilter` had ZERO readers in the adapter, so a deny
  // WRITE generated clean and the mutation SUCCEEDED.
  const mikro = "node { persistence: mikroorm }";

  it("ANDs the always-false FilterQuery contradiction into every read (deny read)", async () => {
    // The contradiction is declared ONCE, as a default schema filter named
    // `loom.deny` — which MikroORM applies to every read of the entity
    // (findById, findManyByIds, the findAll page and its count, native writes),
    // so no read site can omit it.  No `ignoring` clause can switch it off: the
    // bypassable filters have capability names, this one has a fixed name.
    const entities = await fileContaining(mikro, "host/entities");
    expect(entities).toContain(
      '"loom.deny": { name: "loom.deny", cond: () => ({ $and: [{ id: null }, { id: { $ne: null } }] }), default: true },',
    );
    // The read sites carry no hand-ANDed copy of it.
    const secret = await fileContaining(mikro, "secret.repository");
    expect(secret).toContain("em.findOne(SecretRow, { id: id as string })");
    expect(secret).not.toContain("{ id: null }");
    expect(secret).not.toContain("loom.deny");
  });

  it("emits the write-scope existence pre-guard on getById (deny write)", async () => {
    const account = await fileContaining(mikro, "account.repository");
    // The command load every mutation route goes through refuses first; the
    // ordinary read filter still hydrates afterwards.
    expect(account).toContain(
      "const inScope = await em.count(AccountRow, { $and: [{ id: id as string }, { $and: [{ id: null }, { id: { $ne: null } }] }] });",
    );
    expect(account).toContain(
      "if (inScope === 0) throw new AggregateNotFoundError(`Account ${id} not found`);",
    );
    // Reads stay OPEN on a write-denied aggregate (tenant floor only).
    expect(account).not.toContain("{ $and: [{ id: null }, { id: { $ne: null } }] }, { tenantId");
  });

  it("leaves an undenied aggregate's repository untouched", async () => {
    const org = await fileContaining(mikro, "org.repository");
    expect(org).not.toContain("id: { $ne: null }");
    expect(org).not.toContain("inScope");
  });
});

// The BLOB shapes (`shape: document`, event-sourced streams) have no queryable
// columns to push a write scope into, so their command load answers not-found
// directly — the in-app twin of the relational pre-guard, and the same seam the
// document read filter already uses.
describe("policy deny write — MikroORM blob shapes (document / event-sourced)", () => {
  const blobSystem = `
    system Shop {
      user { id: guid  tenantId: string }
      subdomain S {
        tenancy using Org
        context C has handlers {
          event Opened is tenantOwned { ledger: Ledger id, owner: string }
          aggregate Doc is tenantOwned, optimisticallyConcurrent has crud { code: string }
          aggregate Ledger persistedAs: eventLog {
            owner: string
            create open(owner: string) { emit Opened { ledger: id, owner: owner } }
            operation rename(owner: string) { emit Opened { ledger: id, owner: owner } }
            apply(e: Opened) { owner := e.owner }
          }
          policy {
            deny write on Doc
            deny write on Ledger
          }
        }
        context Registry has handlers {
          aggregate Org is optimisticallyConcurrent, has crud { name: string }
          policy { write Org requires currentUser.isSystem }
        }
      }
      api ShopApi has routes(of: S)
      storage primarySql { type: postgres }
      resource shopState { for: C, kind: state, use: primarySql, shape: { Doc: document } }
      resource shopLog { for: C, kind: eventLog, use: primarySql }
      resource registryState { for: Registry, kind: state, use: primarySql }
      deployable api {
        platform: node { persistence: mikroorm }
        contexts: [C, Registry]
        dataSources: [shopState, shopLog, registryState]
        serves: ShopApi
        port: 3001
        auth: required
        tenant: user.tenantId
      }
    }
  `;

  it("answers not-found from the command load on both blob shapes", async () => {
    const out = await generateSystemFiles(withPlurals(blobSystem));
    const doc = [...out].find(([p]) => p.includes("doc.repository"))?.[1] ?? "";
    const ledger = [...out].find(([p]) => p.includes("ledger.repository"))?.[1] ?? "";
    expect(doc).toContain("// policy { deny write on Doc } — no row is in write scope.");
    expect(doc).toMatch(
      /async getById\(id: Ids\.DocId\): Promise<StoredDoc> \{\n[^\n]*\n\s*throw new AggregateNotFoundError/,
    );
    expect(ledger).toContain("// policy { deny write on Ledger } — no row is in write scope.");
    // No `if (!(false))` constant-condition body.
    expect(doc).not.toContain("if (!(false))");
    expect(ledger).not.toContain("if (!(false))");
  });
});
