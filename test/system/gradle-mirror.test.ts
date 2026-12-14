// The Central mirror reaches a docker build of an emitted Java deployable
// through scripts/gradle-mirror.mjs, which rewrites the Dockerfile at test time
// (the generator's output is frozen).  This pins that the rewrite still finds
// every gradle invocation the emitter writes, and that it is inert and
// idempotent otherwise.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs script, no declarations
import { adaptDockerfile, applyGradleMirror, MIRROR_FILE } from "../../scripts/gradle-mirror.mjs";
import { renderDockerfile } from "../../src/generator/java/emit/program.js";

const emitted = (): string => renderDockerfile();
const gradleLines = (t: string): string[] =>
  t.split("\n").filter((l) => /^RUN .*\bgradle\b/.test(l));

describe("gradle mirror docker adaptation", () => {
  it("every gradle call in the emitted Dockerfile gets the init script", () => {
    const calls = gradleLines(emitted());
    expect(calls.length, "the emitter has no gradle RUN line to adapt").toBeGreaterThan(0);
    for (const l of gradleLines(adaptDockerfile(emitted())))
      expect(l, l).toContain(`-I /tmp/extra-certs/${MIRROR_FILE}`);
  });

  it("is idempotent", () => {
    const once = adaptDockerfile(emitted());
    expect(adaptDockerfile(once)).toBe(once);
  });

  it("copies the init script into certs/ and is inert without LOOM_E2E_GRADLE_INIT", () => {
    const tree = mkdtempSync(join(tmpdir(), "gradle-mirror-"));
    mkdirSync(join(tree, "d"));
    writeFileSync(join(tree, "d", "Dockerfile"), emitted());
    writeFileSync(join(tree, "init.kts"), "// init");
    expect(applyGradleMirror(tree, {})).toEqual([]);
    expect(readFileSync(join(tree, "d", "Dockerfile"), "utf8")).toBe(emitted());
    expect(applyGradleMirror(tree, { LOOM_E2E_GRADLE_INIT: join(tree, "init.kts") })).toEqual([
      join(tree, "d"),
    ]);
    expect(readFileSync(join(tree, "d", "certs", MIRROR_FILE), "utf8")).toBe("// init");
  });
});
