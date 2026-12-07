import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
import { generateFixtureBackend } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// .NET document-persistence emission (`normalised(false)`).
//
// The document axis (D-DOCUMENT-AXIS): a `normalised(false)` aggregate
// persists as ONE JSONB document (`<Agg>Document` record: id / data /
// version) round-tripped via System.Text.Json through `<Agg>Snapshot`
// DTOs and the entity's `ToSnapshot()` / `FromSnapshot(...)` methods —
// instead of the normalised table-per-entity tree + join tables.
//
// `examples/document.ddd` pairs a document `Cart` (root + CartItem
// parts + Money VO + enum + Customer reference) with a normalised
// `Customer`, so this asserts BOTH the document path is emitted AND
// the normalised path for a sibling aggregate is untouched.  The
// `dotnet build /warnaserror` gate lives in
// test/e2e/generated-dotnet-build.test.ts.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

/** The `.NET` project for a bare-context example, hosted on one deployable. */
function generateExample(file: string): Promise<Map<string, string>> {
  return generateFixtureBackend(readFileSync(path.join(repoRoot, file), "utf8"), "dotnet");
}

describe(".NET document-persistence emission (normalised(false))", () => {
  let files: Map<string, string>;
  beforeAll(async () => {
    files = await generateExample("examples/document.ddd");
  });

  it("emits the document record (POCO) instead of a normalised entity config", () => {
    const _keys = [...files.keys()];
    // Document path artefacts present…
    expect(dotnetHas(files, "Infrastructure/Persistence/Documents/CartDocument.cs")).toBe(true);
    expect(
      dotnetHas(files, "Infrastructure/Persistence/Configurations/CartDocumentConfiguration.cs"),
    ).toBe(true);
    expect(dotnetHas(files, "Domain/Carts/CartSnapshots.cs")).toBe(true);
    // …and the normalised entity configuration is NOT emitted for it.
    expect(dotnetHas(files, "Infrastructure/Persistence/Configurations/CartConfiguration.cs")).toBe(
      false,
    );

    const poco = dotnetFile(files, "Infrastructure/Persistence/Documents/CartDocument.cs")!;
    expect(poco).toContain("public sealed class CartDocument");
    expect(poco).toContain("public Guid Id { get; set; }");
    expect(poco).toContain('public string Data { get; set; } = "{}";');
    expect(poco).toContain("public int RowVersion { get; set; }");
  });

  it("configures the Data column as jsonb with a concurrency-token Version", () => {
    const cfg = dotnetFile(
      files,
      "Infrastructure/Persistence/Configurations/CartDocumentConfiguration.cs",
    )!;
    expect(cfg).toContain("IEntityTypeConfiguration<CartDocument>");
    expect(cfg).toContain('builder.ToTable("carts", "shopping");');
    // Every property is mapped to the migration's snake_case column — EF's
    // default PascalCase (`Id`/`Data`/`Version`) does not match the DDL, so an
    // unqualified mapping yields `column c.Id does not exist` at runtime.
    expect(cfg).toContain('builder.Property(x => x.Id).HasColumnName("id").ValueGeneratedNever();');
    expect(cfg).toContain(
      'builder.Property(x => x.Data).HasColumnName("data").HasColumnType("jsonb");',
    );
    expect(cfg).toContain(
      'builder.Property(x => x.RowVersion).HasColumnName("row_version").IsConcurrencyToken();',
    );
  });

  it("emits snapshot records mirroring the entity tree (root + parts)", () => {
    const snaps = dotnetFile(files, "Domain/Carts/CartSnapshots.cs")!;
    expect(snaps).toContain("public sealed record CartSnapshot");
    expect(snaps).toContain("public CartId Id { get; init; }");
    expect(snaps).toContain("public CustomerId CustomerId { get; init; }");
    expect(snaps).toContain("public CartStatus Status { get; init; }");
    expect(snaps).toContain("public List<CartItemSnapshot> Items { get; init; } = new();");
    // Contained part snapshot carries ParentId + the part's own fields.
    expect(snaps).toContain("public sealed record CartItemSnapshot");
    expect(snaps).toContain("public CartId ParentId { get; init; }");
    expect(snaps).toContain("public Money UnitPrice { get; init; } = default!;");
  });

  it("emits ToSnapshot/FromSnapshot on the root and the contained part", () => {
    const cart = dotnetFile(files, "Domain/Carts/Cart.cs")!;
    expect(cart).toContain("internal CartSnapshot ToSnapshot()");
    expect(cart).toContain("Items = _items.Select(__x => __x.ToSnapshot()).ToList(),");
    expect(cart).toContain("internal static Cart FromSnapshot(CartSnapshot s)");
    // Parts rehydrate into the private backing list, then invariants run
    // once over the full tree.
    expect(cart).toContain(
      "foreach (var __it in s.Items) e._items.Add(CartItem.FromSnapshot(__it));",
    );
    expect(cart).toContain("e.AssertInvariants();");

    const item = dotnetFile(files, "Domain/Carts/CartItem.cs")!;
    expect(item).toContain("internal CartItemSnapshot ToSnapshot()");
    expect(item).toContain("internal static CartItem FromSnapshot(CartItemSnapshot s)");
    expect(item).toContain("e.ParentId = s.ParentId;");
  });

  it("repository (de)serialises Data via the snapshot + bumps Version", () => {
    const repo = dotnetFile(files, "Infrastructure/Repositories/CartRepository.cs")!;
    // Save: serialise ToSnapshot, insert with Version 1 or bump existing.
    // RS-14: `versioned` is default-on, so the next version is resolved BEFORE
    // serialising and stamped into the snapshot — the wire `version` of a
    // document aggregate comes from `data`, so bumping only the row left it
    // frozen at its created value forever.  `data.version` and the column can
    // no longer disagree.
    // M-T6.98: the write-time CAS compares against the HANDLE's version (or
    // `If-Match`) — the concurrency token's original value — not the re-read
    // tracked row a sibling handle may already have advanced.
    expect(repo).toContain("var __expected = expectedVersion ?? aggregate.RowVersion;");
    expect(repo).toContain(
      "if (__existing != null) _db.Entry(__existing).Property(x => x.RowVersion).OriginalValue = __expected;",
    );
    expect(repo).toContain("var __nextVersion = __existing == null ? 1 : __expected + 1;");
    expect(repo).toContain(
      "var __data = System.Text.Json.JsonSerializer.Serialize(aggregate.ToSnapshot() with { RowVersion = __nextVersion }, __json);",
    );
    expect(repo).toContain(
      "_db.Carts.Add(new CartDocument { Id = aggregate.Id.Value, Data = __data, RowVersion = __nextVersion });",
    );
    expect(repo).toContain("__existing.RowVersion = __nextVersion;");
    // Load: deserialise + FromSnapshot.
    expect(repo).toContain(
      "return Cart.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<CartSnapshot>(__doc.Data, __json)!);",
    );
  });

  it("routes the DbSet to the document record and skips the join layer", () => {
    const dbctx = dotnetFile(files, "Infrastructure/Persistence/AppDbContext.cs")!;
    expect(dbctx).toContain("public DbSet<CartDocument> Carts => Set<CartDocument>();");
    expect(dbctx).toContain("new Configurations.CartDocumentConfiguration()");
    // Sibling normalised aggregate is untouched — still a plain DbSet<T>.
    expect(dbctx).toContain("public DbSet<Customer> Customers => Set<Customer>();");
  });

  it("leaves the sibling normalised aggregate on the relational path", () => {
    const _keys = [...files.keys()];
    expect(
      dotnetHas(files, "Infrastructure/Persistence/Configurations/CustomerConfiguration.cs"),
    ).toBe(true);
    expect(dotnetHas(files, "Infrastructure/Persistence/Documents/CustomerDocument.cs")).toBe(
      false,
    );
    // No snapshot/ToSnapshot leaks into the normalised entity.
    const customer = dotnetFile(files, "Domain/Customers/Customer.cs")!;
    expect(customer).not.toContain("ToSnapshot");
  });

  // shape: embedded: queryable root row + contained parts folded into a
  // JSONB column via EF owned-types `.ToJson()`.  Unlike `document`, the
  // entity/repository/DbSet are the NORMAL relational ones — only the EF
  // configuration changes, so reads stay real SQL.
  it("embedded: folds the containment into a JSONB column via OwnsMany().ToJson()", () => {
    const cfg = dotnetFile(
      files,
      "Infrastructure/Persistence/Configurations/WishlistConfiguration.cs",
    )!;
    expect(cfg).toContain("IEntityTypeConfiguration<Wishlist>");
    // Root scalar / `X id` columns stay (queryable + indexed).
    expect(cfg).toContain("builder.Property(x => x.CustomerId).HasConversion");
    expect(cfg).toContain("builder.HasIndex(x => x.CustomerId);");
    // Containment folds to one JSONB column — no child table.
    expect(cfg).toContain('builder.OwnsMany<WishItem>("_items", o => {');
    expect(cfg).toContain('o.ToJson("items");');
    expect(cfg).not.toContain("o.ToTable(");
    expect(cfg).not.toContain('o.WithOwner().HasForeignKey("ParentId")');
  });

  it("embedded: uses the normal entity + DbSet<T> + relational repository (real SQL reads)", () => {
    const _keys = [...files.keys()];
    // No document POCO / snapshot for an embedded aggregate.
    expect(dotnetHas(files, "Infrastructure/Persistence/Documents/WishlistDocument.cs")).toBe(
      false,
    );
    expect(dotnetHas(files, "Domain/Wishlists/WishlistSnapshots.cs")).toBe(false);
    const dbctx = dotnetFile(files, "Infrastructure/Persistence/AppDbContext.cs")!;
    expect(dbctx).toContain("public DbSet<Wishlist> Wishlists => Set<Wishlist>();");
    const repo = dotnetFile(files, "Infrastructure/Repositories/WishlistRepository.cs")!;
    // A read is a real SQL WHERE over the entity set, not in-memory over
    // rehydrated documents.
    expect(repo).toContain(
      "_db.Wishlists.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken)",
    );
    expect(repo).not.toContain("FromSnapshot");
    // Entity carries no snapshot machinery.
    const wishlist = dotnetFile(files, "Domain/Wishlists/Wishlist.cs")!;
    expect(wishlist).not.toContain("ToSnapshot");
  });
});
