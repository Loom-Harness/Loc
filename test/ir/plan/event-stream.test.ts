// `Repo.events(id)`: the plan names the aggregates whose stream a context's
// handlers read and the stream union's aggregate; the frozen backends refuse
// the read; the reference contract renders each element as a flat union arm
// carrying `occurredAt` and `version`, paged by `page` / `pageSize` only.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  eventStreamReadAggregates,
  eventStreamUnionAggregate,
} from "../../../src/ir/plan/index.js";
import type { LoomDiagnostic } from "../../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../../src/ir/validate/checks/frozen-target-checks.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

const fixture = (platform: string) =>
  readFileSync("test/fixtures/corpus/event-stream.ddd", "utf8").replaceAll(
    "__PLATFORM__",
    platform,
  );

describe("event stream plan facts", () => {
  it("names the aggregates whose stream a handler reads, and each stream union's aggregate", async () => {
    const [ctx] = enrichedContexts(await buildLoomModel(fixture("node")));
    expect([...eventStreamReadAggregates(ctx!)].sort()).toEqual(["Account", "Card"]);
    expect(eventStreamUnionAggregate(ctx!, "AccountEvent")).toBe("Account");
    expect(eventStreamUnionAggregate(ctx!, "Deposited")).toBeUndefined();
  });
});

describe("read:eventStream@queryHandler", () => {
  const refusals = async (platform: string) => {
    const diags: LoomDiagnostic[] = [];
    for (const sys of (await buildLoomModel(fixture(platform))).systems)
      validateFrozenTargets(sys, diags, ["read:eventStream@queryHandler"]);
    return diags.map((d) => [d.code, d.source]);
  };

  it.each(["dotnet", "java", "python"])("refuses both stream handlers on frozen %s", async (p) => {
    expect(await refusals(p)).toEqual([
      ["loom.target-frozen-unsupported", "Banking/handler/AccountEvents"],
      ["loom.target-frozen-unsupported", "Banking/handler/CardEvents"],
    ]);
  });

  it("is silent on node", async () => {
    expect(await refusals("node")).toEqual([]);
  });
});

describe("the reference contract of a stream route", () => {
  it("pages by page / pageSize only and renders each element as a flat union arm", async () => {
    const files = await generateSystemFiles(fixture("node"));
    const doc = JSON.parse(files.get("contracts/d.openapi.json") as string);
    const op = doc.paths["/api/accounts/{id}/events"].get;
    expect(op.parameters.map((p: { name: string }) => p.name)).toEqual(["id", "page", "pageSize"]);
    const arms = doc.components.schemas.AccountEventResponse.oneOf as {
      properties: Record<string, unknown>;
      required: string[];
    }[];
    expect(arms.map((a) => (a.properties.type as { enum: string[] }).enum[0])).toEqual([
      "Opened",
      "Deposited",
      "Withdrawn",
    ]);
    for (const a of arms) expect(a.required.slice(-2)).toEqual(["occurredAt", "version"]);
  });
});
