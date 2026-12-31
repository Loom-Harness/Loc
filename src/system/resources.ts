import { brokerChannelBindings, uniqueBindings } from "../ir/plan/channel-bindings.js";
import type {
  DataSourceIR,
  DeclaredSystemIR,
  DeployableIR,
  StorageIR,
} from "../ir/types/loom-ir.js";
import { platformOwnsBackend } from "../language/validators/data/platform-rules.js";
import { lines } from "../util/code-builder.js";
import { snake } from "../util/naming.js";
import { isRelational } from "../util/source-types.js";

// ---------------------------------------------------------------------------
// `docs/resources.md` — a derived markdown view of how `resource`
// declarations route domain contexts to physical storage.
//
// The resource validators (`src/ir/validate/validate.ts` +
// `src/language/validators/resource.ts`) catch errors against this
// graph; this artifact catches *intent drift* — a reviewer skimming
// a PR diff can see "before" vs. "after" of the resolved routing
// without crawling individual deployable / resource declarations.
//
// Two sections per system:
//
//   1. Per backend deployable, the (context → kind → storage)
//      triples it wires up.  Frontend-only deployables (react,
//      static) are skipped — they own no database.
//
//   2. Per storage, the deployables consuming it, through a `resource` or
//      through a `channelSource` they list in `channels:`.  Catches "primary"
//      becoming a single point of accidental shared state when a new
//      deployable starts routing through it.
//
// Like every other derived artifact (`mermaid.ts`, `likec4.ts`, …), this is a derived view, not a contract.  No
// DSL keyword controls it.
// ---------------------------------------------------------------------------

export function renderDataSourcesMd(sys: DeclaredSystemIR): string {
  const dsByName = new Map<string, DataSourceIR>();
  for (const ds of sys.dataSources) dsByName.set(ds.name, ds);
  const storageByName = new Map<string, StorageIR>();
  for (const st of sys.storages) storageByName.set(st.name, st);

  const out: string[] = [];
  out.push(`# ${sys.name} — resource routing`);
  out.push("");
  out.push(
    "Derived view of how `resource` declarations route domain contexts to physical storage.",
  );
  out.push(
    "Authoritative source is the `.ddd` model; the validators (`src/ir/validate/validate.ts` +",
  );
  out.push(
    "`src/language/validators/resource.ts`) enforce the rules — this is the at-a-glance picture.",
  );
  out.push("");

  const backends = sys.deployables.filter((d) => platformOwnsBackend(d.platform));

  // ---- Per-deployable section ----
  out.push("## Per deployable");
  out.push("");
  if (backends.length === 0) {
    out.push("_No backend deployables in this system._");
    out.push("");
  } else {
    for (const dep of backends) {
      out.push(`### ${dep.name} — \`platform: ${dep.platform}\``);
      out.push("");
      const rows = collectRows(dep, dsByName, storageByName);
      if (rows.length === 0) {
        out.push("_No resource bindings._");
      } else {
        out.push("| Context | Kind | Resource | Storage | Storage type | Schema |");
        out.push("| --- | --- | --- | --- | --- | --- |");
        for (const r of rows) {
          out.push(
            `| ${r.context} | ${r.kind} | ${r.dataSource} | ${r.storage} | ${r.storageType} | ${r.schema} |`,
          );
        }
      }
      out.push("");
    }
  }

  // ---- Per-storage section ----
  out.push("## Per storage");
  out.push("");
  if (sys.storages.length === 0) {
    out.push("_No `storage` declarations in this system._");
    out.push("");
  } else {
    out.push("| Storage | Type | Used by |");
    out.push("| --- | --- | --- |");
    for (const st of sys.storages) {
      const usages = collectStorageUsages(st, sys, dsByName);
      const cell = usages.length === 0 ? "_unused_" : usages.join("; ");
      out.push(`| ${st.name} | ${st.type} | ${cell} |`);
    }
    out.push("");
  }

  // ---- Unused resources ----
  const referenced = new Set<string>();
  for (const dep of backends) for (const n of dep.dataSourceNames ?? []) referenced.add(n);
  const unused = sys.dataSources.filter((ds) => !referenced.has(ds.name));
  if (unused.length > 0) {
    out.push("## Unused resources");
    out.push("");
    out.push(
      "Declared at system scope but not listed on any deployable — generates no routing config:",
    );
    out.push("");
    for (const ds of unused) {
      out.push(
        `- \`${ds.name}\` (for: ${ds.contextName}, kind: ${ds.kind}, use: ${ds.storageName})`,
      );
    }
    out.push("");
  }

  return lines(...out);
}

interface RoutingRow {
  context: string;
  kind: string;
  dataSource: string;
  storage: string;
  storageType: string;
  schema: string;
}

function collectRows(
  dep: DeployableIR,
  dsByName: Map<string, DataSourceIR>,
  storageByName: Map<string, StorageIR>,
): RoutingRow[] {
  const rows: RoutingRow[] = [];
  for (const dsName of dep.dataSourceNames ?? []) {
    const ds = dsByName.get(dsName);
    if (!ds) continue;
    const st = storageByName.get(ds.storageName);
    rows.push({
      context: ds.contextName,
      kind: ds.kind,
      dataSource: ds.name,
      storage: ds.storageName,
      storageType: st?.type ?? "_unresolved_",
      schema: effectiveSchema(ds, st, dsByName),
    });
  }
  // Stable order: by context, then kind — matches how authors think
  // about the routing graph (per-context first, kinds as a secondary
  // axis).
  rows.sort((a, b) => a.context.localeCompare(b.context) || a.kind.localeCompare(b.kind));
  return rows;
}

/** Effective Postgres schema as the emitters see it (`resolveContextSchema`):
 *  the `schema:` of the context's state resource, else `snake(contextName)`.
 *  A non-relational store has no schema and renders as `n/a`. */
function effectiveSchema(
  ds: DataSourceIR,
  st: StorageIR | undefined,
  dsByName: ReadonlyMap<string, DataSourceIR>,
): string {
  const state = [...dsByName.values()].find(
    (d) => d.contextName === ds.contextName && d.kind === "state",
  );
  if (st && isRelational(st.type) && state?.schema !== undefined) return state.schema;
  if (st && isRelational(st.type)) return `${snake(ds.contextName)} _(default)_`;
  return "n/a";
}

function collectStorageUsages(
  st: StorageIR,
  sys: DeclaredSystemIR,
  dsByName: Map<string, DataSourceIR>,
): string[] {
  const out: string[] = [];
  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    for (const dsName of dep.dataSourceNames ?? []) {
      const ds = dsByName.get(dsName);
      if (!ds) continue;
      if (ds.storageName !== st.name) continue;
      out.push(`${dep.name} → ${ds.contextName} (${ds.kind})`);
    }
    for (const b of uniqueBindings(brokerChannelBindings(dep, sys))) {
      if (b.storageName !== st.name) continue;
      out.push(`${dep.name} → ${b.contextName}.${b.channelName} (channel)`);
    }
  }
  return out;
}
