// `ddd generate system -w` regenerates on a change to any input of the run, not
// only to the entry file.

import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { scanInputs } from "../../src/cli/watch.js";
import { asRoot } from "../_helpers/versioned.js";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../bin/cli.js");

const MAIN = `import "./orders.ddd"
system S {
  subdomain Sales {
    context Orders { }
  }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: node contexts: [Orders] dataSources: [st] serves: none port: 3000 }
}
`;
const orders = (field: string) => `context Catalog {
  aggregate ${field} { name: string }
}
`;

let child: ChildProcess | undefined;
let tmp: string | undefined;
afterEach(() => {
  child?.kill();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe("generate system --watch", () => {
  it("regenerates on an imported file and on a new migrations/ directory", async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-watch-"));
    fs.writeFileSync(path.join(tmp, "main.ddd"), asRoot(MAIN));
    fs.writeFileSync(path.join(tmp, "orders.ddd"), orders("First"));
    let output = "";
    child = spawn("node", [bin, "generate", "system", "main.ddd", "-o", "out", "-w"], { cwd: tmp });
    child.stdout!.on("data", (d) => {
      output += d;
    });
    child.stderr!.on("data", (d) => {
      output += d;
    });
    const runs = () => output.match(/Wrote \d+/g)?.length ?? 0;
    const until = (n: number) =>
      expect.poll(runs, { timeout: 30_000, message: output }).toBeGreaterThanOrEqual(n);

    await until(1);
    fs.writeFileSync(path.join(tmp, "orders.ddd"), orders("Second"));
    await until(2);
    fs.mkdirSync(path.join(tmp, "locales", "en"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "locales", "en", "Catalog.json"), "{}\n");
    await until(3);
  }, 90_000);

  it("changes its signature for an input, not for the output beside it", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-watch-"));
    const inputs = {
      files: [path.join(tmp, "main.ddd")],
      trees: [path.join(tmp, "migrations")],
    };
    fs.writeFileSync(inputs.files[0]!, "a");
    const before = scanInputs(inputs).signature;
    fs.mkdirSync(path.join(tmp, "out"));
    fs.writeFileSync(path.join(tmp, "out", "server.ts"), "x");
    expect(scanInputs(inputs).signature).toBe(before);
    fs.mkdirSync(path.join(tmp, "migrations"));
    fs.writeFileSync(path.join(tmp, "migrations", "1.json"), "{}");
    expect(scanInputs(inputs).signature).not.toBe(before);
  });
});
