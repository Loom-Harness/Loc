import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Principal (tenancy) capability filter on the vanilla (plain Ecto) foundation
// — DEBT-01 elixir-vanilla slice.
//
// `filter this.tenantId == currentUser.tenantId` AND-s a PRINCIPAL predicate
// into every read.  Plain Ecto has no ambient actor, so `current_user` is
// threaded from `conn.assigns` (the Auth plug) through the read seam and pinned
// in the Ecto `where:` as `^(current_user && current_user.tenant_id)` — a nil
// actor pins to `nil` (Ecto binds `= NULL` → no rows: fail-closed, never a
// cross-tenant leak), mirroring Ash's `actor: nil`.
//
// Only PRINCIPAL aggregates gain the threaded `current_user` parameter; a
// non-principal aggregate stays byte-identical (covered by the sibling
// vanilla-capability-filter test).
// ---------------------------------------------------------------------------

const SOURCE = `
system TenancyShop {
  user { id: string  tenantId: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") }
    claims: { tenantId: "tenant_id" }
  }
  subdomain Core {
    context Ledger with scaffoldPaged(of: AccountsByMinBalance) {
      aggregate Account {
        tenantId: string
        balance: int
        filter this.tenantId == currentUser.tenantId
      }
      repository Accounts for Account { }
      criterion AccountsByMinBalance(min: int) of Account = this.balance >= min
      retrieval RichAccounts(min: int) of Account { where: balance >= min  sort: [balance desc] }
    }
  }
  storage pg { type: postgres }
  resource ledgerState { for: Ledger, kind: state, use: pg }
  api LedgerApi with scaffoldPagedApi(of: AccountsByMinBalance) from Core
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Ledger]
    serves: LedgerApi
    dataSources: [ledgerState]
    port: 4000
    auth: required
  }
}
`;

const PIN = "^(current_user && current_user.tenant_id)";

async function gen(): Promise<Map<string, string>> {
  return generateSystemFiles(SOURCE);
}

