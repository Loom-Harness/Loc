// Gate for D-MIGRATE-WORKFLOW (docs/decisions).
import { describe, expect, it } from "vitest";
import type { SchemaSnapshot } from "../../src/ir/types/migrations-ir.js";
import {
  BASE_VERSION,
  type ChainEntry,
  chainMigrations,
  dropForkTails,
  EMPTY_CHAIN,
  entryId,
  entryPath,
  headSnapshots,
  INITIAL_RESERVATION,
  type MigrationChain,
  MigrationChainError,
  MigrationDriftError,
  parseChain,
  parseForkedChain,
  recordGeneration,
  serializeEntry,
} from "../../src/system/migration-chain.js";
import type { MigrationDelta } from "../../src/system/migrations-builder.js";
import { generateSystemFiles, recordChain } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

// ---------------------------------------------------------------------------
// The committed migration chains (`src/system/migration-chain.ts`): numbering
// across chains, the one-list rule per chain, and what `generate system` does
// with them.
// ---------------------------------------------------------------------------

const schema = (...tables: string[]): SchemaSnapshot => ({
  schemaVersion: 1,
  tables: tables.map((name) => ({
    name,
    ownerModule: "A",
    columns: [{ name: "id", type: { kind: "uuid" }, nullable: false }],
    primaryKey: ["id"],
    foreignKeys: [],
    indexes: [],
  })),
});

const delta = (module: string, initial: boolean, ...tables: string[]): MigrationDelta => ({
  chain: "context",
  module,
  storageName: "",
  baseline: initial ? null : schema(),
  next: schema(...tables),
  steps: tables.map((name) => ({ op: "dropTable" as const, name })),
  name: "ignored",
});

const files = (chain: MigrationChain) =>
  chain.entries.map((e) => ({ name: entryPath(e), content: serializeEntry(e) }));

