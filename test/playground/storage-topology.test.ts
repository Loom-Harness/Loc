import { describe, expect, it } from "vitest";
import { bootPlan, DEFAULT_STORAGE } from "../../web/src/build/boot-plan.js";
import { migrationPlan, recordMigration } from "../../web/src/build/evolution.js";
import type {
  EvolutionTree,
  MigrationPlanOk,
  RecordMigrationOk,
  StoragePlan,
} from "../../web/src/build/protocol.js";
import type { BundleOk } from "../../web/src/bundle/protocol.js";
import type { VfsEntry } from "../../web/src/vfs/types.js";
import { asRoot } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// One playground database per Node deployable, as the generated compose file
// gives each backend: a `storage` names the server, so two deployables bound
// to one storage still keep databases of their own, each holding only the
// chains it hosts.
// ---------------------------------------------------------------------------

const ENTRY = "/workspace/main.ddd";

function tree(source: string, chain: VfsEntry[] = []): EvolutionTree {
  return { entryPath: ENTRY, files: [{ kind: "file", path: ENTRY, content: source }, ...chain] };
}

async function storages(source: string): Promise<StoragePlan[]> {
  const rec = await recordMigration({
    current: tree(source),
    name: "initial",
    now: "20261108120000",
    allowDestructive: false,
  });
  expect(rec.ok, JSON.stringify(rec.diagnostics)).toBe(true);
  const chain = (rec as RecordMigrationOk).files.map(
    (f): VfsEntry => ({ kind: "file", path: f.path, content: f.content }),
  );
  const r = await migrationPlan({ current: tree(source, chain) });
  expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
  return (r as MigrationPlanOk).storages;
}

const ids = (s: StoragePlan): string[] =>
  s.plan.kind === "chain" ? s.plan.units.map((u) => u.id) : [];

const ONE_STORAGE = asRoot(`subdomain Sales {
  context Sales has handlers { aggregate Customer is optimisticallyConcurrent, has crud { name: string } }
}
subdomain Billing {
  context Billing has handlers { aggregate Invoice is optimisticallyConcurrent, has crud { total: int } }
}
system Shop {
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  resource billingState { for: Billing, kind: state, use: primary }
  deployable sales { platform: node contexts: [Sales] dataSources: [salesState] port: 3000   serves: none
}
  deployable billing { platform: node contexts: [Billing] dataSources: [billingState] port: 3001   serves: none
}
}`);

const TWO_STORAGES = asRoot(`subdomain Sales {
  context Sales has handlers { aggregate Customer is optimisticallyConcurrent, has crud { name: string } }
}
subdomain Billing {
  context Billing has handlers { aggregate Invoice is optimisticallyConcurrent, has crud { total: int } }
}
system Shop {
  storage salesDb { type: postgres }
  storage billingDb { type: postgres }
  resource salesState { for: Sales, kind: state, use: salesDb }
  resource billingState { for: Billing, kind: state, use: billingDb }
  deployable sales { platform: node contexts: [Sales] dataSources: [salesState] port: 3000   serves: none
}
  deployable billing { platform: node contexts: [Billing] dataSources: [billingState] port: 3001   serves: none
}
}`);

describe("migrationPlan storages", () => {
  it("two Node deployables on one storage: two databases, each with only its chains", async () => {
    const out = await storages(ONE_STORAGE);
    expect(out.map((s) => [s.key, s.deployables, ids(s)])).toEqual([
      ["sales", ["sales"], ["20261108120000_sales_initial"]],
      ["billing", ["billing"], ["20261109120000_billing_initial"]],
    ]);
  });

  it("separate storages get separate databases, each with only its chains", async () => {
    const out = await storages(TWO_STORAGES);
    expect(out.map((s) => [s.key, s.deployables, ids(s)])).toEqual([
      ["sales", ["sales"], ["20261108120000_sales_initial"]],
      ["billing", ["billing"], ["20261109120000_billing_initial"]],
    ]);
  });
});

const ok = (code: string): BundleOk => ({
  ok: true,
  kind: "hono",
  code,
  size: code.length,
  durationMs: 0,
  fetchedUrls: [],
  diagnostics: [],
});

describe("bootPlan", () => {
  const chain = { kind: "chain" as const, units: [], unrecorded: null };

  it("binds each backend to its storage and opens only bound storages", () => {
    const { plan, islands } = bootPlan(
      [
        { slug: "reader", entry: "reader/http/index.ts", bundle: ok("r") },
        { slug: "writer", entry: "writer/http/index.ts", bundle: ok("w") },
      ],
      chain,
      [
        { key: "primary", deployables: ["writer", "reader"], plan: chain },
        { key: "deployable:other", deployables: ["other"], plan: chain },
      ],
      (key) => ({ dataDir: `opfs-ahp://loom-${key}`, island: key }),
    );
    expect(plan.storages.map((s) => s.key)).toEqual(["primary"]);
    expect(plan.backends).toEqual([
      { slug: "reader", bundleCode: "r", storage: "primary" },
      { slug: "writer", bundleCode: "w", storage: "primary" },
    ]);
    expect(islands).toEqual(["primary"]);
  });

  it("a backend with no database layer binds no storage, and a storage only it would bind stays closed", () => {
    const { plan, islands } = bootPlan(
      [
        { slug: "api", entry: "api/http/index.ts", bundle: ok("m"), database: false },
        { slug: "writer", entry: "writer/http/index.ts", bundle: ok("w") },
      ],
      chain,
      [
        { key: "primary", deployables: ["writer"], plan: chain },
        { key: "mocked", deployables: ["api"], plan: chain },
      ],
      (key) => ({ dataDir: `opfs-ahp://loom-${key}`, island: key }),
    );
    expect(plan.storages.map((s) => s.key)).toEqual(["primary"]);
    expect(plan.backends).toEqual([
      { slug: "api", bundleCode: "m" },
      { slug: "writer", bundleCode: "w", storage: "primary" },
    ]);
    expect(islands).toEqual(["primary"]);
  });

  it("a system whose only backend has no database layer opens no storage", () => {
    const { plan } = bootPlan(
      [{ slug: "api", entry: "api/http/index.ts", bundle: ok("m"), database: false }],
      chain,
      [],
      () => ({ dataDir: ":memory:", island: null }),
    );
    expect(plan.storages).toEqual([]);
    expect(plan.backends).toEqual([{ slug: "api", bundleCode: "m" }]);
  });

  it("a source without a system boots its one backend on the default storage", () => {
    const { plan, islands } = bootPlan(
      [{ slug: "", entry: "http/index.ts", bundle: ok("x") }],
      { kind: "unversioned" },
      [],
      () => ({ dataDir: ":memory:", island: null }),
    );
    expect(plan.storages).toEqual([
      { key: DEFAULT_STORAGE, dataDir: ":memory:", migrations: { kind: "unversioned" } },
    ]);
    expect(plan.backends[0]?.storage).toBe(DEFAULT_STORAGE);
    expect(islands).toEqual([]);
  });
});
