// Every kit source is copied into a generated project by exactly the emitter
// that names it, and the project file is the kit file byte for byte.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { emitObservabilityFiles } from "../../src/platform/hono/shared/observability-builder.js";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("runtime kit census", () => {
  const root = join(__dirname, "../../kit/node");
  const files = walk(root).map((p) => relative(root, p));

  it("has kit files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("every kit file is named by an emitter and ships verbatim", () => {
    const out = new Map<string, string>();
    emitObservabilityFiles(out, "svc");
    for (const f of files) {
      expect(out.get(f), `${f} is not emitted by any kit consumer`).toBe(
        readFileSync(join(root, f), "utf8"),
      );
    }
  });
});