function file(files: Map<string, string>, suffix: string): string {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

describe("vanilla tenancy — principal filter threaded + pinned", () => {
  it("threads current_user into repository list/find_by_id/find and pins the predicate", async () => {
    const repo = file(await gen(), "/ledger/account_repository.ex");
    expect(repo).toContain(
      'def list(page \\\\ 1, page_size \\\\ 20, sort \\\\ "id", dir \\\\ "asc", current_user \\\\ nil) do',
    );
    expect(repo).toContain("RepoRecords.all(current_user: current_user)");
    expect(repo).toContain("def find_by_id(id, current_user \\\\ nil) when is_binary(id) do");
    expect(repo).toContain(
      "RepoRecords.one(from(record in Api.Ledger.Account.base_query(), where: record.id == ^id), current_user: current_user)",
    );
    // A criterion's find carries the actor too.
    expect(repo).toContain(
      'def find_all_by_accounts_by_min_balance(min, page \\\\ 1, page_size \\\\ 20, sort \\\\ "id", dir \\\\ "asc", current_user \\\\ nil) do',
    );
    expect(repo).toContain("Repo.aggregate(query, :count, current_user: current_user)");
    // No read spells the tenant predicate: the schema hosts it, unskippable.
    expect(repo).not.toContain("tenant_id ==");
    const schema = file(await gen(), "/ledger/account.ex");
    expect(schema).toContain("def __filters__, do: [{:scope_filter, true}]");
    expect(schema).toContain(`do: Ecto.Query.where(query, [record], record.tenant_id == ${PIN})`);
  });

  it("carries the actor through the context defdelegates", async () => {
    const ctx = file(await gen(), "/lib/api/ledger.ex");
    expect(ctx).toContain(
      'defdelegate list_accounts(page \\\\ 1, page_size \\\\ 20, sort \\\\ "id", dir \\\\ "asc", current_user \\\\ nil)',
    );
    expect(ctx).toContain("defdelegate get_account(id, current_user \\\\ nil)");
    expect(ctx).toContain(
      'defdelegate find_all_by_accounts_by_min_balance_account(min, page \\\\ 1, page_size \\\\ 20, sort \\\\ "id", dir \\\\ "asc", current_user \\\\ nil)',
    );
  });

  it("extracts conn.assigns.current_user in the controller and passes it to reads", async () => {
    const ctrl = file(await gen(), "/account_controller.ex");
    expect(ctrl).toContain("current_user = Map.get(conn.assigns, :current_user)");
    // The paging controls are bound by `with` clauses ahead of the read (audit
    // A16 — an out-of-range window 422s instead of being clamped), so the call
    // takes the BOUND values; `current_user` still rides last.
    expect(ctrl).toContain('{:ok, page_arg} <- page_param(params, "page", 1, 1000000)');
    expect(ctrl).toContain(
      'Ledger.list_accounts(page_arg, page_size_arg, Map.get(params, "sort", "id"), Map.get(params, "dir", "asc"), current_user)',
    );
    expect(ctrl).toContain("Ledger.get_account(id, current_user)");
  });

  it("hands the actor from opts to the Repo in the retrieval", async () => {
    const ret = file(await gen(), "/ledger/retrievals/rich_accounts.ex");
    // The retrieval's own predicate over the target's `base_query/0`; the
    // principal filter is `Repo.prepare_query/3`'s, fed the caller's actor.
    expect(ret).toContain(
      "query = from(record in Api.Ledger.Account.base_query(), where: record.balance >= ^min)",
    );
    expect(ret).toContain("current_user: opts[:current_user]");
    expect(ret).not.toContain("tenant_id ==");
  });

  it("emits the Auth plug and splices it into the :api router pipeline", async () => {
    const files = await gen();
    // The plug that populates conn.assigns.current_user from the JWT.
    const plug = file(files, "/api_web/platform/auth.ex");
    expect(plug).toContain("assign(conn, :current_user, user)");
    expect(plug).toContain('tenant_id: get_claim(claims, "tenant_id")');
    const router = file(files, "/api_web/router.ex");
    expect(router).toContain("plug ApiWeb.Platform.Auth");
    expect(router).toContain('get "/me", Platform.AuthController, :me');
  });
});

// ---------------------------------------------------------------------------
// DEBT-02 Slice A — a PRINCIPAL-referencing (tenancy) capability filter on a
// `shape: embedded` aggregate (vanilla Ecto).  The embedded root scalars are
// real columns, so the principal predicate reuses the relational-principal
// path: `record.tenant_id == ^(current_user && current_user.tenant_id)` threaded
// through every read, with `current_user` from `conn.assigns` (the Auth plug).
// Previously gated by `loom.context-filter-no-principal`.
// ---------------------------------------------------------------------------

const EMBEDDED_SOURCE = `
system EmbTenancy {
  user { id: string  tenantId: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") }
    claims: { tenantId: "tenant_id" }
  }
  subdomain D {
    context Shop with scaffoldPaged(of: OrdersByCode) {
      aggregate Order shape: embedded {
        tenantId: string
        code: string
        filter this.tenantId == currentUser.tenantId
        contains items: Item[]
        entity Item { sku: string }
        operation addItem(sku: string) { items += Item { sku: sku } }
      }
      repository Orders for Order { }
      criterion OrdersByCode(code: string) of Order = this.code == code
    }
  }
  api A with scaffoldPagedApi(of: OrdersByCode) from D
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Shop]
    serves: A
    dataSources: [st]
    port: 4000
    auth: required
  }
}
`;

describe("vanilla embedded principal (tenancy) capability filter (DEBT-02 Slice A)", () => {
  it("threads current_user into the embedded repository reads and pins the predicate", async () => {
    const repo = file(await generateSystemFiles(EMBEDDED_SOURCE), "/shop/order_repository.ex");
    // `shape: embedded` keeps the bare `list` (M-T2.6 pages only plain
    // single-table relational aggregates), so no page/pageSize/sort/dir args —
    // just the threaded principal.
    expect(repo).toContain("def list(current_user \\\\ nil) do");
    expect(repo).toContain("RepoRecords.all(current_user: current_user)");
    expect(repo).toContain("where: record.id == ^id), current_user: current_user)");
    // A criterion's find carries the actor too.
    expect(repo).toContain(
      'def find_all_by_orders_by_code(code, page \\\\ 1, page_size \\\\ 20, sort \\\\ "id", dir \\\\ "asc", current_user \\\\ nil) do',
    );
    expect(repo).not.toContain("tenant_id ==");
    const schema = file(await generateSystemFiles(EMBEDDED_SOURCE), "/shop/order.ex");
    expect(schema).toContain(`record.tenant_id == ${PIN}`);
  });
});
