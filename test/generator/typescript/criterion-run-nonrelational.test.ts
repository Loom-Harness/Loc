// A criterion read (`Repo.all(C(…))` / `Repo.find(C(…))`) calls the
// repository's `run<Retrieval>` whatever the aggregate's saving shape, so every
// node repository must define it — on BOTH persistence adapters.  The
// relational repository runs it as SQL; the document blob and the event-log
// fold have no queryable state columns and answer it in memory; the embedded
// root keeps real columns, so its runner is the SQL query with a per-row
// hydrate.
//
// One routed system reaches every non-relational arm — `shape: document` (with
// a capability filter, so the in-memory runner re-applies it, plus a sorted
// retrieval and an `ignoring` call site), `shape: embedded` and
// `persistedAs: eventLog` — on drizzle and on MikroORM.  Each case asserts the
// handler's call AND the method it names; the runner's in-memory semantics are
// then EXECUTED over fabricated rows.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const src = (platform: string) => `
system Shelf {
  capability hideable { hidden: bool  filter this.hidden == false }
  subdomain S {
    context Store has handlers {
      aggregate Doc is hideable has crud {
        label: string
        rank: int
      }
      aggregate Emb has crud {
        label: string
        contains lines: Line[]
        entity Line { sku: string }
      }
      criterion DocsByLabel(l: string) of Doc = this.label == l
      criterion DocsAny(l: string) of Doc = this.label != l
      retrieval Ranked(l: string) of Doc { where DocsByLabel(l) sort: [rank desc] }
      criterion EmbsByLabel(l: string) of Emb = this.label == l
      query LabelledDocs { l: string }
      queryHandler LabelledDocs(q: LabelledDocs): Doc[] {
        let r = Doc.all(DocsByLabel(q.l))
        return r
      }
      query RankedDocs { l: string }
      queryHandler RankedDocs(q: RankedDocs): Doc[] {
        let r = Doc.all(Ranked(q.l))
        return r
      }
      query AllDocs { l: string }
      queryHandler AllDocs(q: AllDocs): Doc[] {
        let r = Doc.all(DocsAny(q.l)) ignoring hideable
        return r
      }
      query LabelledEmbs { l: string }
      queryHandler LabelledEmbs(q: LabelledEmbs): Emb[] {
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
      query LabelledEntries { l: string }
      queryHandler LabelledEntries(q: LabelledEntries): Entry[] {
        let r = Entry.all(EntriesByLabel(q.l))
        return r
      }
    }
  }
  api ShelfApi has routes(of: S) {
    route GET "/docs/by-label" send Store.LabelledDocs
    route GET "/docs/ranked" send Store.RankedDocs
    route GET "/docs/all" send Store.AllDocs
    route GET "/embs/by-label" send Store.LabelledEmbs
    route GET "/entries/by-label" send Ledger.LabelledEntries
  }
  storage pg { type: postgres }
  resource st { for: Store, kind: state, use: pg, shape: { Doc: document, Emb: embedded } }
  resource ev { for: Ledger, kind: eventLog, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [Store, Ledger] resources: [st, ev] serves: ShelfApi port: 4000 }
}

language Domain { term Doc { plural: Docs } term Emb { plural: Embs } term Line { plural: Lines } term Entry { plural: Entries } }
`;

const ADAPTERS = [
  ["drizzle", "node"],
  ["mikroorm", "node { persistence: mikroorm }"],
] as const;

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

/** One `async <name>(` method of a repository class, up to the next one. */
function methodBody(file: string, name: string): string {
  const start = file.indexOf(`  async ${name}(`);
  expect(start, `method ${name} not emitted`).toBeGreaterThanOrEqual(0);
  return file.slice(start, file.indexOf("\n  }\n", start) + 4);
}

/** Every criterion read (`find<Criterion>`) the handlers call on `<handle>.` in
 *  the emitted dispatch files; the plain list and by-id reads take no criterion. */
function calledRuns(files: Map<string, string>, handle: string): string[] {
  const dispatch = [...files.entries()]
    .filter(([k]) => /\/(store|ledger)\/dispatch\.ts$/.test(k))
    .map(([, v]) => v)
    .join("\n");
  return [...dispatch.matchAll(new RegExp(`\\b${handle}\\.(find\\w+)\\(`, "g"))]
    .map((m) => m[1]!)
    .filter((name) => name !== "findAll" && name !== "findById");
}

const AGGS = [
  { agg: "Doc", handle: "docs", file: "doc.repository.ts" },
  { agg: "Emb", handle: "embs", file: "emb.repository.ts" },
  { agg: "Entry", handle: "entries", file: "entry.repository.ts" },
] as const;

describe.each(
  ADAPTERS,
)("node %s: criterion reads on non-relational repositories", (_, platform) => {
  it("every run the handlers call is a method of that shape's repository", async () => {
    const files = await generateSystemFiles(src(platform));
    for (const { handle, file } of AGGS) {
      const runs = calledRuns(files, handle);
      expect(runs.length, `no run call on ${handle}`).toBeGreaterThan(0);
      const repo = fileEndingWith(files, `/${file}`);
      for (const run of runs) {
        expect(repo, `${file} lacks ${run}`).toContain(
          `  async ${run}(l: string, page?: { offset?: number; limit?: number }): Promise<`,
        );
      }
    }
  });

  it("the document runner re-applies the capability unless the call site ignores it", async () => {
    const files = await generateSystemFiles(src(platform));
    const repo = fileEndingWith(files, "/doc.repository.ts");
    expect(methodBody(repo, "findByLabel")).toContain(
      "const result = all.filter((x) => ((x.hidden === false)) && (x.label === l));",
    );
    // `Docs.all(DocsAny(l)) ignoring hideable` runs its own stance-named
    // retrieval: the bypassed conjunct is gone,
    // the criterion stays.
    const anyBody = methodBody(repo, "findAnyIgnoringHideable");
    expect(anyBody).toContain("const result = all.filter((x) => (x.label !== l));");
    expect(anyBody).not.toContain("hidden");
  });

  it("the embedded runner is the SQL query, hydrated per row", async () => {
    const files = await generateSystemFiles(src(platform));
    const repo = fileEndingWith(files, "/emb.repository.ts");
    const body = methodBody(repo, "findByLabel");
    expect(body).toMatch(/limit/);
    expect(body).toContain("embFromRow(row)");
    expect(repo.slice(repo.indexOf("const embFromRow"))).toMatch(/^[^;]*lineFromDoc\(/);
    expect(body).not.toContain(".filter((x) =>");
  });

  it("the event-log runner filters the folded streams", async () => {
    const files = await generateSystemFiles(src(platform));
    const body = methodBody(fileEndingWith(files, "/entry.repository.ts"), "findByLabel");
    expect(body).toContain("const all = await this._loadAll();");
    expect(body).toContain("const result = all.filter((x) => (x.label === l));");
  });

  // Execute the document runner's tail over fabricated rows: capability, then
  // criterion, then the `sort:` term (desc, ties keep the id-ordered load),
  // then the call-site page.
  it("filters, sorts and pages in memory (executed)", async () => {
    const files = await generateSystemFiles(src(platform));
    const repo = fileEndingWith(files, "/doc.repository.ts");
    const ranked = "findRanked";
    const body = methodBody(repo, ranked);
    const lines = body.split("\n");
    const from = lines.findIndex((l) => l.includes("const result = all.filter"));
    const to = lines.findIndex((l) => l.includes("requestLog()"));
    expect(from).toBeGreaterThan(0);
    const tail = lines.slice(from, to).join("\n");
    type Row = { id: string; label: string; rank: number; hidden: boolean };
    const run = new Function("all", "l", "page", `${tail}\nreturn paged;`) as (
      all: Row[],
      l: string,
      page?: { offset?: number; limit?: number },
    ) => Row[];
    const rows: Row[] = [
      { id: "1", label: "a", rank: 1, hidden: false },
      { id: "2", label: "a", rank: 5, hidden: false },
      { id: "3", label: "a", rank: 9, hidden: true },
      { id: "4", label: "b", rank: 7, hidden: false },
      { id: "5", label: "a", rank: 5, hidden: false },
    ];
    expect(run(rows, "a").map((r) => r.id)).toEqual(["2", "5", "1"]);
    expect(run(rows, "a", { offset: 1, limit: 1 }).map((r) => r.id)).toEqual(["5"]);
    expect(run(rows, "a", { limit: 0 })).toEqual([]);
  });
});
