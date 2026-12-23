// The exit contract of `scripts/test-typecheck.mjs`: only a `tsc` that checked
// every project and found nothing may pass.  Run against a fake `npx` placed
// first on PATH, so the script needs no switch that could turn the gate off.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Runs the gate with `body` as the shell script every `npx tsc …` runs. */
function gate(body: string): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "fake-npx-"));
  dirs.push(dir);
  const npx = join(dir, "npx");
  writeFileSync(npx, `#!/bin/sh\n${body}\n`);
  chmodSync(npx, 0o755);
  const r = spawnSync(process.execPath, [join(ROOT, "scripts/test-typecheck.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: [dir, dirname("/bin/sh"), "/usr/bin"].join(delimiter) },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("test/ typecheck gate", () => {
  it("passes when tsc exits 0 with no output", () => {
    expect(gate("exit 0")).toMatchObject({ status: 0, out: expect.stringContaining("OK") });
  });

  it.each([
    [
      "a config error, which stops tsc before it reads a file",
      "echo \"tsconfig.test.json(32,5): error TS5101: Option 'baseUrl' is deprecated.\"; exit 2",
    ],
    ["an error with no file", 'echo "error TS18003: No inputs were found."; exit 2'],
    [
      "an unknown line beside a type error that is out of scope",
      'echo "web/a.ts(1,1): error TS2322: x"; echo boom; exit 2',
    ],
    ["an unknown line from a tsc that exits 0", "echo boom"],
    ["a killed tsc", "kill -9 $$"],
    ["a non-zero exit with no output", "exit 137"],
  ])("fails as not run on %s", (_what, body) => {
    const r = gate(body);
    expect(r.status).toBe(1);
    expect(r.out).toContain("typecheck did not run");
  });

  it("fails on a type error under test/, kit/ or src/, with its continuation lines", () => {
    for (const tree of ["test", "kit", "src"]) {
      const r = gate(`echo "${tree}/a.ts(1,2): error TS2322: bad"; echo "  because"; exit 2`);
      expect(r.status, tree).toBe(1);
      expect(r.out).toContain(`${tree}/a.ts(1,2): error TS2322: bad`);
      expect(r.out).not.toContain("did not run");
    }
  });

  it("leaves web/ to its own build", () => {
    expect(gate('echo "web/a.ts(1,2): error TS2322: bad"; echo "  because"; exit 2').status).toBe(
      0,
    );
  });
});
