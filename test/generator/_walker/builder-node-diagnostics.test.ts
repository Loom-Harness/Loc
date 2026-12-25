import { describe, expect, it } from "vitest";
import type { BuilderNode } from "../../../web/src/builder/page/model.js";
import {
  nodeDiagnosticKey,
  nodeDiagnostics,
} from "../../../web/src/builder/page/node-diagnostics.js";

const node = (name: string, range: string | undefined, children: BuilderNode[] = []): BuilderNode =>
  ({ name, props: range === undefined ? {} : { __range: range }, children }) as BuilderNode;

const at = (line: number, from: number, to: number, message: string) => ({
  range: { start: { line, character: from }, end: { line, character: to } },
  message,
});

// Stack(Heading, match { <arm, no range of its own> => Text })
const tree = node("Stack", "1,0,9,0", [
  node("Heading", "2,2,2,20"),
  node("Match", "3,2,8,3", [node("MatchArm", undefined, [node("Text", "4,10,4,30")])]),
]);

describe("page-builder node diagnostics", () => {
  it("marks the innermost node that holds the diagnostic, looking through a rangeless one", () => {
    expect([...nodeDiagnostics(tree, [at(4, 12, 20, "bad text")])]).toEqual([
      ["Text@4,10,4,30", "bad text"],
    ]);
  });

  it("falls back to the enclosing node, and joins several on one node", () => {
    expect([...nodeDiagnostics(tree, [at(5, 4, 8, "a"), at(6, 4, 8, "b")])]).toEqual([
      ["Match@3,2,8,3", "a; b"],
    ]);
  });

  it("marks nothing for a diagnostic outside the body or a node with no source yet", () => {
    expect(nodeDiagnostics(tree, [at(12, 0, 4, "elsewhere")]).size).toBe(0);
    expect(nodeDiagnosticKey("Button", undefined)).toBeUndefined();
  });
});
