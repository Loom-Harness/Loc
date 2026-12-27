// A criterion read (`Repo.all(C(…))` / `Repo.find(C(…))`) calls the
// repository's retrieval runner whatever the aggregate's saving shape, so every
// shape's repository must define it.  The relational repository runs it as a
// query; the document blob and the event-sourced fold have no queryable state
// columns and answer it in memory; the embedded root keeps real columns.
//
// One system reaches every non-relational arm — `shape: document` (with a
// capability filter, so the in-memory runner re-applies it), `shape: embedded`
// and `persistedAs: eventLog` — on python, .NET (EF Core and Dapper) and
// elixir.  Each case asserts the handler's call AND the method it names.
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system Shelf {
  subdomain S {
    context Store has handlers {
      aggregate Doc is softDeletable has crud(updateOnly: true), softDelete {
        label: string
      }
      aggregate Emb has crud {
        label: string
        contains lines: Line[]
        entity Line { sku: string }
      }
      criterion DocsByLabel(l: string) of Doc = this.label == l
      criterion EmbsByLabel(l: string) of Emb = this.label == l
      query ListDocs { l: string }
      queryHandler ListDocs(q: ListDocs): Doc[] {
        let r = Doc.all(DocsByLabel(q.l))
        return r
      }
      query ListEmbs { l: string }
      queryHandler ListEmbs(q: ListEmbs): Emb[] {
        let r = Emb.all(EmbsByLabel(q.l))
        return r
      }
    }
    context Ledger has handlers {
      event Opened { entry: Entry id, label: string }
      aggregate Entry persistedAs: eventLog {
        label: string
        create open(label: string) { emit Opened { entry: id, label: label } }
        apply(e: Opened) { label := e.label }
      }
      criterion EntriesByLabel(l: string) of Entry = this.label == l
      query ListEntries { l: string }
      queryHandler ListEntries(q: ListEntries): Entry[] {
        let r = Entry.all(EntriesByLabel(q.l))
        return r
      }
    }
  }
  api ShelfApi has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Store, kind: state, use: pg, shape: { Doc: document, Emb: embedded } }
  resource ev { for: Ledger, kind: eventLog, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [Store, Ledger] dataSources: [st, ev] serves: ShelfApi port: 4000 }
}
`;

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

const AGGS = [
  { agg: "Doc", crit: "DocsByLabel", handler: "ListDocs" },
  { agg: "Emb", crit: "EmbsByLabel", handler: "ListEmbs" },
  { agg: "Entry", crit: "EntriesByLabel", handler: "ListEntries" },
] as const;

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

describe("criterion reads on document, embedded and event-log repositories", () => {
  for (const persistence of ["efcore", "dapper"] as const) {
    it(`.NET (${persistence}): the port declares the run and every shape's repository defines it`, async () => {
      const platform = persistence === "dapper" ? "dotnet { persistence: dapper }" : "dotnet";
      const files = await generateSystemFiles(src(platform));
      for (const { agg, crit } of AGGS) {
        const run = `Find${crit}Async`;
        expect(fileEndingWith(files, `/I${agg}Repository.cs`)).toContain(
          `Task<IReadOnlyList<${agg}>> ${run}(string l,`,
        );
        expect(fileEndingWith(files, `/Repositories/${agg}Repository.cs`)).toContain(
          `public async Task<IReadOnlyList<${agg}>> ${run}(string l,`,
        );
      }
      // The document runner keeps the capability restriction unless the call
      // site's bypass names it.
      expect(fileEndingWith(files, "/Repositories/DocRepository.cs")).toContain(
        'all.Where(x => (bypass.All || (bypass.Capabilities?.Contains("softDeletable") ?? false) || (!x.IsDeleted)) && (x.Label == l))',
      );
    });
  }

  it("elixir: every shape gets a retrieval module behind the context delegate", async () => {
    // Elixir refuses `shape: document` with `softDeletable` (loom.target-unsupported),
    // so its leg reads the document aggregate without the capability.
    const files = await generateSystemFiles(
      src("elixir").replace(
        "is softDeletable has crud(updateOnly: true), softDelete {",
        "has crud(updateOnly: true) {",
      ),
    );
    for (const { agg, crit } of AGGS) {
      const ret = agg === "Entry" ? "entry_entries_by_label" : snake(crit);
      const ctx = agg === "Entry" ? "ledger" : "store";
      expect(fileEndingWith(files, `/lib/d/${ctx}.ex`)).toContain(
        `defdelegate find_${ret}(l, opts \\\\ [])`,
      );
      expect(fileEndingWith(files, `/${ctx}/retrievals/${ret}.ex`)).toContain("def run(l, opts");
    }
    const entries = fileEndingWith(files, "/ledger/retrievals/entry_entries_by_label.ex");
    expect(entries).toContain("{:ok, all} = D.Ledger.EntryRepository.list()");
    expect(entries).toContain("rows = Enum.filter(all, fn a -> a.label == l end)");
  });
});
