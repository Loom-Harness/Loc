// One source for which request fields a door fills per request from a
// server-sourced default (`src/ir/plan/server-default.ts`).
//
// A `now()` / `currentUser.*` default is wire-optional, so the door that binds
// the request coalesces it.  The reference backend has two such doors — the
// derived create route's factory arguments and a handler route's materialised
// command record — and a scaffolded create handler reads its record off the
// second.  Two doors deciding apart answer one request two ways: the field
// filled on one route, `undefined` handed to the factory on the other.
//
// This census holds three things:
//   - the predicate is defined once, in the plan;
//   - the reference backend's request doors read the plan's field set
//     (`serverDefaultedFields`) and never ask the predicate themselves;
//   - every other reader of the bare predicate is pinned, so a new door goes
//     through the plan fact instead of growing a second derivation.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repo = path.resolve(__dirname, "../..");
const src = path.join(repo, "src");

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

const rel = (p: string) => path.relative(repo, p).split(path.sep).join("/");

function code(file: string): string {
  return fs
    .readFileSync(path.join(repo, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

/** The files whose code (comments stripped) matches `re`. */
function filesMatching(re: RegExp, files: readonly string[]): string[] {
  return files.filter((f) => re.test(code(f)));
}

const PLAN = "src/ir/plan/server-default.ts";

/** The reference backend's request doors: each binds a create request. */
const REFERENCE_DOORS = [
  "src/platform/hono/shared/routes-builder.ts",
  "src/platform/hono/shared/explicit-handlers-builder.ts",
];

/** The readers of the bare predicate, each asking it something other than
 *  which request fields a door fills: a domain class leaving the field to the
 *  door, a client form's seed, a frozen target's own door, the re-export. */
const PREDICATE_READERS = [
  "src/generator/_frontend/client-prefill.ts",
  "src/generator/_frontend/server-default.ts",
  "src/generator/dotnet/cqrs/controller.ts",
  "src/generator/dotnet/emit/entity.ts",
  "src/generator/dotnet/emit/tests.ts",
  "src/generator/dotnet/wire-default.ts",
  "src/generator/elixir/vanilla/api-emit.ts",
  "src/generator/elixir/vanilla/changeset-emit.ts",
  "src/generator/java/emit/entity.ts",
  "src/generator/java/emit/service.ts",
  "src/generator/java/emit/tests.ts",
  "src/generator/java/explicit-handlers-emit.ts",
  "src/generator/python/emit/aggregate.ts",
  "src/generator/python/routes-builder.ts",
  "src/generator/typescript/emit/aggregate.ts",
  "src/ir/plan/projection-fold.ts",
  "src/platform/mock/aggregate-routes.ts",
];

describe("server-sourced default census", () => {
  const all = tsFiles(src).map(rel);

  it("the predicate is defined once, in the plan", () => {
    expectReach("source files", all.length, 1500);
    expect(filesMatching(/\bfunction\s+isServerSourcedDefault\b/, all)).toEqual([PLAN]);
  });

  it("the reference backend's request doors read the plan's field set", () => {
    const hono = all.filter((f) => f.startsWith("src/platform/hono/"));
    expectReach("hono source files", hono.length, 20);
    expect(filesMatching(/\bisServerSourcedDefault\b/, hono)).toEqual([]);
    for (const door of REFERENCE_DOORS) {
      expect(code(door), door).toMatch(/\bserverDefaultedFields\b/);
    }
  });

  it("every other reader of the bare predicate is pinned", () => {
    const readers = filesMatching(/\bisServerSourcedDefault\b/, all).filter((f) => f !== PLAN);
    expect(readers.sort()).toEqual([...PREDICATE_READERS].sort());
  });
});