describe("recordGeneration — numbering", () => {
  it("numbers from the clock, reserving INITIAL_RESERVATION after each initial", () => {
    const entries = recordGeneration(EMPTY_CHAIN, [delta("A", true, "a"), delta("B", true, "b")], {
      name: "initial",
      now: "20261025120000",
    });
    expect(entries.map((e) => e.version)).toEqual([
      "20261025120000",
      String(20261025120000n + INITIAL_RESERVATION),
    ]);
    // Each chain's first entry starts its own chain.
    expect(entries.map((e) => e.parent)).toEqual([null, null]);
    expect(entries.map((e) => e.name)).toEqual(["Initial", "Initial"]);
    expect(entries.map(entryPath)).toEqual([
      "contexts/A/20261025120000_initial.json",
      `contexts/B/${String(20261025120000n + INITIAL_RESERVATION)}_initial.json`,
    ]);
  });

  it("links each entry to its own chain's head, numbered above every chain", () => {
    const first = recordGeneration(
      EMPTY_CHAIN,
      [delta("A", true, "a"), { ...delta("api", true, "_outbox"), chain: "deployable" }],
      { name: "initial", now: "20261025120000" },
    );
    const [next] = recordGeneration({ entries: first }, [delta("A", false, "b")], {
      name: "add-b",
      now: "20261025120000",
    });
    // A's second entry follows A's Initial, not the deployable chain's entry
    // recorded after it…
    expect(next!.parent).toBe("20261025120000_initial");
    // …but is numbered above that entry and its initial reservation.
    expect(BigInt(next!.version)).toBe(BigInt(first[1]!.version) + INITIAL_RESERVATION);
    expect(first.map(entryPath)).toEqual([
      "contexts/A/20261025120000_initial.json",
      `deployables/api/${first[1]!.version}_initial.json`,
    ]);
  });

  it("keeps a context and a deployable of one name apart", () => {
    const [ctx, dep] = recordGeneration(
      EMPTY_CHAIN,
      [delta("api", true, "a"), { ...delta("api", true, "_outbox"), chain: "deployable" }],
      { name: "initial", now: BASE_VERSION },
    );
    expect(dep!.parent).toBeNull();
    expect(headSnapshots({ entries: [ctx!, dep!] }).read("context:api")?.tables[0]?.name).toBe("a");
    expect(headSnapshots({ entries: [ctx!, dep!] }).read("deployable:api")?.tables[0]?.name).toBe(
      "_outbox",
    );
  });

  it("numbers above the head when the clock is behind it", () => {
    const first = recordGeneration(EMPTY_CHAIN, [delta("A", true, "a")], {
      name: "initial",
      now: "20261025120000",
    });
    const chain = { entries: first };
    const [next] = recordGeneration(chain, [delta("A", false, "b")], {
      name: "add-b",
      now: "20200101000000",
    });
    expect(BigInt(next!.version)).toBe(20261025120000n + INITIAL_RESERVATION);
    expect(next!.parent).toBe("20261025120000_initial");
    expect(next!.name).toBe("AddB");
  });

  it("numbers every generation with a real calendar instant, above its floor", () => {
    // An initial on the last day of a month, a second initial after it, and a
    // step recorded with the clock behind them: each lands on a floor whose
    // plain integer addition names a day that does not exist.
    const initials = recordGeneration(
      EMPTY_CHAIN,
      [delta("A", true, "a"), delta("B", true, "b"), delta("C", true, "c")],
      { name: "initial", now: "20261130235959" },
    );
    const chain = { entries: initials };
    const later = recordGeneration(chain, [delta("A", false, "d"), delta("B", false, "e")], {
      name: "more",
      now: "20261130235959",
    });
    expect([...initials, ...later].map((e) => e.version)).toEqual([
      "20261130235959",
      "20261201235959",
      "20261202235959",
      "20261203235959",
      "20261204000000",
    ]);
  });

  it("records nothing for a delta with no steps", () => {
    const entries = recordGeneration(EMPTY_CHAIN, [{ ...delta("A", true), steps: [] }], {
      name: "initial",
      now: BASE_VERSION,
    });
    expect(entries).toEqual([]);
  });

  it("refuses a name that is not kebab-case", () => {
    expect(() =>
      recordGeneration(EMPTY_CHAIN, [delta("A", true, "a")], { name: "AddB", now: BASE_VERSION }),
    ).toThrow(MigrationChainError);
  });

  it("refuses a name the chain already has", () => {
    const chain = {
      entries: recordGeneration(EMPTY_CHAIN, [delta("A", true, "a")], {
        name: "initial",
        now: BASE_VERSION,
      }),
    };
    const once = {
      entries: [
        ...chain.entries,
        ...recordGeneration(chain, [delta("A", false, "b")], { name: "add-b", now: BASE_VERSION }),
      ],
    };
    expect(() =>
      recordGeneration(once, [delta("A", false, "c")], { name: "add-b", now: BASE_VERSION }),
    ).toThrow(/already has a migration named AddB/);
  });

  it("marks an entry recorded under --allow-destructive", () => {
    const [e] = recordGeneration(EMPTY_CHAIN, [delta("A", true, "a")], {
      name: "initial",
      now: BASE_VERSION,
      allowDestructive: true,
    });
    expect(e!.allowDestructive).toBe(true);
    expect(JSON.parse(serializeEntry(e!)).allowDestructive).toBe(true);
  });
});

