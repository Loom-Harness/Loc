// Who outside the frozen emitters reads the derived aggregate surface.
//
// An api serves the routes it writes; the derived list
// (`ir/util/derived-operations.ts`) is one the live targets are leaving.  This ratchet names the files that
// still read it: a new reader fails, and a file that stops reading must be
// removed from the list.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");
const DERIVATION =
  /\b(derive(Context|Aggregate|PolymorphicRead)Operations|contextOperations|polymorphicReadOperations|frozenContractOperations)\(/;

/** Frozen emitters keep reading it; they are not this list's subject. */
const FROZEN = /^src\/generator\/(dotnet|java|python|elixir)\//;
/** Where the list and the polymorphic read shapes are defined. */
const HOMES = ["src/ir/util/derived-operations.ts", "src/ir/util/operation-shape.ts"];

const READERS = [
  "src/generator/_api/explicit-route-mount.ts",
  "src/generator/typescript/base-reader-builder.ts",
  "src/ir/plan/bodyless-routes.ts",
  "src/ir/plan/contract-components.ts",
  "src/ir/plan/entry-surface.ts",
  "src/ir/plan/repo-polymorphic.ts",
  // The last derived reader: api e2e tests against a backend that serves no api
  // are checked against the derived list.  Tests that name the api refuse those
  // models, and delete this entry with the list.
  "src/ir/validate/checks/e2e-route-checks.ts",
  "src/system/e2e-render.ts",
  // Hands `frozenContractOperations` to a frozen ui's contract only.
  "src/system/index.ts",
  "src/system/openapi.ts",
];

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(rel);
    return rel.endsWith(".ts") ? [rel] : [];
  });
}

/** `src` without its comments, which name these functions freely. */
const code = (src: string): string => src.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");

describe("the derived aggregate surface", () => {
  it("gains no reader outside the frozen emitters", () => {
    const all = sources("src");
    expectReach("source files", all.length, 500);
    const readers = all
      .filter((f) => !HOMES.includes(f) && !FROZEN.test(f))
      .filter((f) => DERIVATION.test(code(fs.readFileSync(path.join(ROOT, f), "utf8"))))
      .sort();
    expect(readers).toEqual(READERS);
  });
});
