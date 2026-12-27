// Gate for D-NO-READ-BACK (docs/decisions).
// `ddd generate system` judges the hand-written files before it writes anything
// (#8523).  What it judges is `hand-written-check.test.ts`; this holds when it runs,
// what the author sees, and that nothing on disk changes.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSystemResult } from "../_helpers/generate.js";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../bin/cli.js");

const model = (platform: string): string =>
  asRoot(`system S {
  subdomain M {
    context Desk has handlers {
      aggregate Order {
        status: string
        operation ship(carrier: string) { status := carrier }
      }
      command ShipByHand { order: Order id }
      commandHandler ShipByHandHandler(cmd: ShipByHand) extern;
    }
  }
  api DeskApi has routes(of: M) { route POST "/ship-by-hand" send Desk.ShipByHand }
  storage pg { type: postgres }
  resource deskState { for: Desk, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}  contexts: [Desk]  dataSources: [deskState]  serves: DeskApi  port: 4000 }
}
`);
const HANDLER = "out/d/desk/ship-by-hand-handler-impl.ts";
const REFUSED = `d/desk/ship-by-hand-handler-impl.ts:1: loom.handwritten-import-refused
  imports 'own' from '../platform/work'`;

let dir: string;
const at = (p: string): string => path.join(dir, p);
const run = (command: string, args: string[]) => {
  const r = spawnSync(command, args, { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const ddd = (...args: string[]) => run("node", [cli, ...args, "main.ddd", "-o", "out"]);
const git = (...args: string[]) => {
  const r = run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  expect(r.status, r.stderr).toBe(0);
  return r;
};
/** Every file under `out`, with its text and the time it was written. */
const tree = (): string[] =>
  fs
    .readdirSync(at("out"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort()
    .map((p) => `${p} ${fs.statSync(p).mtimeMs}`);

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-hand-written-"));
  fs.writeFileSync(at("main.ddd"), model("node"));
  expect(ddd("scaffold").status).toBe(0);
  expect(ddd("generate", "system").status).toBe(0);
}, 120_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** `body` with the handler's stub under `line`, which it may not write. */
function withForbidden(body: () => void): void {
  const stub = fs.readFileSync(at(HANDLER), "utf8");
  fs.writeFileSync(at(HANDLER), `import { own } from "../platform/work";\n${stub}`);
  try {
    body();
  } finally {
    fs.writeFileSync(at(HANDLER), stub);
  }
}

describe("a forbidden import in a hand-written file", () => {
  it.each([[], ["--dry-run"]])("refuses the run and writes nothing (%s)", (...flags) => {
    withForbidden(() => {
      // Something the run would otherwise write.
      fs.rmSync(at("out/d/desk/order.ts"));
      const before = tree();
      const r = ddd("generate", "system", ...flags);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(REFUSED);
      expect(r.stderr).toContain("Nothing was written.");
      expect(tree()).toEqual(before);
    });
    expect(ddd("generate", "system").status).toBe(0);
  }, 120_000);

  it("fails --check, and only warns on --merge", () => {
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "model");
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.com");
    const first = ddd("generate", "system", "--merge");
    expect(first.status, first.stderr).toBe(0);
    expect(first.stderr).not.toContain("loom.handwritten");
    expect(ddd("generate", "system", "--check").status).toBe(0);
    withForbidden(() => {
      const check = ddd("generate", "system", "--check");
      expect(check.status).toBe(1);
      expect(check.stderr).toContain(REFUSED);
      git("commit", "-q", "-am", "the forbidden import");
      const merge = ddd("generate", "system", "--merge");
      expect(merge.status, merge.stderr).toBe(0);
      expect(merge.stderr).toContain("the next `ddd generate system` will refuse 1 thing(s)");
      expect(merge.stderr).toContain(REFUSED);
    });
  }, 240_000);
});

// D-NO-READ-BACK: the files are read only to refuse, so nothing written depends on them.
it("writes the same output whatever the hand-written files hold", async () => {
  const { files: absent } = await generateSystemResult(model("node"));
  const written = (): Map<string, string> => {
    for (const p of absent.keys()) fs.rmSync(at(`out/${p}`), { force: true });
    const r = ddd("generate", "system");
    expect(r.status, r.stderr).toBe(0);
    return new Map([...absent.keys()].map((p) => [p, fs.readFileSync(at(`out/${p}`), "utf8")]));
  };
  const stub = fs.readFileSync(at(HANDLER), "utf8");
  const present = written();
  try {
    fs.writeFileSync(at(HANDLER), "}} not TypeScript \u0000 aggregate Order { x: int } ((\n");
    expect(written()).toEqual(present);
    fs.writeFileSync(at(HANDLER), "");
    expect(written()).toEqual(present);
  } finally {
    fs.writeFileSync(at(HANDLER), stub);
  }
  // A plain map of it: the emission is a class of its own.
  expect(present).toEqual(new Map(absent));
}, 120_000);

it("a frozen backend's hand-written files are not judged", () => {
  const python = fs.mkdtempSync(path.join(os.tmpdir(), "loom-hand-written-py-"));
  const node = dir;
  dir = python;
  try {
    fs.writeFileSync(at("main.ddd"), model("python"));
    expect(ddd("scaffold").status).toBe(0);
    const [file] = fs
      .readdirSync(at("out"), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name));
    fs.appendFileSync(file!, '\nimport { own } from "../platform/work";\n');
    expect(ddd("generate", "system").status).toBe(0);
  } finally {
    dir = node;
    fs.rmSync(python, { recursive: true, force: true });
  }
}, 120_000);
