// dapper — full-parity PersistenceAdapter for dotnet (D-REALIZATION-AXES Phase
// 5c; drained to EF-Core parity in M-T6.9).  `persistence: dapper` emits an
// Npgsql/Dapper Infrastructure (repository, DbSchema, connection wiring, deps)
// reusing the persistence-agnostic Domain layer; the validator now gates only
// genuinely-impossible shapes.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { dapperPersistenceAdapter } from "../../src/generator/dotnet/adapters/dapper-persistence.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { adaptersFor } from "../../src/platform/resolve-adapters.js";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { diagText } from "../_helpers/diagnostics.js";
import { dotnetFile, dotnetHas } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseHelper } from "../_helpers/versioned.js";

/** The Dapper deployable's DDL, as the assertions below read it: every
 *  `Migrations/*.cs` statement (Dapper applies the shared migration chain —
 *  M-T2.17), verbatim escaping undone, identifiers unquoted and
 *  schema-unqualified, lowercased. */
function dapperDdl(files: Map<string, string>, dir = "api"): string {
  return [...files.entries()]
    .filter(([p]) => p.startsWith(`${dir}/`) && /\/Migrations\//.test(p) && p.endsWith(".cs"))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, c]) => [...c.matchAll(/^ {12}@"((?:[^"]|"")*)",$/gm)].map((m) => m[1]).join("\n"))
    .join("\n")
    .replace(/""/g, '"')
    .replace(/"[a-z_0-9]+"\./g, "")
    .replace(/"/g, "")
    .toLowerCase();
}

/** Lower + enrich + run BOTH the Langium parse diagnostics and the IR-level
 *  validator (where `loom.dapper-unsupported` lives), then emit. */
async function emit(src: string): Promise<{ files: Map<string, string>; errors: string[] }> {
  const services = createDddServices(NodeFileSystem);
  const doc = await parseHelper(services.Ddd)(src, { validation: true });
  const parseErrors = (doc.diagnostics ?? []).filter((d) => d.severity === 1).map(diagText);
  const loom = enrichLoomModel(lowerModel(doc.parseResult.value as Model));
  const irErrors = validateLoomModel(loom)
    .filter((d) => d.severity === "error")
    .map(diagText);
  const errors = [...parseErrors, ...irErrors];
  if (errors.length > 0) return { files: new Map(), errors };
  return { files: await generateSystemFiles(src), errors };
}

const sys = (deployable: string, body = "") => `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      enum Status { Draft, Confirmed }
      valueObject Cost { amount: int  currency: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        status:   Status
        total:    Cost
        note:     string?
        ${body}
      }
      criterion ByCustomer(customer: string) of Order = this.customer == customer
      query OrderByCustomer { customer: string }
      queryHandler OrderByCustomer(q: OrderByCustomer): Order {
        if let x = Order.find(ByCustomer(q.customer)) { return x } else { notFound "not_found" }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: ${deployable} }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Order { plural: Orders } }
`;

describe("dapper persistence adapter — dotnet (Phase 5c)", () => {
  it("is registered as a real persistence adapter", () => {
    expect(adaptersFor("dotnet")!.persistence.dapper).toBe(dapperPersistenceAdapter);
    expect(dapperPersistenceAdapter.name).toBe("dapper");
    // This test used to also pin `supportedShapes` to ["relational"].  That
    // was FALSE from M-T6.9 onward — dapper emits document (`data jsonb`) and
    // embedded shapes — and stayed green for the whole time it was wrong,
    // because the assertion compared the declaration to itself.  The field is
    // gone; the shapes a backend can emit are gated by PLATFORM, via
    // `PLATFORM_SAVING_SHAPES`.  Real dapper emission is covered below and by
    // `corpus-dotnet-dapper-build.test.ts`.
  });

  it("emits a Dapper Infrastructure instead of EF Core", async () => {
    const { files, errors } = await emit(sys("dapper"));
    expect(errors).toEqual([]);
    // Dapper schema bootstrap replaces the EF DbContext + migrations.
    expect(dotnetHas(files, "api/Infrastructure/Persistence/DbSchema.cs")).toBe(true);
    expect(dotnetHas(files, "api/Infrastructure/Persistence/AppDbContext.cs")).toBe(false);
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    expect(repo).toContain("private readonly NpgsqlDataSource _db;");
    expect(repo).toContain("Order.Restore(new Order.State"); // hydration seam
    expect(repo).toContain("ON CONFLICT (id) DO UPDATE SET"); // upsert
    expect(repo).toContain("WHERE (customer = @customer)"); // find → SQL
    expect(repo).not.toContain("AppDbContext"); // no EF
    // Optimistic concurrency (versioned default-on): the guarded upsert seeds
    // version 1 on INSERT, bumps version = version + 1 on conflict, and CASes
    // the conflict branch on the expected version (client `If-Match`, else the
    // loaded aggregate's own version, read ambiently exactly as the EF path).
    expect(repo).toContain("var requiredVersion = expectedVersion ?? order.RowVersion;");
    expect(repo).toContain(
      "VALUES (@id, @customer, @status, @total_amount, @total_currency, @note, 1) ON CONFLICT (id) DO UPDATE SET customer = excluded.customer, status = excluded.status, total_amount = excluded.total_amount, total_currency = excluded.total_currency, note = excluded.note, row_version = orders.row_version + 1 WHERE orders.row_version = @ExpectedVersion",
    );
    // No returned row ⇒ the CAS failed (stale write / stale precondition) ⇒
    // throw the persistence-neutral conflict exception (→ 409); otherwise the
    // stored version is carried back onto the aggregate, as EF's tracker does.
    expect(repo).toContain("WHERE orders.row_version = @ExpectedVersion RETURNING row_version");
    expect(repo).toContain(
      'if (writtenVersion is null) throw new ConcurrencyConflictException("Order", order.Id.Value);',
    );
    expect(repo).toContain(
      'typeof(Order).GetProperty("RowVersion")!.DeclaringType!.GetProperty("RowVersion")!.SetValue(order, writtenVersion.Value);',
    );
    // The persistence-neutral exception is emitted into Domain.Common (Dapper
    // only — EF keys its 409 arm on DbUpdateConcurrencyException).
    expect(dotnetFile(files, "api/Domain/Common/DomainException.cs")!).toContain(
      "public sealed class ConcurrencyConflictException : Exception",
    );
    // The exception filter maps it to the same 409 (status + Problem shape) the
    // EF arm produces — only the caught type differs.
    const filter = dotnetFile(files, "api/Api/DomainExceptionFilter.cs")!;
    expect(filter).toContain("if (context.Exception is ConcurrencyConflictException)");
    expect(filter).not.toContain("DbUpdateConcurrencyException"); // no EF type on the dapper path
    // schema DDL + Npgsql/Dapper deps + connection wiring.
    expect(dapperDdl(files)).toContain("create table orders");
    expect(dotnetFile(files, "api/Api.csproj")).toContain('Include="Dapper"');
    expect(dotnetFile(files, "api/Api.csproj")).not.toContain("EntityFrameworkCore");
    expect(dotnetFile(files, "api/Program.cs")).toContain("DbSchema.EnsureAsync");
  });

  it("the efcore default is unchanged (EF DbContext, no DbSchema)", async () => {
    const { files, errors } = await emit(sys("efcore"));
    expect(errors).toEqual([]);
    expect(dotnetHas(files, "api/Infrastructure/Persistence/AppDbContext.cs")).toBe(true);
    expect(dotnetHas(files, "api/Infrastructure/Persistence/DbSchema.cs")).toBe(false);
    // The persistence-neutral ConcurrencyConflictException is Dapper-only — the
    // EF path keys its 409 arm on DbUpdateConcurrencyException, so Domain.Common
    // stays byte-identical (no new exception class).
    expect(dotnetFile(files, "api/Domain/Common/DomainException.cs")!).not.toContain(
      "ConcurrencyConflictException",
    );
    expect(dotnetFile(files, "api/Api/DomainExceptionFilter.cs")!).toContain(
      "DbUpdateConcurrencyException",
    );
  });

  // Event sourcing (appliers, Dapper edition): a `persistence: dapper` deployable
  // accepts a `persistedAs: eventLog` aggregate and emits the raw-Npgsql event
  // store + the `<agg>_events` DbSchema table, reusing the domain fold + CQRS.
  const esSys = `
system D {
  subdomain S {
    context O has handlers {
      event Opened is tenantOwned { account: Account id, owner: string }
      aggregate Account persistedAs: eventLog {
        owner: string
        create open(owner: string) { emit Opened { account: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: eventLog, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  port: 8080   serves: none
}
}
language Domain { term Account { plural: Accounts } }
`;

  it("accepts persistedAs: eventLog and emits the Dapper event store", async () => {
    const { files, errors } = await emit(esSys);
    expect(errors).toEqual([]);
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/AccountRepository.cs")!,
    );
    expect(repo).toContain("Account.FromEvents(id, rows.Select(RowToEvent).ToList());");
    // The aggregate's stream lives in the single per-context event log
    // `<ctx>_events` (context `O`), discriminated by `stream_type`
    // (event-log-architecture.md).
    expect(repo).toContain(
      "INSERT INTO o_events (stream_type, stream_id, version, type, data, occurred_at)",
    );
    // Reconstruction scopes to this aggregate's stream_type — the correctness
    // guard now that streams share one table.
    expect(repo).toContain("WHERE stream_type = @st AND stream_id = @sid");
    expect(repo).toContain('"Opened" => System.Text.Json.JsonSerializer.Deserialize<Opened>');
    // The per-context event table ships in the self-applied schema.
    expect(dapperDdl(files)).toContain("create table o_events");
  });

  // Wave 4: an event-sourced aggregate that ALSO declares `contains` parts is
  // no longer rejected.  Its parts fold in-memory from the event stream (the
  // `apply(...)` bodies), so the ES Dapper event store emits NO state / child
  // tables for them — only the `<ctx>_events` log.  The relational containment
  // emitters (child tables, HydrateAsync) never run.
  it("accepts contains on an event-sourced aggregate (no state/child tables)", async () => {
    const src = `
system D {
  subdomain S {
    context O has handlers {
      event Opened is tenantOwned { account: Account id, owner: string }
      aggregate Account persistedAs: eventLog {
        owner: string
        contains lines: LedgerLine[]
        entity LedgerLine { memo: string  amount: int }
        create open(owner: string) { emit Opened { account: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: eventLog, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  port: 8080   serves: none
}
}
language Domain { term Account { plural: Accounts } term LedgerLine { plural: LedgerLines } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // the event-sourced-containment gate is lifted
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/AccountRepository.cs")!,
    );
    // Still the raw-Npgsql event store — folds the stream, no child-table load.
    expect(repo).toContain("Account.FromEvents(id, rows.Select(RowToEvent).ToList());");
    expect(repo).not.toContain("HydrateAsync");
    // No child table for the contained part; only the event log.
    const schema = dapperDdl(files);
    expect(schema).not.toContain("create table ledger_lines");
    expect(schema).toContain("create table o_events");
  });
});

// Reference collections (`X id[]`) on Dapper: one join table per association
// (DbSchema), a set (membership only, no order) keyed by its composite
// (owner, target) PK — reads ORDER BY the target FK id for deterministic
// read-back — bulk-loaded on every read via LoadRefsAsync, full-list-replaced
// on save (DELETE + re-INSERT — semantically identical to EF's diff-sync for a
// full-list replace).
describe("dapper reference-collection associations", () => {
  const SRC = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string  derived display: string = this.label }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        tags: Tag id[]
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Tag { plural: Tags } term Order { plural: Orders } }
`;

  it("emits the join table, bulk loader, and save sync", async () => {
    const { files, errors } = await emit(SRC);
    expect(errors).toEqual([]);
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    // The root row carries no tags column; the join table does.
    expect(repo).not.toContain("tags { get; set; }");
    expect(dapperDdl(files)).toContain("create table order_tags");
    // Reads funnel through the bulk loader, ordered by the target FK id.
    expect(repo).toContain(
      "SELECT order_id, tag_id FROM order_tags WHERE order_id = ANY(@ids) ORDER BY order_id, tag_id",
    );
    expect(repo).toContain("await LoadRefsAsync(conn, single, cancellationToken);"); // GetById
    expect(repo).toContain("await LoadRefsAsync(conn, roots, cancellationToken);"); // findAll
    // Save replaces the full list (set semantics — no ordinal column).
    expect(repo).toContain('DELETE FROM order_tags WHERE order_id = @id"');
    expect(repo).toContain("INSERT INTO order_tags (order_id, tag_id) VALUES (@o, @t)");
    expect(repo).not.toContain("ordinal");
  });

  it("lowers a `this.<refColl>.contains(x)` find to an EXISTS join subquery", async () => {
    const src = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string  derived display: string = this.label }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        tags: Tag id[]
      }
      criterion OrdersWithTag(tag: Tag id) of Order = this.tags.contains(tag)
      query ListOrdersWithTag { tag: Tag id }
      queryHandler ListOrdersWithTag(q: ListOrdersWithTag): Order[] {
        let r = Order.all(OrdersWithTag(q.tag))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Tag { plural: Tags } term Order { plural: Orders } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // no longer rejected by the find-predicate gate
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    // The membership predicate becomes an EXISTS subquery over the join table,
    // correlated on the owner row's id (the raw-SQL mirror of EF's `.Any(...)`).
    expect(repo).toContain(
      "WHERE EXISTS (SELECT 1 FROM order_tags __j WHERE __j.order_id = orders.id AND __j.tag_id = @tag)",
    );
    // The id param binds its wrapped `.Value` (Dapper has no strongly-typed id
    // handler), exactly like every other id-typed find param.
    expect(repo).toContain('parameters.Add("tag", tag.Value);');
    // No runtime stub — the predicate is fully lowered.
    expect(repo).not.toContain("Dapper v1 does not support this find's predicate");
  });

  it("accepts managed-access fields (wire-projection concern, no gate)", async () => {
    const { files, errors } = await emit(
      sys("dapper", "passwordHash: string secret\n        version: int token"),
    );
    expect(errors).toEqual([]);
    const repo = inlineDapperScope(dotnetFile(files, "Repositories/OrderRepository.cs")!);
    // The columns persist like any field; the shared CQRS layer owns the
    // wire stripping.
    expect(repo).toContain("password_hash");
    expect(repo).toContain("version");
  });
});

describe("dapper capability gating (loom.dapper-unsupported)", () => {
  it("no longer rejects seed data; emits a Dapper-framed Seed.cs", async () => {
    const src = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Customer is optimisticallyConcurrent, has crud { name: string  active: bool }
      seed default { Customer { name: "Acme", active: true } }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Customer { plural: Customers } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // the dapper seed gate is lifted
    const seed = dotnetFile(files, "api/Infrastructure/Persistence/Seed.cs")!;
    expect(seed).toBeDefined();
    // Framed on Npgsql+Dapper, not the EF AppDbContext.
    expect(seed).toContain(
      "public static async Task RunSeeds(NpgsqlDataSource db, IServiceProvider sp",
    );
    expect(seed).toContain("using Dapper;");
    expect(seed).not.toContain("AppDbContext");
    expect(seed).not.toContain("Microsoft.EntityFrameworkCore");
    // Marker table + idempotency go through Dapper's conn.ExecuteAsync.
    expect(seed).toContain('CREATE TABLE IF NOT EXISTS \\"_seed\\"');
    expect(seed).toContain('INSERT INTO \\"_seed\\" (\\"dataset\\") VALUES (@dataset)');
    // Domain-`Create` path is persistence-agnostic (repository SaveAsync).
    expect(seed).toContain(
      'await customerRepo.SaveAsync(Customer.Create(name: "Acme", active: true), cancellationToken);',
    );
    // Program.cs resolves the singleton NpgsqlDataSource from a scope (which
    // also resolves the scoped I<Agg>Repository the domain path uses).
    const program = dotnetFile(files, "api/Program.cs")!;
    expect(program).toContain(
      "var seedDb = seedScope.ServiceProvider.GetRequiredService<NpgsqlDataSource>();",
    );
  });

  // M-T6.9: workflow event subscriptions are now WIRED on the Dapper adapter.
  // The saga handlers depend on the persistence-neutral Domain.Common ports,
  // whose raw-Npgsql adapters (DapperPersistencePorts.cs) replace the EF ones;
  // the saga-state table lands in DbSchema and the instances read controller
  // reads through NpgsqlDataSource.
  it("accepts a state saga (ephemeral channel); emits the Dapper saga store, no outbox", async () => {
    const src = `
      system D {
        api A has routes(of: S)
        subdomain S { context O has handlers {
          aggregate Order is optimisticallyConcurrent, has crud { customer: string }
          event OrderPlaced is tenantOwned { order: Order id }
          channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
          workflow W { orderId: Order id  create(p: OrderPlaced) by p.order { } }
        } }
        storage pg { type: postgres }
        resource s { for: O, kind: state, use: pg }
        deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
      }
language Domain { term Order { plural: Orders } term W { plural: Ws } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // the workflow-subscription gate is lifted
    // The persistence-neutral saga handler injects ISagaStateStore<WState>;
    // the Dapper closed adapter replaces the EF one (no AppDbContext).
    const ports = dotnetFile(files, "api/Infrastructure/Persistence/DapperPersistencePorts.cs")!;
    expect(ports).toBeDefined();
    expect(ports).toContain(
      "public sealed class DapperWStateStore : ISagaStateStore<global::Api.O.Infrastructure.Workflows.WState>",
    );
    expect(ports).toContain("private readonly NpgsqlDataSource _db;");
    expect(ports).toContain("public sealed class DapperUnitOfWork : IUnitOfWork");
    expect(ports).not.toContain("AppDbContext");
    // The saga-state table ships in DbSchema (not an EF migration).
    expect(dapperDdl(files)).toContain("create table ws (");
    // Ephemeral channel → NO outbox (no durable events).
    expect(dotnetHas(files, "api/Infrastructure/Events/OutboxRelayService.cs")).toBe(false);
    // The workflow instances read controller reads through NpgsqlDataSource.
    const ctrl = dotnetFile(files, "api/Api/OWorkflowInstancesController.cs")!;
    expect(ctrl).toContain("private readonly NpgsqlDataSource _db;");
    expect(ctrl).not.toContain("AppDbContext");
    // No EF PersistencePorts / DbContext on the Dapper deployable.
    expect(dotnetHas(files, "api/Infrastructure/Persistence/PersistencePorts.cs")).toBe(false);
    expect(dotnetHas(files, "api/Infrastructure/Persistence/AppDbContext.cs")).toBe(false);
    // Program.cs binds the closed Dapper port + the saga store (no open generics).
    const program = dotnetFile(files, "api/Program.cs")!;
    expect(program).toContain(
      "builder.Services.AddScoped<Api.Kernel.IUnitOfWork, Api.Host.Persistence.DapperUnitOfWork>();",
    );
    expect(program).toContain("Api.Host.Persistence.DapperWStateStore>();");
  });

  it("accepts a durable channel; emits the Dapper outbox dispatcher + relay + _outbox DDL", async () => {
    const src = `
      system D {
        api A has routes(of: S)
        subdomain S { context O has handlers {
          aggregate Order is optimisticallyConcurrent, has crud { customer: string }
          event OrderPlaced is tenantOwned { order: Order id }
          channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: log }
          workflow W { orderId: Order id  create(p: OrderPlaced) by p.order { } }
        } }
        storage pg { type: postgres }
        resource s { for: O, kind: state, use: pg }
        deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
      }
language Domain { term Order { plural: Orders } term W { plural: Ws } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]);
    // Dapper outbox dispatcher + relay — raw Npgsql, no AppDbContext / EF.
    const dispatcher = dotnetFile(
      files,
      "api/Infrastructure/Events/OutboxDomainEventDispatcher.cs",
    )!;
    expect(dispatcher).toContain("private readonly NpgsqlDataSource _db;");
    expect(dispatcher).toContain("INSERT INTO _outbox (type, payload)");
    expect(dispatcher).not.toContain("AppDbContext");
    const relay = dotnetFile(files, "api/Infrastructure/Events/OutboxRelayService.cs")!;
    expect(relay).toContain(": BackgroundService");
    expect(relay).toContain("FROM _outbox WHERE dispatched_at IS NULL");
    expect(relay).not.toContain("Microsoft.EntityFrameworkCore");
    // The _outbox DDL ships in DbSchema (not an EF migration); the EF
    // OutboxMessage POCO is NOT emitted on the Dapper path.
    expect(dapperDdl(files)).toContain("create table _outbox (");
    expect(dotnetHas(files, "api/Infrastructure/Persistence/OutboxMessage.cs")).toBe(false);
    // The consumer inbox ships beside it; the saga table carries no dedupe
    // column (absence: no compile or booted tier observes a missing column).
    expect(dapperDdl(files)).not.toContain("last_event_id");
    // Program.cs registers the same three dispatcher/relay lines the EF path uses.
    const program = dotnetFile(files, "api/Program.cs")!;
    expect(program).toContain("builder.Services.AddHostedService<OutboxRelayService>();");
    expect(program).toContain(
      "builder.Services.AddScoped<IDomainEventDispatcher, OutboxDomainEventDispatcher>();",
    );
  });

  it("accepts an event-sourced workflow; emits the Dapper event store over <ctx>_events", async () => {
    const src = `
      system D {
        api A has routes(of: S)
        subdomain S { context O has handlers {
          aggregate Order is optimisticallyConcurrent, has crud { customer: string }
          event OrderPlaced is tenantOwned { order: Order id }
          event Paid is tenantOwned { order: Order id }
          channel Lifecycle { carries: [OrderPlaced, Paid]  delivery: broadcast  retention: ephemeral }
          workflow W persistedAs: eventLog {
            orderId: Order id
            amount: int
            create(p: OrderPlaced) by p.order { emit Paid { order: p.order } }
            apply(pr: Paid) { amount := amount + 1 }
          }
        } }
        storage pg { type: postgres }
        resource s { for: O, kind: state, use: pg }
        resource wf { for: O, kind: eventLog, use: pg }
        deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s, wf]  serves: A  port: 8080 }
      }
language Domain { term Order { plural: Orders } term W { plural: Ws } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]);
    const ports = dotnetFile(files, "api/Infrastructure/Persistence/DapperPersistencePorts.cs")!;
    // Per-context Dapper event store over the shared <ctx>_events log.
    expect(ports).toContain(
      "public sealed class DapperOEventRecordStore : IWorkflowEventStore<global::Api.O.Infrastructure.Events.OEventRecord>",
    );
    expect(ports).toContain("FROM o_events WHERE stream_type = @streamType");
    // The persistence-neutral event-record POCO is reused (no EF config).
    expect(dotnetHas(files, "api/Infrastructure/Persistence/Events/OEventRecord.cs")).toBe(true);
    expect(
      dotnetHas(
        files,
        "api/Infrastructure/Persistence/Configurations/OEventRecordConfiguration.cs",
      ),
    ).toBe(false);
    // The <ctx>_events log ships in DbSchema.
    expect(dapperDdl(files)).toContain("create table o_events (");
  });
  it("accepts a part-in-part under shape: embedded — the nested subtree folds via snapshots", async () => {
    // Embedded folds each root containment into one JSONB column serialised
    // through `part.ToSnapshot()`, and the `<Part>Snapshot` recurses into the
    // part's own `contains` — so a part-in-part round-trips through the one
    // column.  No child tables, no gate (M-T6.9 wave 6).
    const src = `
      system D {
        api A has routes(of: S)
        subdomain S { context O has handlers {
          aggregate Cart is optimisticallyConcurrent, has crud {
            customer: string
            contains boxes: Box[]
            entity Box { label: string  contains items: Item[] }
            entity Item { sku: string }
          }
        } }
        storage pg { type: postgres }  resource s { for: O, kind: state, use: pg, shape: { Cart: embedded } }
        deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 } }
language Domain { term Cart { plural: Carts } term Box { plural: Boxes } term Item { plural: Items } }
`;
    const { errors, files } = await emit(src);
    expect(errors).toEqual([]);
    // The containment column serialises each part's ToSnapshot; the nested
    // Item folds inside BoxSnapshot (no child table for the embedded shape).
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CartRepository.cs")!,
    );
    expect(repo).toContain("cart.Boxes.Select(item => item.ToSnapshot()).ToList()");
    const snaps = dotnetFile(files, "api/Domain/Carts/CartSnapshots.cs")!;
    // Nested Item's snapshot ParentId brands to its DIRECT parent Box, not Cart.
    expect(snaps).toMatch(
      /record ItemSnapshot\s*\{\s*public ItemId Id \{ get; init; \}\s*public BoxId ParentId/,
    );
  });

  it("accepts the supported subset (scalar / enum / VO / optional)", async () => {
    const { errors } = await emit(sys("dapper"));
    expect(errors).toEqual([]);
  });
});

// Nested entity parts (`contains lineItems: LineItem[]`) on Dapper: one FLAT
// child table per containment (`id` PK + `<agg>_id` FK + the part's own
// columns), bulk-loaded + hydrated through the root's `Restore(State)` seam,
// full-list-replaced on save, cascade-deleted.
describe("dapper nested entity parts (contains)", () => {
  const PARTS = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      valueObject Cost { amount: int  currency: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        contains lineItems: LineItem[]
        contains shipping: ShipInfo?
        entity LineItem { sku: string  price: Cost  qty: int  note: string? }
        entity ShipInfo { address: string }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Order { plural: Orders } term LineItem { plural: LineItems } term ShipInfo { plural: ShipInfos } }
`;

  it("emits child tables + a HydrateAsync load/save/delete graph", async () => {
    const { files, errors } = await emit(PARTS);
    expect(errors).toEqual([]);
    const schema = dapperDdl(files);
    // One child table per containment, FK-cascaded to the root + indexed.
    expect(schema).toContain("order_id uuid not null");
    expect(schema).toContain("foreign key (order_id) references orders on delete cascade");
    expect(schema).toContain("create table line_items");
    expect(schema).toContain("create table ship_infos");
    expect(schema).toContain("create index line_items_order_id_idx");
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    // The root has no flat `Map` (reads reconstruct via HydrateAsync); children
    // hydrate through the part's own `Restore(State)` seam.
    expect(repo).not.toContain("private static Order Create(Row r)");
    expect(repo).toContain(
      "private static async Task<List<Order>> HydrateAsync(NpgsqlConnection conn, List<Row> rows, CancellationToken cancellationToken)",
    );
    expect(repo).toContain("LineItem.Restore(new LineItem.State");
    expect(repo).toContain(
      "LineItems = lineItemsByOwner.TryGetValue(r.id, out var lineItems) ? lineItems : new List<LineItem>(),",
    );
    // Single optional containment hydrates 0-or-1 and slots null when absent.
    expect(repo).toContain(
      "Shipping = shippingByOwner.TryGetValue(r.id, out var shipping) ? shipping : null,",
    );
    // Save is full-list-replace per containment; each block uses a unique loop
    // var so two save blocks don't collide in the one SaveAsync.
    expect(repo).toContain("DELETE FROM line_items WHERE order_id = @id");
    expect(repo).toContain("foreach (var lineItemsChild in order.LineItems)");
    expect(repo).toContain("if (order.Shipping is { } shippingChild)");
    // Delete cascades children first.
    expect(repo).toContain("DELETE FROM line_items WHERE order_id = @id");
    expect(repo).toContain("DELETE FROM ship_infos WHERE order_id = @id");
  });

  // M-T6.9 wave 5: a part-in-part (a contained part with its OWN `contains`) is
  // now drained on the relational shape — the containment TREE recurses.  Each
  // grandchild is a child table FK'd to its DIRECT parent part, hydration
  // recurses bottom-up (grandchildren grouped by parent-part id + threaded into
  // the parent's `Map`), save recurses the object graph, delete cascades.
  it("drains a part-in-part (nested containment): grandchild tables + recursive hydrate/save", async () => {
    const src = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        contains box: Box?
        entity Box {
          label: string
          contains items: Item[]
          contains tag: Tag?
        }
        entity Item { sku: string }
        entity Tag { color: string }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Order { plural: Orders } term Box { plural: Boxes } term Item { plural: Items } term Tag { plural: Tags } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // the part-in-part gate is lifted for the relational shape
    const schema = dapperDdl(files);
    // Root-level part FKs the aggregate; grandchildren FK their DIRECT parent part.
    expect(schema).toContain("box_id uuid not null");
    expect(schema).toContain("foreign key (box_id) references boxes on delete cascade");
    expect(schema).toContain("create table items");
    expect(schema).toContain("create table tags");
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    // The parent part's Map threads the grandchild dictionaries; its ParentId is
    // typed to the ROOT (Box.State.ParentId : OrderId), the grandchild's to Box.
    expect(repo).toContain("private static Box MapBox(BoxRow r, Dictionary<");
    expect(repo).toContain("ParentId = new OrderId(r.order_id),");
    expect(repo).toContain("ParentId = new BoxId(r.box_id),");
    // Hydration recurses: load box rows, expose their ids, load items/tags by
    // box id, group children first, then map boxes with the child dicts.
    expect(repo).toContain("var boxIds = boxRows.Select(x => x.id).ToArray();");
    expect(repo).toContain("FROM items WHERE box_id = ANY(@ids)");
    expect(repo).toContain("MapBox(g.First(), itemsByOwner, tagByOwner)");
    // Save recurses the object graph — grandchild INSERT FKs the parent part's id.
    expect(repo).toContain("if (order.Box is { } boxChild)");
    expect(repo).toContain("foreach (var itemsChild in boxChild.Items)");
    expect(repo).toContain("box_id = boxChild.Id.Value");
  });

  // Wave 4: nested parts + a reference collection on the same aggregate now
  // COMPOSE — a read hydrates the child tables through `Restore(State)` first,
  // then LoadRefsAsync post-sets the ref-collection list on the reconstructed
  // roots (the two hydrate passes run in sequence).
  it("composes nested parts with a reference collection (hydrate then load-refs)", async () => {
    const src = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        tags: Tag id[]
        contains lineItems: LineItem[]
        entity LineItem { sku: string }
      }
      criterion OrdersByCustomer(customer: string) of Order = this.customer == customer
      query ListOrdersByCustomer { customer: string }
      queryHandler ListOrdersByCustomer(q: ListOrdersByCustomer): Order[] {
        let r = Order.all(OrdersByCustomer(q.customer))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Tag { plural: Tags } term Order { plural: Orders } term LineItem { plural: LineItems } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // the contains+association gate is lifted
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    // Both the child-table hydrator and the ref-collection loader are emitted.
    expect(repo).toContain("private static async Task<List<Order>> HydrateAsync(");
    expect(repo).toContain("private static async Task LoadRefsAsync(");
    // GetById: hydrate the single root, then load its ref collection.
    expect(repo).toContain(
      "var single = await HydrateAsync(conn, new List<Row> { r }, cancellationToken);",
    );
    expect(repo).toMatch(
      /var single = await HydrateAsync[\s\S]*?await LoadRefsAsync\(conn, single, cancellationToken\);/,
    );
    // FindManyByIds / findAll / the named list find all hydrate → load-refs.
    expect(repo).toMatch(
      /var roots = await HydrateAsync\(conn, rows\.ToList\(\), cancellationToken\);\s*await LoadRefsAsync\(conn, roots, cancellationToken\);/,
    );
    expect(repo).toMatch(
      /var items = await HydrateAsync\(conn, rows\.ToList\(\), cancellationToken\);\s*await LoadRefsAsync\(conn, items, cancellationToken\);/,
    );
    // Save writes both the child table and the join table; the schema has both.
    expect(repo).toContain("INSERT INTO line_items");
    const schema = dapperDdl(files);
    expect(schema).toContain("create table line_items");
    expect(schema).toContain("create table order_tags");
  });

  // Wave 4: a scalar / enum / value-object collection field ON a part is no
  // longer rejected — each stores as one `jsonb` column on the child table
  // holding the System.Text.Json-serialised list (the raw-Npgsql mirror of EF's
  // primitive-collection JSON mapping).
  it("accepts scalar/enum/VO collection fields on a part", async () => {
    const src = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      enum LineKind { Physical, Digital }
      valueObject Cost { amount: int  currency: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        contains lineItems: LineItem[]
        entity LineItem {
          sku: string
          tags: string[]
          kinds: LineKind[]
          charges: Cost[]
          notes: string[]?
        }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Order { plural: Orders } term LineItem { plural: LineItems } }
`;
    const { errors } = await emit(src);
    expect(errors).toEqual([]); // the part-collection-field gate is lifted
  });

  // Formerly the one gated part-collection element kind: a by-value array of a
  // sibling ENTITY (`tags: Tag[]` as a plain field).  Since `contains` became
  // optional (#2161), an entity-typed field IS a containment — `tags: Tag[]`
  // now means `contains tags: Tag[]`, exactly the ownership form the old
  // "impossible storage shape" gate pointed to.  It stores as a real grandchild
  // table (owned by LineItem) that round-trips, so there is nothing to reject:
  // the field can no longer be expressed as an un-owned by-value entity array.
  it("emits a bare entity-array part field as an inferred nested containment", async () => {
    const src = `
system D {
  api A has routes(of: S)
  subdomain S { context O has handlers {
    aggregate Order is optimisticallyConcurrent, has crud {
      customer: string
      contains lineItems: LineItem[]
      entity LineItem { sku: string  tags: Tag[] }
      entity Tag { label: string }
    }
  } }
  storage pg { type: postgres }  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 } }
language Domain { term Order { plural: Orders } term LineItem { plural: LineItems } term Tag { plural: Tags } }
`;
    const { files, errors } = await emit(src);
    // No "impossible storage shape" gate — the inferred containment is valid.
    expect(errors).toEqual([]);
    // `tags: Tag[]` stores as a grandchild table owned by LineItem (line_item_id
    // FK) — the ownership storage the old gate recommended, now applied for free.
    const schema = dapperDdl(files);
    expect(schema).toMatch(/create table tags \(/);
    expect(schema).toContain("line_item_id");
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    expect(repo).toContain("INSERT INTO tags");
    expect(repo).toContain("FROM tags WHERE line_item_id = ANY(@ids)");
  });
});

// Document shape (`shape: document`) on Dapper (M-T6.9 wave 3): the whole
// aggregate persists as one JSONB `data` blob (a `(id, data, version)` table),
// reusing the persistence-agnostic ToSnapshot/FromSnapshot round-trip; contained
// parts + `X id[]` references fold into the blob (no child/join tables).  Finds
// run in-memory over the rehydrated documents.
describe("dapper document shape (contains + finds)", () => {
  const DOC = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      valueObject Cost { amount: int  currency: string }
      aggregate Cart is optimisticallyConcurrent, has crud {
        customer: string
        total:    Cost
        contains lines: CartLine[]
        entity CartLine { sku: string  qty: int }
      }
      criterion CartsByCustomer(customer: string) of Cart = this.customer == customer
      query ListCartsByCustomer { customer: string }
      queryHandler ListCartsByCustomer(q: ListCartsByCustomer): Cart[] {
        let r = Cart.all(CartsByCustomer(q.customer))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Cart { plural: Carts } term CartLine { plural: CartLines } }
`;

  it("no longer rejects shape: document; emits a (id, data, row_version) blob table + JSONB repository", async () => {
    const { files, errors } = await emit(DOC);
    expect(errors).toEqual([]); // the dapper document gate is lifted
    // Blob table (no per-field columns, no child/join tables).
    const schema = dapperDdl(files);
    expect(schema).toContain("create table carts (");
    expect(schema).toContain("data jsonb not null");
    expect(schema).toContain("row_version integer not null");
    expect(schema).not.toContain("create table cart_lines"); // parts fold into the blob
    // The repository (de)serialises the whole aggregate through the snapshot,
    // stamping the row's version onto it so the optimistic-concurrency CAS
    // compares against the persisted value.
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CartRepository.cs")!,
    );
    expect(repo).toContain(
      "Cart.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<CartSnapshot>(document.data, JsonOptions)! with { RowVersion = document.row_version })",
    );
    expect(repo).toContain(
      "System.Text.Json.JsonSerializer.Serialize(cart.ToSnapshot(), JsonOptions)",
    );
    expect(repo).toContain(
      "ON CONFLICT (id) DO UPDATE SET data = excluded.data, row_version = carts.row_version + 1 WHERE carts.row_version = @ExpectedVersion",
    );
    // Reads run in-memory over the rehydrated documents (no SQL WHERE).
    expect(repo).toContain("var all = rows.Select(document => Cart.FromSnapshot(");
    // The criterion read the handler makes (`Carts.all(CartsByCustomer(…))`
    // → `FindByCustomerAsync`) is a method the repository has.
    expect(repo).toContain("FindByCustomerAsync(");
    expect(repo).toContain("IEnumerable<Cart> query = all.Where(x => (x.Customer == customer));");
    // Snapshot DTOs are emitted; the EF <Agg>Document POCO / configuration are NOT.
    expect(dotnetHas(files, "api/Domain/Carts/CartSnapshots.cs")).toBe(true);
    expect(dotnetHas(files, "api/Domain/Carts/CartDocument.cs")).toBe(false);
    expect(
      dotnetHas(
        files,
        "api/Infrastructure/Persistence/Configurations/CartDocumentConfiguration.cs",
      ),
    ).toBe(false);
    // No EF AppDbContext on the Dapper deployable.
    expect(dotnetHas(files, "api/Infrastructure/Persistence/AppDbContext.cs")).toBe(false);
  });
});

// Embedded shape (`shape: embedded`) on Dapper (M-T6.9 wave 3): flat root
// columns PLUS one JSONB column per containment (the part sub-graph folds into
// it via the ToSnapshot/FromSnapshot round-trip), no child tables.  The flat
// `Map` hydrates each containment from its JSONB column.
describe("dapper embedded shape (containments as jsonb columns)", () => {
  const EMB = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      enum LineKind { Physical, Digital }
      valueObject Cost { amount: int  currency: string }
      aggregate Cart is optimisticallyConcurrent, has crud {
        customer: string
        total:    Cost
        contains lines: CartLine[]
        contains coupon: Coupon?
        entity CartLine { sku: string  qty: int  kind: LineKind  price: Cost }
        entity Coupon { code: string  percent: int }
      }
      criterion CartsByCustomer(customer: string) of Cart = this.customer == customer
      query ListCartsByCustomer { customer: string }
      queryHandler ListCartsByCustomer(q: ListCartsByCustomer): Cart[] {
        let r = Cart.all(CartsByCustomer(q.customer))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg, shape: { Cart: embedded } }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Cart { plural: Carts } term CartLine { plural: CartLines } term Coupon { plural: Coupons } }
`;

  it("no longer rejects shape: embedded; folds containments into JSONB columns (no child tables)", async () => {
    const { files, errors } = await emit(EMB);
    expect(errors).toEqual([]); // the dapper embedded gate is lifted
    const schema = dapperDdl(files);
    // Flat root columns + one jsonb column per containment; NO child tables.
    expect(schema).toContain("customer text not null");
    expect(schema).toContain("lines jsonb null");
    expect(schema).toContain("coupon jsonb"); // single optional → nullable
    expect(schema).not.toContain("create table cart_lines");
    expect(schema).not.toContain("create table coupons");
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CartRepository.cs")!,
    );
    // The JSONB options field + the snapshot (de)serialisation.
    expect(repo).toContain(
      "private static readonly System.Text.Json.JsonSerializerOptions JsonOptions",
    );
    expect(repo).toContain(
      "Lines = System.Text.Json.JsonSerializer.Deserialize<List<CartLineSnapshot>>(r.lines, JsonOptions)!.Select(CartLine.FromSnapshot).ToList()",
    );
    expect(repo).toContain(
      "Coupon = r.coupon is null ? null : Coupon.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<CouponSnapshot>(r.coupon, JsonOptions)!)",
    );
    expect(repo).toContain(
      "lines = System.Text.Json.JsonSerializer.Serialize(cart.Lines.Select(item => item.ToSnapshot()).ToList(), JsonOptions)",
    );
    // Reads still go through the flat Map (no HydrateAsync child-table load).
    expect(repo).toContain("private static Cart Create(Row r)");
    expect(repo).not.toContain("HydrateAsync");
    // Snapshot DTOs emitted; no EF document/owned config on the Dapper path.
    expect(dotnetHas(files, "api/Domain/Carts/CartSnapshots.cs")).toBe(true);
    expect(dotnetHas(files, "api/Infrastructure/Persistence/AppDbContext.cs")).toBe(false);
  });
});

// TPC (`ownTable`) aggregate inheritance on Dapper (M-T6.9 wave 3): each
// concrete is a standalone table carrying the MERGED base fields (a normal
// Dapper repository); the abstract base owns no table; the polymorphic
// `find all <Base>` base reader is persistence-agnostic (it delegates to each
// concrete's `All()`).  TPH (`sharedTable`) is drained in wave 4 (below).
describe("dapper TPC (ownTable) aggregate inheritance", () => {
  const TPC = `
system D {
  api A has routes(of: Registry)
  subdomain Registry {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent {
        name: string
        email: string
      }
      aggregate Customer extends Party is optimisticallyConcurrent, has crud {
        creditLimit: int
        operation raiseLimit(by: int) { creditLimit := creditLimit + by }
      }
      aggregate Vendor extends Party is optimisticallyConcurrent, has crud { rating: int }
      criterion CustomersByEmail(email: string) of Customer = this.email == email
      query ListCustomersByEmail { email: string }
      queryHandler ListCustomersByEmail(q: ListCustomersByEmail): Customer[] {
        let r = Customer.all(CustomersByEmail(q.email))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: ownTable } }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [Parties]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Vendor { plural: Vendors } }
`;

  it("no longer rejects TPC inheritance; each concrete gets a standalone merged-field table", async () => {
    const { files, errors } = await emit(TPC);
    expect(errors).toEqual([]); // the dapper TPC inheritance gate is lifted
    const schema = dapperDdl(files);
    // Standalone concrete tables carry base + own columns; the abstract base
    // owns NO table.
    expect(schema).toContain("create table customers");
    expect(schema).toContain("create table vendors");
    expect(schema).not.toContain("create table parties");
    const customer = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CustomerRepository.cs")!,
    );
    // The concrete's Map hydrates the merged (inherited + own) State fields.
    expect(customer).toContain("Name = r.name,");
    expect(customer).toContain("Email = r.email,");
    expect(customer).toContain("CreditLimit = r.credit_limit,");
    // The polymorphic base reader merges each concrete's All() in Id order.
    const base = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/PartyRepository.cs")!,
    );
    expect(base).toContain(
      "result.AddRange((await _customers.AllAsync(cancellationToken)).Select(",
    );
    expect(base).toContain("result.AddRange((await _vendors.AllAsync(cancellationToken)).Select(");
    expect(base).toContain("return result.OrderBy(r => r.Key).Select(r => r.Row).ToList();");
  });

  // M-T6.9 wave 5: a TPH concrete carrying `contains` / an `X id[]` reference
  // collection now COMPOSES with the containment child-table + association
  // join-table passes — the child / join tables FK the SHARED BASE row's id
  // (EF's TPT-via-contains under a TPH root).
  it("drains a TPH member with `contains` + a reference collection (child/join tables FK the base)", async () => {
    const src = `
system D {
  api A has routes(of: Registry)
  subdomain Registry {
    context Parties has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string }
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent, has crud {
        creditLimit: int
        contains notes: Note[]
        tags: Tag id[]
        entity Note { text: string }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [Parties]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Tag { plural: Tags } term Party { plural: Parties } term Customer { plural: Customers } term Note { plural: Notes } }
`;
    const { files, errors } = await emit(src);
    expect(errors).toEqual([]); // the TPH-with-contains gate is lifted
    const schema = dapperDdl(files);
    // The concrete owns no state table, but its child + join tables DO emit —
    // FK'd to the shared base row (`parties`), not the (table-less) concrete.
    expect(schema).not.toContain("create table customers");
    expect(schema).toContain("create table notes");
    expect(schema).toContain("party_id uuid not null");
    expect(schema).toContain("foreign key (party_id) references parties on delete cascade");
    expect(schema).toContain("create table customer_tags");
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CustomerRepository.cs")!,
    );
    // Containment child rows FK the shared base row (`party_id = aggregate.Id`);
    // the part's State.ParentId is typed to the concrete (Note.State : CustomerId).
    expect(repo).toContain("INSERT INTO notes (id, party_id, text)");
    expect(repo).toContain("ParentId = new CustomerId(r.party_id),");
    // The reference-collection join table threads the base row id through the
    // shared `<Base>Id` (the concrete declares no id of its own).
    expect(repo).toContain("INSERT INTO customer_tags (customer_id, tag_id)");
    // Reads compose: hydrate the containment child tables, then post-set the
    // ref-collection list on the reconstructed roots.
    expect(repo).toContain("await HydrateAsync(conn, rows.ToList(), cancellationToken)");
    expect(repo).toContain("LoadRefsAsync(conn,");
  });
});

// TPH (`sharedTable`) aggregate inheritance on Dapper (M-T6.9 wave 4): the whole
// hierarchy maps to ONE `kind`-discriminated table named for the abstract base
// (id + `kind` + base columns + the nullable union of every concrete's own
// columns).  Each concrete Dapper repo targets that table with a spliced
// `kind = '<Concrete>'` read filter + discriminator-literal INSERT, threading
// the shared `<Base>Id` (the concrete declares no id of its own).
describe("dapper TPH (sharedTable) aggregate inheritance", () => {
  const TPH = `
system D {
  api A has routes(of: Registry)
  subdomain Registry {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent {
        name: string
        email: string
      }
      aggregate Customer extends Party is optimisticallyConcurrent, has crud {
        creditLimit: int
        operation raiseLimit(by: int) { creditLimit := creditLimit + by }
      }
      aggregate Vendor extends Party is optimisticallyConcurrent, has crud { rating: int  active: bool }
      criterion CustomersByEmail(email: string) of Customer = this.email == email
      query ListCustomersByEmail { email: string }
      queryHandler ListCustomersByEmail(q: ListCustomersByEmail): Customer[] {
        let r = Customer.all(CustomersByEmail(q.email))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [Parties]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Vendor { plural: Vendors } }
`;

  it("no longer rejects TPH; emits one shared kind-discriminated table", async () => {
    const { files, errors } = await emit(TPH);
    expect(errors).toEqual([]); // the dapper TPH inheritance gate is lifted for flat members
    const schema = dapperDdl(files);
    // ONE shared table named for the base; the concretes own no table.
    expect(schema).toContain("create table parties");
    expect(schema).not.toContain("create table customers");
    expect(schema).not.toContain("create table vendors");
    // id + kind + base columns (not null) + the UNION of concrete columns
    // (nullable — a row of one kind leaves the other kind's columns NULL).
    expect(schema).toContain("kind text not null");
    expect(schema).toContain("name text not null");
    expect(schema).toContain("credit_limit integer null,"); // nullable
    expect(schema).toContain("rating integer null,");
    expect(schema).toContain("active boolean");
    expect(schema).not.toMatch(/credit_limit integer not null/);
  });

  it("the concrete repo targets the shared table, filters + inserts the discriminator, threads the base id", async () => {
    const { files } = await emit(TPH);
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CustomerRepository.cs")!,
    );
    // Shared base id class, not a per-concrete CustomerId.
    expect(repo).toContain(
      "public async Task<Customer?> GetByIdAsync(PartyId id, CancellationToken cancellationToken = default)",
    );
    expect(repo).toContain(
      "public async Task<IReadOnlyList<Customer>> FindManyByIdsAsync(IReadOnlyList<PartyId> ids,",
    );
    expect(repo).toContain("Id = new PartyId(r.id),");
    // Every SELECT splices `kind = 'Customer'` into its WHERE.
    expect(repo).toContain("FROM parties WHERE id = @id AND kind = 'Customer'");
    expect(repo).toContain("FROM parties WHERE id = ANY(@ids) AND kind = 'Customer'");
    expect(repo).toContain("FROM parties WHERE kind = 'Customer'"); // findAll
    expect(repo).toContain("(email = @email) AND kind = 'Customer'"); // named find
    // INSERT writes the discriminator literal into the shared table.
    expect(repo).toContain(
      "INSERT INTO parties (id, kind, name, email, credit_limit, row_version) VALUES (@id, 'Customer', @name, @email, @credit_limit, 1)",
    );
    // …spelled once in the aggregate's scope helper, which the INSERT splices.
    expect(repo).toContain("INSERT INTO parties");
  });

  it("the abstract base emits the mapped entity but NO EF configuration on Dapper", async () => {
    const { files } = await emit(TPH);
    // The persistence-agnostic base entity (owns the shared PartyId) is emitted.
    const base = dotnetFile(files, "api/Domain/Parties/Party.cs")!;
    expect(base).toContain("public abstract class Party");
    expect(base).toContain("public PartyId Id");
    // No EF configuration (it would reference Microsoft.EntityFrameworkCore).
    expect(
      dotnetHas(files, "api/Infrastructure/Persistence/Configurations/PartyConfiguration.cs"),
    ).toBe(false);
    // Dapper renders the TPH polymorphic base read: one SELECT over the shared
    // table, routed as `GET /api/parties` (the EF path emits no TPH base reader).
    expect(dotnetHas(files, "api/Infrastructure/Repositories/PartyRepository.cs")).toBe(true);
    expect(dotnetHas(files, "api/Api/PartiesController.cs")).toBe(true);
  });
});

// Capability filters on Dapper: a non-principal `filter <expr>` is spliced
// into every SELECT's WHERE (Dapper has no EF HasQueryFilter); the gate only
// rejects principal-referencing predicates (no request-scoped principal
// accessor on the Dapper repository).
describe("dapper capability filters", () => {
  it("ANDs a non-principal filter into every read", async () => {
    const { files, errors } = await emit(
      sys("dapper", "archived: bool\n        filter not this.archived"),
    );
    expect(errors).toEqual([]);
    const repo = inlineDapperScope(dotnetFile(files, "Repositories/OrderRepository.cs")!, {
      runtime: true,
    });
    // GetById + FindManyByIds + findAll + the named find all carry it.
    expect(repo).toContain("WHERE id = @id AND (NOT archived)");
    expect(repo).toContain("WHERE id = ANY(@ids) AND (NOT archived)");
    expect(repo).toContain("FROM orders WHERE (NOT archived)");
    expect(repo).toContain("WHERE (customer = @customer) AND (NOT archived)");
  });

  it("applies lifecycle stamps as bound upsert params: onUpdate in the SET, onCreate INSERT-only", async () => {
    const body = `createdAt: datetime
        updatedAt: datetime
        stamp onCreate { createdAt := now()  updatedAt := now() }
        stamp onUpdate { updatedAt := now() }`;
    const { files, errors } = await emit(sys("dapper", body));
    expect(errors).toEqual([]);
    const repo = inlineDapperScope(dotnetFile(files, "Repositories/OrderRepository.cs")!, {
      runtime: true,
    });
    // Stamps bind as column params (the entity's fields are `{ get; private
    // set; }`, so the Dapper repo can't mutate them — it computes a local and
    // binds it, reaching both the INSERT and the ON CONFLICT SET).
    expect(repo).not.toContain("order.UpdatedAt =");
    expect(repo).toContain("var createCreatedAt = DateTime.UtcNow;");
    expect(repo).toContain("created_at = createCreatedAt");
    expect(repo).toContain("var stampUpdatedAt = DateTime.UtcNow;");
    expect(repo).toContain("updated_at = createUpdatedAt");
    expect(repo).toContain("upd_updated_at = stampUpdatedAt");
    // The upsert SET excludes the create-only column (an existing row keeps its
    // value) while the onUpdate column reads its own update-stamp parameter,
    // not the INSERT value.
    expect(repo).toMatch(
      /ON CONFLICT \(id\) DO UPDATE SET (?!.*created_at = excluded).*updated_at = @upd_updated_at/,
    );
  });

  it("never emits a silent principal filter on a no-auth deployable (errors upstream)", async () => {
    // Without a `user {}`/auth deployable there is no principal to reference, so
    // `currentUser.<field>` is unresolvable upstream (selectability validator).
    // Errors, no silent drop.
    const { errors } = await emit(
      sys("dapper", "owner: string\n        filter this.owner == currentUser.email"),
    );
    expect(errors.length).toBeGreaterThan(0);
  });
});

// Principal-referencing stamps + filters on Dapper: with an auth deployable the
// Dapper repository reaches the request principal through the ambient
// `RequestContext.Current!.CurrentUser!` accessor — the raw-SQL mirror of the EF
// AuditableInterceptor + per-request HasQueryFilter.  A bare `currentUser` stamp
// → the principal id; `currentUser.<claim>` → the claim; a principal `filter`
// lowers `currentUser.<claim>` to a `@currentUser<Claim>` Dapper param bound on every
// SELECT.
describe("dapper principal stamps + filters (auth)", () => {
  const AUTH_SRC = `
system D {
  user { id: guid  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    tenancy using Org
    context O has handlers {
      aggregate Invoice is tenantOwned, timestamped, attributed, optimisticallyConcurrent has crud {
        number: string
      }
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      criterion InvoicesMine of Invoice = this.createdBy == currentUser.id
      criterion InvoicesByNumber(n: string) of Invoice = this.number == n
      query GetMine { }
      queryHandler GetMine(q: GetMine): Invoice {
        if let x = Invoice.find(InvoicesMine) { return x } else { notFound "not_found" }
      }
      query ListByNumber { n: string }
      queryHandler ListByNumber(q: ListByNumber): Invoice[] {
        let r = Invoice.all(InvoicesByNumber(q.n))
        return r
      }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api {
    platform: dotnet { persistence: dapper }
    contexts: [O]  dataSources: [s]  serves: A  port: 8080  auth: required tenant: user.tenantId
  }
}
language Domain { term Invoice { plural: Invoices } term Org { plural: Orgs } }
`;

  it("no longer rejects principal stamps/filters; binds them from the ambient principal", async () => {
    const { files, errors } = await emit(AUTH_SRC);
    expect(errors).toEqual([]); // both principal gates are lifted
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/InvoiceRepository.cs")!,
      { runtime: true },
    );
    // Principal filter → a `@currentUserOperatingTenant` param bound from the request
    // principal, spliced into every SELECT (GetById shown).
    expect(repo).toContain("WHERE id = @id AND (tenant_id = @currentUserOperatingTenant)");
    expect(repo).toContain(
      "currentUserOperatingTenant = RequestContext.Current!.CurrentUser!.OperatingTenant",
    );
    // The criterion read carries it too.
    expect(repo).toContain("WHERE (number = @n) AND (tenant_id = @currentUserOperatingTenant)");
    // Member-access principal stamp (tenantId := currentTenant) → the
    // claim; bare `currentUser` stamp (createdBy/updatedBy := currentUser) → the
    // principal id — both as bound upsert params (no private-setter mutation).
    expect(repo).toContain(
      "var createTenantId = RequestContext.Current!.CurrentUser!.OperatingTenant;",
    );
    expect(repo).toContain("var createCreatedBy = RequestContext.Current!.CurrentUser!.Id;");
    expect(repo).toContain("var stampUpdatedBy = RequestContext.Current!.CurrentUser!.Id;");
    expect(repo).not.toContain("invoice.UpdatedBy =");
    // No EF SaveChangesInterceptor is emitted on the Dapper deployable (it would
    // reference Microsoft.EntityFrameworkCore, absent here).
    expect(dotnetHas(files, "api/Infrastructure/Persistence/AuditableInterceptor.cs")).toBe(false);
  });

  it("widens the read-predicate subset: `currentUser.<claim>` in a criterion", async () => {
    const { files, errors } = await emit(AUTH_SRC);
    expect(errors).toEqual([]); // the Dapper predicate currentUser gate is lifted
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/InvoiceRepository.cs")!,
      { runtime: true },
    );
    // The criterion's retrieval binds its own `@currentUserId` ref and the inherited
    // capability filter's `@currentUserOperatingTenant` from the request principal.
    expect(repo).toContain(
      "WHERE (created_by = @currentUserId) AND (tenant_id = @currentUserOperatingTenant)",
    );
    expect(repo).toContain(
      'parameters.Add("currentUserId", RequestContext.Current!.CurrentUser!.Id);',
    );
    expect(repo).toContain(
      'parameters.Add("currentUserOperatingTenant", RequestContext.Current!.CurrentUser!.OperatingTenant);',
    );
  });
});

