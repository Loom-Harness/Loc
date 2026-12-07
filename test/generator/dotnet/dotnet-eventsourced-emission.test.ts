import { describe, expect, it } from "vitest";
import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// .NET (EF Core) event-sourcing emission (`persistedAs: eventLog`, A2.2b).
//
// The .NET counterpart of the Hono event store: an event-sourced aggregate
// persists to an append-only `<agg>_events` table (an EF `<Agg>EventRecord`
// entity, no state table); appliers fold the stream via `_Apply` /
// `_FromEvents`; `emit` records-and-applies; `create` builds an empty shell
// + runs its emit-only body.  The `dotnet build /warnaserror` gate lives in
// test/e2e/generated-dotnet-build.test.ts.
// ---------------------------------------------------------------------------

const SRC = `
context Accounts {
  event Opened { account: Account id, owner: string }
  event Deposited { account: Account id, amount: int }
  event Withdrawn { account: Account id, amount: int }

  aggregate Account persistedAs: eventLog {
    owner: string
    balance: int

    create open(owner: string) {
      emit Opened { account: id, owner: owner }
    }
    operation deposit(amount: int) {
      precondition amount > 0
      emit Deposited { account: id, amount: amount }
    }
    operation withdraw(amount: int) {
      precondition amount > 0
      precondition balance >= amount
      emit Withdrawn { account: id, amount: amount }
    }

    apply(e: Opened) { owner := e.owner  balance := 0 }
    apply(e: Deposited) { balance := balance + e.amount }
    apply(e: Withdrawn) { balance := balance - e.amount }
  }

  repository Accounts for Account { }
}
`;

