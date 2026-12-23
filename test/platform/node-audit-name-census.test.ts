// The node backend records audit through `observe` plan facts only.  The IR's
// per-command `audited` flag exists for the frozen backends' view of a
// change-audited aggregate (`ir/plan/frozen-change-audit.ts`), so a node
// emitter that reads it would render a path no model reaches.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const SRC = path.resolve(__dirname, "../../src");
const NODE_EMITTERS = ["platform/hono", "generator/typescript"];
const AUDITED_READ = /\.audited\b|\baggHasAuditedTarget\b|\bcontextHasAuditedTarget\b/;

const tsFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(p) : p.endsWith(".ts") ? [p] : [];
  });

describe("node audit name census", () => {
  it("reads no `audited` flag in a node emitter", () => {
    const files = NODE_EMITTERS.flatMap((d) => tsFiles(path.join(SRC, d)));
    expectReach("node emitter files", files.length, 40);
    const offenders = files
      .filter((f) => AUDITED_READ.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
