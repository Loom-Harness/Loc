import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  accessRecordParams,
  accessRecordStatements,
} from "../../../src/generator/_persistence/access-record-sql.js";
import { withColumnNaming } from "../../../src/ir/util/column-name.js";
import { tenancyViews } from "../../../src/ir/util/tenancy-view.js";
import { REPO_ROOT } from "../../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../../_helpers/ir.js";

// String tier, by necessity: a booted leg runs inside one UTC day, so it cannot
// tell a row keyed by day from one keyed without it.  The key of the day's row —
// tenant, actor, reason and UTC day — must be the same in the lock and in the
// UPDATE that finds the row to count up.
describe("the access-record write keys one row per tenant, actor, reason and UTC day", async () => {
  const model = await buildLoomModel(
    readFileSync(join(REPO_ROOT, "test/fixtures/corpus/access-record.ddd"), "utf8").replaceAll(
      "__PLATFORM__",
      "node",
    ),
  );
  const st = withColumnNaming("reference-id", () =>
    accessRecordStatements(tenancyViews(model.systems[0]!)[0]!),
  )!;

  it("the UPDATE matches the tenant, the actor, the reason and the UTC day of first sight", () => {
    expect(st.update).toContain('"tenant_id" = {org}');
    expect(st.update).toContain('"actor" = {actor}');
    expect(st.update).toContain('"reason" = {reason}');
    expect(st.update).toContain(
      `("first_seen" AT TIME ZONE 'UTC')::date = (clock_timestamp() AT TIME ZONE 'UTC')::date`,
    );
  });

  it("the lock serialises on the same four parts", () => {
    expect(st.lock).toContain("pg_advisory_xact_lock");
    expect(accessRecordParams(st.lock)).toEqual(["org", "actor", "reason"]);
    expect(st.lock).toContain("(clock_timestamp() AT TIME ZONE 'UTC')::date");
  });

  it("the INSERT starts the day's count at 1", () => {
    expect(st.insert).toMatch(/clock_timestamp\(\), clock_timestamp\(\), 1\)$/);
  });
});
