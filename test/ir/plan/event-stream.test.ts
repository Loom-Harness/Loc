// `Repo.events(id)`: the plan names the aggregates whose stream a context's
// handlers read and the stream union's aggregate; the frozen backends omit the
// scaffolded read and refuse an authored one; the reference contract renders each element as a flat union arm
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
import { systemsOf } from "../../_helpers/system-view.js";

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
    for (const sys of systemsOf(await buildLoomModel(fixture(platform))))
      validateFrozenTargets(sys, diags, ["read:eventStream@queryHandler"]);
    return diags.map((d) => [d.code, d.source]);
  };

  // The scaffold's stream reads are omitted on a frozen backend (a listed
  // known difference); a stream read the author writes is refused there.
  it.each([
    "dotnet",
    "java",
    "python",
  ])("omits the scaffolded stream reads on frozen %s", async (p) => {
    expect(await refusals(p)).toEqual([]);
  });

  it.each([
    "dotnet",
    "java",
    "python",
  ])("refuses an authored stream read on frozen %s", async (p) => {
    const authored = fixture(p).replace(
      "    context Banking has handlers {",
      "    context Banking has handlers {\n      query ReadAccountEvents { id: Account id }  queryHandler ReadAccountEvents(q: ReadAccountEvents): AccountEvent paged {\n        let e = Account.events(q.id)\n        return e\n      }",
    );
    const diags: LoomDiagnostic[] = [];
    for (const sys of systemsOf(await buildLoomModel(authored)))
      validateFrozenTargets(sys, diags, ["read:eventStream@queryHandler"]);
    expect(diags.map((d) => [d.code, d.source])).toEqual([
      ["loom.target-frozen-unsupported", "Banking/handler/ReadAccountEvents"],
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
