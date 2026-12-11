// ---------------------------------------------------------------------------
// Java backend — TPH (`sharedTable`, the omitted-modifier default)
// inheritance rides JPA's native SINGLE_TABLE: the abstract base is a
// real @Entity owning the shared table + @DiscriminatorColumn("kind");
// each concrete carries @Entity + @DiscriminatorValue (its name — the
// kind value every backend stamps) and no @Table of its own; the
// hierarchy shares the base's `<Base>Id` (repos / services /
// controllers thread `idClass`).  Boot-verified end-to-end against
// Postgres via test/e2e/fixtures/java-build/tph.ddd (per-concrete
// routes auto-filter on the discriminator; one shared table).
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

// The canonical TPH fixture now lives in the shared corpus (deployable `d`).
const SRC = corpusSourceFor("tph", "java");

describe("java generator — TPH (sharedTable) inheritance", () => {
  it("passes validation", async () => {
    const loom = await buildLoomModel(SRC);
    const errors = validateLoomModel(loom).filter((d) => d.code === "loom.tph-backend-unsupported");
    expect(errors).toEqual([]);
  });
});
