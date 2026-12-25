// The node request transaction (`kit/node/platform/request-transaction`) is
// ambient: it changes which handle a route's `db` is while a keyed request
// runs.  It stands only until route stores take an explicit handle, so nothing
// else may come to lean on it: the app composes it, the request-key middleware
// runs it, and a route only declares its level.  Each site is deferred, not
// standing: it goes with the module.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { fenceProblem } from "../_helpers/live-fences.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const DEFERRAL = {
  deferred:
    "explicit handles replace the wrapping: routes receive their handle and `requestTransaction` is deleted",
  reviewUntil: "2027-03-31",
  blockedBy: "#7878",
} as const;

/** Emitter file → the kit export it may name. */
const SITES: Readonly<Record<string, string>> = {
  "src/generator/typescript/emit/routes.ts": "requestTransaction",
  "src/platform/hono/shared/idempotency-builder.ts":
    "RequestTransaction, declaredIsolation, declaresCount",
  "src/platform/hono/shared/command-entry.ts": "atIsolation, countsFirst",
  "src/platform/hono/shared/workflow-builder.ts": "counted",
};

const EXPORTS = /tsNamed\(NODE_MODULES\.requestTransaction, "(\w+)"\)/g;

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );

describe("request transaction census", () => {
  it("has the composition, the key middleware and the level declaration as its only users", () => {
    const files = sources(join(ROOT, "src"));
    expectReach("emitter sources", files.length, 700);
    const found: Record<string, string> = {};
    for (const file of files) {
      const names = [...readFileSync(file, "utf8").matchAll(EXPORTS)].map((m) => m[1]);
      if (names.length > 0) found[relative(ROOT, file)] = [...new Set(names)].sort().join(", ");
    }
    expect(found, "nothing else may lean on the ambient request transaction").toEqual(SITES);
  });

  it("is deferred to open work, not allowed for good", () => {
    expect(fenceProblem(DEFERRAL.blockedBy)).toBe("");
    expect(Date.parse(`${DEFERRAL.reviewUntil}T23:59:59Z`), DEFERRAL.deferred).toBeGreaterThan(
      Date.now(),
    );
  });
});
