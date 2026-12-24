// Test helpers for the per-chain migration derivation (`migrationChains`):
// many builder tests describe a baseline as one schema per context or per
// subdomain (`schemaFromModule(subdomain)`), the shape a model's tables had
// before they were split into chains.  `chainStore` keys such a baseline the
// way `buildMigrations` reads it, and `contextMigrations` keeps the context
// chains' deltas — the ones that carry a model's own tables.

import { chainKey, migrationChains } from "../../src/ir/plan/migration-chains.js";
import type { EnrichedDeclaredSystemIR } from "../../src/ir/types/loom-ir.js";
import type { SchemaSnapshot, TableShape } from "../../src/ir/types/migrations-ir.js";
import {
  type BuildMigrationsOptions,
  buildMigrations,
  type MigrationDelta,
} from "../../src/system/migrations-builder.js";
import { memorySnapshotStore, type SnapshotStore } from "../../src/system/snapshot.js";
import { isRuntimeTable } from "../../src/util/runtime-tables.js";

/** The tables a deployable chain records: none carries a context schema. */
const isDeployableTable = (name: string): boolean =>
  isRuntimeTable(name) || name === "audit_records" || name === "provenance_records";

/** A snapshot store over `baselines`, each keyed by a chain key
 *  (`context:Sales`), a context name, or a subdomain name.  A context's or a
 *  subdomain's snapshot is split: its runtime tables go to the host's
 *  deployable chain, every other table to the context chain whose current
 *  derivation holds a table of that name (the subdomain's first context chain
 *  when none does — a table the new model renamed or dropped). */
export function chainStore(
  sys: EnrichedDeclaredSystemIR,
  baselines: Record<string, SchemaSnapshot> = {},
): SnapshotStore {
  const units = migrationChains(sys);
  const fresh = buildMigrations(sys, memorySnapshotStore(), { allowDestructive: true });
  const freshNames = new Map(
    fresh.map((d) => [chainKey(d.chain, d.module), new Set(d.next.tables.map((t) => t.name))]),
  );
  const out: Record<string, SchemaSnapshot> = {};
  const add = (key: string, base: SchemaSnapshot, t: TableShape | null): void => {
    const into = out[key] ?? { ...base, tables: [] };
    if (t) into.tables = [...into.tables, t];
    out[key] = into;
  };
  for (const [name, snap] of Object.entries(baselines)) {
    if (name.includes(":")) {
      out[name] = snap;
      continue;
    }
    const subdomain = sys.subdomains.find((s) => s.name === name);
    const contexts = units.filter(
      (u) =>
        u.kind === "context" &&
        (u.name === name || subdomain?.contexts.some((c) => c.name === u.name)),
    );
    if (contexts.length === 0) continue;
    const runtimeBase = { schemaVersion: snap.schemaVersion, tables: [] } as SchemaSnapshot;
    for (const u of contexts) add(chainKey("context", u.name), snap, null);
    for (const t of snap.tables) {
      if (isDeployableTable(t.name)) {
        add(chainKey("deployable", contexts[0]!.host), runtimeBase, t);
        continue;
      }
      const home =
        contexts.find((u) => freshNames.get(chainKey("context", u.name))?.has(t.name)) ??
        contexts[0]!;
      add(chainKey("context", home.name), snap, t);
    }
  }
  return memorySnapshotStore(out);
}

/** `buildMigrations` over {@link chainStore}, keeping the context chains'
 *  deltas. */
export function contextMigrations(
  sys: EnrichedDeclaredSystemIR,
  baselines: Record<string, SchemaSnapshot> = {},
  options: BuildMigrationsOptions = {},
): MigrationDelta[] {
  return buildMigrations(sys, chainStore(sys, baselines), options).filter(
    (d) => d.chain === "context",
  );
}

/** `buildMigrations`, keeping the context chains' deltas. */
export function contextDeltas(
  sys: EnrichedDeclaredSystemIR,
  store: SnapshotStore,
  options: BuildMigrationsOptions = {},
): MigrationDelta[] {
  return buildMigrations(sys, store, options).filter((d) => d.chain === "context");
}
