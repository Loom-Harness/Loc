// The one list of an aggregate's `sensitive(…)` fields
// (`src/ir/plan/sensitive-paths.ts`).  What the node backend makes of it runs in
// `test/behavioral/nested-sensitive.mjs`.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { realtimeFrameOmittedFields } from "../../../src/ir/plan/mask-points.js";
import { sensitivePathName, sensitivePaths } from "../../../src/ir/plan/sensitive-paths.js";
import type { EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

describe("sensitivePaths", () => {
  let ctx: EnrichedBoundedContextIR;
  beforeAll(async () => {
    const loom = await buildLoomModel(readFileSync("test/behavioral/nested-sensitive.ddd", "utf8"));
    ctx = enrichedContexts(loom).find((c) => c.name === "People")!;
  });
  const paths = () => sensitivePaths(ctx.aggregates.find((a) => a.name === "Account")!, ctx);

  it("names the aggregate's own, a value object's at any depth, a list's and a part's", () => {
    expect(paths().map(sensitivePathName)).toEqual([
      "secretRank",
      "contact.phone",
      "contact.rank",
      "contact.home.street",
      "others.phone",
      "others.rank",
      "others.home.street",
      "score",
      "notes.body",
    ]);
  });

  it("lists each field on the way, any of which may say who reads the value", () => {
    const readers = Object.fromEntries(
      paths().map((p) => [sensitivePathName(p), p.readers.map((f) => f.name)]),
    );
    expect(readers["contact.home.street"]).toEqual(["contact", "home", "street"]);
    expect(readers["notes.body"]).toEqual(["body"]);
    expect(paths().find((p) => p.path.at(-1) === "street")?.owner).toEqual({
      kind: "valueobject",
      name: "Home",
      holder: "contact",
    });
  });

  it("a browser push omits the event field that holds one", () => {
    expect(realtimeFrameOmittedFields(ctx, new Set(["Moved"]))).toEqual({ Moved: ["contact"] });
  });
});
