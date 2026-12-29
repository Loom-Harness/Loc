import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { asRoot, asRoots } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// `ddd diff` — one test per classification rule, run through the real CLI:
// each wire rule is breaking-for-clients, each destructive-gate refusal is
// breaking-for-data, a declared rename is a rename (one wire change, a
// compatible RENAME COLUMN), and the exit code answers the gate.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(path.resolve(here, "..", ".."), "bin", "cli.js");

function run(args: string[], cwd: string): { stdout: string; stderr: string; status: number } {
  const r = spawnSync("node", [cli, ...args], { cwd, encoding: "utf8" });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status ?? -1 };
}

const model = (fields: string, extra = "") => `system S {
  subdomain Sales {
    context Sales has handlers {
      enum Status { New, Paid, Lost }
      aggregate Order has crud { ${fields} }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable api { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 3000 }
}
${extra}
language Domain { term Order { plural: Orders } }
`;

const BASE_FIELDS = "label: string  qty: int  amount: decimal  note: string?  status: Status";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-diff-"));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(asRoots(files))) {
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

interface Report {
  ok: boolean;
  wireCompared: boolean;
  breaking: boolean | null;
  breakingForClients: boolean | null;
  breakingForData: boolean;
  baseline: { kind: string };
  wireChanges: { kind: string; field?: string; class: string }[];
  migrations: { class: string; destructive: boolean; steps: { op: string; sql: string }[] }[];
}

/** `ddd diff --json` of `next` against `old` as a `--baseline` file. */
function diffJson(old: string, next: string): { status: number; report: Report } {
  const dir = project({ "old.ddd": old, "app.ddd": next });
  const r = run(["diff", "app.ddd", "--baseline", "old.ddd", "--json"], dir);
  return { status: r.status, report: JSON.parse(r.stdout) as Report };
}

// Every test spawns the CLI one to four times; on a loaded machine one spawn
// alone can take tens of seconds.
const SPAWNING = { timeout: 180_000 };

