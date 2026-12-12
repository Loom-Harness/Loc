// ---------------------------------------------------------------------------
// Java backend — event sourcing (`persistedAs: eventLog`, appliers A2;
// java joined the event-sourcing backends).  No state table and no Spring
// Data interface: the entity is a plain domain class (no JPA bindings)
// folded from the stream via `_fromEvents` / `_apply`; the repository
// impl appends to the single per-context `<ctx>_events` log (stream_type,
// stream_id, version, type, data jsonb) through JdbcTemplate with Jackson
// event ser/de, filtering + stamping `stream_type = "<Agg>"` so streams stay
// isolated;
// finds fold every stream and filter in memory; the create route rides
// the `create` action's params (the command shape) instead of the
// field-derived inputs.  Boot-verified end-to-end against Postgres via
// test/e2e/fixtures/java-build/event-sourced.ddd (create → deposit →
// withdraw folds to balance 70; overdraw precondition over folded
// state → 400; 3 versioned rows in the stream).
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SRC = readFileSync("test/e2e/fixtures/java-build/event-sourced.ddd", "utf8");

describe("java generator — event sourcing", () => {
  it("passes validation", async () => {
    const loom = await buildLoomModel(SRC);
    const errors = validateLoomModel(loom).filter(
      (d) => d.code === "loom.event-sourced-unsupported" || d.severity === "error",
    );
    expect(errors).toEqual([]);
  });
});
