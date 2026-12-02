import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Python backend — event sourcing (plan S14, appliers A2).  Verified
// live against Postgres during the slice: create→Opened, ops append
// gap-free versions, state folds (100-30=70), overdraw precondition
// 400.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../e2e/fixtures/python-build/eventlog.ddd"),
  "utf8",
);

async function build() {
  return generateSystemFiles(FIXTURE);
}

describe("python event sourcing", () => {
  it("emits the single per-context event-log table instead of a state table", async () => {
    const files = await build();
    const schema = files.get("api/app/db/schema.py")!;
    // The single per-context log (event-log-architecture.md): `<ctx>_events`,
    // keyed by (stream_type, stream_id, version), shared by every ES stream.
    expect(schema).toContain("class AccountsEventRow(Base):");
    expect(schema).toContain('    __tablename__ = "accounts_events"');
    expect(schema).toContain('PrimaryKeyConstraint("stream_type", "stream_id", "version")');
    // seq — context-global monotonic cursor (bigserial), DB-assigned.
    expect(schema).toContain(
      "    seq: Mapped[int] = mapped_column(BigInteger, Identity(), unique=True)",
    );
    expect(schema).toContain("    stream_type: Mapped[str] = mapped_column(Text)");
    // stream_id is TEXT in the shared DDL (Drizzle parity).
    expect(schema).toContain("    stream_id: Mapped[str] = mapped_column(Text)");
    // No per-aggregate stream table, no state table.
    expect(schema).not.toContain("class AccountEventRow");
    expect(schema).not.toContain("class AccountRow");
  });

  it("the aggregate folds: per-event appliers, _apply dispatch, _from_events, ES create", async () => {
    const files = await build();
    const acct = files.get("api/app/domain/account.py")!;
    expect(acct).toContain("def _apply_opened(self, e: Opened) -> None:");
    expect(acct).toContain("def _apply(self, ev: DomainEvent) -> None:");
    expect(acct).toContain("if isinstance(ev, Opened):");
    expect(acct).toContain(
      'def _from_events(cls, id: AccountId, events: list[DomainEvent]) -> "Account":',
    );
    // ES create: empty shell + emit-only _init that records AND folds.
    expect(acct).toContain('def create(cls, *, owner: str) -> "Account":');
    expect(acct).toContain("inst._init(owner)");
    expect(acct).toContain("self._events.append(__ev_opened)");
    expect(acct).toContain("self._apply(__ev_opened)");
  });

  it("the repository folds on load and appends gap-free versions on save", async () => {
    const files = await build();
    const repo = files.get("api/app/db/repositories/account_repository.py")!;
    expect(repo).toContain(
      "return Account._from_events(id, [self._row_to_event(row) for row in rows])",
    );
    // Expected-version append (M-T6.98): continue from the folded version.
    expect(repo).toContain("version = aggregate._stream_version");
    expect(repo).toContain("aggregate._stream_version = version");
    expect(repo).not.toContain("func.max");
    // Reads filter, and appends stamp, this aggregate's stream_type — two
    // aggregates sharing the per-context log must each fold only their own.
    expect(repo).toContain('AccountsEventRow.stream_type == "Account"');
    expect(repo).toContain('stream_type="Account",');
    expect(repo).toContain("version += 1");
    expect(repo).toContain("type=type(ev).type,");
    // Wire round-trip dispatchers.
    expect(repo).toContain('if row.type == "Opened":');
    expect(repo).toContain("def _event_to_data(self, ev: DomainEvent) -> dict[str, object]:");
  });

  // A criterion read over an event-sourced aggregate: the handler calls
  // `run_find_all_by_accounts_by_owner` whatever the saving shape, so the
  // event-store repository must define it — filtering the folded aggregates in
  // memory, since a stream has no state columns.
  it("a criterion read's repository method filters the folded aggregates", async () => {
    const files = await generateSystemFiles(
      FIXTURE.replace(
        /(criterion AccountsByOwner\(owner: string\) of Account = this\.owner == owner)/,
        `$1
      queryHandler GetByOwner(owner: string): Account {
        if let a = Accounts.find(AccountsByOwner(owner)) {
          return a
        } else {
          notFound
        }
      }`,
      ),
    );
    expect(files.get("api/app/application/get_by_owner.py")).toContain(
      "await accounts.run_find_all_by_accounts_by_owner(owner, limit=1)",
    );
    const repo = files.get("api/app/db/repositories/account_repository.py")!;
    expect(repo).toContain("    async def run_find_all_by_accounts_by_owner(self, owner: str");
    expect(repo).toContain("result = [x for x in items if (x.owner == owner)]");
  });

  it("the create route takes the create ACTION's params", async () => {
    const files = await build();
    const routes = files.get("api/app/http/account_routes.py")!;
    expect(routes).toContain("class CreateAccountRequest(BaseModel):");
    expect(routes).toContain("    owner: str");
    // `api LedgerApi from Core` binds POST /accounts to the scaffolded handler
    // named for the create action (`open`), which takes the action's params.
    const api = files.get("api/app/http/ledger_api_routes.py")!;
    expect(api).toContain(
      "result = await dispatch_open_account_command(session, OpenAccountCommand(owner=body.owner))",
    );
    const handler = files.get("api/app/application/open_account.py")!;
    expect(handler).toContain(
      "async def open_account(session: AsyncSession, owner: str) -> AccountId:",
    );
    expect(handler).toContain("o = Account.create(owner=owner)");
  });
});