describe("ddd diff — classification rules", SPAWNING, () => {
  it("an added optional field is compatible and exits 0", () => {
    const { status, report } = diffJson(model(BASE_FIELDS), model(`${BASE_FIELDS}  memo: string?`));
    // The read record and both request records (create and update) gain it.
    const added = (entity: string) =>
      expect.objectContaining({
        entity,
        kind: "property-added-optional",
        field: "memo",
        class: "compatible",
      });
    expect(report.wireChanges).toEqual([
      added("schema CreateOrderRequest"),
      added("schema OrderResponse"),
      added("schema UpdateOrderRequest"),
    ]);
    expect(report.migrations.map((m) => m.class)).toEqual(["compatible"]);
    expect(report.breaking).toBe(false);
    expect(status).toBe(0);
  });

  it("a dropped field breaks clients and data", () => {
    const { status, report } = diffJson(
      model(BASE_FIELDS),
      model(BASE_FIELDS.replace("  note: string?", "")),
    );
    expect(report.wireChanges).toContainEqual(
      expect.objectContaining({
        kind: "property-removed",
        field: "note",
        class: "breaking-for-clients",
      }),
    );
    expect(report.migrations).toEqual([
      expect.objectContaining({ class: "breaking-for-data", destructive: true }),
    ]);
    expect(report.breakingForClients).toBe(true);
    expect(report.breakingForData).toBe(true);
    expect(status).toBe(1);
  });

  it("a removed enum member breaks clients", () => {
    const { status, report } = diffJson(
      model(BASE_FIELDS),
      model(BASE_FIELDS).replace("enum Status { New, Paid, Lost }", "enum Status { New, Paid }"),
    );
    expect(report.wireChanges).toContainEqual(
      expect.objectContaining({
        entity: "schema Status",
        kind: "property-type-changed",
        from: "enum(New|Paid|Lost)",
        to: "enum(New|Paid)",
        class: "breaking-for-clients",
      }),
    );
    expect(report.breakingForClients).toBe(true);
    expect(status).toBe(1);
  });

  it("a narrowed carrier breaks clients and data", () => {
    const { status, report } = diffJson(
      model(BASE_FIELDS),
      model(BASE_FIELDS.replace("amount: decimal", "amount: int")),
    );
    expect(report.wireChanges).toContainEqual(
      expect.objectContaining({
        kind: "property-type-changed",
        field: "amount",
        class: "breaking-for-clients",
      }),
    );
    expect(report.migrations).toEqual([
      expect.objectContaining({ class: "breaking-for-data", destructive: true }),
    ]);
    expect(status).toBe(1);
  });

  it("optional → required breaks clients and data", () => {
    const { status, report } = diffJson(
      model(BASE_FIELDS),
      model(BASE_FIELDS.replace("note: string?", "note: string")),
    );
    expect(report.wireChanges).toContainEqual(
      expect.objectContaining({
        kind: "property-made-required",
        field: "note",
        class: "breaking-for-clients",
      }),
    );
    expect(report.migrations).toEqual([
      expect.objectContaining({ class: "breaking-for-data", destructive: true }),
    ]);
    expect(status).toBe(1);
  });

  it("a declared rename is ONE rename and compatible for data", () => {
    const { report } = diffJson(
      model(BASE_FIELDS),
      model(
        BASE_FIELDS.replace("qty: int", "quantity: int"),
        'migration "rename-qty" { Order.qty -> quantity }\n',
      ),
    );
    // Reported as the rename it is — not a dropped `qty` plus an added
    // `quantity` — on the read record and on each request record that
    // carries the field, and still breaking for clients: the wire name moved.
    const renamed = (entity: string) =>
      expect.objectContaining({
        entity,
        kind: "property-renamed",
        field: "quantity",
        class: "breaking-for-clients",
      });
    // The list's `sort` key moves with the column: a client that sorted by
    // `qty` is refused.
    expect(report.wireChanges).toEqual([
      expect.objectContaining({
        entity: "GET /api/orders",
        kind: "parameter-type-changed",
        field: "query:sort",
        class: "breaking-for-clients",
      }),
      renamed("schema CreateOrderRequest"),
      renamed("schema OrderResponse"),
      renamed("schema UpdateOrderRequest"),
    ]);
    // The data side is a RENAME COLUMN, which the destructive gate passes.
    expect(report.migrations).toEqual([
      expect.objectContaining({ class: "compatible", destructive: false }),
    ]);
    expect(report.migrations[0]!.steps.map((s) => s.op)).toEqual(["renameColumn"]);
    expect(report.breakingForData).toBe(false);
  });

  // An operation is part of the contract: a client calls it by method and
  // path, so removing or renaming one breaks every client that calls it.
  it("a removed operation breaks clients and touches no data", () => {
    const op = (name: string) =>
      model(`${BASE_FIELDS}  operation ${name}(to: string) { label := to }`);
    const { status, report } = diffJson(op("relabel"), model(BASE_FIELDS));
    expect(report.wireChanges).toEqual([
      expect.objectContaining({
        entity: "POST /api/orders/{}/relabel",
        kind: "operation-removed",
        class: "breaking-for-clients",
      }),
      expect.objectContaining({ entity: "schema RelabelOrderRequest", kind: "schema-removed" }),
    ]);
    expect(report.migrations).toEqual([]);
    expect(status).toBe(1);
  });

  it("a renamed operation is a removal and an addition, and breaks clients", () => {
    const op = (name: string) =>
      model(`${BASE_FIELDS}  operation ${name}(to: string) { label := to }`);
    const { status, report } = diffJson(op("relabel"), op("rename"));
    expect(report.wireChanges.filter((c) => c.kind.startsWith("operation-"))).toEqual([
      expect.objectContaining({
        entity: "POST /api/orders/{}/relabel",
        kind: "operation-removed",
        class: "breaking-for-clients",
      }),
      expect.objectContaining({
        entity: "POST /api/orders/{}/rename",
        kind: "operation-added",
        class: "compatible",
      }),
    ]);
    expect(report.breakingForClients).toBe(true);
    expect(status).toBe(1);
  });

  it("dropping crud removes the update operation and breaks clients", () => {
    const { report } = diffJson(model(BASE_FIELDS), model(BASE_FIELDS).replace(" has crud", ""));
    expect(report.wireChanges).toContainEqual(
      expect.objectContaining({
        entity: "POST /api/orders/{}/update",
        kind: "operation-removed",
        class: "breaking-for-clients",
      }),
    );
  });

  it("an added operation is compatible", () => {
    const op = model(`${BASE_FIELDS}  operation relabel(to: string) { label := to }`);
    const { status, report } = diffJson(model(BASE_FIELDS), op);
    expect(report.wireChanges).toEqual([
      expect.objectContaining({
        entity: "POST /api/orders/{}/relabel",
        kind: "operation-added",
        class: "compatible",
      }),
      expect.objectContaining({
        entity: "schema RelabelOrderRequest",
        kind: "schema-added",
        class: "compatible",
      }),
    ]);
    expect(status).toBe(0);
  });

  // The request contract moves on its own: an operation parameter is no
  // column and no read-record field, so only the request body sees it.
  it("a dropped operation parameter breaks clients and touches no data", () => {
    const op = (params: string) =>
      model(`${BASE_FIELDS}  operation relabel(${params}) { label := to }`);
    const { status, report } = diffJson(op("to: string, reason: string"), op("to: string"));
    expect(report.wireChanges).toEqual([
      expect.objectContaining({
        entity: "schema RelabelOrderRequest",
        kind: "property-removed",
        field: "reason",
        class: "breaking-for-clients",
      }),
    ]);
    expect(report.migrations).toEqual([]);
    expect(report.breakingForClients).toBe(true);
    expect(report.breakingForData).toBe(false);
    expect(status).toBe(1);
  });

  it("prints one classified line per change and the verdict", () => {
    const dir = project({
      "old.ddd": model(BASE_FIELDS),
      "app.ddd": model(BASE_FIELDS.replace("  note: string?", "")),
    });
    const r = run(["diff", "app.ddd", "--baseline", "old.ddd"], dir);
    expect(r.stdout).toMatch(/breaking-for-clients\s+property 'note' removed from Order/);
    expect(r.stdout).toMatch(/breaking-for-data\s+module Sales: /);
    // The refusal's reason and its code, so the author knows what to declare.
    expect(r.stdout).toContain("loom.migration-destructive: migration for module");
    expect(r.stdout).toMatch(/drop column/i);
    expect(r.stdout).toContain("BREAKING for clients and data.");
    expect(r.status).toBe(1);
  });
});

