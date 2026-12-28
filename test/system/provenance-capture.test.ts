// The lineage a generated app stores names a rule by its `snapshotId`; the text
// of the rule is only in the file `ddd snapshot` writes.  Every id the generated
// code can store therefore has an entry in the capture, over every corpus model
// with a provenanced field, or the stored lineage points at a rule nobody recorded.
//
// Compared here because no booted leg holds both halves: an app never reads the
// capture.

import { describe, expect, it } from "vitest";
import { captureSnapshots } from "../../src/system/loomsnap.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

const cases = CORPUS.filter((row) => row.backends.includes("node"))
  .map((row) => ({ id: row.id, source: corpusSourceFor(row.id, "node") }))
  .filter(({ source }) => /^[^/]*\bprovenanced\b/m.test(source));

describe("provenance capture", () => {
  it("reaches the corpus models with a provenanced field", () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases)("$id: every id the app can store is in the capture", async ({ source }) => {
    const stamped = new Set(
      [...(await generateSystemFiles(source))]
        .filter(([path]) => path.endsWith(".ts"))
        .flatMap(([, text]) =>
          [...text.matchAll(/\bsnapshotId: "([0-9a-f]{8})"/g)].map((m) => m[1]!),
        ),
    );
    const captured = [...captureSnapshots(await buildLoomModel(source)).values()].flatMap((text) =>
      Object.keys((JSON.parse(text) as { snapshots: Record<string, unknown> }).snapshots),
    );
    expect(stamped.size).toBeGreaterThan(0);
    expect([...stamped].sort()).toEqual([...new Set(captured)].sort());
  });
});
