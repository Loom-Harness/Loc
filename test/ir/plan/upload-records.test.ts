// Which deployables delete unused uploads, and the tables beside the aggregates'
// that can hold a file (`src/ir/plan/upload-records.ts`, `derivedFileTables`).
// What the cleanup does with them is booted (`test/behavioral/upload-cleanup.mjs`).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { derivedFileTables } from "../../../src/ir/plan/file-columns.js";
import { recordsUploads } from "../../../src/ir/plan/upload-records.js";
import { deployableView } from "../../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel, systemContexts } from "../../_helpers/ir.js";

const SOURCE = readFileSync("test/behavioral/upload-cleanup.ddd", "utf8");

const systemOf = async (source: string) => {
  const sys = (await buildLoomModel(source)).systems[0]!;
  return deployableView(sys, sys.deployables[0]!);
};

/** `SOURCE` with a second deployable that hosts `Far` and keeps its files in `storage`. */
const withSecond = (storage: string): string =>
  SOURCE.replace(
    "  deployable d {",
    `  storage other { type: localDisk }
  resource moreFiles { for: Far, kind: objectStore, use: ${storage} }
  deployable e {
    platform: node
    contexts: [Far]
    dataSources: [farState, moreFiles]
    serves: none
    port: 4001
    auth: required
  }
  deployable d {`,
  );

/** The shared-storage warnings of `source`. */
const warnings = async (source: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(source))
    .filter((d) => d.code === "loom.storage-files-shared")
    .map((d) => `${d.severity} ${d.source}`);

const recording = async (source: string): Promise<string[]> => {
  const sys = await systemOf(source);
  return sys.deployables.filter((d) => recordsUploads(d, sys)).map((d) => d.name);
};

describe("recorded uploads", () => {
  it("are kept by a deployable alone with its file storage", async () => {
    expect(await recording(SOURCE)).toEqual(["d"]);
    expect(await recording(withSecond("other"))).toEqual(["e", "d"]);
  });

  it("are not kept where another deployable's rows could hold the file", async () => {
    expect(await recording(withSecond("uploads"))).toEqual([]);
  });

  it("are missed with one warning per shared storage, and none otherwise", async () => {
    expect(await warnings(withSecond("uploads"))).toEqual(["warning UploadCleanup/e"]);
    expect(await warnings(withSecond("other"))).toEqual([]);
    expect(await warnings(SOURCE)).toEqual([]);
  });

  it("are not kept on a frozen target or without a file field", async () => {
    const sys = await systemOf(SOURCE);
    const [d] = sys.deployables;
    expect(recordsUploads({ ...d!, platform: "java" }, sys)).toBe(false);
    expect(recordsUploads({ ...d!, contextNames: [] }, sys)).toBe(false);
  });
});

describe("the tables outside the aggregates' that can hold a file", () => {
  it("are the workflow states, workflow streams and folds with a file in them", async () => {
    const sys = await systemOf(SOURCE);
    const tables = systemContexts(sys).flatMap((ctx) =>
      derivedFileTables(ctx, sys).map((t) => (t.stream ? `${t.name}:${t.stream}` : t.name)),
    );
    // `Courier` receives a file and keeps none.
    expect(tables).toEqual(["trackers", "work_events:Keeper", "overviews"]);
  });
});