// Provenanced fields on Dapper: the co-located `<field>_provenance` jsonb column
// round-trips the ProvLineage (ProvJson.Options) and SaveAsync flushes the
// drained lineage into the `provenance_records` history table (DbSchema owns the
// DDL) — the raw-Npgsql mirror of the EF value-converter + ProvenanceRecord
// flush.  The shared ProvLineage SDK is emitted; the EF ProvenanceRecord
// POCO/configuration are NOT (they'd reference Microsoft.EntityFrameworkCore).
describe("dapper provenanced fields", () => {
  const PROV_SRC = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        quantity: int
        price:    int
        total:    int provenanced
        operation reprice(qty: int, unit: int) {
          quantity := qty
          price    := unit
          total    := qty * unit
        }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Order { plural: Orders } }
`;

  it("no longer rejects provenanced fields; round-trips the co-located column + flushes history", async () => {
    const { files, errors } = await emit(PROV_SRC);
    expect(errors).toEqual([]); // the dapper provenance gate is lifted
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrderRepository.cs")!,
    );
    // Co-located `total_provenance` jsonb column round-trips the lineage.
    expect(repo).toContain("public string? total_provenance { get; set; }");
    expect(repo).toContain(
      "TotalProvenance = r.total_provenance is null ? null : System.Text.Json.JsonSerializer.Deserialize<ProvLineage>(r.total_provenance, ProvJson.Options)",
    );
    expect(repo).toContain("total_provenance = excluded.total_provenance");
    // SaveAsync flushes the drained lineage into provenance_records.
    expect(repo).toContain("foreach (var lineage in order.DrainProv())");
    expect(repo).toContain("INSERT INTO provenance_records (trace_id, snapshot_id, target_type");
    // The shared lineage SDK is emitted; the EF history POCO/config are not.
    expect(dotnetHas(files, "api/Domain/Common/ProvLineage.cs")).toBe(true);
    expect(dotnetHas(files, "api/Infrastructure/Persistence/ProvenanceRecord.cs")).toBe(false);
    expect(
      dotnetHas(
        files,
        "api/Infrastructure/Persistence/Configurations/ProvenanceRecordConfiguration.cs",
      ),
    ).toBe(false);
    // DbSchema owns the history table + co-located column DDL — the Dapper path
    // emits no migration FILES, so this bootstrap is the only thing that creates
    // the table.  It renders the SHARED MigrationsIR shape
    // (`provenanceTableShape`, reaching this emitter as data off the snapshot)
    // rather than the hand-written mirror it used to carry, so it now also gets
    // the `correlation_id` index — and `IF NOT EXISTS` throughout, since
    // DbSchema re-runs on every startup.
    const schema = dapperDdl(files);
    expect(schema).toContain("total_provenance jsonb");
    expect(schema).toContain("create table provenance_records");
    expect(schema).toContain("create index provenance_records_correlation_idx");
  });
});

// Reified-criteria parity: Dapper now supports `retrieval` bundles — the gate
// is lifted and Run<Name>Async renders as parameterised SQL (where + sort +
// offset/limit paging), with criterion candidate-fields as columns. No Ardalis
// Specification on this axis (that's the EF Core path).
describe("dapper retrievals (parity)", () => {
  const SRC = `
system D {
  api A has routes(of: S)
  subdomain S {
    context O has handlers {
      aggregate Customer is optimisticallyConcurrent, has crud { name: string  active: bool }
      criterion NameIs(n: string) of Customer = name == n
      retrieval ByNameSorted(n: string) of Customer { where NameIs(n) sort: [name asc] }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}
language Domain { term Customer { plural: Customers } }
`;

  it("no longer rejects retrievals; emits Run<Name>Async as parameterised SQL", async () => {
    const { files, errors } = await emit(SRC);
    expect(errors).toEqual([]); // the dapper retrieval gate is lifted
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/CustomerRepository.cs")!,
    );
    // The retrieval signature carries the domain-termed `FilterBypass` param
    // (named-filter-bypass.md §11 / audit S7) uniformly with the EF path — no EF
    // vocabulary on the port; the Dapper body doesn't honor capability filters
    // (raw SQL, no EF query filters), so it is present-but-unused here — a
    // Dapper-specific bypass gate is a later slice's concern.
    expect(repo).toContain(
      "public async Task<IReadOnlyList<Customer>> FindByNameSortedAsync(string n, (int? offset, int? limit)? page = null, FilterBypass bypass = default, CancellationToken cancellationToken = default)",
    );
    // criterion `where: NameIs(n)` → inline SQL with this-prop → column.
    expect(repo).toContain(
      'var sql = "SELECT id, name, active, row_version FROM customers WHERE (name = @n) ORDER BY name COLLATE \\"C\\" ASC, id ASC";',
    );
    expect(repo).toContain("var parameters = new DynamicParameters();");
    expect(repo).toContain('parameters.Add("n", n);');
    expect(repo).toMatch(/sql \+= " LIMIT @take"/);
  });

  it("emits no Ardalis Specification / dependency on the Dapper axis", async () => {
    const { files } = await emit(SRC);
    expect(dotnetHas(files, "Spec.cs")).toBe(false);
    expect(dotnetFile(files, "api/Api.csproj")!).not.toContain("Ardalis");
  });
});

// ---------------------------------------------------------------------------
// The authorization read scope under `persistence: dapper`: the flat tenant
// floor and the `deny` sentinel (`1 = 0`, principal-free) both render as raw
// SQL, and the registry self-scope binds its claim as a parsed uuid.
// ---------------------------------------------------------------------------
describe("dapper — authorization read scope", () => {
  const scoped = `
system H {
  user { id: guid  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  api A has routes(of: S)
  subdomain S {
    tenancy using Org
    context O has handlers {
      aggregate Account is tenantOwned, optimisticallyConcurrent has crud { balance: int }
      aggregate Org is optimisticallyConcurrent, has crud {
        name: string
      }
      policy { allow local on Account }
      policy { write Org requires currentUser.isSystem }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: dotnet { persistence: dapper }  contexts: [O]  dataSources: [s]  serves: A  port: 8080  auth: required tenant: user.tenantId }
}
language Domain { term Account { plural: Accounts } term Org { plural: Orgs } }
`;

  // The flat tenant floor is a raw-SQL fragment naming a principal parameter;
  // the fragment and its binding are the pair that can disagree silently — a
  // fragment naming a parameter nobody binds is a RUNTIME "parameter not
  // supplied", invisible to `dotnet build`.
  it("renders the tenant floor on every read and binds every parameter it names", async () => {
    const { files, errors } = await emit(scoped);
    expect(errors, `expected clean generation, got: ${errors.join(" | ")}`).toEqual([]);
    const rawRepo = dotnetFile(files, "api/Infrastructure/Repositories/AccountRepository.cs");
    expect(rawRepo, "no Dapper AccountRepository emitted").toBeDefined();
    const repo = inlineDapperScope(rawRepo!);
    // Every SELECT over the aggregate's table carries the floor — the by-id
    // read, the bulk by-ids load, the count and the paged findAll.  Swept
    // rather than spot-checked: a filter applied to three of four reads is the
    // leak this predicate exists to stop (rule 11).
    const selects = repo!.split("\n").filter((l) => /SELECT[^"]*FROM accounts/.test(l));
    expect(selects.length, "no SELECTs over `accounts`").toBeGreaterThanOrEqual(4);
    for (const line of selects) {
      expect(
        line,
        `a read over accounts with no tenant floor: ${line.trim().slice(0, 120)}`,
      ).toContain("tenant_id = @currentUserOperatingTenant");
    }
    expect(repo).toContain(
      "currentUserOperatingTenant = RequestContext.Current!.CurrentUser!.OperatingTenant",
    );
    // Visibility is flat: no path column is read (D-TENANCY-FLAT).
    expect(repo).not.toContain("data_key");
    // No statement may name a parameter its own anonymous object does not bind.
    for (const line of selects) {
      for (const param of [...line.matchAll(/@(currentUser[A-Za-z0-9_]+)/g)].map((m) => m[1])) {
        expect(line, `${param} is referenced but never bound`).toMatch(
          new RegExp(`\\b${param} = `),
        );
      }
    }
  });

  // The registry SELF-SCOPE comparison (`this.id == currentUser.tenantId`) is
  // the one place a raw-SQL adapter compares two DIFFERENT Postgres types.
  // Rendering the claim as the plain text `@currentUserOperatingTenant` produced `id =
  // @currentUserOperatingTenant` → `42883: operator does not exist: uuid = text`, a 500 on
  // EVERY read of the registry — reproduced on a booted generated app, and
  // invisible to `dotnet build /warnaserror` because the predicate is a string.
  it("binds the registry self-scope claim as a PARSED uuid, not the text claim", async () => {
    const { files, errors } = await emit(scoped);
    expect(errors).toEqual([]);
    const repo = inlineDapperScope(
      dotnetFile(files, "api/Infrastructure/Repositories/OrgRepository.cs")!,
    );
    expect(repo, "no Dapper OrgRepository emitted").toBeDefined();
    // The comparison names the uuid param…
    expect(repo).toContain("id = @currentUserTenantIdGuid");
    // …bound through the fail-closed parse (a malformed claim reads empty, the
    // same answer a foreign-but-well-formed one gives — never a FormatException).
    expect(repo).toContain(
      "currentUserTenantIdGuid = ParseGuid(RequestContext.Current!.CurrentUser!.TenantId)",
    );
    expect(repo).toContain(
      "private static Guid? ParseGuid(string? text) => Guid.TryParse(text, out var parsed) ? parsed : (Guid?)null;",
    );
    // The uuid-typed comparison must not ALSO drag in the text claim parameter:
    // a bound parameter the SQL never names is the F2-ADP-9 shape.
    expect(repo).not.toContain("id = @currentUserOperatingTenant)");
    for (const line of repo.split("\n").filter((l) => /SELECT[^"]*FROM orgs/.test(l))) {
      expect(line, `text claim bound but not referenced: ${line.trim().slice(0, 120)}`).not.toMatch(
        /currentUserOperatingTenant = /,
      );
    }
  });

  it("keeps the deny sentinel as the always-false term", async () => {
    const { files, errors } = await emit(
      scoped.replace("allow local on Account", "deny on Account"),
    );
    expect(errors).toEqual([]);
    expect(dotnetFile(files, "api/Infrastructure/Repositories/AccountRepository.cs")).toContain(
      "1 = 0",
    );
  });
});
