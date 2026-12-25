import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyPatches, diff, snapshot } from "../../src/api/index.js";
import { asRoot, generate, validate } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// The transport-neutral toolkit API (src/api/) — the one core every surface
// (CLI, MCP, LSP, web) shares.  Exercised directly here (no subprocess); the
// CLI tests cover the thin argv/stdout wrapper.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const CLEAN = asRoot(`context Sales has handlers {
  aggregate Order {
    total: int
  }
}
`);

const BARE = `context Sales has handlers {
  aggregate Order { customer: Customer }
  aggregate Customer { name: string }
}
`;

describe("toolkit: validate", () => {
  it("a clean source is ok with a populated outline", async () => {
    const r = await validate(CLEAN);
    expect(r.ok).toBe(true);
    expect(r.summary.errors).toBe(0);
    expect(r.outline.contexts.find((c) => c.name === "Sales")).toBeDefined();
  });

  it("a bad source is not ok and carries a coded diagnostic with a fixHint", async () => {
    const r = await validate(BARE, { path: "m.ddd" });
    expect(r.ok).toBe(false);
    expect(r.model).toBe("m.ddd");
    const bare = r.diagnostics.find((d) => d.code === "loom.bare-aggregate-in-type");
    expect(bare?.fixHint?.patch?.op).toBe("replace");
  });
});

describe("toolkit: generate", () => {
  it("reports the deployable manifest for a system source", async () => {
    const acme = fs.readFileSync(path.join(repoRoot, "examples", "acme.ddd"), "utf8");
    const r = await generate(acme);
    expect(r.ok).toBe(true);
    expect(r.deployables.length).toBeGreaterThan(0);
    for (const d of r.deployables) {
      expect(typeof d.name).toBe("string");
      expect(typeof d.platform).toBe("string");
      expect(typeof d.port).toBe("number");
    }
  });

  it("a bad source is not ok and lists no deployables", async () => {
    const r = await generate(BARE);
    expect(r.ok).toBe(false);
    expect(r.deployables).toEqual([]);
  });
});

// A minimal two-deployable system with a SQL backend, in two versions: `SYS_V2`
// adds an optional `note` column to `SYS_V1` — an additive, non-destructive
// change (the reverse direction drops it, which is destructive).
const SYS_V1 = asRoot(`system Shop {
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  api SellingApi has routes(of: Selling)
  deployable api { platform: node, contexts: [Sales], serves: SellingApi, dataSources: [st] }

  subdomain Selling {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        reference: string
        total: int
      }
    }
  }
}
`);

const SYS_V2 = SYS_V1.replace(
  "        total: int\n",
  "        total: int\n        note: string?\n",
);

describe("toolkit: diff (evolution)", () => {
  it("an added optional field is an additive, non-breaking migration + wire change", async () => {
    const r = await diff(SYS_V2, SYS_V1);
    expect(r.ok).toBe(true);
    expect(r.hasBaseline).toBe(true);
    expect(r.breaking).toBe(false);
    const mig = r.migrations.find((m) => m.steps.some((s) => s.op === "addColumn"));
    expect(mig).toBeDefined();
    expect(mig?.destructive).toBe(false);
    expect(mig?.steps.some((s) => /note/i.test(s.sql))).toBe(true);
    const wc = r.wireChanges.find((c) => c.field === "note");
    expect(wc?.breaking).toBe(false);
  });

  it("dropping a field is a destructive, breaking migration", async () => {
    const r = await diff(SYS_V1, SYS_V2);
    expect(r.ok).toBe(true);
    expect(r.breaking).toBe(true);
    const mig = r.migrations.find((m) => m.steps.some((s) => s.op === "dropColumn"));
    expect(mig?.destructive).toBe(true);
    expect(typeof mig?.destructiveMessage).toBe("string");
  });

  it("flags EVERY module the destructive gate refuses, not only the first", async () => {
    const twoModules = (extra: string) =>
      asRoot(`system Shop {
  storage primary { type: postgres }
  subdomain Selling {
    context Sales has handlers {
      aggregate Order has crud { reference: string ${extra} }
    }
  }
  subdomain Stocking {
    context Stock has handlers {
      aggregate Item has crud { sku: string ${extra} }
    }
  }
  resource salesState { for: Sales, kind: state, use: primary }
  resource stockState { for: Stock, kind: state, use: primary }
  deployable sales { platform: node, contexts: [Sales], dataSources: [salesState], port: 3000, serves: none }
  deployable stock { platform: node, contexts: [Stock], dataSources: [stockState], port: 3001, serves: none }
}
`);
    const r = await diff(twoModules(""), twoModules("note: string?"));
    expect(r.ok).toBe(true);
    expect(r.migrations.map((m) => [m.module, m.class]).sort()).toEqual([
      ["Sales", "breaking-for-data"],
      ["Stock", "breaking-for-data"],
    ]);
    expect(r.breakingForData).toBe(true);
  });

  it("with no baseline every system reads Initial and the wire diff is skipped", async () => {
    const r = await diff(SYS_V2);
    expect(r.ok).toBe(true);
    expect(r.hasBaseline).toBe(false);
    expect(r.migrations.every((m) => m.name === "Initial")).toBe(true);
    expect(r.wireChanges).toEqual([]);
  });

  it("a source with no system block is ok but has nothing to evolve", async () => {
    const r = await diff(CLEAN);
    expect(r.ok).toBe(true);
    expect(r.migrations).toEqual([]);
    expect(r.diagnostics.some((d) => d.code === "loom.no-system")).toBe(true);
  });

  it("a broken current source is not ok and carries its diagnostics", async () => {
    const r = await diff(BARE);
    expect(r.ok).toBe(false);
    expect(r.migrations).toEqual([]);
    expect(r.diagnostics.length).toBeGreaterThan(0);
  });

  it("a current source the IR validator refuses is not ok, so no migration is derived from it", async () => {
    // `index:` names a field the aggregate no longer has: the AST checks pass,
    // phase ⑦ refuses it.
    const stale = SYS_V1.replace(
      "resource st { for: Sales, kind: state, use: primary }",
      "resource st { for: Sales, kind: state, use: primary, index: [Order.note] }",
    );
    const r = await diff(stale, SYS_V1);
    expect(r.ok).toBe(false);
    expect(r.migrations).toEqual([]);
    expect(r.diagnostics.map((d) => d.code)).toContain("loom.resource-index-unknown-column");
  });
});

describe("toolkit: snapshot (provenance capture)", () => {
  it("captures a rule snapshot for a model with a provenanced field", async () => {
    const prov = fs.readFileSync(
      path.join(repoRoot, "web", "src", "examples", "provenance-system.ddd"),
      "utf8",
    );
    const r = await snapshot(prov);
    expect(r.ok).toBe(true);
    expect(r.files.length).toBeGreaterThan(0);
    for (const f of r.files) {
      expect(f.path).toMatch(/^provenance\/.*\.json$/);
      expect(() => JSON.parse(f.content)).not.toThrow();
    }
  });

  it("a model with no provenanced field captures nothing (still ok)", async () => {
    const r = await snapshot(SYS_V2);
    expect(r.ok).toBe(true);
    expect(r.files).toEqual([]);
  });
});

describe("toolkit: validate → fixHint → applyPatches → validate (closed loop)", () => {
  it("applying the fix yields a clean model", async () => {
    const before = await validate(BARE);
    const patches = before.diagnostics
      .map((d) => d.fixHint?.patch)
      .filter((p): p is NonNullable<typeof p> => p !== undefined);
    const applied = await applyPatches(BARE, patches);
    expect(applied.ok).toBe(true);
    const after = await validate(applied.text);
    expect(after.ok).toBe(true);
  });
});
