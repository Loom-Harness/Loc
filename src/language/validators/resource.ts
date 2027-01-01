// DataSource declaration checks — kind ↔ storage.type compatibility
// and config-knob ↔ (kind, storage.type) compatibility.  See the
// DataSourceIR fields documented in `src/ir/types/loom-ir.ts`.
//
// Layering note: these are AST-layer (Langium-resolved cross-refs)
// because the storage cross-reference is already wired by the
// scope provider; no IR-level lookup is needed.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { DataSourceKind } from "../../ir/types/loom-ir.js";
import { nearestName } from "../../util/edit-distance.js";
import {
  isCacheStore,
  isRelational,
  registeredSourceTypes,
  sourceTypeFor,
  sourceTypesForSurfaceKind,
  supportsSurfaceKind,
} from "../../util/source-types.js";
import { type Api, isApi, isStorage, type Resource, type Storage } from "../generated/ast.js";
import { VALUE_MENUS } from "./value-menus.js";

// Kind↔storage-type and knob↔storage-type compatibility is sourced from
// the platform-internal sourceType registry (`src/util/source-types.ts`),
// the single source of truth.  This validator keeps the check at the AST
// layer so mismatches surface as in-editor squiggles on the offending
// node/property; it merely consults the registry instead of hardcoding
// the matrix.

/** `storage { type: … }` names a registered sourceType.  The grammar takes
 *  any identifier; the registry (built-ins plus out-of-tree plugins) is the one
 *  list of supported storage types (D-REGISTRY-NAMES). */
export function checkStorageType(storage: Storage, accept: ValidationAcceptor): void {
  if (!storage.type || sourceTypeFor(storage.type)) return;
  accept(
    "error",
    diagMessage("loom.storage-type-unknown", {
      name: storage.name,
      type: storage.type,
      known: registeredSourceTypes().join(", "),
      suggestion: nearestName(storage.type, registeredSourceTypes()),
    }),
    { node: storage, property: "type", code: "loom.storage-type-unknown" },
  );
}

/** Validate one DataSource declaration in place.  Emits diagnostics
 *  against the dataSource node itself; mismatch on a referenced
 *  storage points at the `use:` property so the squiggle is local. */
export function checkDataSource(ds: Resource, accept: ValidationAcceptor): void {
  // An unknown kind is reported once, by `checkValueMenus`.
  const kind = VALUE_MENUS.Resource.kind.values.includes(ds.kind ?? "")
    ? (ds.kind as DataSourceKind)
    : undefined;
  // `use:` binds either a physical `storage` or an in-system `api`
  // (M-T4.8).  NARROW it — the old `as Storage` cast silently mistyped an
  // api target as a storage, so every `storage.type` read below would have
  // been `undefined` at runtime with no diagnostic.
  const target = ds.use?.ref;
  // An unregistered type is reported once, on the storage itself
  // (`checkStorageType`); the compatibility checks below would only repeat it.
  const storage: Storage | undefined =
    target && isStorage(target) && target.type && sourceTypeFor(target.type) ? target : undefined;
  const api: Api | undefined = target && isApi(target) ? target : undefined;

  // (0) An `api` target is only meaningful on `kind: api` — every other kind
  // names a persistence/infra role a sibling deployable's HTTP surface can't
  // realise.  Checked before (1) so the message names the real mismatch
  // rather than falling through to the storage-type branch.
  if (api && kind && kind !== "api") {
    accept(
      "error",
      diagMessage("loom.resource-api-target-kind", { name: ds.name, apiName: api.name, kind }),
      { node: ds, property: "use", code: "loom.resource-api-target-kind" },
    );
  }

  // (1) kind ↔ storage.type compatibility — only when both are
  // present.  Missing-required-field diagnostics live elsewhere
  // (a separate "every dataSource needs for/kind/use" pass would
  // be a sibling slice; for now we soft-skip).
  if (kind && storage?.type) {
    if (!supportsSurfaceKind(storage.type, kind as DataSourceKind)) {
      accept(
        "error",
        diagMessage("loom.resource-kind-storage-mismatch", {
          name: ds.name,
          kind,
          storageName: storage.name,
          storageType: storage.type,
          requires: formatList(sourceTypesForSurfaceKind(kind as DataSourceKind)),
        }),
        { node: ds, property: "use", code: "loom.resource-kind-storage-mismatch" },
      );
    }
  }

  // (2) kind ↔ knob compatibility.
  if (ds.ttl != null && kind && kind !== "cache") {
    accept("error", diagMessage("loom.resource-knob-kind-mismatch#ttl", { name: ds.name, kind }), {
      node: ds,
      property: "ttl",
      code: "loom.resource-knob-kind-mismatch",
    });
  }
  // A context's tables sit in one schema: its event log beside its state.
  if (ds.schema != null && kind && kind !== "state") {
    accept(
      "error",
      diagMessage("loom.resource-knob-kind-mismatch#schema", { name: ds.name, kind }),
      { node: ds, property: "schema", code: "loom.resource-knob-kind-mismatch" },
    );
  }
  if (ds.isolationLevel && (kind === "cache" || kind === "eventLog")) {
    accept(
      "error",
      diagMessage("loom.resource-knob-kind-mismatch#isolation", { name: ds.name, kind }),
      { node: ds, property: "isolationLevel", code: "loom.resource-knob-kind-mismatch" },
    );
  }

  if (ds.rowSecurity && kind && kind !== "state") {
    accept(
      "error",
      diagMessage("loom.resource-knob-kind-mismatch#row-security", { name: ds.name, kind }),
      { node: ds, property: "rowSecurity", code: "loom.resource-knob-kind-mismatch" },
    );
  }

  // (3) storage.type ↔ knob compatibility — only enforced when
  // storage resolves; otherwise the cross-ref error already points
  // the user there.
  if (storage?.type) {
    if (ds.schema != null && !isRelational(storage.type)) {
      accept(
        "error",
        diagMessage("loom.resource-knob-storage-mismatch#schema", {
          name: ds.name,
          storageType: storage.type,
        }),
        { node: ds, property: "schema", code: "loom.resource-knob-storage-mismatch" },
      );
    }
    if (ds.keyPrefix != null && !isCacheStore(storage.type)) {
      accept(
        "error",
        diagMessage("loom.resource-knob-storage-mismatch#key-prefix", {
          name: ds.name,
          storageType: storage.type,
        }),
        { node: ds, property: "keyPrefix", code: "loom.resource-knob-storage-mismatch" },
      );
    }
    if (ds.isolationLevel && !isRelational(storage.type)) {
      accept(
        "error",
        diagMessage("loom.resource-knob-storage-mismatch#isolation", {
          name: ds.name,
          storageType: storage.type,
        }),
        { node: ds, property: "isolationLevel", code: "loom.resource-knob-storage-mismatch" },
      );
    }
    if (ds.rowSecurity && storage.type !== "postgres") {
      accept(
        "error",
        diagMessage("loom.resource-knob-storage-mismatch#row-security", {
          name: ds.name,
          storageType: storage.type,
        }),
        { node: ds, property: "rowSecurity", code: "loom.resource-knob-storage-mismatch" },
      );
    }
  }
}

function formatList(xs: readonly string[]): string {
  if (xs.length === 0) return "<none>";
  if (xs.length === 1) return xs[0];
  if (xs.length === 2) return `${xs[0]} or ${xs[1]}`;
  return `${xs.slice(0, -1).join(", ")}, or ${xs[xs.length - 1]}`;
}
