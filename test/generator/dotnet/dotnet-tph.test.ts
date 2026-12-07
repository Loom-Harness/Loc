import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { describe, expect, it } from "vitest";
import { generateDotnetForContexts } from "../../../src/generator/dotnet/index.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";

// .NET TPH (sharedTable) emission — aggregate-inheritance.md I2.  The whole
// hierarchy maps to one EF table named for the abstract base, with a `kind`
// discriminator (value = the concrete's name, matching the Hono/Drizzle wire).
// The base owns the shared Id (EF Core native HasDiscriminator); concretes are
// derived entities that share the table and declare no Id of their own.

async function emitTph(): Promise<Map<string, string>> {
  const services = createDddServices(NodeFileSystem);
  const helper = parseHelper(services.Ddd);
  const doc = await helper(
    `
      system Acme {
        subdomain Registry {
          context Parties {
            abstract aggregate Party inheritanceUsing: sharedTable {
              name: string
            }
            aggregate Customer extends Party {
              creditLimit: int
            }
            aggregate Vendor extends Party {
              rating: int
            }
            repository Customers for Customer { }
            repository Vendors for Vendor { }
          }
        }
        deployable api {
          platform: dotnet
          contexts: [Parties]
          port: 8080
        }
      }
    `,
    { validation: true },
  );
  const loom = enrichLoomModel(lowerModel(doc.parseResult.value as Model));
  const sys = loom.systems[0]!;
  const dep = sys.deployables.find((d) => d.platform === "dotnet")!;
  const contexts = sys.subdomains.flatMap((m) => m.contexts);
  const ns = dep.name[0]!.toUpperCase() + dep.name.slice(1);
  return generateDotnetForContexts(contexts, ns, { deployable: dep, sys });
}

