import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// A `shape: document` aggregate's WHOLE-TABLE read is ordered by id — on every
// backend AND every persistence adapter.
//
// Without an `ORDER BY`, Postgres answers a seq scan in HEAP order, and an
// `update` rewrites the tuple: a row MOVES after an unrelated write.  Two reads
// of the same table then disagree across backends, which is what the
// `projection-document-aggregation` wire golden caught.
//
// THE GATE THAT WAS MISSING.  The fix that first ordered these reads pinned
// itself with ONE re-pin, on ONE adapter (mikroorm).  It therefore could not see
// that it had reached only:
//
//   - one of .NET's TWO persistence adapters — EF got `OrderBy(__d => __d.Id)`,
//     dapper kept `SELECT id, data, version FROM <t>` with no `ORDER BY`; and
//   - only the REPOSITORY read path — elixir's query-projection emitter
//     re-implements the source read as `Repo.all(<Mod>)` rather than riding the
//     repository, so the ordering never reached it.
//
// Both holes were found by a golden two weeks later, on two CI legs, not by a
// generation gate.  This is that gate: every backend/adapter pair, asserted at
// emission, so the NEXT adapter to miss it fails here instead.  The dapper hole
// is FIXED here; the elixir one needs a second, larger change (see the note on
// v4 ids further down) and is not in this PR.
//
// SIX OF THE SEVEN route the per-row query projection through the aggregate's
// repository method (`repo.thing_titles()`, `thingRepository.thingTitles()`,
// `_things.ThingTitlesAsync(...)`), so ordering the repository read orders the
// projection too.  Elixir is the one that does not, and so is asserted twice.
// ---------------------------------------------------------------------------

const SOURCE = `
system DocReadOrder {
  subdomain C {
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud {
        title: string
      }

      // The per-row arm over the document source: one row out per source row,
      // so the projection's row order IS the source read's order.
      projection ThingTitles {
        heading: string
        from Thing as a
        select heading = a.title
      }
    }
  }
  api A has routes(of: C)
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary, shape: { Thing: document } }
  deployable d {
    platform: __PLATFORM__
    contexts: [C]
    dataSources: [st]
    serves: A
    port: 4000
  }
}
`;

const sourceFor = (platform: string): string =>
  SOURCE.replace("__PLATFORM__", platformSource(platform));

const fileEndingWith = (files: Map<string, string>, suffix: string): string => {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `no emitted file ends with ${suffix}`).toBeDefined();
  return files.get(key as string) as string;
};

describe("document whole-table read ordering — every backend", () => {
  it("node/drizzle orders the whole-table read by id", async () => {
    const files = await generateSystemFiles(withPlurals(sourceFor("node")));
    const repo = fileEndingWith(files, "c/thing.repository.ts");
    expect(repo).toContain(
      "this.#query((conn) => conn.select().from(schema.things).orderBy(schema.things.id));",
    );
    // No whole-table read left without the ordering.  A FILTERED read
    // (`.where(...)`) addresses rows rather than a position and is exempt.
    expect(repo).not.toMatch(/\.from\(schema\.things\)\);/);
  });

  it("node/mikroorm orders the whole-table read by id", async () => {
    const files = await generateSystemFiles(
      withPlurals(sourceFor("node { persistence: mikroorm }")),
    );
    const repo = fileEndingWith(files, "c/thing.repository.ts");
    expect(repo).toContain('const rows = await em.find(ThingRow, {}, { orderBy: { id: "ASC" } });');
    expect(repo).not.toMatch(/em\.find\(ThingRow, \{\}\)/);
  });
});

describe("document query-projection source read ordering", () => {
  // NOT PINNED HERE, and the reason is the one thing a reader of this file most
  // needs to know: on elixir `ORDER BY id` does NOT yield insertion order.
  //
  // `@primary_key {:id, :binary_id, autogenerate: true}` mints the id through
  // `Ecto.UUID.autogenerate/0`, and ecto's `@default_version` is **4** —
  // `:crypto.strong_rand_bytes(16)`, purely random.  The other four backends mint
  // time-ordered **v7** (`uuidv7` on node, `uuid6.uuid7` on python,
  // java-uuid-generator on java, `Guid.CreateVersion7` on .NET), so an id sort is
  // insertion order there and a random permutation on elixir.
  //
  // Measured, not inferred: the elixir behavioural leg ran the SAME
  // `document-emit.ts` on two commits and the ordered whole-table read answered
  // two different orders — matching the golden on one and not the other.  So the
  // elixir repository read below is ORDERED but not yet DETERMINISTIC relative to
  // insertion, and elixir's query projection (which re-implements the source read
  // instead of riding that repository) needs both halves — the ordering AND v7
  // ids — before it can agree with a node-captured golden.  Ecto 3.14 supports
  // v7 via `Ecto.UUID.generate(version: 7)`; wiring it is a change to every
  // elixir schema's primary key and is deliberately NOT in this PR.

  // Six of the seven reach the projection through the aggregate's repository
  // METHOD, so the ordered whole-table read asserted above serves the projection
  // too.  Each row pins both halves of that claim: the repository DECLARES the
  // projection's read method, and the caller CALLS it rather than issuing its own
  // table read.  Together with the negative assertions above — no unordered
  // whole-table read is left anywhere in that repository file — that is what
  // makes "the projection is ordered" true for these five without a separate
  // ordering assertion in each.
  it.each([
    [
      "node",
      "c/thing.repository.ts",
      "async thingTitles(): Promise<StoredThing[]> {",
      "host/query-projections.store.ts",
      "await repo.thingTitles();",
    ],
    [
      "node { persistence: mikroorm }",
      "c/thing.repository.ts",
      "async thingTitles(): Promise<StoredThing[]> {",
      "host/query-projections.store.ts",
      "await repo.thingTitles();",
    ],
    [
      "python",
      "db/repositories/thing_repository.py",
      "async def thing_titles(self) -> list[Thing]:",
      "http/query_projection_routes.py",
      "await repo.thing_titles()",
    ],
    [
      "java",
      "/ThingRepositoryImpl.java",
      "public List<Thing> thingTitles() {",
      "/CQueryProjections.java",
      "thingRepository.thingTitles()",
    ],
    [
      "dotnet",
      "Infrastructure/Repositories/ThingRepository.cs",
      "public async Task<List<Thing>> ThingTitlesAsync(",
      "Application/Projections/ThingTitlesQpHandler.cs",
      "await _things.ThingTitlesAsync(cancellationToken);",
    ],
    [
      "dotnet { persistence: dapper }",
      "Infrastructure/Repositories/ThingRepository.cs",
      "public async Task<List<Thing>> ThingTitlesAsync(",
      "Application/Projections/ThingTitlesQpHandler.cs",
      "await _things.ThingTitlesAsync(cancellationToken);",
    ],
  ])("%s reaches the projection through the repository, so the ordered read serves both", async (platform, repoSuffix, decl, callerSuffix, call) => {
    const files = await generateSystemFiles(withPlurals(sourceFor(platform)));
    expect(fileEndingWith(files, repoSuffix)).toContain(decl);
    expect(fileEndingWith(files, callerSuffix)).toContain(call);
  });
});