describe("parseChain — one list per chain", () => {
  const twoGenerations = (): MigrationChain => {
    const first = recordGeneration(EMPTY_CHAIN, [delta("A", true, "a")], {
      name: "initial",
      now: BASE_VERSION,
    });
    const second = recordGeneration({ entries: first }, [delta("A", false, "b")], {
      name: "add-b",
      now: BASE_VERSION,
    });
    return { entries: [...first, ...second] };
  };

  it("round-trips a recorded chain, in order whatever the file order", () => {
    const chain = twoGenerations();
    const parsed = parseChain([...files(chain)].reverse());
    expect(parsed.entries.map((e) => e.version)).toEqual(chain.entries.map((e) => e.version));
  });

  it("ignores files that are not .json", () => {
    const parsed = parseChain([...files(twoGenerations()), { name: "README.md", content: "#" }]);
    expect(parsed.entries).toHaveLength(2);
  });

  it("refuses two heads — what two branches that each recorded a migration look like", () => {
    const chain = twoGenerations();
    const [root, child] = chain.entries as [ChainEntry, ChainEntry];
    const sibling: ChainEntry = {
      ...child,
      version: String(BigInt(child.version) + 1n),
      name: "AddC",
    };
    expect(() => parseChain(files({ entries: [root, child, sibling] }))).toThrow(
      /migrations\/contexts\/A\/ has two heads/,
    );
  });

  it("reads two branches that recorded into different chains as one chain each", () => {
    // Branch 1 recorded A's second generation, branch 2 B's first, both on top
    // of the same history: no fork, each chain one list.
    const chain = twoGenerations();
    const [, child] = chain.entries as [ChainEntry, ChainEntry];
    const [b] = recordGeneration({ entries: [chain.entries[0]!] }, [delta("B", true, "c")], {
      name: "initial",
      now: String(BigInt(child.version) + 1n),
    });
    const merged = parseChain(files({ entries: [...chain.entries, b!] }));
    expect(merged.entries.map((e) => `${e.module}:${e.name}`)).toEqual([
      "A:Initial",
      "A:AddB",
      "B:Initial",
    ]);
    expect(parseForkedChain(files(merged))).toBeNull();
  });

  it("refuses one version in two chains", () => {
    const chain = twoGenerations();
    const [, child] = chain.entries as [ChainEntry, ChainEntry];
    const other: ChainEntry = { ...child, module: "B", parent: null, name: "Initial" };
    expect(() => parseChain(files({ entries: [...chain.entries, other] }))).toThrow(
      /are both numbered .*unique across every chain/,
    );
    // …which `migrate rebase` resolves: the chain sorting later re-records
    // from the clashing entry on.
    const forked = parseForkedChain(files({ entries: [...chain.entries, other] }));
    expect(
      forked?.forks.map((f) => [f.module, f.tails[0].length, f.tails[1].map(entryId)]),
    ).toEqual([["B", 0, [entryId(other)]]]);
    const { kept } = dropForkTails(forked!, 1);
    expect(kept.entries.map((e) => e.module)).toEqual(["A", "A"]);
  });

  it("refuses an entry of another chain on a concurrent build's reserved version", () => {
    const chain = twoGenerations();
    const [root, child] = chain.entries as [ChainEntry, ChainEntry];
    const concurrent: ChainEntry = {
      ...child,
      steps: [
        {
          op: "addIndex",
          index: { name: "a_x_idx", table: "a", columns: ["x"], unique: false },
          concurrently: true,
        },
      ],
    };
    const other: ChainEntry = {
      ...root,
      module: "B",
      version: String(BigInt(child.version) + 1n),
    };
    expect(() => parseChain(files({ entries: [root, concurrent, other] }))).toThrow(
      /reserves version/,
    );
  });

  it("refuses an entry outside a chain directory, and the one-list layout", () => {
    const [root] = twoGenerations().entries as [ChainEntry];
    expect(() =>
      parseChain([{ name: `${entryId(root)}.json`, content: serializeEntry(root) }]),
    ).toThrow(/its path must be migrations\/contexts\/A\//);
    expect(() =>
      parseChain([
        {
          name: `${root.version}_a_initial.json`,
          content: JSON.stringify({ ...root, format: 1, chain: undefined }),
        },
      ]),
    ).toThrow(/one list across every module/);
  });

  it("reads two branches' migrations as a fork, even when they drew the same version", () => {
    // Both branches recorded on top of the same Initial with the clock behind
    // its reservation, so both entries are numbered the same.
    const chain = twoGenerations();
    const [root, child] = chain.entries as [ChainEntry, ChainEntry];
    const sibling: ChainEntry = { ...child, name: "AddC" };
    const forked = parseForkedChain(files({ entries: [root, child, sibling] }));
    const fork = forked?.forks[0];
    expect(forked?.forks).toHaveLength(1);
    expect(fork?.base.map(entryId)).toEqual([entryId(root)]);
    expect(fork?.tails.map((t) => t.map((e) => e.name))).toEqual([["AddB"], ["AddC"]]);
    // Dropping the later tail keeps the shared list and the other tail.
    const { kept, moved } = dropForkTails(forked!, 1);
    expect(kept.entries.map((e) => e.name)).toEqual(["Initial", "AddB"]);
    expect(moved.map((e) => e.name)).toEqual(["AddC"]);
    // …and the one-list reader says how to resolve it.
    expect(() => parseChain(files({ entries: [root, child, sibling] }))).toThrow(
      /ddd migrate rebase/,
    );
  });

  it("reads a linear chain as no fork", () => {
    expect(parseForkedChain(files(twoGenerations()))).toBeNull();
  });

  it("refuses a chain that splits three ways", () => {
    const [root, child] = twoGenerations().entries as [ChainEntry, ChainEntry];
    const c: ChainEntry = { ...child, name: "AddC" };
    const d: ChainEntry = { ...child, name: "AddD" };
    expect(() => parseForkedChain(files({ entries: [root, child, c, d] }))).toThrow(
      /more than two ways/,
    );
  });

  it("refuses a parent that is not in the directory", () => {
    const [, child] = twoGenerations().entries as [ChainEntry, ChainEntry];
    expect(() => parseChain(files({ entries: [child] }))).toThrow(/which is not in migrations/);
  });

  it("refuses an entry numbered at or below its parent", () => {
    const [root, child] = twoGenerations().entries as [ChainEntry, ChainEntry];
    const bad: ChainEntry = { ...child, version: root.version, parent: entryId(root) };
    expect(() =>
      parseChain([
        { name: entryPath(root), content: serializeEntry(root) },
        { name: entryPath(bad), content: serializeEntry({ ...bad }) },
      ]),
    ).toThrow(MigrationChainError);
  });

  it("refuses a file whose name does not match its contents", () => {
    const [root] = twoGenerations().entries as [ChainEntry];
    expect(() =>
      parseChain([{ name: "contexts/A/renamed.json", content: serializeEntry(root) }]),
    ).toThrow(/its path must be/);
  });

  it("refuses unparseable JSON, naming the file", () => {
    expect(() => parseChain([{ name: "x.json", content: "<<<<<<< HEAD" }])).toThrow(
      /migrations\/x\.json is not valid JSON/,
    );
  });

  it("gives each chain's head schema as the next baseline", () => {
    const chain = twoGenerations();
    expect(
      headSnapshots(chain)
        .read("context:A")
        ?.tables.map((t) => t.name),
    ).toEqual(["b"]);
    expect(headSnapshots(chain).read("context:B")).toBeNull();
  });

  it("renders every entry with its chain's previous schema as its baseline", () => {
    const [first, second] = chainMigrations(twoGenerations());
    expect(first!.baseline).toBeNull();
    expect(second!.baseline?.tables.map((t) => t.name)).toEqual(["a"]);
  });
});

describe("generate system with a chain", () => {
  const model = (fields: string) => `system S {
  subdomain Sales {
    context Sales has handlers {
      aggregate Order has crud { ${fields} }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable api { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 3000 }
}`;
  const V1 = withPlurals(model("label: string"));
  const V2 = withPlurals(model("label: string  note: string?"));

  it("renders every recorded generation, from the chain alone", async () => {
    const out = await generateSystemFiles(V2, { migrationChain: await recordChain([V1, V2]) });
    const sql = [...out.keys()].filter((k) => /^api\/migrations\/.*\.sql$/.test(k)).sort();
    const second = String(BigInt(BASE_VERSION) + INITIAL_RESERVATION);
    expect(sql).toEqual([
      `api/migrations/contexts/Sales/${second}_sales_initial.sql`,
      expect.stringMatching(/^api\/migrations\/contexts\/Sales\/\d+_sales_gen1\.sql$/),
      `api/migrations/deployables/api/${BASE_VERSION}_api_initial.sql`,
    ]);
    expect(out.get(sql[1]!)).toContain('ADD COLUMN "note"');
  });

  it("refuses a model that has moved past the chain's head", async () => {
    // Mutation-checked: removing the drift check in `systemMigrations` makes
    // this generate render the stale chain silently.
    await expect(
      generateSystemFiles(V2, { migrationChain: await recordChain([V1]) }),
    ).rejects.toThrow(MigrationDriftError);
  });

  it("without a chain, renders each chain's initial migration from the model", async () => {
    const out = await generateSystemFiles(V2);
    const sql = [...out.keys()].filter((k) => /^api\/migrations\/contexts\/.*\.sql$/.test(k));
    expect(sql).toEqual([
      `api/migrations/contexts/Sales/${String(BigInt(BASE_VERSION) + INITIAL_RESERVATION)}_sales_initial.sql`,
    ]);
    expect(out.get(sql[0]!)).toContain('"note"');
  });

  describe("a context the model no longer declares", () => {
    const two = (withCore: boolean) =>
      withPlurals(`system S {
  subdomain Ware {
    context Wx has handlers {
      aggregate Product has crud { name: string }
    }
  }
${
  withCore
    ? `  subdomain Core {
    context Cx has handlers {
      aggregate Project is optimisticallyConcurrent, has crud { name: string }
    }
  }
`
    : ""
}  api WareApi has routes(of: Ware)
${withCore ? "  api CoreApi has routes(of: Core)\n" : ""}  storage pg { type: postgres }
  resource wst { for: Wx, kind: state, use: pg }
${withCore ? "  resource cst { for: Cx, kind: state, use: pg }\n" : ""}  deployable api { platform: node  contexts: [${withCore ? "Wx, Cx" : "Wx"}]  dataSources: [${withCore ? "wst, cst" : "wst"}]  serves: [${withCore ? "WareApi, CoreApi" : "WareApi"}]  port: 3000 }
}`);

    it("is refused by the destructive gate, not silently dropped from the chain", async () => {
      // Mutation-checked: without `removedContextDeltas` the removal derives no
      // step, and this resolves instead of refusing.
      await expect(
        recordChain([two(true), two(false)], { allowDestructive: false }),
      ).rejects.toThrow(/DROP TABLE cx\.projects/);
      await expect(
        generateSystemFiles(two(false), { migrationChain: await recordChain([two(true)]) }),
      ).rejects.toThrow(MigrationDriftError);
    });

    it("records the drop under --allow-destructive and keeps rendering the chain on its host", async () => {
      const chain = await recordChain([two(true), two(false)]);
      const cx = chain.entries.filter((e) => e.module === "Cx");
      expect(cx.map((e) => e.name)).toEqual(["Initial", "Gen1"]);
      expect(cx[1]!.host).toBe("api");
      expect(cx[1]!.schema.tables).toEqual([]);
      const out = await generateSystemFiles(two(false), { migrationChain: chain });
      const sql = [...out.keys()].filter((k) => /^api\/migrations\/contexts\/Cx\/.*\.sql$/.test(k));
      expect(sql.map((k) => out.get(k)!.includes("DROP TABLE"))).toEqual([false, true]);
    });

    it("closes the chain: once dropped, nothing is left to record", async () => {
      const chain = await recordChain([two(true), two(false)]);
      await expect(
        generateSystemFiles(two(false), { migrationChain: chain }),
      ).resolves.toBeDefined();
    });
  });

  it("writes no migration state into the output tree", async () => {
    const out = await generateSystemFiles(V2, { migrationChain: await recordChain([V1, V2]) });
    expect([...out.keys()].filter((k) => k.startsWith("provenance/"))).toEqual([]);
  });

  const durable = `system S {
  subdomain Sales {
    context Sales has handlers {
      event Placed { order: Order id }
      aggregate Order is optimisticallyConcurrent, has crud {
        label: string
        operation place() { emit Placed { order: this.id } }
      }
      channel Lifecycle {
        carries: Placed
        delivery: broadcast
        retention: log
      }
      projection Overview keyed by order {
        order: Order id
        placed: bool
        on(e: Placed) { placed := true }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable api { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 3000 }
}`;

  it("records the runtime tables in the deployable's chain, the context's in its own", async () => {
    const chain = await recordChain([withPlurals(durable)]);
    expect(chain.entries.map((e) => entryPath(e))).toEqual([
      `deployables/api/${BASE_VERSION}_initial.json`,
      `contexts/Sales/${String(BigInt(BASE_VERSION) + INITIAL_RESERVATION)}_initial.json`,
    ]);
    const [dep, ctx] = chain.entries as [ChainEntry, ChainEntry];
    expect(dep.schema.tables.map((t) => t.name)).toEqual([
      "__idempotency_key",
      "__inbox",
      "__outbox",
    ]);
    expect(dep.schema.tables.every((t) => t.schema === "api")).toBe(true);
    expect(ctx.schema.tables.map((t) => t.schema)).toEqual(ctx.schema.tables.map(() => "sales"));
    expect(ctx.schema.tables.map((t) => t.name)).toContain("orders");
  });
});
