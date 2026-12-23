import { describe, expect, it } from "vitest";
import { factsFor } from "../../src/platform/metadata.js";
import { BACKENDS, PLATFORM_CLAUSE } from "../fixtures/corpus/backends.js";
import { validateCorpusCase } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

// ---------------------------------------------------------------------------
// The unfreeze debt: per frozen backend, the corpus fixtures that left its
// manifest row because they use a construct added after the freeze.  A fixture
// leaves a frozen backend's row only that way, and its sidecar names the
// backend under `frozenRefused`.  The sidecar line is the record: the debt is
// computed from the sidecars and printed, never written down as a total, so two
// refusals in two fixtures do not conflict.  Each one is proved to be real.
// ---------------------------------------------------------------------------

const refusals = CORPUS.flatMap((f) => (f.frozenRefused ?? []).map((b) => ({ id: f.id, b })));

describe("unfreeze debt", () => {
  it("reports the fixtures each frozen backend lost", () => {
    const frozen = BACKENDS.filter((b) => factsFor(PLATFORM_CLAUSE[b])?.frozen);
    const debt = Object.fromEntries(
      frozen.map((b) => [b, refusals.filter((r) => r.b === b).length]),
    );
    console.info(`[unfreeze debt] ${JSON.stringify(debt)}`);
    expect(refusals.length).toBeGreaterThan(0);
  });

  it("names only frozen backends", () => {
    expect(refusals.filter((r) => !factsFor(PLATFORM_CLAUSE[r.b])?.frozen)).toEqual([]);
  });

  it.each(
    refusals.map((r) => [r.id, r.b] as const),
  )("%s is refused on %s by the freeze", async (id, b) => {
    const codes = (await validateCorpusCase(id, b)).map((d) => d.code);
    expect(codes).toContain("loom.target-frozen-unsupported");
  });
});
