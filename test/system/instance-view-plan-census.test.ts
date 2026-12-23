// Which api read answers one workflow instance, and how each of its fields
// shows, are decided once, in `src/ir/plan/instance-view.ts`.  The validator,
// the Frontend Contract, the walker and the i18n catalog read them there: a
// second copy would accept a read the page cannot render, or label a row the
// catalog lacks.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const SRC = path.resolve(__dirname, "../../src");
const PLAN = "ir/plan/instance-view.ts";

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const files = sources(SRC).map((p) => ({
  rel: path.relative(SRC, p).split(path.sep).join("/"),
  text: fs.readFileSync(p, "utf8"),
}));
const matching = (re: RegExp): string[] =>
  files
    .filter((f) => f.rel !== PLAN && re.test(f.text))
    .map((f) => f.rel)
    .sort();

describe("the instance view plan census", () => {
  it("scans the compiler's sources", () => {
    expectReach("source files", files.length, 1000);
  });

  it("asks the plan how a field shows, in the emitter and the catalog", () => {
    expect(matching(/\binstanceFieldKind\(/)).toEqual([
      "generator/_walker/model-text-sites.ts",
      "generator/_walker/primitives/instance-view.ts",
    ]);
  });

  it("asks the plan which read answers an instance", () => {
    expect(matching(/\binstanceReadsOf\(/)).toEqual([
      "generator/_walker/walker-model-enriched.ts",
      "ir/contract/frontend-contract.ts",
      "ir/validate/checks/instance-view-checks.ts",
    ]);
  });

  it("matches a returned instance binding nowhere else", () => {
    expect(
      files
        .filter(
          (f) =>
            f.rel !== PLAN &&
            /"instance-let"[^;]*read\.op === "one"[^;]*returned?(?:Value)?\.name/.test(f.text),
        )
        .map((f) => f.rel),
    ).toEqual([]);
  });
});
