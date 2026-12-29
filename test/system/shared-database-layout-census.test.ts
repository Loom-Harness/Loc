// Gate for D-ONE-SCHEMA (docs/decisions).
// Every backend on a shared database maps the ONE schema the shared migrations
// derive — whichever backend's migrations created it.  This census makes a new
// backend or persistence adapter choose a side, and it cannot be bypassed: the
// target list is read from the platform registry and the adapter menus, not
// written here.
//
//   - A CANONICAL adapter's emitted migrations carry, statement for statement,
//     the shared Postgres DDL (`renderPgStep`).  Its own behavioural leg boots
//     it on that schema, so it maps any canonical owner's tables.
//   - An adapter in `OWN_LAYOUT_PERSISTENCE` lays tables out its own way, so it
//     must be refused beside another layout by its own
//     `loom.<adapter>-shared-database` diagnostic.
//   - Ecto writes its migrations in the Ecto DSL, not SQL, so it is held to the
//     shared schema by the booted shared-database leg
//     (`LOOM_BH_ELIXIR_SCHEMA=shared`): it boots on the schema the same model's
//     python migrations create, and its own migrations must create the identical
//     catalog.
//
// What this asserts is wiring nothing boots: which DDL each emitter writes, and
// that the leg proving the rest is wired into CI.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_MESSAGES } from "../../src/diagnostics/messages.js";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import type { Platform } from "../../src/ir/types/deployment.js";
import {
  availableAdapterNames,
  OWN_LAYOUT_PERSISTENCE,
} from "../../src/platform/adapter-metadata.js";
import { descriptorFor } from "../../src/platform/metadata.js";
import { TARGET_FACTS } from "../../src/platform/target-facts.js";
import { buildMigrations } from "../../src/system/migrations-builder.js";
import { memorySnapshotStore } from "../../src/system/snapshot.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const REPO = join(import.meta.dirname, "../..");

/** Every table shape the shared schema has: a value object, a value-object
 *  collection, a table-backed part, a reference and a reference collection, an
 *  enum check, a version column. */
const model = (platform: string) => `
system Shared {
  subdomain Sales {
    context Catalog has handlers {
      enum Tier { Basic, Pro }
      valueObject Cost { amount: decimal  currency: string }
      aggregate Tag is optimisticallyConcurrent, has crud { label: string }
      aggregate Item is optimisticallyConcurrent has crud {
        name: string
        note: string?
        tier: Tier
        price: Cost
        charges: Cost[]
        contains lines: Line[]
        tag: Tag id?
        tags: Tag id[]
        entity Line { sku: string  qty: int }
      }
    }
  }
  api CatalogApi has routes(of: Sales)
  storage primary { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primary }
  deployable api { platform: ${platformSource(platform)} contexts: [Catalog] dataSources: [catalogState] serves: CatalogApi port: 4000 }
}`;

/** Every (backend, persistence) pair the registry offers: each database-bearing
 *  platform with each persistence adapter on its menu, or its single fixed one. */
function persistenceTargets(): { platform: Platform; adapter: string | undefined }[] {
  const out: { platform: Platform; adapter: string | undefined }[] = [];
  for (const platform of Object.keys(TARGET_FACTS) as Platform[]) {
    if (!descriptorFor(platform).needsDb) continue;
    const adapters = availableAdapterNames(platform, "persistence");
    if (adapters.length === 0) out.push({ platform, adapter: undefined });
    for (const adapter of adapters) out.push({ platform, adapter });
  }
  return out;
}

/** The shared DDL of the schema `platform` owns, one statement per entry, as
 *  `renderPgStep` writes it.  Owners differ in one name, a reference's column
 *  (`columnNamingOf`). */
async function sharedStatements(platform: string): Promise<string[]> {
  const loom = await buildLoomModel(model(platform));
  // The contexts' tables only: a deployable's runtime tables are its own,
  // placed per target (`SYSTEM_TABLE_PLACEMENT`), and are not shared.
  const steps = buildMigrations(loom.systems[0]!, memorySnapshotStore({}), {})
    .filter((d) => d.chain === "context")
    .flatMap((d) => d.steps);
  return steps
    .flatMap((s) => renderPgStep(s).split(/;\s*\n/))
    .map((s) => s.trim().replace(/;$/, ""))
    .filter((s) => s.length > 0);
}

/** Each adapter that lays tables out its own way is a tracked gap: the issue
 *  that makes it map the shared schema, after which its row is deleted along
 *  with its `loom.<adapter>-shared-database` refusal. */
const OWN_LAYOUT_GAPS: Readonly<Record<string, string>> = {};

describe("shared-database layout census", () => {
  it("every own-layout adapter is a tracked gap, and every tracked gap still diverges", () => {
    expect(Object.keys(OWN_LAYOUT_GAPS).sort()).toEqual([...OWN_LAYOUT_PERSISTENCE].sort());
  });

  const targets = persistenceTargets();

  it("reads at least the five backends and both alternate adapters off the registry", () => {
    expectReach("(backend, persistence) targets", targets.length, 7);
    const names = targets.map((t) => `${t.platform}/${t.adapter ?? "-"}`);
    for (const expected of ["node/drizzle", "dotnet/efcore", "dotnet/dapper", "elixir/ecto"]) {
      expect(names).toContain(expected);
    }
    expect(names.some((n) => n.startsWith("python/"))).toBe(true);
    expect(names.some((n) => n.startsWith("java/"))).toBe(true);
  });

  for (const { platform, adapter } of targets) {
    const label = `${platform}${adapter ? ` { persistence: ${adapter} }` : ""}`;
    if (adapter && OWN_LAYOUT_PERSISTENCE.has(adapter)) {
      it(`${label} lays tables out its own way, so a shared-database diagnostic refuses it`, () => {
        expect(Object.keys(DIAGNOSTIC_MESSAGES)).toContain(`loom.${adapter}-shared-database`);
      });
      continue;
    }
    if (adapter === "ecto") {
      it(`${label} maps the shared schema, proven catalog-for-catalog by the booted shared-database leg`, () => {
        const wf = readFileSync(join(REPO, ".github/workflows/behavioral-e2e-elixir.yml"), "utf8");
        expect(wf).toContain("LOOM_BH_ELIXIR_SCHEMA: shared");
        expect(wf).toContain("node run-elixir.mjs --value-objects");
        const runner = readFileSync(join(REPO, "test/behavioral/run-elixir.mjs"), "utf8");
        expect(runner).toContain("sharedSchemaMigrate");
      });
      continue;
    }
    it(`${label} emits the shared DDL statement for statement`, async () => {
      const files = await generateSystemFiles(
        model(adapter ? `${platform} { persistence: ${adapter} }` : platform),
      );
      // C# verbatim strings double each quote; collapse them to compare text.
      const emitted = [...files.values()].join("\n").replaceAll('""', '"');
      const missing = (await sharedStatements(platform)).filter((s) => !emitted.includes(s));
      expect(missing).toEqual([]);
    });
  }
});
