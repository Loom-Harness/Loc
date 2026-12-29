import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MigrationStatusReport, RecordMigrationReport } from "../../src/api/index.js";
import { callTool } from "../../src/tools/index.js";
import { asRoot } from "../_helpers/versioned.js";

// A case starts the CLI several times, a whole toolchain each time, and a loaded runner takes
// about twice as long for it as an idle one.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// ---------------------------------------------------------------------------
// `ddd migrate status` / `remove` / `rebase` over a real `migrations/`
// directory — including the two-branch merge `rebase` exists for.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(path.resolve(here, "..", ".."), "bin", "cli.js");

function runCli(args: string[], cwd: string): { out: string; status: number } {
  try {
    const out = execSync(`node ${cli} ${args.join(" ")}`, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { out, status: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { out: (e.stdout ?? "") + (e.stderr ?? ""), status: e.status ?? 1 };
  }
}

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
}
`;

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function project(fields: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-migrate-"));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model(fields)));
  return dir;
}
/** Every chain file under `migrations/`, as its path inside it. */
const chainFiles = (dir: string): string[] =>
  (fs.readdirSync(path.join(dir, "migrations"), { recursive: true }) as string[])
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f.endsWith(".json"))
    .sort();

describe("ddd migrate status", () => {
  it("names each chain's head and its unrecorded steps", () => {
    const dir = project("label: string");
    expect(runCli(["migrate", "status", "app.ddd"], dir).out).toContain("No migrations/ yet");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    expect(runCli(["migrate", "status", "app.ddd"], dir).out).toMatch(
      /context Sales\s+up to date at \d+ Initial/,
    );

    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model("label: string  note: string?")));
    const status = runCli(["migrate", "status", "--json", "app.ddd"], dir);
    expect(status.status).toBe(0);
    const json = JSON.parse(status.out.slice(status.out.indexOf("{")));
    expect(json.modules).toEqual([
      // The deployable's chain records its runtime tables.
      {
        chain: "deployable",
        module: "api",
        head: { version: expect.any(String), name: "Initial" },
        unrecordedSteps: 0,
        destructive: false,
      },
      {
        chain: "context",
        module: "Sales",
        head: { version: json.head, name: "Initial" },
        unrecordedSteps: 1,
        destructive: false,
      },
    ]);
  });

  it("flags unrecorded steps the destructive gate refuses", () => {
    const dir = project("label: string  note: string?");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model("label: string")));
    const status = runCli(["migrate", "status", "app.ddd"], dir);
    expect(status.out).toMatch(/Sales\s+1 unrecorded step\(s\), destructive/);
    expect(status.out).toContain("--allow-destructive");
    const json = JSON.parse(
      runCli(["migrate", "status", "--json", "app.ddd"], dir).out.replace(/^[^{]*/, ""),
    );
    expect(json.modules.find((m: { module: string }) => m.module === "Sales").destructive).toBe(
      true,
    );
  });

  it("migrate add prints a refusal with its loom code", () => {
    const dir = project("label: string  note: string?");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model("label: string")));
    const add = runCli(["migrate", "add", "drop-note", "app.ddd"], dir);
    expect(add.status).not.toBe(0);
    expect(add.out).toContain("app.ddd: loom.migration-destructive: migration for module");
  });
});

describe("the migration tools agree with the CLI", () => {
  const files = (dir: string) =>
    chainFiles(dir).map((name) => ({
      name,
      content: fs.readFileSync(path.join(dir, "migrations", name), "utf8"),
    }));

  it("loom_migration_status reads a CLI-recorded chain as the CLI does", async () => {
    const dir = project("label: string");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    const upToDate = (await callTool("loom_migration_status", {
      source: asRoot(model("label: string")),
      migrations: files(dir),
    })) as MigrationStatusReport;
    expect(upToDate.ok).toBe(true);
    expect(upToDate.unrecorded).toBe(false);

    const edited = asRoot(model("label: string  note: string?"));
    const pending = (await callTool("loom_migration_status", {
      source: edited,
      migrations: files(dir),
    })) as MigrationStatusReport;
    fs.writeFileSync(path.join(dir, "app.ddd"), edited);
    const cli = JSON.parse(
      runCli(["migrate", "status", "--json", "app.ddd"], dir).out.replace(/^[^{]*/, ""),
    );
    expect(pending.modules.map(({ destructiveMessage: _, ...m }) => m)).toEqual(cli.modules);
    expect(pending.head?.version).toBe(cli.head);
  });

  it("loom_migration_record writes the entry `ddd migrate add` writes", async () => {
    const dir = project("label: string");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    const chain = files(dir);
    const edited = asRoot(model("label: string  note: string?"));
    fs.writeFileSync(path.join(dir, "app.ddd"), edited);
    expect(runCli(["migrate", "add", "add-note", "app.ddd"], dir).status).toBe(0);
    const cliEntry = files(dir).find((f) => !chain.some((c) => c.name === f.name))!;
    const base = cliEntry.name.slice(cliEntry.name.lastIndexOf("/") + 1);
    const version = base.slice(0, base.indexOf("_"));

    const recorded = (await callTool("loom_migration_record", {
      source: edited,
      migrations: chain,
      name: "add-note",
      now: version,
    })) as RecordMigrationReport;
    expect(recorded.ok).toBe(true);
    expect(recorded.files).toEqual([
      { name: cliEntry.name, path: `migrations/${cliEntry.name}`, content: cliEntry.content },
    ]);
  });
});

describe("ddd migrate remove", () => {
  it("deletes the head entry, so the next add diffs against the one before", () => {
    const dir = project("label: string");
    runCli(["migrate", "add", "initial", "app.ddd"], dir);
    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model("label: string  note: string?")));
    runCli(["migrate", "add", "add-note", "app.ddd"], dir);
    // The deployable's chain (its runtime tables) and Sales' two entries.
    expect(chainFiles(dir)).toHaveLength(3);

    const removed = runCli(["migrate", "remove", "app.ddd"], dir);
    expect(removed.status).toBe(0);
    expect(removed.out).toMatch(/removed\s+migrations\/contexts\/Sales\/\d+_add_note\.json/);
    expect(chainFiles(dir)).toHaveLength(2);
    expect(runCli(["migrate", "status", "app.ddd"], dir).out).toContain("1 unrecorded step(s)");
  });

  it("refuses when nothing is recorded", () => {
    const dir = project("label: string");
    expect(runCli(["migrate", "remove", "app.ddd"], dir).status).not.toBe(0);
  });
});

// Each rebase case runs the CLI some eight times in sequence, about 28 s on a
// loaded runner — the suite's default 30 s leaves no margin.
describe("ddd migrate rebase", () => {
  it("re-records one branch's migration on top of the other's after a merge", () => {
    // main records the Initial; branch A adds `note`, branch B adds `code`.
    const main = project("label: string");
    runCli(["migrate", "add", "initial", "app.ddd"], main);
    const branchB = project("label: string");
    fs.cpSync(path.join(main, "migrations"), path.join(branchB, "migrations"), { recursive: true });

    fs.writeFileSync(path.join(main, "app.ddd"), asRoot(model("label: string  note: string?")));
    expect(runCli(["migrate", "add", "add-note", "app.ddd"], main).status).toBe(0);
    fs.writeFileSync(path.join(branchB, "app.ddd"), asRoot(model("label: string  code: string?")));
    expect(runCli(["migrate", "add", "add-code", "app.ddd"], branchB).status).toBe(0);

    // The merge: both migrations, both fields.
    for (const f of chainFiles(branchB)) {
      fs.cpSync(path.join(branchB, "migrations", f), path.join(main, "migrations", f));
    }
    fs.writeFileSync(
      path.join(main, "app.ddd"),
      asRoot(model("label: string  note: string?  code: string?")),
    );
    expect(chainFiles(main)).toHaveLength(4);
    const refused = runCli(["generate", "system", "app.ddd", "-o", "out"], main);
    expect(refused.status).not.toBe(0);
    expect(refused.out).toContain("two heads");

    const rebased = runCli(["migrate", "rebase", "app.ddd"], main);
    expect(rebased.status, rebased.out).toBe(0);
    expect(chainFiles(main)).toHaveLength(4);

    // One list again, every change recorded, and generate renders it.
    expect(runCli(["migrate", "status", "app.ddd"], main).out).toMatch(/up to date/);
    expect(runCli(["generate", "system", "app.ddd", "-o", "out"], main).status).toBe(0);
    const sql = (
      fs.readdirSync(path.join(main, "out", "api", "migrations"), {
        recursive: true,
      }) as string[]
    ).filter((f) => f.endsWith(".sql"));
    expect(sql).toHaveLength(4);
  });

  it("merges two branches that recorded into different chains, re-recording a version clash", () => {
    // main records the Initial; one branch adds `Invoice` to a new context,
    // the other `note` to Sales: each records into its own chain.
    const twoContexts = (fields: string, invoice: boolean) =>
      model(fields)
        .replace(
          "  api SalesApi has routes(of: Sales)",
          invoice
            ? "  subdomain Billing { context Billing has handlers { aggregate Invoice has crud { total: int } } }\n  api SalesApi has routes(of: Sales)"
            : "  api SalesApi has routes(of: Sales)",
        )
        .replace(
          "resource st { for: Sales, kind: state, use: pg }",
          invoice
            ? "resource st { for: Sales, kind: state, use: pg }\n  resource bt { for: Billing, kind: state, use: pg }"
            : "resource st { for: Sales, kind: state, use: pg }",
        )
        .replace(
          "contexts: [Sales]  dataSources: [st]",
          invoice
            ? "contexts: [Sales, Billing]  dataSources: [st, bt]"
            : "contexts: [Sales]  dataSources: [st]",
        );
    const main = project("label: string");
    runCli(["migrate", "add", "initial", "app.ddd"], main);
    const branch = project("label: string");
    fs.cpSync(path.join(main, "migrations"), path.join(branch, "migrations"), { recursive: true });
    fs.writeFileSync(path.join(main, "app.ddd"), asRoot(twoContexts("label: string", true)));
    expect(runCli(["migrate", "add", "billing", "app.ddd"], main).status).toBe(0);
    fs.writeFileSync(
      path.join(branch, "app.ddd"),
      asRoot(twoContexts("label: string  note: string?", false)),
    );
    expect(runCli(["migrate", "add", "add-note", "app.ddd"], branch).status).toBe(0);

    for (const f of chainFiles(branch)) {
      fs.cpSync(path.join(branch, "migrations", f), path.join(main, "migrations", f));
    }
    fs.writeFileSync(
      path.join(main, "app.ddd"),
      asRoot(twoContexts("label: string  note: string?", true)),
    );
    expect(chainFiles(main).filter((f) => f.startsWith("contexts/Sales/"))).toHaveLength(2);
    expect(chainFiles(main).filter((f) => f.startsWith("contexts/Billing/"))).toHaveLength(1);
    // No fork: each chain is one list.  Within a day of the Initial both
    // branches drew the same version (the Initial's reservation), which a
    // deployable's one migration directory cannot hold, so one is re-recorded.
    const clash = runCli(["migrate", "status", "app.ddd"], main);
    expect(clash.out).toContain("shares its version with another chain's entry");
    expect(clash.out).not.toContain("two heads");
    expect(runCli(["migrate", "rebase", "app.ddd"], main).status).toBe(0);
    const versions = chainFiles(main).map((f) => f.split("/").at(-1)!.split("_")[0]);
    expect(versions).toHaveLength(4);
    expect(new Set(versions).size).toBe(4);
    expect(runCli(["migrate", "status", "app.ddd"], main).out).not.toMatch(/unrecorded/);
    const gen = runCli(["generate", "system", "app.ddd", "-o", "out"], main);
    expect(gen.status, gen.out).toBe(0);
  });

  it("does nothing on a chain with one head", () => {
    const dir = project("label: string");
    runCli(["migrate", "add", "initial", "app.ddd"], dir);
    const r = runCli(["migrate", "rebase", "app.ddd"], dir);
    expect(r.status).toBe(0);
    expect(r.out).toContain("nothing to rebase");
  });
});

describe("ddd generate system over a rewritten initial migration", () => {
  // `2>&1`: the warning goes to stderr, which a successful run would drop.
  const generate = (dir: string) =>
    runCli(["generate", "system", "app.ddd", "-o", "out", "2>&1"], dir);

  it("warns that a database which already ran it will not get the change", () => {
    const dir = project("label: string");
    expect(generate(dir).out).not.toContain("initial migration changed");
    // An unchanged model rewrites nothing.
    expect(generate(dir).out).not.toContain("initial migration changed");

    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model("label: string  note: string?")));
    const changed = generate(dir);
    expect(changed.status).toBe(0);
    expect(changed.out).toContain("the initial migration changed");
    expect(changed.out).toContain("migrate add initial");
  });

  it("is silent once the chain records the change", () => {
    const dir = project("label: string");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], dir).status).toBe(0);
    generate(dir);
    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(model("label: string  note: string?")));
    expect(runCli(["migrate", "add", "note", "app.ddd"], dir).status).toBe(0);
    expect(generate(dir).out).not.toContain("initial migration changed");
  });
});

describe("a reshape's backup table", () => {
  const source = (shape: string, extra = ""): string => `system S {
  subdomain Sales {
    context Sales has handlers {
      aggregate Cart has crud { label: string ${extra} }
      aggregate Order has crud { code: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg${shape} }
  deployable api { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 3000 }
}
language Domain { term Cart { plural: Carts }  term Order { plural: Orders } }
`;
  const DOC = ", shape: { Cart: document }";
  const BOTH = ", shape: { Cart: document, Order: document }";
  const write = (dir: string, text: string) =>
    fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(text));
  const add = (dir: string, name: string, flag = "") =>
    runCli(["migrate", "add", name, "app.ddd", flag], dir);
  const held = (dir: string): string[] => {
    const { out } = runCli(["migrate", "status", "--json", "app.ddd"], dir);
    return JSON.parse(out.slice(out.indexOf("{"))).reshapeBackups;
  };
  const reshaped = (): string => {
    const dir = project("label: string");
    write(dir, source(""));
    expect(add(dir, "initial").status).toBe(0);
    write(dir, source(DOC));
    expect(add(dir, "reshape", "--allow-destructive").status).toBe(0);
    return dir;
  };

  it("is not a pending change, and is dropped by an acknowledged entry of its own", () => {
    const dir = reshaped();
    expect(held(dir)).toEqual(["sales.carts__pre_reshape"]);
    const status = runCli(["migrate", "status", "app.ddd"], dir).out;
    expect(status).toMatch(/context Sales\s+up to date/);
    expect(status).toContain("Held from a reshape: sales.carts__pre_reshape");
    runCli(["scaffold", "app.ddd", "-o", "out"], dir);
    expect(runCli(["generate", "system", "app.ddd", "-o", "out"], dir)).toMatchObject({
      status: 0,
    });
    add(dir, "nothing");
    expect(held(dir)).toHaveLength(1);
    expect(add(dir, "drop-backup", "--allow-destructive").status).toBe(0);
    expect(held(dir)).toEqual([]);
  });

  it("survives another destructive entry, and a second reshape of its table", () => {
    const dir = reshaped();
    write(dir, source(BOTH));
    expect(add(dir, "other", "--allow-destructive").status).toBe(0);
    expect(held(dir)).toEqual(["sales.carts__pre_reshape", "sales.orders__pre_reshape"]);
    write(dir, source(", shape: { Order: document }"));
    expect(add(dir, "back", "--allow-destructive").status).toBe(0);
    expect(held(dir)).toEqual([
      "sales.carts__pre_reshape",
      "sales.carts__pre_reshape_2",
      "sales.orders__pre_reshape",
    ]);
  });

  it("a rebase that re-records nothing does not drop it", () => {
    const dir = project("label: string");
    write(dir, source(""));
    add(dir, "initial");
    const base = path.join(dir, "migrations");
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "loom-migrate-"));
    tmpDirs.push(other);
    fs.cpSync(base, path.join(other, "migrations"), { recursive: true });
    write(dir, source(DOC));
    write(other, source(DOC));
    add(dir, "reshape-a", "--allow-destructive");
    // The other branch's entry must not share this one's second.
    execSync("sleep 1.1");
    add(other, "reshape-b", "--allow-destructive");
    fs.cpSync(path.join(other, "migrations"), base, { recursive: true });
    const rebased = runCli(["migrate", "rebase", "app.ddd"], dir);
    expect(rebased.out).toContain("nothing to re-record");
    expect(held(dir)).toEqual(["sales.carts__pre_reshape"]);
  });
});

describe("a merge that drops what the other branch recorded", () => {
  it("is refused with the command that accepts it, and recorded by that command", () => {
    const main = project("label: string");
    expect(runCli(["migrate", "add", "initial", "app.ddd"], main).status).toBe(0);
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "loom-migrate-"));
    tmpDirs.push(other);
    fs.cpSync(main, other, { recursive: true });
    fs.writeFileSync(path.join(main, "app.ddd"), asRoot(model("label: string  a: string?")));
    runCli(["migrate", "add", "from-a", "app.ddd"], main);
    fs.writeFileSync(path.join(other, "app.ddd"), asRoot(model("label: string  b: int?")));
    runCli(["migrate", "add", "from-b", "app.ddd"], other);
    fs.cpSync(path.join(other, "migrations"), path.join(main, "migrations"), { recursive: true });
    fs.writeFileSync(path.join(main, "app.ddd"), asRoot(model("label: string")));
    const refused = runCli(["migrate", "rebase", "app.ddd"], main);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("ddd migrate rebase app.ddd --allow-destructive");
    const accepted = runCli(["migrate", "rebase", "app.ddd", "--allow-destructive"], main);
    expect(accepted.status, accepted.out).toBe(0);
    expect(runCli(["migrate", "status", "app.ddd"], main).out).toMatch(
      /context Sales\s+up to date/,
    );
  });
});
