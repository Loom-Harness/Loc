// A generated module that names something nothing declares is a defect in
// Loom.  `generate system` says so, with the file, the symbol and the model's
// own name for it, writes nothing, and prints no stack trace.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "..", "..", "bin", "cli.js");
const hook = path.join(here, "fixtures", "seed-undeclared-schema.mjs");

const MODEL = `system Shop {
  subdomain D {
    context Orders has handlers {
      enum Kind { Retail, Trade }
      aggregate Order is optimisticallyConcurrent, has crud { code: string kind: Kind }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable shopApi { platform: node contexts: [Orders] dataSources: [st] serves: A port: 4000 }
}
`;

function generate(seeded: boolean): { err: string; status: number; wrote: boolean } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-undeclared-"));
  const file = path.join(dir, "main.ddd");
  const out = path.join(dir, "out");
  fs.writeFileSync(file, asRoot(MODEL));
  const args = [...(seeded ? ["--import", hook] : []), cli, "generate", "system", file, "-o", out];
  const r = spawnSync("node", args, { encoding: "utf8" });
  const wrote = fs.existsSync(out);
  fs.rmSync(dir, { recursive: true, force: true });
  return { err: r.stderr ?? "", status: r.status ?? 1, wrote };
}

describe("ddd generate system — a generated file names something undeclared", () => {
  it("generates without the seeded defect (vacuity guard)", () => {
    expect(generate(false)).toMatchObject({ status: 0, wrote: true });
  }, 60_000);

  it("reports a defect in Loom, with the file, the symbol and the model's name", () => {
    const { err, status, wrote } = generate(true);
    expect(status).toBe(1);
    expect(wrote).toBe(false);
    expect(err).toContain(
      "the generated file shop_api/a/order.routes.ts uses 'KindSchema', which comes from 'Kind' in your model, but nothing declares it",
    );
    expect(err).toContain("This is a defect in Loom, not in your model");
    expect(err).not.toMatch(/^\s+at /m);
  }, 60_000);
});
