// `isStatelessWorkflow` (src/ir/plan/workflow-stateless.ts) is the one answer to
// "does this workflow keep an instance?".  A backend that re-derives it from
// `correlationField` drifts: a workflow with only non-id state has no
// correlation field yet is not stateless.  Reactor emitters may read
// `correlationField` for the key itself, never to decide whether to persist.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const EMITTERS = [
  "src/platform/hono/shared/workflow-builder.ts",
  "src/generator/dotnet/workflow-emit.ts",
  "src/generator/elixir/dispatch-emit.ts",
  "src/generator/python/dispatch-builder.ts",
  "src/generator/java/emit/dispatch.ts",
];

describe("stateless-workflow census", () => {
  it("no reactor emitter derives 'persisted?' from the correlation field", () => {
    const offenders: string[] = [];
    expectReach("reactor emitters", EMITTERS.length, 5);
    for (const f of EMITTERS) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((l, i) => {
          if (/\b(persisted|stateless|isStateless)\s*=\s*!{1,2}\s*\w+\.correlationField/.test(l)) {
            offenders.push(`${f}:${i + 1}: ${l.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it("the Java reactor arm reads the plan fact", () => {
    expect(readFileSync("src/generator/java/emit/dispatch.ts", "utf8")).toContain(
      "isStatelessWorkflow",
    );
  });
});
