// Phase 2 of "criterion everywhere — full filter targeting".
//
// A non-principal `filter <expr>` capability (the soft-delete case,
// `filter !this.isDeleted`) must be AND-ed into EVERY root-table read in
// the generated Drizzle repository — unlike EF Core's global
// HasQueryFilter, Drizzle has no automatic filter, so each read site
// (findById, findManyByIds, every criterion read) carries the predicate
// explicitly.
// Half-applying it would be a soft-delete correctness hole.

import { describe, expect, it } from "vitest";
import { scopeFn } from "../../_helpers/drizzle-scope.js";
import { generateBackendFiles, generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  context Sales {
    aggregate Doc {
      subject: string
      isDeleted: bool
      filter not this.isDeleted
    }
    criterion DocsBySubject(s: string) of Doc = subject == s
    query ListBySubject { s: string }
    queryHandler ListBySubject(q: ListBySubject): Doc[] {
      let r = Doc.all(DocsBySubject(q.s))
      return r
    }
  }
`;

describe("typescript generator — capability filter (contextFilters)", () => {
  it("AND-s the non-principal filter into every root read site", async () => {
    const files = await generateBackendFiles(withPlurals(SRC), "node");
    const repo = files.get("sales/doc.repository.ts")!;
    expect(repo).toBeDefined();

    // Every root read calls the aggregate's generated scope helper …
    // findById: `eq(schema.docs.id, id)` AND-ed with the scope.
    expect(repo).toMatch(
      /findById[\s\S]*?\.where\(and\(eq\(schema\.docs\.id, id\), docScope\(\)\)\)/,
    );
    // findManyByIds: `inArray(...)` AND-ed with the scope.
    expect(repo).toMatch(
      /findManyByIds[\s\S]*?\.where\(and\(inArray\(schema\.docs\.id, ids\), docScope\(\)\)\)/,
    );
    // The criterion read: its own `where` AND-ed with the scope.
    expect(repo).toMatch(
      /findBySubject[\s\S]*?\.where\(and\(docsBySubjectCriterion\(s\), docScope\(\)\)\)/,
    );
    expect(repo).toContain(
      "const docsBySubjectCriterion = (s: string) => eq(schema.docs.subject, s);",
    );
    // … and the repository spells the predicate nowhere itself.
    expect(repo).not.toContain("not(eq(schema.docs.isDeleted, true))");
    expect(repo).toContain('import { docScope } from "./read-scopes";');
    // The predicate lives once, in the helper.
    const scope = scopeFn(files, "docScope");
    expect(scope).toContain("not(eq(schema.docs.isDeleted, true))");
    expect(files.get("sales/read-scopes.ts")).toMatch(
      /import \{[^}]*\bnot\b[^}]*\} from "drizzle-orm";/,
    );
  });

  it("a filter that is exactly one named criterion is inlined in the scope helper", async () => {
    // The scope helper (`<context>/read-scopes.ts`) is its own module, so it
    // cannot call a criterion fn that lives in a repository file: the criterion's
    // body is rendered into the helper, and the repository's criterion reads and
    // retrievals that consume the same criterion keep their module-level
    // predicate fn.
    const files = await generateBackendFiles(
      withPlurals(`
      context Sales {
        criterion NotDeleted of Doc = not this.isDeleted
        aggregate Doc {
          subject: string
          isDeleted: bool
          filter NotDeleted
        }
        criterion DocsBySubject(s: string) of Doc = subject == s
        query ListBySubject { s: string }
        queryHandler ListBySubject(q: ListBySubject): Doc[] {
          let r = Doc.all(DocsBySubject(q.s))
          return r
        }
      }
    `),
      "node",
    );
    const repo = files.get("sales/doc.repository.ts")!;
    // Every root read calls the scope helper (no re-inlined body at the use sites).
    expect(repo).toMatch(
      /findById[\s\S]*?\.where\(and\(eq\(schema\.docs\.id, id\), docScope\(\)\)\)/,
    );
    expect(repo).toMatch(
      /findBySubject[\s\S]*?\.where\(and\(docsBySubjectCriterion\(s\), docScope\(\)\)\)/,
    );
    expect(repo).not.toContain("not(eq(schema.docs.isDeleted, true))");
    // The criterion body appears exactly once: in the helper.
    expect(scopeFn(files, "docScope")).toContain("not(eq(schema.docs.isDeleted, true))");
  });

  it("AND-s the capability filter into criterion retrievals (run<Name>) — silent-leak regression", async () => {
    // A `retrieval` lowers to a `run<Name>` repo method.  Its own `where`
    // (a distinct criterion) must still carry the always-on capability
    // filter — omitting it leaked soft-deleted / other-tenant rows through
    // every retrieval (the one root read that forgot the predicate).
    const RETRIEVAL_SRC = `
system T {
  subdomain S {
    context Sales has handlers {
      criterion InCategory(c: string) of Doc = this.category == c
      aggregate Doc is optimisticallyConcurrent {
        subject: string
        category: string
        isDeleted: bool
        filter not this.isDeleted
      }
      retrieval ByCategory(c: string) of Doc {
        where InCategory(c)
        sort: [subject asc]
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: node, contexts: [Sales], resources: [st], serves: A, port: 4000 }
}`;
    const files = await generateSystemFiles(withPlurals(RETRIEVAL_SRC));
    const repo = files.get("d/sales/doc.repository.ts")!;
    expect(repo).toBeDefined();
    // findByCategory: its criterion `where` AND-ed with the aggregate's scope helper.
    expect(repo).toMatch(
      /findByCategory[\s\S]*?\.where\(and\(inCategoryCriterion\(c\), docScope\(\)\)\)/,
    );
    expect(scopeFn(files, "docScope")).toContain("not(eq(schema.docs.isDeleted, true))");
  });

  it("leaves a criterion retrieval bare when the aggregate has no filter", async () => {
    const NOFILTER_SRC = `
system T {
  subdomain S {
    context Sales has handlers {
      criterion InCategory(c: string) of Doc = this.category == c
      aggregate Doc is optimisticallyConcurrent {
        subject: string
        category: string
      }
      retrieval ByCategory(c: string) of Doc {
        where InCategory(c)
        sort: [subject asc]
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: node, contexts: [Sales], resources: [st], serves: A, port: 4000 }
}`;
    const repo = (await generateSystemFiles(withPlurals(NOFILTER_SRC))).get(
      "d/sales/doc.repository.ts",
    )!;
    // No capability filter → the retrieval keeps its bare criterion where.
    expect(repo).toMatch(/findByCategory[\s\S]*?\.where\(inCategoryCriterion\(c\)\)/);
    expect(repo).not.toContain("not(eq(schema.docs.isDeleted, true))");
  });

  it("emits no capability predicate when the aggregate has no filter", async () => {
    const files = await generateBackendFiles(
      withPlurals(`
      context Sales {
        aggregate Plain { subject: string }
        criterion PlainsBySubject(s: string) of Plain = subject == s
      }
    `),
      "node",
    );
    const repo = files.get("sales/plain.repository.ts")!;
    // Plain findById keeps the bare id predicate (no and-wrapping).
    expect(repo).toMatch(/findById[\s\S]*?\.where\(eq\(schema\.plains\.id, id\)\)/);
  });
});

// ---------------------------------------------------------------------------
// DEBT-01 — principal-referencing (tenancy) filter on the Hono/Drizzle backend.
// `filter this.tenantId == currentUser.tenantId` renders against the
// caller of the read (the analogue of EF Core's HasQueryFilter
// reading RequestContext.Current), so it AND-s into every root read with NO
// `currentUser` parameter threaded onto the read methods.
// ---------------------------------------------------------------------------

const PRINCIPAL_SRC = `
system Bank {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    context Ledger has handlers {
      aggregate Account is optimisticallyConcurrent {
        tenantId: string
        balance: int
        filter this.tenantId == currentUser.tenantId
      }
      criterion AccountsRich(min: int) of Account = balance >= min
    }
  }
  api LedgerApi has routes(of: Core)
  storage pg { type: postgres }
  resource ledgerState { for: Ledger, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ledger], resources: [ledgerState], serves: LedgerApi, auth: required, port: 4000 }
}
`;

describe("typescript generator — principal capability filter (DEBT-01)", () => {
  it("AND-s the tenancy predicate (for the repository's caller) into every root read", async () => {
    const files = await generateSystemFiles(withPlurals(PRINCIPAL_SRC));
    const repo = files.get("api/ledger/account.repository.ts")!;
    expect(repo).toBeDefined();

    // findById and findManyByIds both AND the aggregate's scope helper in.
    expect(repo).toContain(
      ".where(and(eq(schema.accounts.id, id), accountScope({ by: this.#work.caller })))",
    );
    expect(repo).toContain(
      ".where(and(inArray(schema.accounts.id, ids), accountScope({ by: this.#work.caller })))",
    );
    // The tenancy predicate renders against the caller the read names, inside the helper …
    expect(scopeFn(files, "accountScope")).toContain(
      "eq(schema.accounts.tenantId, whose(use).tenantId)",
    );
    // … handed in by the repository, so no read method takes a currentUser param.  The
    // helper's type requires that caller: a call without `by` fails the generated `tsc`.
    expect(files.get("api/ledger/read-scopes.ts")).toContain(
      "export function accountScope(use: ReadBy): SQL | undefined {",
    );
    expect(files.get("api/ledger/read-scopes.ts")).toMatch(/type ReadBy = \{[^}]*\bby: /);
    expect(repo).toContain("async findById(id: Ids.AccountId): Promise<LoadedAccount | null>");
  });

  it("asks for no caller when the filter is non-principal", async () => {
    const repo = (await generateBackendFiles(withPlurals(SRC), "node")).get(
      "sales/doc.repository.ts",
    )!;
    expect(repo).toContain("docScope()");
    expect(repo).not.toContain("docScope({ by:");
  });
});
