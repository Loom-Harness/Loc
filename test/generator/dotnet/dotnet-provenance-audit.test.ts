// Provenance + per-operation audit runtimes on the .NET backend (provenance.md,
// audit-and-logging.md).  Ported from the Hono runtime: a provenanced field gets
// a co-located `<field>_provenance` column + per-write lineage capture + a
// provenance_records flush in the save transaction + wire-DTO exposure; an
// audited operation appends a who/what/when + before/after audit_records row in
// the same transaction.  This drives the whole `generateSystems` pipeline and
// asserts the emitted C# constructs.

import { describe, expect, it } from "vitest";
import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
import { generateEvolvedSystemFiles, generateSystemFiles } from "../../_helpers/generate.js";

const SOURCE = `
system Shop {
  subdomain Core {
    context Ordering {
      aggregate Order {
        quantity: int
        unitPrice: int
        discount: int
        total: int provenanced
        status: string

        operation reprice(qty: int, price: int) {
          total := qty * price - discount
        }
        operation cancel() audited {
          status := "cancelled"
        }
      }
      repository Orders for Order { }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Ordering, kind: state, use: pg }
  deployable api { platform: dotnet, contexts: [Ordering], dataSources: [ordersState], port: 8080 }
}
`;

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SOURCE);
}

/**
 * EVERY emitted C# file that NAMES `Provenanced<...>` must also import the
 * namespace it lives in (`<ns>.Domain.Common`).  A compile-free stand-in for
 * `dotnet build /warnaserror`, which is the only other thing that catches this
 * and costs ~90s of docker per fixture.
 *
 * This exists because the carrier shipped broken: `projectEntityExpr` started
 * CONSTRUCTING `new Provenanced<int>(...)` inside the read handlers, where the
 * pre-carrier projection had been a bare property read (`found.TotalProvenance`)
 * that named no type and so needed no using.  The DTO file had the import (it
 * declares the component); the handler files did not — and every unit test
 * passed while `dotnet build` failed with
 * `CS0246: The type or namespace name 'Provenanced<>' could not be found`.
 *
 * Written as a SWEEP over the whole emitted tree rather than a list of known
 * handler paths, so a NEW emitter that inlines the projection is covered the day
 * it lands instead of the day someone remembers to add it here.
 */
describe("dotnet provenance — the carrier's namespace import follows every use", () => {
  it("every file naming `Provenanced<` imports its namespace", async () => {
    const f = await files();
    const offenders: string[] = [];
    for (const [path, content] of f) {
      if (!path.endsWith(".cs")) continue;
      // The declaration site itself IS the kernel namespace — it needs no using.
      if (path.endsWith("Kernel/ProvLineage.cs")) continue;
      if (!/\bProvenanced</.test(content)) continue;
      // Namespace-agnostic: the app namespace is derived from the DEPLOYABLE
      // name (`api` → `Api`), so pinning a literal would only test this fixture.
      const inKernel = /^namespace [A-Za-z0-9_]+\.Kernel;/m.test(content);
      if (!inKernel && !/using [A-Za-z0-9_]+\.Kernel;/.test(content)) offenders.push(path);
    }
    // A non-empty sweep would have caught the CS0246 without a docker build.
    expect(offenders, "files naming Provenanced<> without a Kernel using").toEqual([]);
    // Guard the guard: the sweep must actually REACH some files, or an emitter
    // rename would silently turn it into a vacuous pass.
    const seen = [...f].filter(([p, c]) => p.endsWith(".cs") && /\bProvenanced</.test(c));
    expect(seen.length, "the sweep saw at least the DTO + the read handlers").toBeGreaterThan(2);
  });

  it("the read handlers that project the carrier carry the using", async () => {
    const f = await files();
    // Named explicitly as well as swept above: these are the three read paths a
    // provenanced aggregate always emits, and the two that actually regressed.
    for (const handler of ["GetOrderByIdHandler", "AllHandler"]) {
      const src = dotnetFile(f, `api/Application/Orders/Queries/${handler}.cs`);
      expect(src, `${handler}.cs emitted`).toBeDefined();
      expect(src, `${handler}.cs projects the carrier`).toContain("new Provenanced<int>(");
      expect(src, `${handler}.cs imports Domain.Common`).toContain("using Api.Kernel;");
    }
  });
});

