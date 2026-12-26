// Every `ddd` command that reads a model refuses an invalid one: it reports
// the diagnostic, exits non-zero and writes nothing.  The table is checked
// against the command tree, so a new command says here which it is.
//
// Each command runs against a project that satisfies its other preconditions
// (a recorded migration, a locale tree, a results file), so the model is the
// only thing left to refuse it.

import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../../src/cli/program.js";
import { livePages } from "../_helpers/live-pages.js";
import { asRoot } from "../_helpers/versioned.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "..", "..", "bin", "cli.js");

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

/** The argv after the command words, for a run inside a project directory. */
const TAKES_A_MODEL: Record<string, string[]> = {
  parse: ["main.ddd"],
  "generate system": ["main.ddd", "-o", "out"],
  "generate skeleton": ["main.ddd", "-o", "out"],
  scaffold: ["main.ddd", "-o", "out"],
  render: ["main.ddd", "docker-compose.yml"],
  "migrate add": ["next", "main.ddd"],
  "migrate status": ["main.ddd"],
  "migrate rebase": ["main.ddd"],
  diff: ["main.ddd", "--baseline", "main.ddd"],
  test: ["main.ddd"],
  verify: ["main.ddd", "--results", "results.json"],
  conform: ["main.ddd", "--config", "harness.json", "--json", "gate.json"],
  snapshot: ["main.ddd"],
  "emit-frontend-contract": ["main.ddd"],
  "i18n extract": ["main.ddd"],
  "i18n init": ["main.ddd", "de"],
  "i18n sync": ["main.ddd"],
  "i18n status": ["main.ddd"],
  "i18n check": ["main.ddd"],
  "i18n approve": ["main.ddd"],
  "i18n export": ["main.ddd", "--locale", "fr"],
  "i18n import": ["main.ddd", "fr.po"],
  "i18n prune": ["main.ddd"],
};

const NOT_GATED: Record<string, string> = {
  new: "takes a name, not a model",
  trace: "reads a log and a source map",
  breakpoints: "reads a source map and a line of text",
  "migrate remove": "undoes a recorded entry: it reads the chain, not the model",
  patch: "the repair surface: its input may be invalid, and it writes to stdout only",
};

function leaves(command: Command, prefix: string[] = []): string[] {
  return command.commands.flatMap((c) => {
    const words = [...prefix, c.name()];
    return c.commands.length > 0 ? leaves(c, words) : [words.join(" ")];
  });
}

const main = (binding: string, design = "shadcn") =>
  asRoot(
    livePages(`import "./lib.ddd"
system M {
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web has scaffold(subdomains: [D], api: [A]) { }
  deployable d { platform: node contexts: [C] ${binding}serves: A port: 4000 }
  deployable w { platform: web design: ${design} targets: d ui: Web { A: d } port: 3001 }
}
`),
  );
const BOUND = "dataSources: [st] ";
const lib = (type: string) =>
  `subdomain D { context C has handlers { aggregate Item has crud { name: ${type} } } }\n`;

/** One error an AST validator raises, one only the IR checks see, and one the
 *  IR checks see only with the host's design-pack reader. */
const BROKEN = {
  "a type error in an imported file": {
    files: { "main.ddd": main(BOUND), "lib.ddd": lib("strin") },
    reported: "Unknown type 'strin'",
  },
  "an IR error in the entry": {
    files: { "main.ddd": main(""), "lib.ddd": lib("string") },
    reported: "loom.datasource-binding-missing",
  },
  "a custom design pack that is not there": {
    files: {
      "main.ddd": main(BOUND, '"./no-such-pack"'),
      "lib.ddd": lib("string"),
    },
    reported: "loom.design-pack-invalid",
  },
};

let tmp: string;
/** A valid project with a recorded migration, a locale and the input files. */
let ready: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-invalid-"));
  ready = path.join(tmp, "ready");
  fs.mkdirSync(ready);
  fs.writeFileSync(path.join(ready, "main.ddd"), main(BOUND));
  fs.writeFileSync(path.join(ready, "lib.ddd"), lib("string"));
  fs.writeFileSync(path.join(ready, "results.json"), '{ "version": 1, "results": [] }');
  fs.writeFileSync(
    path.join(ready, "harness.json"),
    JSON.stringify({
      harnessContract: 4,
      deployable: "d",
      baseUrl: "http://127.0.0.1:1",
      issuer: { port: 45871 },
    }),
  );
  fs.writeFileSync(path.join(ready, "fr.po"), 'msgid ""\nmsgstr "Language: fr\\n"\n');
  for (const argv of [
    ["migrate", "add", "initial", "main.ddd"],
    ["i18n", "init", "main.ddd", "fr"],
  ]) {
    const r = spawnSync("node", [cli, ...argv], { cwd: ready, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Every file under `dir` with a digest of its bytes. */
function tree(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((p) => {
      const full = path.join(dir, p);
      if (fs.statSync(full).isDirectory()) return `${p}/`;
      return `${p} ${createHash("sha1").update(fs.readFileSync(full)).digest("hex")}`;
    });
}

function run(args: string[], cwd: string): Promise<{ output: string; status: number }> {
  return new Promise((resolve) => {
    execFile("node", [cli, ...args], { cwd }, (err, stdout, stderr) => {
      const status = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ output: `${stdout}\n${stderr}`, status });
    });
  });
}

describe("an invalid model", () => {
  it("every command is in exactly one table", () => {
    expect(leaves(buildProgram()).sort()).toEqual(
      [...Object.keys(TAKES_A_MODEL), ...Object.keys(NOT_GATED)].sort(),
    );
  });

  it("does not stop `migrate remove`, which reads the chain alone", async () => {
    const dir = path.join(tmp, "undo");
    fs.cpSync(ready, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "lib.ddd"), lib("strin"));
    const entries = () => tree(dir).filter((f) => f.includes("_initial.json")).length;
    const before = entries();
    const r = await run(["migrate", "remove", "main.ddd"], dir);
    expect(r.status, r.output).toBe(0);
    expect(entries()).toBe(before - 1);
  });

  for (const [what, project] of Object.entries(BROKEN)) {
    describe(what, () => {
      for (const [command, argv] of Object.entries(TAKES_A_MODEL)) {
        it.concurrent(`ddd ${command}`, async ({ expect }) => {
          const dir = path.join(tmp, `${Object.keys(BROKEN).indexOf(what)}-${command}`);
          fs.cpSync(ready, dir, { recursive: true });
          for (const [name, text] of Object.entries(project.files))
            fs.writeFileSync(path.join(dir, name), text);
          const before = tree(dir);
          const r = await run([...command.split(" "), ...argv], dir);
          expect(r.status, r.output).not.toBe(0);
          expect(r.output).toContain(project.reported);
          expect(tree(dir)).toEqual(before);
        });
      }
    });
  }
});
