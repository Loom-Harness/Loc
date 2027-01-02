// Which contexts and aggregates get a history store, and which members it has:
// absence and shape, which no booted leg can observe.  What the members do runs
// in `test/behavioral/history-store.mjs`.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { renderHistoryStore } from "../../../src/generator/typescript/emit/history-store.js";
import { contextFiles, nodeModuleResolver } from "../../../src/generator/typescript/layout.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import type { EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

const FIXTURE = readFileSync("test/behavioral/history-store.ddd", "utf8");

async function context(source: string): Promise<EnrichedBoundedContextIR> {
  return enrichedContexts(await buildLoomModel(source)).find((c) => c.name === "People")!;
}

/** The store as a file of the project, through the gate that refuses a table
 *  outside a store: opener → its members. */
function openers(ctx: EnrichedBoundedContextIR, usingMikro: boolean): Record<string, string[]> {
  const file = contextFiles(ctx.name).historyStore;
  const out = new TsOutputMap("history store", nodeModuleResolver([ctx]));
  out.set(file, renderHistoryStore(ctx, usingMikro, undefined)!);
  const text = out.assertFinal().get(file)!;
  return Object.fromEntries(
    text
      .split("\nexport function open")
      .slice(1)
      .map((body) => [
        body.slice(0, body.indexOf("(")),
        [...body.matchAll(/^ {4}async (\w+\(\w+: \w+)/gm)].map((m) => m[1]!),
      ]),
  );
}

describe("the history store", () => {
  let ctx: EnrichedBoundedContextIR;
  beforeAll(async () => {
    ctx = await context(FIXTURE);
  });

  it.each([false, true])("opens each aggregate that keeps history, by its row (mikro: %s)", (m) => {
    expect(openers(ctx, m)).toEqual({
      AccountHistory: [
        "lineage(row: LoadedAccount",
        "trail(row: LoadedAccount",
        "trailPage(row: LoadedAccount",
      ],
      TariffHistory: ["trail(row: LoadedTariff", "trailPage(row: LoadedTariff"],
      VanHistory: ["trail(row: LoadedVan", "trailPage(row: LoadedVan"],
      RatingHistory: ["lineage(row: LoadedRating"],
    });
  });

  it("reads a page of the trail only where a handler answers one", async () => {
    const records = `
      response OrgResponse { name: string }
      response AccountResponse { label: string  phone: string? }
      response TariffResponse { code: string }
      response VehicleResponse { plate: string }
      response VanResponse { plate: string  load: int }
      response RatingResponse { title: string  score: int }`;
    const unread = await context(
      FIXTURE.replace("context People has handlers {", `context People {${records}`),
    );
    expect(openers(unread, false).TariffHistory).toEqual(["trail(row: LoadedTariff"]);
  });

  it("is absent from a context that keeps none", async () => {
    const bare = await context(
      FIXTURE.replaceAll("is changeAudited, ", "is ").replaceAll(" provenanced", ""),
    );
    expect(renderHistoryStore(bare, false, undefined)).toBeUndefined();
  });
});