// Event-sourced storage is a HOSTED capability — a context no
// event-sourcing-capable deployable hosts is refused with
// `loom.event-sourcing-backend-unsupported` — so the fixture carries the
// `kind: eventLog` resource + deployable it implies and emits through the
// orchestrator.  The map is re-keyed to drop the deployable directory, so every
// assertion below reads a project-relative path.
async function generate(): Promise<Map<string, string>> {
  const files = await generateSystemFiles(`
    system Banking {
      subdomain S {
        ${SRC}
      }
      storage pg { type: postgres }
      resource accountsLog { for: Accounts, kind: eventLog, use: pg }
      deployable api {
        platform: dotnet
        contexts: [Accounts]
        dataSources: [accountsLog]
        port: 5000
      }
    }
  `);
  return new Map([...files].map(([k, v]) => [k.replace(/^api\//, ""), v]));
}

describe(".NET event-sourcing emission (persistedAs: eventLog)", () => {
  it("emits the shared EventRecord POCO + per-context event-log config (no normalised entity config)", async () => {
    const files = await generate();
    const _keys = [...files.keys()];
    // ONE shared POCO + ONE per-context config (the `<agg>_events` tables
    // collapsed into the per-context `<ctx>_events` log, event-log-architecture.md).
    expect(dotnetHas(files, "Infrastructure/Persistence/Events/AccountsEventRecord.cs")).toBe(true);
    expect(
      dotnetHas(
        files,
        "Infrastructure/Persistence/Configurations/AccountsEventRecordConfiguration.cs",
      ),
    ).toBe(true);
    // No per-aggregate record entity / config any more.
    expect(dotnetHas(files, "Infrastructure/Persistence/Events/AccountEventRecord.cs")).toBe(false);
    expect(
      dotnetHas(
        files,
        "Infrastructure/Persistence/Configurations/AccountEventRecordConfiguration.cs",
      ),
    ).toBe(false);
    // No normalised entity configuration for the event-sourced aggregate.
    expect(
      dotnetHas(files, "Infrastructure/Persistence/Configurations/AccountConfiguration.cs"),
    ).toBe(false);

    const cfg = dotnetFile(
      files,
      "Infrastructure/Persistence/Configurations/AccountsEventRecordConfiguration.cs",
    )!;
    // Schema-qualified now that the context is HOSTED on a deployable: a
    // context inside a `system` owns a Postgres schema, so the log lands at
    // `accounts.accounts_events` — the same shape
    // `dotnet-multi-context-eventlog-naming.test.ts` pins.  The unqualified
    // `ToTable("accounts_events")` this line used to assert was the LOOSE
    // top-level context's emission, which no user can reach: `ddd parse`
    // refuses that model with `loom.event-sourcing-backend-unsupported`.
    expect(cfg).toContain('builder.ToTable("accounts_events", "accounts");');
    expect(cfg).toContain("builder.HasKey(x => new { x.StreamType, x.StreamId, x.Version });");
    expect(cfg).toContain('builder.Property(x => x.StreamType).HasColumnName("stream_type");');
    expect(cfg).toContain('builder.Property(x => x.StreamId).HasColumnName("stream_id");');
    // `seq` is the DB-assigned context-global cursor — EF reads it, never writes it.
    expect(cfg).toContain(
      'builder.Property(x => x.Seq).HasColumnName("seq").ValueGeneratedOnAdd();',
    );
    expect(cfg).toContain(
      'builder.Property(x => x.Data).HasColumnName("data").HasColumnType("jsonb");',
    );

    const poco = dotnetFile(files, "Infrastructure/Persistence/Events/AccountsEventRecord.cs")!;
    expect(poco).toContain("public sealed class AccountsEventRecord");
    expect(poco).toContain("public string StreamType { get; set; }");
    expect(poco).toContain("public long Seq { get; set; }");
  });

  it("renders appliers as a _Apply dispatch + _FromEvents rehydrator on the aggregate", async () => {
    const domain = dotnetFile(await generate(), "Domain/Accounts/Account.cs")!;
    expect(domain).toContain("private void _ApplyOpened(Opened e)");
    expect(domain).toContain("private void _Apply(IDomainEvent ev)");
    expect(domain).toContain("case Deposited e: _ApplyDeposited(e); break;");
    expect(domain).toContain(
      "public static Account _FromEvents(AccountId id, IReadOnlyList<IDomainEvent> events)",
    );
    expect(domain).toContain("foreach (var ev in events) e._Apply(ev);");
  });

  it("makes a command emit record-and-apply, and create run an emit-only _Init", async () => {
    const domain = dotnetFile(await generate(), "Domain/Accounts/Account.cs")!;
    // deposit body: record AND fold.
    expect(domain).toContain(
      "{ var __ev = new Deposited(Account: this.Id, Amount: amount); _domainEvents.Add(__ev); _Apply(__ev); }",
    );
    // create: empty shell + _Init (the create action's params), not a state writer.
    expect(domain).toContain("public static Account Create(string owner)");
    expect(domain).toContain("e._Init(owner);");
    expect(domain).toContain("private void _Init(string owner)");
  });

  it("emits the event-store repository (fold on load, append on save)", async () => {
    const repo = dotnetFile(await generate(), "Infrastructure/Repositories/AccountRepository.cs")!;
    expect(repo).toContain("Account._FromEvents(id, __rows.Select(RowToEvent).ToList());");
    expect(repo).toContain("var __pending = aggregate.PullEvents();");
    // Append to the shared per-context log, stamped + scoped by stream_type
    // (the correctness trap — a sibling stream sharing the table must never fold in).
    expect(repo).toContain("var __rec = new AccountsEventRecord");
    expect(repo).toContain("_db.AccountsEvents.Add(__rec);");
    // Expected-version append (M-T6.98): continue from the folded version, and
    // detach the written rows so a stale handle's same-key append reaches the
    // database key (409) instead of failing in EF's identity map (500).
    expect(repo).toContain("var __version = aggregate._StreamVersion;");
    expect(repo).toContain("aggregate._StreamVersion = __version;");
    expect(repo).toContain("_db.Entry(__rec).State = EntityState.Detached;");
    expect(repo).toContain('StreamType = "Account",');
    expect(repo).toContain('e.StreamType == "Account"');
    expect(repo).toContain('"Opened" => System.Text.Json.JsonSerializer.Deserialize<Opened>');
    // The DbContext exposes the ONE shared event-log DbSet.
    const ctx = dotnetFile(await generate(), "Infrastructure/Persistence/AppDbContext.cs")!;
    expect(ctx).toContain("DbSet<AccountsEventRecord> AccountsEvents");
  });

  it("binds the create command to the create action's params (not the field set)", async () => {
    const files = await generate();
    const req = dotnetFile(files, "Application/Accounts/Requests/AccountRequests.cs")!;
    // CreateAccountRequest carries owner (the create param), not balance (a field).
    expect(req).toContain("CreateAccountRequest");
    expect(req).toContain("Owner");
    expect(req).not.toMatch(/CreateAccountRequest\([^)]*Balance/);
    const handler = dotnetFile(files, "Application/Accounts/Commands/CreateAccountHandler.cs")!;
    // NAMED argument: the factory trails its defaultable parameters (CS1737),
    // so its signature order no longer matches the declared field order and the
    // handler names each one.  The assertion's point is unchanged — the command
    // binds `owner` (the create param) and nothing else.
    expect(handler).toContain("Account.Create(owner: command.Owner)");
  });
});
