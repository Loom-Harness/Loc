// `ddd scaffold` writes a `test e2e` stub after each test case with no
// executable test.  The stubs are a second job beside the hatch files: when
// the model has no single backend to run them against and no `--against`
// names one, scaffold skips them with a warning and still succeeds (a
// `scaffold && generate system` chain must not break); a `--against` that
// names no deployable is the author's error.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(path.resolve(here, "..", ".."), "bin", "cli.js");

function run(args: string[]): { stdout: string; stderr: string; status: number } {
  const r = spawnSync("node", [cli, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status ?? 1 };
}

/** One context, its storage and its backend per index. */
const MODEL = (backends: number) => {
  const ids = Array.from({ length: backends }, (_, i) => i);
  return `
requirement US-1 { type: UserStory  title: "Orders keep a total" }
system Shop {
  subdomain Sales {
${ids.map((i) => `    context C${i} has handlers { aggregate Order${i} has crud { total: int } }`).join("\n")}
  }
  storage pg { type: postgres }
${ids.map((i) => `  resource state${i} { for: C${i}, kind: state, use: pg }`).join("\n")}
${ids.map((i) => `  deployable Api${i} { platform: node  contexts: [C${i}]  dataSources: [state${i}]  port: ${3000 + i}  serves: none }`).join("\n")}
}
testCase TC-1 verifies US-1 { title: "known total" }
`;
};

function project(backends: number): { ddd: string; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-stubs-"));
  const ddd = path.join(dir, "main.ddd");
  fs.writeFileSync(ddd, asRoot(MODEL(backends)), "utf8");
  return { ddd, out: path.join(dir, "out") };
}

describe("ddd scaffold — test stubs", () => {
  it("writes the stub into the .ddd when the model has one backend", () => {
    const { ddd, out } = project(1);
    const r = run(["scaffold", ddd, "-o", out]);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(ddd, "utf8")).toContain(
      'test e2e "TC-1: known total" against Api0 verifies TC-1 {',
    );
  });

  it("skips the stubs with a warning, and still succeeds, when no single backend is the target", () => {
    const { ddd, out } = project(2);
    const r = run(["scaffold", ddd, "-o", out]);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("No test stubs written");
    expect(fs.readFileSync(ddd, "utf8")).toBe(asRoot(MODEL(2)));
  });

  it("refuses a --against that names no deployable", () => {
    const { ddd, out } = project(2);
    const r = run(["scaffold", ddd, "-o", out, "--against", "Nope"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--against names no deployable: 'Nope'");
  });
});