describe("dotnet provenance runtime", () => {
  it("emits the shared ProvLineage SDK + provenance_records POCO/configuration", async () => {
    const f = await files();
    const lineage = dotnetFile(f, "api/Domain/Common/ProvLineage.cs")!;
    expect(lineage).toContain("public sealed record ProvLineage(");
    expect(lineage).toContain("public sealed record ProvTarget(string Type, string Field);");
    expect(lineage).toContain("public static class ProvJson");
    expect(dotnetHas(f, "api/Infrastructure/Persistence/ProvenanceRecord.cs")).toBe(true);
    expect(
      dotnetHas(
        f,
        "api/Infrastructure/Persistence/Configurations/ProvenanceRecordConfiguration.cs",
      ),
    ).toBe(true);
  });

  it("maps the provenance_records DbSet on AppDbContext", async () => {
    const ctx = dotnetFile(await files(), "api/Infrastructure/Persistence/AppDbContext.cs")!;
    expect(ctx).toContain(
      "public DbSet<ProvenanceRecord> ProvenanceRecords => Set<ProvenanceRecord>();",
    );
    expect(ctx).toContain(
      "new global::Api.Platform.Persistence.Configurations.ProvenanceRecordConfiguration()",
    );
  });

  it("gives the aggregate a co-located lineage property + drain buffer", async () => {
    const entity = dotnetFile(await files(), "api/Domain/Orders/Order.cs")!;
    expect(entity).toContain("public ProvLineage? TotalProvenance { get; private set; }");
    expect(entity).toContain("private readonly List<ProvLineage> _provTraces = new();");
    expect(entity).toContain("public IReadOnlyList<ProvLineage> DrainProv()");
  });

  it("captures lineage at the provenanced write site", async () => {
    const entity = dotnetFile(await files(), "api/Domain/Orders/Order.cs")!;
    // inputs snapshotted before the write, lineage built + dual-sinked after.
    expect(entity).toMatch(/var __prov_0 = new List<ProvInput> \{/);
    expect(entity).toContain('new ProvLineage("');
    expect(entity).toContain('new ProvTarget("Order", "total")');
    expect(entity).toContain("this.TotalProvenance = __lin_0;");
    expect(entity).toContain("this._provTraces.Add(__lin_0);");
  });

  it("maps the co-located column with a jsonb value-converter", async () => {
    const cfg = dotnetFile(
      await files(),
      "api/Infrastructure/Persistence/Configurations/OrderConfiguration.cs",
    )!;
    expect(cfg).toContain('HasColumnName("total_provenance")');
    expect(cfg).toContain('HasColumnType("jsonb")');
    expect(cfg).toContain("JsonSerializer.Deserialize<ProvLineage>");
  });

  it("flushes the lineage buffer into provenance_records inside the save transaction", async () => {
    const repo = dotnetFile(await files(), "api/Infrastructure/Repositories/OrderRepository.cs")!;
    expect(repo).toContain("var __prov = aggregate.DrainProv();");
    expect(repo).toContain("foreach (var __lin in __prov)");
    expect(repo).toContain("_db.ProvenanceRecords.Add(new ProvenanceRecord");
    // staged BEFORE SaveChangesAsync → same transaction
    expect(repo.indexOf("DrainProv")).toBeLessThan(repo.indexOf("SaveChangesWithAsync"));
    // provenance_recorded (debug) announced once per non-empty flush
    expect(repo).toContain('_log.LogDebug("{Event} aggregate={Aggregate} count={Count}"');
  });

  it("stamps the request correlation id + scope id + actor id onto each provenance row (M3)", async () => {
    const f = await files();
    const rec = dotnetFile(f, "api/Infrastructure/Persistence/ProvenanceRecord.cs")!;
    expect(rec).toContain("public string? CorrelationId { get; set; }");
    expect(rec).toContain("public string? ScopeId { get; set; }");
    expect(rec).toContain("public string? ActorId { get; set; }");
    expect(rec).toContain("public string? ParentId { get; set; }");
    const cfg = dotnetFile(
      f,
      "api/Infrastructure/Persistence/Configurations/ProvenanceRecordConfiguration.cs",
    )!;
    expect(cfg).toContain('HasColumnName("correlation_id")');
    expect(cfg).toContain('HasColumnName("scope_id")');
    expect(cfg).toContain('HasColumnName("actor_id")');
    expect(cfg).toContain('HasColumnName("parent_id")');
    const repo = dotnetFile(f, "api/Infrastructure/Repositories/OrderRepository.cs")!;
    expect(repo).toContain("CorrelationId = RequestContext.Current?.CorrelationId,");
    expect(repo).toContain("ScopeId = RequestContext.Current?.ScopeId,");
    // The carrier's who-computed slice (provenance.md / request-context.md).
    expect(repo).toContain("ActorId = RequestContext.Current?.ActorId,");
    // The call-structure position — the caller frame's scope id (request-context.md).
    expect(repo).toContain("ParentId = RequestContext.Current?.ParentId,");
  });

  it("exposes the current lineage INSIDE the field's own carrier component", async () => {
    const f = await files();
    const resp = dotnetFile(f, "api/Application/Orders/Responses/OrderResponses.cs")!;
    // M-T6.12 — one `Provenanced<int> Total` component, not a bare `int Total`
    // plus a trailing `[JsonPropertyName("total_provenance")] ProvLineage?`.
    expect(resp).toContain("Provenanced<int> Total");
    expect(resp).not.toContain("TotalProvenance");
    expect(resp).toContain("using Api.Kernel;");
    // The projection folds the domain's split pair into that one argument.
    expect(resp + [...f.values()].join("\n")).toContain(
      "new Provenanced<int>(found.Total, found.TotalProvenance)",
    );
    // The shared generic record ships beside `ProvLineage`.
    const lineage = dotnetFile(f, "api/Domain/Common/ProvLineage.cs")!;
    expect(lineage).toContain(
      "public sealed record Provenanced<T>(T Value, ProvLineage? Lineage);",
    );
  });

  it("takes the co-located column and the history table from the MigrationsIR chain", async () => {
    const f = await files();
    const migrations = [...f.keys()].filter((k) =>
      /^api\/(?:[^/]+\/Infrastructure|Host)\/Migrations\/\d+_[^/]*\.cs$/.test(k),
    );
    // Only the context chain's own generation — no out-of-chain late
    // migration, and no deployable chain: the history table is the context's.
    expect(migrations.sort()).toEqual([expect.stringMatching(/_Ordering_Initial\.cs$/)]);
    const initial = f.get(migrations[0]!)!;
    // In the resolved dataSource schema (matching ToTable), as a column of the
    // aggregate's own CREATE TABLE.
    expect(initial).toMatch(
      /CREATE TABLE ""ordering"".""orders"" \([^;]*""total_provenance"" JSONB NULL/,
    );
    expect(initial).toContain('CREATE TABLE ""ordering"".""provenance_records""');
    expect(initial).toContain('CREATE INDEX ""provenance_records_correlation_idx""');
    // The EF mapping of the history table names the same schema.
    const history = dotnetFile(
      f,
      "api/Infrastructure/Persistence/Configurations/ProvenanceRecordConfiguration.cs",
    );
    expect(history).toContain('builder.ToTable("provenance_records", "ordering");');
    // The EF mapping names the same column.
    const cfg = dotnetFile(f, "OrderConfiguration.cs");
    expect(cfg).toContain('HasColumnName("total_provenance").HasColumnType("jsonb")');
  });

  it("marking an existing field `provenanced` adds its column in a NEW EF migration", async () => {
    const v1 = SOURCE;
    const v2 = SOURCE.replace("discount: int\n", "discount: int provenanced\n");
    const before = await generateEvolvedSystemFiles([v1]);
    const after = await generateEvolvedSystemFiles([v1, v2]);
    const migs = (m: Map<string, string>) =>
      [...m.keys()]
        .filter((k) => /^api\/(?:[^/]+\/Infrastructure|Host)\/Migrations\/\d+_[^/]*\.cs$/.test(k))
        .sort();
    for (const initial of migs(before)) expect(after.get(initial)).toBe(before.get(initial));
    const added = migs(after).filter((k) => !migs(before).includes(k));
    expect(added).toHaveLength(1);
    expect(after.get(added[0]!)).toContain(
      'ALTER TABLE ""ordering"".""orders"" ADD COLUMN IF NOT EXISTS ""discount_provenance"" JSONB NULL;',
    );
  });
});

describe("dotnet per-operation audit runtime", () => {
  it("emits the audit_records POCO/configuration + the writer seam", async () => {
    const f = await files();
    expect(dotnetHas(f, "api/Infrastructure/Persistence/AuditRecord.cs")).toBe(true);
    expect(
      dotnetHas(f, "api/Infrastructure/Persistence/Configurations/AuditRecordConfiguration.cs"),
    ).toBe(true);
    expect(dotnetHas(f, "api/Application/Common/IAuditWriter.cs")).toBe(true);
    expect(dotnetHas(f, "api/Infrastructure/Persistence/AuditWriter.cs")).toBe(true);
  });

  it("maps the audit_records DbSet on AppDbContext", async () => {
    const ctx = dotnetFile(await files(), "api/Infrastructure/Persistence/AppDbContext.cs")!;
    expect(ctx).toContain("public DbSet<AuditRecord> AuditRecords => Set<AuditRecord>();");
  });

  it("stages a before/after audit record in the audited command handler", async () => {
    const handler = dotnetFile(await files(), "api/Application/Orders/Commands/CancelHandler.cs")!;
    expect(handler).toContain("var __before = System.Text.Json.JsonSerializer.SerializeToNode(");
    expect(handler).toContain("var __after = System.Text.Json.JsonSerializer.SerializeToNode(");
    expect(handler).toContain("_audit.Stage(new AuditRecord");
    expect(handler).toContain('Action = "cancel"');
    expect(handler).toContain('TargetType = "Order"');
    // staged BEFORE the save → same transaction
    expect(handler.indexOf("_audit.Stage")).toBeLessThan(handler.indexOf("SaveAsync"));
    // audit_recorded (debug) announced after the stage; ILogger injected
    expect(handler).toContain("private readonly ILogger<CancelHandler> _log;");
    expect(handler).toContain(
      '_log.LogDebug("{Event} action={Action} target={Target} actor={Actor}", "audit_recorded", "cancel", "Order", RequestContext.Current?.PrincipalJson());',
    );
  });

  it("stamps actor + correlation id + scope id from the ambient RequestContext (M3)", async () => {
    const f = await files();
    const rec = dotnetFile(f, "api/Infrastructure/Persistence/AuditRecord.cs")!;
    expect(rec).toContain("public string? CorrelationId { get; set; }");
    expect(rec).toContain("public string? ScopeId { get; set; }");
    expect(rec).toContain("public string? ParentId { get; set; }");
    const cfg = dotnetFile(
      f,
      "api/Infrastructure/Persistence/Configurations/AuditRecordConfiguration.cs",
    )!;
    expect(cfg).toContain('HasColumnName("correlation_id")');
    expect(cfg).toContain('HasColumnName("scope_id")');
    expect(cfg).toContain('HasColumnName("parent_id")');
    const handler = dotnetFile(f, "api/Application/Orders/Commands/CancelHandler.cs")!;
    expect(handler).toContain("Actor = RequestContext.Current?.PrincipalJson(),");
    expect(handler).toContain("CorrelationId = RequestContext.Current?.CorrelationId,");
    expect(handler).toContain("ScopeId = RequestContext.Current?.ScopeId,");
    // The call-structure position — the caller frame's scope id (request-context.md).
    expect(handler).toContain("ParentId = RequestContext.Current?.ParentId,");
    expect(handler).toContain("using Api.Kernel;");
  });

  it("forces the ambient carrier to exist even with no auth + no trace (gate widen, M3)", async () => {
    // SOURCE has audited + provenanced but no `auth: required` and no --trace,
    // yet audit/provenance need RequestContext.Current to stamp correlation —
    // so the carrier + boundary middleware are now emitted.
    const f = await files();
    const rc = dotnetFile(f, "api/Domain/Common/RequestContext.cs")!;
    expect(rc).toContain("public sealed class RequestContext");
    expect(dotnetHas(f, "api/Middleware/RequestContextMiddleware.cs")).toBe(true);
    // No auth → no principal slice, so PrincipalJson is the null-returning form.
    expect(rc).toContain("public string? PrincipalJson() => null;");
    expect(rc).not.toContain("public User? CurrentUser");
  });

  it("opens a per-dispatch frame for audit/provenance even with no --trace (parentId enablement)", async () => {
    // The frame opener used to be --trace-only, so without it audit/provenance
    // rows all read the ROOT frame (degenerate scope id, null parent id).  It
    // is now emitted + registered whenever audit/provenance is present, so each
    // dispatch gets its own child frame and parentId chains to the caller.
    const f = await files();
    const behavior = dotnetFile(f, "api/Application/Common/ExecutionContextBehavior.cs");
    expect(behavior).toBeDefined();
    // It opens a child frame under the caller (root when none is active).
    expect(behavior!).toContain("var parent = RequestContext.Current;");
    expect(behavior!).toContain("RequestContext.OpenChild(parent)");
    expect(behavior!).toContain("RequestContext.OpenRoot(");
    expect(behavior!).toContain("using (RequestContext.Enter(frame))");
    // No --trace → the logger-less variant: no ILogger dependency, no logger
    // scope, no DomainLog shim.  Just the frame opener.
    expect(behavior!).not.toContain("ILogger");
    expect(behavior!).not.toContain("frame.Logger");
    expect(behavior!).not.toContain("BeginScope");
    expect(dotnetHas(f, "api/Domain/Common/DomainLog.cs")).toBe(false);
    // Registered in the Mediator pipeline so it actually runs per dispatch.
    const program = dotnetFile(f, "api/Program.cs")!;
    expect(program).toContain("typeof(Api.Platform.Application.ExecutionContextBehavior<,>));");
  });

  it("registers the IAuditWriter in Program.cs", async () => {
    const program = dotnetFile(await files(), "api/Program.cs")!;
    expect(program).toMatch(
      /AddScoped<Api\.Platform\.Application\.IAuditWriter, Api\.Platform\.Persistence\.AuditWriter>/,
    );
  });

  // The DDL is shared MigrationsIR (`auditTableShape`), rendered by the
  // ordinary module-migration emitter.
  it("creates the audit_records table through the shared migration emitter", async () => {
    const f = await files();
    const mig = [...f.entries()].find(
      ([p, c]) =>
        /api\/(?:[^/]+\/Infrastructure|Host)\/Migrations\/.*\.cs$/.test(p) &&
        c.includes("audit_records"),
    );
    expect(mig, "audit_records DDL must be emitted somewhere").toBeDefined();
    const sql = mig![1];
    expect(sql).toMatch(/audit_records/);
    expect(sql).toMatch(/correlation_id/);
    expect(sql).toMatch(/audit_records_target_idx/);
  });
});

// An audited op invoked inline in a workflow step produced no audit row — only
// the per-operation command handler stages one, and a workflow calls ops
// directly.  The workflow handler now stages it too (the sibling of the Hono
// gap).  Provenance needs nothing here: its flush lives in repo.SaveAsync, so a
// workflow's saves already capture it — unlike audit, which the handler stages.
const WF_SOURCE = `
system Shop {
  subdomain Core {
    context Ordering {
      aggregate Cart {
        label: string
        status: string
        operation close() audited { status := "closed" }
        operation rename(to: string) { label := to }
      }
      repository Carts for Cart { }
      workflow buildCart {
        create(name: string) {
          let cart = Cart.create(label: name, status: "open")
          cart.rename(name)
          cart.close()
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cartState { for: Ordering, kind: state, use: pg }
  deployable api { platform: dotnet, contexts: [Ordering], dataSources: [cartState], port: 8080 }
}
`;

describe("dotnet workflow audit", () => {
  async function wfHandler(source = WF_SOURCE): Promise<string> {
    const files = await generateSystemFiles(source);
    const key = [...files.keys()].find((k) => /Application\/Workflows\/.*Handler\.cs$/.test(k))!;
    return files.get(key)!;
  }

  it("stages an audit row for an audited op invoked inline in a workflow", async () => {
    const h = await wfHandler();
    // The handler injects the audit writer + stages a record bracketed by
    // before/after wire snapshots, mirroring the per-operation command handler.
    expect(h).toContain("private readonly IAuditWriter _audit;");
    expect(h).toContain(
      "public BuildCartHandler(ICartRepository carts, ILogger<BuildCartHandler> log, IAuditWriter audit)",
    );
    expect(h).toContain("var __wfAuditBefore0 = System.Text.Json.JsonSerializer.SerializeToNode(");
    expect(h).toContain("var __wfAuditAfter0 = System.Text.Json.JsonSerializer.SerializeToNode(");
    expect(h).toContain("_audit.Stage(new AuditRecord");
    expect(h).toContain('Action = "close",');
    expect(h).toContain('TargetType = "Cart",');
    expect(h).toContain("TargetId = cart.Id.Value.ToString(),");
    expect(h).toContain("Actor = RequestContext.Current?.PrincipalJson(),");
    // The carrier already opened a child frame for the workflow dispatch, so
    // the row's scope / parent ids come from it.
    expect(h).toContain("ParentId = RequestContext.Current?.ParentId,");
    // Staged before the save so it commits in the same SaveChangesAsync.
    expect(h.indexOf("_audit.Stage")).toBeLessThan(h.indexOf("SaveAsync"));
    // Only the audited op (close) is instrumented — the plain `rename` is a
    // bare call (one audit Stage total).
    expect(h.match(/_audit\.Stage\(/g)).toHaveLength(1);
    expect(h).toContain("cart.Rename(command.Name);");
  });

  it("no duplicate using directives (CS0105 would fail /warnaserror)", async () => {
    const usings = (await wfHandler()).split("\n").filter((l) => l.startsWith("using "));
    expect(usings).toHaveLength(new Set(usings).size);
  });

  it("leaves audit-free workflows without an audit writer or stage", async () => {
    const src = WF_SOURCE.replace("audited ", "");
    const h = await wfHandler(src);
    expect(h).not.toContain("IAuditWriter");
    expect(h).not.toContain("_audit.Stage");
  });
});
