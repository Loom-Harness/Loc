// A mistake in what a command was given is reported as a message, without the
// CLI's own stack.

import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "..", "..", "bin", "cli.js");

describe("a file that is not there", () => {
  it.each([
    ["parse", "nope.ddd"],
    ["i18n", "extract", "nope.ddd"],
    ["i18n", "init", "nope.ddd", "de"],
    ["patch", "nope.ddd", "--patches", "p.json"],
  ])("%s %s %s: one line, no stack", (...args) => {
    const r = spawnSync("node", [cli, ...args], { encoding: "utf8", cwd: here });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/File not found: .*nope\.ddd/);
    expect(r.stderr).not.toMatch(/^\s+at /m);
  }, 60_000);
});