describe("ddd diff — baselines", SPAWNING, () => {
  it("with no flag the committed migrations/ chain is the schema baseline", () => {
    const dir = project({ "app.ddd": model(BASE_FIELDS) });
    expect(run(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    // Nothing breaks the data, and the wire was not compared: not "compatible".
    expect(run(["diff", "app.ddd"], dir).status).toBe(2);

    fs.writeFileSync(
      path.join(dir, "app.ddd"),
      asRoot(model(BASE_FIELDS.replace("  note: string?", ""))),
    );
    const r = run(["diff", "app.ddd", "--json"], dir);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.baseline.kind).toBe("chain");
    // The chain records a schema, not a wire contract: only the data side.
    expect(report.wireChanges).toEqual([]);
    expect(report.wireCompared).toBe(false);
    expect(report.breakingForClients).toBe(null);
    expect(report.breakingForData).toBe(true);
    expect(report.breaking).toBe(true);
    expect(r.status).toBe(1);
  });

  it("against the chain a renamed served field with no column is not called compatible", () => {
    const old = model("label: string  derived a: string = label");
    const next = model("label: string  derived b: string = label");
    const dir = project({ "app.ddd": old, "old.ddd": old });
    expect(run(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(next));

    const text = run(["diff", "app.ddd"], dir);
    expect(text.stdout).toContain("the wire was NOT compared");
    expect(text.stdout).not.toContain("Compatible");
    expect(text.stdout).not.toContain("no wire");
    expect(text.status).toBe(2);

    const json = run(["diff", "app.ddd", "--json"], dir);
    const report = JSON.parse(json.stdout) as Report;
    expect(report.wireCompared).toBe(false);
    expect(report.breakingForClients).toBe(null);
    expect(report.breaking).toBe(null);
    expect(json.status).toBe(2);

    // The same change against a model does compare the wire.
    const file = run(["diff", "app.ddd", "--baseline", "old.ddd", "--json"], dir);
    const compared = JSON.parse(file.stdout) as Report;
    expect(compared.wireCompared).toBe(true);
    expect(compared.breakingForClients).toBe(true);
    expect(file.status).toBe(1);
  });

  it("a baseline whose system is not in the model is not called compatible", () => {
    const { status, report } = diffJson(
      model(BASE_FIELDS),
      model(BASE_FIELDS).replace("system S ", "system T "),
    );
    expect(report.wireCompared).toBe(false);
    expect(status).not.toBe(0);
  });

  it("a derived index the chain does not have yet is compatible", () => {
    const withFile = model(`${BASE_FIELDS}  scan: File?`)
      .replace(
        "storage pg { type: postgres }",
        "storage pg { type: postgres }\n  storage up { type: localDisk }",
      )
      .replace(
        "deployable api",
        "resource fs { for: Sales, kind: objectStore, use: up }\n  deployable api",
      )
      .replace("dataSources: [st]", "dataSources: [st, fs]");
    const dir = project({ "app.ddd": withFile });
    expect(run(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    // The chain as a build without the index recorded it.
    const recorded = fs
      .readdirSync(path.join(dir, "migrations"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".json"))
      .map((f) => path.join(dir, "migrations", f));
    for (const f of recorded) {
      const entry = JSON.parse(fs.readFileSync(f, "utf8"));
      for (const t of entry.schema.tables)
        t.indexes = t.indexes.filter((i: { using?: string }) => i.using === undefined);
      fs.writeFileSync(f, JSON.stringify(entry, null, 2));
    }
    const r = run(["diff", "app.ddd", "--json"], dir);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.migrations.map((m) => [m.class, m.steps.map((s) => s.op)])).toEqual([
      ["compatible", ["addIndex"]],
    ]);
    expect(report.migrations[0]!.steps[0]!.sql).toContain('USING gin ("scan" jsonb_path_ops)');
    expect(report.breakingForData).toBe(false);
    // The chain holds no wire contract, so the whole change is undecided.
    expect(report.breaking).toBe(null);
    expect(r.status).toBe(2);
  });

  it("with no baseline at all it refuses (exit 2) rather than answer compatible", () => {
    const dir = project({ "app.ddd": model(BASE_FIELDS) });
    const r = run(["diff", "app.ddd"], dir);
    expect(r.stderr).toContain("nothing to diff against");
    expect(r.status).toBe(2);
  });

  it("a baseline that does not load refuses (exit 2)", () => {
    const dir = project({ "old.ddd": "system {", "app.ddd": model(BASE_FIELDS) });
    const r = run(["diff", "app.ddd", "--baseline", "old.ddd"], dir);
    expect(r.stderr).toContain("does not load");
    expect(r.status).toBe(2);
  });

  it("--git <ref> diffs a multi-file project against its committed import graph", () => {
    const entry = (fields: string) =>
      model(fields).replace("system S {", 'import "./types.ddd"\nsystem S {');
    const dir = project({
      "app.ddd": entry("label: string  status: Status"),
      "types.ddd": "",
    });
    // The enum lives in the imported file, so only a baseline that follows the
    // import sees the member that was removed.
    const app = fs.readFileSync(path.join(dir, "app.ddd"), "utf8");
    fs.writeFileSync(
      path.join(dir, "app.ddd"),
      app.replace("      enum Status { New, Paid, Lost }\n", ""),
    );
    fs.writeFileSync(path.join(dir, "types.ddd"), "enum Status { New, Paid, Lost }\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
        cwd: dir,
        stdio: "ignore",
      });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "v1");
    expect(run(["diff", "app.ddd", "--git", "HEAD"], dir).status).toBe(0);

    fs.writeFileSync(path.join(dir, "types.ddd"), "enum Status { New, Paid }\n");
    const r = run(["diff", "app.ddd", "--git", "HEAD", "--json"], dir);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.baseline).toEqual({ kind: "git", ref: "HEAD", path: "app.ddd" });
    expect(report.wireChanges).toContainEqual(
      expect.objectContaining({ entity: "schema Status", class: "breaking-for-clients" }),
    );
    expect(r.status).toBe(1);
  });
});
