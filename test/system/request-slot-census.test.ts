// The request an explicit route carries is decided once, in
// `src/ir/plan/request-slot.ts`.  Each backend's explicit-route emitter reads
// that fact; an emitter that stops reading it would judge a hand-written or
// scaffolded route's body with its own rules again.  The string-level half of
// the wire claim lives in the `scaffold-handlers-merge-patch` corpus fixture,
// which every backend's behavioural leg replays against one golden; this
// census pins that no emitter drops the plan.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

/** Explicit-route emitter → the plan reads it must keep. */
const READERS: Record<string, readonly string[]> = {
  "src/platform/hono/shared/explicit-handlers-builder.ts": ["routedRequestSlot"],
  "src/generator/dotnet/explicit-handlers-emit.ts": [
    "routedRequestSlot",
    "handlerMergePatchRecords",
  ],
  "src/generator/java/explicit-handlers-emit.ts": ["routedRequestSlot", "handlerMergePatchRecords"],
  "src/generator/python/explicit-handlers-emit.ts": [
    "routedRequestSlot",
    "handlerMergePatchRecords",
  ],
  "src/generator/elixir/vanilla/explicit-handlers-emit.ts": ["handlerPatchedFields"],
};

/** Statement renderers that apply a merge patch to an operation call. */
const OP_CALL_RENDERERS = [
  "src/platform/hono/shared/workflow-builder.ts",
  "src/generator/dotnet/workflow-emit.ts",
  "src/generator/java/emit/workflow.ts",
  "src/generator/python/workflows-builder.ts",
  "src/generator/elixir/vanilla/workflow-execution-emit.ts",
];

/** Operation-call renderers that judge a merge-patch call's gates from the
 *  plan (`patchGatePresenceArg`): a mask write gate runs only when the request
 *  carries the masked key.  The frozen backends' renderers do not render it;
 *  the `merge-patch-gate-scaffolded` corpus fixture runs on node only. */
const PATCH_GATE_READERS = ["src/platform/hono/shared/workflow-builder.ts"];

describe("request-slot census", () => {
  it("reaches every explicit-route emitter and operation-call renderer", () => {
    const files = [...Object.keys(READERS), ...OP_CALL_RENDERERS];
    expectReach("emitter files", files.filter((f) => fs.existsSync(path.join(ROOT, f))).length, 10);
  });

  for (const [file, names] of Object.entries(READERS)) {
    it(`${file} reads the request-slot plan`, () => {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const name of names) expect(src, name).toContain(name);
      expect(src).toContain("ir/plan/request-slot.js");
    });
  }

  for (const file of OP_CALL_RENDERERS) {
    it(`${file} renders a merge-patch operation call from the plan`, () => {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      expect(src).toContain("mergePatchArgs");
    });
  }

  for (const file of PATCH_GATE_READERS) {
    it(`${file} conditions a merge-patch call's mask write gate from the plan`, () => {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      expect(src).toContain("patchGatePresenceArg");
    });
  }

  for (const file of OP_CALL_RENDERERS) {
    it(`${file} does not re-derive which gate a merge patch conditions`, () => {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      expect(src).not.toContain("maskWritePresenceParam");
    });
  }
});
