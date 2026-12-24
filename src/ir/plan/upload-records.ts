// The record of an upload, and what becomes of one no row holds.
//
// `POST /files` stores the bytes before any row names them, so an upload that is
// never used would stay for good.  Each upload is therefore recorded in a system
// table of the deployable's first database, and only recorded uploads are ever
// deleted: the object store may be shared with another deployable, and a file
// from before the record existed names nobody who could be asked.
//
//   - A save takes an upload that no row holds for `UPLOAD_ATTACH_HOURS`; later
//     it is refused, and the user uploads the file again.
//   - The cleanup looks at an upload after `UPLOAD_KEEP_HOURS`.  One a row holds
//     is settled: it is never looked at again.  One no row holds is marked, and
//     deleted when a look `UPLOAD_RECHECK_HOURS` later finds it unheld still.
//
// No lock is needed, because every save that could take the file has ended by
// the look that deletes it.  A save takes a key in one of two ways.  As a fresh
// upload: refused since long before the first look.  From another row that holds
// it: at the first look no row did, so such a save had begun before, and it has
// ended by the second.
//
// "A row holds it" is every place that can: `fileTables` for the aggregates and
// `derivedFileTables` for the rest.

import { SYSTEM_TABLE_PLACEMENT } from "../../util/system-table-placement.js";
import type { BoundedContextIR, DeployableIR, SystemIR } from "../types/loom-ir.js";
import { servesFiles } from "./file-columns.js";

/** How long a save may take an upload no row holds. */
export const UPLOAD_ATTACH_HOURS = 24;
/** The age at which the cleanup first looks at an upload. */
export const UPLOAD_KEEP_HOURS = 48;
/** The time between the look that marks an upload and the one that deletes it. */
export const UPLOAD_RECHECK_HOURS = 1;

export interface UploadColumn {
  readonly name: string;
  readonly type: "text" | "datetime";
  readonly nullable: boolean;
  readonly default?: string;
}

/** The upload table's columns, in order. */
export const UPLOAD_COLUMNS: readonly UploadColumn[] = [
  { name: "key", type: "text", nullable: false },
  /** The tenant that uploaded it; null outside tenancy. */
  { name: "tenant", type: "text", nullable: true },
  { name: "uploaded_at", type: "datetime", nullable: false, default: "now()" },
  /** The look that found no row holding it. */
  { name: "unheld_at", type: "datetime", nullable: true },
  /** The look that found a row holding it. */
  { name: "settled_at", type: "datetime", nullable: true },
];

export const UPLOAD_PRIMARY_KEY = ["key"] as const;

/** Whether `d` records its uploads, and so deletes those no row holds: it serves
 *  the file routes, its target takes new behaviour (a frozen one keeps every
 *  upload), and no other deployable keeps files in the same storage.  A row of
 *  that other one could hold a file this one stored, and this one cannot ask. */
export function recordsUploads(
  d: DeployableIR,
  sys: Pick<SystemIR, "dataSources" | "storages" | "subdomains" | "deployables">,
): boolean {
  if (SYSTEM_TABLE_PLACEMENT[d.platform] !== "deployableSchema") return false;
  const store = fileStorage(d, sys);
  return (
    store !== undefined &&
    !sys.deployables.some((o) => o.name !== d.name && fileStorage(o, sys) === store)
  );
}

/** The storage `d` keeps its files in, when it serves files. */
function fileStorage(
  d: DeployableIR,
  sys: Pick<SystemIR, "dataSources" | "storages" | "subdomains">,
): string | undefined {
  const hosted: BoundedContextIR[] = sys.subdomains
    .flatMap((sd) => sd.contexts)
    .filter((c) => d.contextNames.includes(c.name));
  if (!servesFiles(d, hosted, sys)) return undefined;
  return sys.dataSources.find((r) => d.dataSourceNames.includes(r.name) && r.kind === "objectStore")
    ?.storageName;
}
