import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// CLI gate for the destructive-change policy (A8.3 / audit finding 19).
// Recording a generation that would ADD a required (NOT NULL, no default)
// column to a table the chain already created must abort, with or without
// --allow-destructive, until a migration block says what the rows already
// there hold.  The flag records a change that loses data.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

function runCli(args: string[]): { stdout: string; stderr: string; status: number } {
  try {
    const stdout = execSync(`node ${cli} ${args.join(" ")}`, {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { stdout, stderr: "", status: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", status: e.status ?? 1 };
  }
}

const V1 = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { total: int }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], port: 3000, serves: none
}
}

language Domain { term Order { plural: Orders } }
`;

// V2 adds a required (NOT NULL) column to the already-migrated `orders` table.
const V2 = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { total: int  status: string }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], port: 3000, serves: none
}
}

language Domain { term Order { plural: Orders } }
`;

// V3 drops the other column: data loss, which the flag accepts.
const V3 = `migration "backfill-status" { Order.status := "new" }
${V2.replace("total: int  status: string", "status: string")}`;

/** Every chain file under `<dir>/migrations/`, as its path inside it. */
const chainFiles = (dir: string): string[] =>
  (fs.readdirSync(path.join(dir, "migrations"), { recursive: true }) as string[])
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f.endsWith(".json"))
    .sort();

describe("migrate add — destructive-change gate", () => {
  it("aborts a NOT-NULL add until a backfill is declared", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-destructive-"));
    const dddPath = path.join(tmp, "main.ddd");
    const out = path.join(tmp, "out");

    // 1) Record V1 — the chain's Initial.
    fs.writeFileSync(dddPath, asRoot(V1));
    const first = runCli(["migrate", "add", "initial", dddPath]);
    expect(first.status).toBe(0);
    expect(chainFiles(tmp)).toHaveLength(1);

    // 2) V2 adds the required column → recording it aborts as destructive,
    //    and nothing is written.
    fs.writeFileSync(dddPath, asRoot(V2));
    const blocked = runCli(["migrate", "add", "add-status", dddPath]);
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toMatch(/destructive/i);
    expect(blocked.stderr).toMatch(/status/);
    expect(chainFiles(tmp)).toHaveLength(1);

    // …and generate refuses the unrecorded change.
    const unrecorded = runCli(["generate", "system", dddPath, "-o", out]);
    expect(unrecorded.status).not.toBe(0);
    expect(unrecorded.stderr).toMatch(/not recorded in migrations\//);

    // 3) The flag does not cover it: the SQL would fail on a populated table.
    //    The message spells out the block to add.
    const flagged = runCli(["migrate", "add", "add-status", dddPath, "--allow-destructive"]);
    expect(flagged.status).not.toBe(0);
    expect(flagged.stderr).toContain("{ Order.status := <value> }");
    expect(chainFiles(tmp)).toHaveLength(1);

    // 4) With the backfill declared it records, no flag needed.
    fs.writeFileSync(
      dddPath,
      asRoot(`migration "backfill-status" { Order.status := "new" }\n${V2}`),
    );
    expect(runCli(["migrate", "add", "add-status", dddPath]).status).toBe(0);
    expect(runCli(["generate", "system", dddPath, "-o", out]).status).toBe(0);
    const migDir = path.join(out, "api", "migrations");
    const delta = (fs.readdirSync(migDir, { recursive: true }) as string[])
      .filter((f) => f.endsWith("_add_status.sql"))
      .map((f) => fs.readFileSync(path.join(migDir, f), "utf8"))
      .join("\n");
    // The context defaults to its own `orders` Postgres schema, so the
    // relation is schema-qualified `orders.orders`.
    expect(delta).toMatch(/ADD COLUMN "status" TEXT NOT NULL DEFAULT 'new'/);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // Its own case: each `runCli` starts a toolchain, so one test holding both
  // scenarios outruns the timeout on a loaded runner.
  it("aborts a drop until the flag", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-destructive-drop-"));
    const dddPath = path.join(tmp, "main.ddd");
    fs.writeFileSync(dddPath, asRoot(V2));
    expect(runCli(["migrate", "add", "initial", dddPath]).status).toBe(0);

    fs.writeFileSync(dddPath, asRoot(V3));
    expect(runCli(["migrate", "add", "drop-total", dddPath]).status).not.toBe(0);
    expect(runCli(["migrate", "add", "drop-total", dddPath, "--allow-destructive"]).status).toBe(0);
    const entries = chainFiles(tmp);
    expect(entries).toHaveLength(2);
    expect(
      JSON.parse(fs.readFileSync(path.join(tmp, "migrations", entries[1]!), "utf8"))
        .allowDestructive,
    ).toBe(true);

    fs.rmSync(tmp, { recursive: true, force: true });
    // Eight CLI processes: about 12s alone, past the 30s default on a loaded shard.
  }, 120_000);
});
