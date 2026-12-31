// Gate for docs/target-language.md section 8, "The caller on every copy": a
// renamed field of the caller's copy is renamed in the rows a deployment has
// already stored.  What the statements do to a row is asserted on Postgres by
// `test/behavioral/caller-copy-rename.mjs`.

import { describe, expect, it } from "vitest";
import type { PrincipalCopyRename } from "../../src/ir/plan/principal-copy.js";
import type { SchemaSnapshot } from "../../src/ir/types/migrations-ir.js";
import { buildMigrations, type MigrationDelta } from "../../src/system/migrations-builder.js";
import { canonicalSnapshot, memorySnapshotStore } from "../../src/system/snapshot.js";
import { buildLoomModel } from "../_helpers/index.js";
import { theSystem } from "../_helpers/system-view.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

// The compiler's own list names what its versions renamed; the mechanism is
// proven with a rename of the test's.
const RENAMES: readonly PrincipalCopyRename[] = [{ from: "ownTenant", to: "homeTenant" }];
const KEY = "caller-copy:ownTenant->homeTenant";

async function build(
  feature: string,
  heads: Record<string, SchemaSnapshot> = {},
  platform: "node" | "java" = "node",
  renames: readonly PrincipalCopyRename[] = RENAMES,
): Promise<MigrationDelta[]> {
  const loom = await buildLoomModel(corpusSourceFor(feature, platform));
  return buildMigrations(theSystem(loom), memorySnapshotStore(heads), {
    callerCopyRenames: renames,
  });
}

/** The heads a deployment recorded, `applied` left as it was before the rename. */
function headsOf(deltas: readonly MigrationDelta[], renamed: boolean) {
  return Object.fromEntries(
    deltas.map((d) => {
      const { appliedDataMigrations: applied, ...head } = canonicalSnapshot(d.next);
      const kept = (applied ?? []).filter((k) => renamed || k !== KEY);
      return [
        `${d.chain}:${d.module}`,
        { ...head, ...(kept.length > 0 ? { appliedDataMigrations: kept } : {}) },
      ];
    }),
  );
}

const sqlOf = (deltas: readonly MigrationDelta[]): string[] =>
  deltas.flatMap((d) => d.steps.flatMap((s) => (s.op === "sqlExec" ? [s.sql] : [])));

describe("a renamed field of the caller's copy", () => {
  it("renames the key in the audit store and the outbox of a recorded database, once", async () => {
    const feature = "change-audited";
    // A new database holds no copy: the rename is recorded with no step.
    const first = await build(feature);
    expect(sqlOf(first)).toEqual([]);
    expect(first.some((d) => d.next.appliedDataMigrations?.includes(KEY))).toBe(true);

    const second = await build(feature, headsOf(first, false));
    const targets = sqlOf(second).map((q) =>
      /^UPDATE \S+ SET ("\w+") = .*'\{([^}]*)ownTenant\}'\)/.exec(q),
    );
    expect([...new Set(targets.map((m) => `${m?.[1]} ${m?.[2]}`))].sort()).toEqual([
      '"actor" ',
      '"origin" actor,',
      '"origin" cause,',
      '"payload" __origin,actor,',
      '"payload" __origin,cause,',
    ]);

    expect(sqlOf(await build(feature, headsOf(second, true)))).toEqual([]);
  });

  it("records nothing for a chain when no field was renamed", async () => {
    const first = await build("change-audited", {}, "node", []);
    expect(first.some((d) => d.next.appliedDataMigrations !== undefined)).toBe(false);
    expect(sqlOf(await build("change-audited", headsOf(first, true), "node", []))).toEqual([]);
  });

  it("asks nothing of a frozen backend, which stores the declared claims", async () => {
    const heads = headsOf(await build("audit-history-guarded", {}, "java"), false);
    expect(sqlOf(await build("audit-history-guarded", heads, "java"))).toEqual([]);
  });
});