describe(".NET TPH emission", () => {
  it("the base is a mapped abstract entity that owns the shared Id", async () => {
    const out = await emitTph();
    const base = dotnetFile(out, "Party.cs") ?? "";
    expect(base).toContain("public abstract class Party");
    expect(base).toContain("public PartyId Id { get; internal set; }");
  });

  it("the base config maps one table + HasDiscriminator over the concretes", async () => {
    const out = await emitTph();
    const cfg = dotnetFile(out, "PartyConfiguration.cs") ?? "";
    expect(cfg).toContain('builder.ToTable("parties")');
    expect(cfg).toContain("builder.HasKey(x => x.Id)");
    expect(cfg).toContain('builder.HasDiscriminator<string>("kind")');
    expect(cfg).toContain('.HasValue<Customer>("Customer")');
    expect(cfg).toContain('.HasValue<Vendor>("Vendor")');
    // imports the concrete namespaces it names
    expect(cfg).toContain("using Api.Parties.Domain.Customers;");
    expect(cfg).toContain("using Api.Parties.Domain.Vendors;");
  });

  it("a concrete is a derived entity that shares the base Id (declares none)", async () => {
    const out = await emitTph();
    const cust = dotnetFile(out, "Customer.cs") ?? "";
    expect(cust).toContain("public sealed class Customer : Party");
    // Inherits Id from the base — must NOT re-declare it (CS0108 under /warnaserror).
    expect(cust).not.toContain("public CustomerId Id");
    // Its create factory mints the inherited PartyId, not a CustomerId.
    expect(cust).toContain("e.Id = new PartyId(");
  });

  // M-T5.7 — the identity type that LEAVES the hierarchy.  Every emitter renders
  // a referenced id as `<targetName>Id` from the IR's own `targetName`,
  // independently, in ~20 places, so a cross-aggregate `customer: Customer id`
  // produced `CustomerId` on the field / event record / commands / EF converter
  // while `ICustomerRepository.GetByIdAsync` took `PartyId` — CS1503 the first
  // time generated code passed one to the other.  A global ALIAS makes them one
  // CLR type, which is what the shared table already means.
  it("a TPH concrete's id class is a global alias for the hierarchy root's", async () => {
    const out = await emitTph();
    const at = (p: string): string => dotnetFile(out, p) ?? "";
    const alias = at("Domain/Ids/CustomerId.cs");
    // The alias rides in the GlobalUsings.cs of the contracts project and of
    // every project that sees it, so it outranks any namespace import there.
    const globals = at("Parties/Contracts/GlobalUsings.cs");
    expect(globals).toContain("global using CustomerId = Api.Parties.Contracts.PartyId;");
    // An alias, not a second struct: two distinct structs is exactly the bug.
    expect(alias).not.toContain("record struct CustomerId");
    expect(globals).toContain("global using VendorId = Api.Parties.Contracts.PartyId;");
    expect(at("Domain/Ids/VendorId.cs")).not.toContain("record struct VendorId");
    // The ROOT keeps a real struct — aliasing it to itself would be circular.
    expect(at("Domain/Ids/PartyId.cs")).toContain(
      "public readonly record struct PartyId(Guid Value)",
    );
  });

  it("a concrete config carries only its own columns (no ToTable/HasKey)", async () => {
    const out = await emitTph();
    const cfg = dotnetFile(out, "CustomerConfiguration.cs") ?? "";
    expect(cfg).toContain("IEntityTypeConfiguration<Customer>");
    expect(cfg).not.toContain("ToTable");
    expect(cfg).not.toContain("HasKey");
  });

  it("the DbContext exposes DbSet<Party> and does NOT Ignore the TPH base", async () => {
    const out = await emitTph();
    const db = dotnetFile(out, "AppDbContext.cs") ?? "";
    expect(db).toContain("DbSet<Party> Parties");
    expect(db).not.toContain("modelBuilder.Ignore<Party>()");
    expect(db).toContain("new Configurations.PartyConfiguration()");
  });

  // A `sharedTable` base with ZERO shared-table concretes.  Reachable and
  // legitimate: `loom.es-tph-forced-own-table` forces a `shape: embedded` /
  // `shape: document` / `persistedAs: eventLog` concrete to
  // `inheritanceUsing: ownTable`, so a hierarchy whose only concrete takes that
  // path leaves the base owning a table nothing shares.  That table has no
  // `kind` column, so the configuration maps no discriminator — and every
  // statement it does emit is terminated (an unterminated `HasDiscriminator`
  // opener is `CS1002`, and the project does not build).  Absence/wiring
  // string assertion: the childless base serves no read a booted tier could
  // observe.
  it("a TPH base with no shared-table concrete maps no discriminator and leaves no statement open", async () => {
    const services = createDddServices(NodeFileSystem);
    const helper = parseHelper(services.Ddd);
    const doc = await helper(
      `
        system Acme {
          subdomain Registry {
            context Parties {
              abstract aggregate Party inheritanceUsing: sharedTable {
                name: string
              }
              aggregate Customer extends Party shape: embedded, inheritanceUsing: ownTable {
                creditLimit: int
              }
              repository Customers for Customer { }
            }
          }
          deployable api {
            platform: dotnet
            contexts: [Parties]
            port: 8080
          }
        }
      `,
      { validation: true },
    );
    const loom = enrichLoomModel(lowerModel(doc.parseResult.value as Model));
    const sys = loom.systems[0]!;
    const dep = sys.deployables.find((d) => d.platform === "dotnet")!;
    const out = generateDotnetForContexts(
      sys.subdomains.flatMap((m) => m.contexts),
      "Api",
      {
        deployable: dep,
        sys,
      },
    );
    const cfg = dotnetFile(out, "PartyConfiguration.cs") ?? "";
    expect(cfg).toContain('builder.ToTable("parties"');
    expect(cfg).not.toContain("HasDiscriminator");
    expect(cfg).not.toContain(".HasValue<");
    // Nothing in the configuration body may be left dangling: every statement
    // line ends in `;`, `{` or `}`.  Asserting the shape rather than the one
    // known line keeps the gate honest if another chain grows the same bug.
    const body = cfg.split("\n").map((l) => l.trim());
    const dangling = body.filter(
      (l) => l.startsWith("builder.") && !l.endsWith(";") && !l.endsWith("("),
    );
    expect(dangling).toEqual([]);
  });
});
