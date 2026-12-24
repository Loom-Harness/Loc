// Read-only resource verbs: which resources a handler body reads, the
// `policy { read <resource> requires … }` gate prepended ahead of it, and the
// two post-freeze constructs the frozen backends refuse.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bodyReadResources } from "../../../src/ir/enrich/policy-read-gates.js";
import type { LoomDiagnostic } from "../../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../../src/ir/validate/checks/frozen-target-checks.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { systemsOf } from "../../_helpers/system-view.js";

const fixture = (platform: string) =>
  readFileSync("test/fixtures/corpus/resource-verbs.ddd", "utf8").replaceAll(
    "__PLATFORM__",
    platform,
  );

describe("resource reads in handler bodies", () => {
  it("names the read verbs' resources and gates exactly the handlers that read a gated one", async () => {
    const [ctx] = enrichedContexts(await buildLoomModel(fixture("node")));
    const byName = new Map(
      [...(ctx!.queryHandlers ?? []), ...(ctx!.commandHandlers ?? [])].map((h) => [h.name, h]),
    );
    // `put` / `enqueue` are effects, not reads.
    expect(bodyReadResources(byName.get("Submit")!.statements)).toEqual([]);
    expect(bodyReadResources(byName.get("NoteKeys")!.statements)).toEqual(["files"]);
    const gateOf = (n: string) =>
      byName
        .get(n)!
        .statements.filter((s) => s.kind === "requires")
        .map((s) => s.readGateOf);
    expect(gateOf("JobStats")).toEqual(["jobs"]);
    expect(gateOf("Backlog")).toEqual(["jobs"]);
    expect(gateOf("NoteKeys")).toEqual([]);
  });
});

describe("the frozen backends refuse each construct", () => {
  const refusals = async (construct: string) => {
    const diags: LoomDiagnostic[] = [];
    for (const sys of systemsOf(await buildLoomModel(fixture("java"))))
      validateFrozenTargets(sys, diags, [construct]);
    return diags.map((d) => d.source);
  };

  it("verb:stats@queue — each stats() call", async () => {
    expect((await refusals("verb:stats@queue")).length).toBe(2);
  });

  it("gate:read@resource — the gate on jobs", async () => {
    expect(await refusals("gate:read@resource")).toEqual(["Desk/policy/read jobs"]);
  });

  it("refuses nothing on node", async () => {
    const diags: LoomDiagnostic[] = [];
    for (const sys of systemsOf(await buildLoomModel(fixture("node"))))
      validateFrozenTargets(sys, diags, ["verb:stats@queue", "gate:read@resource"]);
    expect(diags).toEqual([]);
  });
});
