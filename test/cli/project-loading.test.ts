// A CLI command reads the project its file is the entry of, not the one file:
// `--json` and the human output are two spellings of one verdict, and a call
// that is handed a source alone says that it could not follow the imports.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GenerateReport, ValidateReport } from "../../src/diagnostics/contract.js";
import { asRoot, generate, validate } from "../_helpers/versioned.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "..", "..", "bin", "cli.js");

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

// `routes(of: D)` reads what the imported file declares, so the entry alone
// is not a model.
const main = asRoot(`import "./lib.ddd"
system M {
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}
`);
const lib = (field: string) =>
  `subdomain D { context C has handlers { aggregate Item has crud { name: ${field} } } }\n`;

const PROJECTS = { valid: lib("string"), broken: lib("strin") };

let tmp: string;
const entry = (project: keyof typeof PROJECTS) => path.join(tmp, project, "main.ddd");

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-project-"));
  for (const [name, text] of Object.entries(PROJECTS)) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "main.ddd"), main);
    fs.writeFileSync(path.join(dir, "lib.ddd"), text);
  }
  fs.writeFileSync(path.join(tmp, "results.json"), '{ "version": 1, "results": [] }');
  fs.writeFileSync(path.join(tmp, "patches.json"), "[]");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(args: string[]) {
  const r = spawnSync("node", [cli, ...args], { encoding: "utf8", cwd: tmp });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status ?? 1 };
}

/** Every command that takes a model and a `--json` flag, as its two argv
 *  forms.  `patch` edits one file and is covered below. */
const JSON_COMMANDS: Record<string, (file: string) => [string[], string[]]> = {
  parse: (f) => [
    ["parse", f],
    ["parse", f, "--json"],
  ],
  "generate system": (f) => [
    ["generate", "system", f, "-o", path.join(tmp, "out")],
    ["generate", "system", f, "--json"],
  ],
  diff: (f) => [
    ["diff", f, "--baseline", f],
    ["diff", f, "--baseline", f, "--json"],
  ],
  "migrate status": (f) => [
    ["migrate", "status", f],
    ["migrate", "status", f, "--json"],
  ],
  render: (f) => [
    ["render", f, "--hatches"],
    ["render", f, "--hatches", "--json"],
  ],
  verify: (f) => [
    ["verify", f, "--results", path.join(tmp, "results.json")],
    ["verify", f, "--results", path.join(tmp, "results.json"), "--json"],
  ],
};

describe("a two-file project, with and without --json", () => {
  for (const [name, argv] of Object.entries(JSON_COMMANDS)) {
    it(`${name}: both forms reach one verdict`, () => {
      for (const project of ["valid", "broken"] as const) {
        const [human, json] = argv(entry(project)).map(run);
        expect(json!.status, `${project}\n${json!.stdout}\n${human!.stderr}`).toBe(human!.status);
        // `verify` has no requirement to verify here, so it exits 2 on both
        if (name !== "verify") expect(human!.status === 0, human!.stderr).toBe(project === "valid");
      }
    });
  }

  for (const name of ["parse", "generate system"]) {
    it(`${name} --json counts the errors the human form counts, and names their file`, () => {
      for (const project of ["valid", "broken"] as const) {
        const [human, json] = JSON_COMMANDS[name]!(entry(project)).map(run);
        const report = JSON.parse(json!.stdout) as ValidateReport | GenerateReport;
        expect(report.summary.errors).toBe(Number(/(\d+) error\(s\)/.exec(human!.stderr)![1]));
        for (const d of report.diagnostics.filter((d) => d.severity === "error"))
          expect(d.file).toBe(path.join(tmp, project, "lib.ddd"));
      }
    });
  }

  it("patch refuses a rename that would break an imported file", () => {
    const dir = path.join(tmp, "patch");
    fs.mkdirSync(dir);
    const file = path.join(dir, "main.ddd");
    fs.writeFileSync(
      file,
      asRoot(`import "./lib.ddd"\nvalueObject Tag { label: string }\nsystem M { }\n`),
    );
    fs.writeFileSync(path.join(dir, "lib.ddd"), "context C { aggregate Item { tag: Tag } }\n");
    const patches = path.join(dir, "p.json");
    fs.writeFileSync(
      patches,
      JSON.stringify([{ op: "rename", target: "valueobject Tag", source: "Label" }]),
    );
    const r = run(["patch", file, "--patches", patches]);
    expect(r.status, r.stdout).toBe(1);
    expect(r.stderr).toContain("lib.ddd: Unknown type 'Tag'");
    expect(r.stdout).toBe("");
  });

  it("patch refuses a rename that would break a file importing the patched one", () => {
    const dir = path.join(tmp, "patch-imported");
    fs.mkdirSync(path.join(dir, "shared"), { recursive: true });
    // main -> model -> shared/kernel: the rename is made two imports down.
    const kernel = path.join(dir, "shared", "kernel.ddd");
    fs.writeFileSync(kernel, "valueObject Tag { label: string }\nvalueObject Spare { n: int }\n");
    fs.writeFileSync(
      path.join(dir, "model.ddd"),
      `import "./shared/kernel.ddd"\ncontext C { aggregate Item { tag: Tag } }\n`,
    );
    fs.writeFileSync(path.join(dir, "main.ddd"), asRoot(`import "./model.ddd"\nsystem M { }\n`));
    const patches = path.join(dir, "p.json");
    const patch = (target: string) => {
      fs.writeFileSync(
        patches,
        JSON.stringify([{ op: "rename", target: `valueobject ${target}`, source: "Label" }]),
      );
      return run(["patch", kernel, "--patches", patches]);
    };

    const refused = patch("Tag");
    expect(refused.status, refused.stdout).toBe(1);
    expect(refused.stderr).toContain("model.ddd: Unknown type 'Tag'");
    expect(refused.stdout).toBe("");

    const allowed = patch("Spare");
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(allowed.stdout).toContain("valueObject Label");
  });
});

describe("a source-only call that carries imports", () => {
  it("validate and generate say the imports were not followed", async () => {
    for (const report of [await validate(main), await generate(main)]) {
      expect(report.ok).toBe(false);
      const unread = report.diagnostics.filter((d) => d.code === "loom.import-unread");
      expect(unread).toHaveLength(1);
      expect(unread[0]!.message).toContain('`import "./lib.ddd"` is not followed');
    }
    // a system that validates by itself still imports a file nothing read
    const quiet = await validate(`import "./lib.ddd"\nsystem M { }`);
    expect(quiet.ok).toBe(false);
  });

  it("says nothing about a source with no import", async () => {
    const report = await validate("context C { aggregate Item { name: string } }");
    expect(report.diagnostics.map((d) => d.code)).not.toContain("loom.import-unread");
    expect(report.ok).toBe(true);
  });
});
