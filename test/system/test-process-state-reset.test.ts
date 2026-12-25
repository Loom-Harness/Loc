// The `unit` and `corpus` projects share one module graph per worker, so
// process-wide compiler state carries from one test file to the next unless a
// setup file resets it.  The leak only shows for a particular file order, which
// no run controls; this pins the wiring that makes the order irrelevant.
// (The config is read as text: importing it pulls vitest.config.ts into the
// test typecheck program.)

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = readFileSync(new URL("../../vitest.config.ts", import.meta.url), "utf8");

describe("vitest resets process-wide compiler state per file", () => {
  it("runs the declared-plural reset before every test file of every project", () => {
    // At the root `test` level, where every project that extends inherits it.
    expect(config).toContain('\n    setupFiles: ["./test/_setup/reset-declared-plurals.ts"],\n');
    const projects = config.slice(config.indexOf("projects: ["), config.indexOf("coverage: {"));
    expect(projects.match(/name: "/g)).toHaveLength(projects.match(/extends: true/g)!.length);
  });
});
