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
// A save that could take the file must not commit after the look that deletes it.  It
// takes a key in one of two ways:
//
//   - as a fresh upload: refused since long before the first look;
//   - as a copy, from another row that holds it: one that began before the first look has
//     ended by the second.  One that began later copied from a row which such a save
//     wrote, so the upload is marked by then: the save takes the mark off, and the file
//     has another `UPLOAD_RECHECK_HOURS`.  While that save's transaction is open its
//     record is locked, and the look passes over a locked record.
//
// The look locks the record it deletes by, and asks again who holds the file.  A save that
// meets that lock waits, then finds no file and is refused.  Only a marked upload is ever
// locked, so an ordinary save waits for nothing.
//
// "A row holds it" is every place that can: `fileTables` for the aggregates and
// `derivedFileTables` for the rest.

import { SYSTEM_TABLE_PLACEMENT } from "../../util/system-table-placement.js";
import { TENANT_COLUMN } from "../../util/tenant-names.js";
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
  readonly type: "text" | "uuid" | "datetime";
  readonly nullable: boolean;
  readonly default?: string;
}

/** The upload table's columns, in order. */
export const UPLOAD_COLUMNS: readonly UploadColumn[] = [
  { name: "key", type: "text", nullable: false },
  /** The tenant that uploaded it; null outside tenancy. */
  { name: TENANT_COLUMN, type: "uuid", nullable: true },
  { name: "uploaded_at", type: "datetime", nullable: false, default: "now()" },
  /** The look that found no row holding it. */
  { name: "unheld_at", type: "datetime", nullable: true },
  /** The look that found a row holding it. */
  { name: "settled_at", type: "datetime", nullable: true },
];

export const UPLOAD_PRIMARY_KEY = ["key"] as const;

type FileSystemFacts = Pick<SystemIR, "dataSources" | "storages" | "subdomains" | "deployables">;

/** Whether `d` records its uploads, and so deletes those no row holds: it serves
 *  the file routes, its target takes new behaviour (a frozen one keeps every
 *  upload), and no other deployable keeps files in the same storage. */
export function recordsUploads(d: DeployableIR, sys: FileSystemFacts): boolean {
  return (
    canRecordUploads(d) &&
    fileStorage(d, sys) !== undefined &&
    sharedFileStorage(d, sys) === undefined
  );
}

const canRecordUploads = (d: DeployableIR): boolean =>
  SYSTEM_TABLE_PLACEMENT[d.platform] === "deployableSchema";

/** The storage in which `d` and `others` all keep files, when that stops `d`
 *  from deleting unused uploads: a row of another deployable could hold a file
 *  `d` stored, and `d` cannot ask.  The model gets a warning
 *  (`loom.storage-files-shared`). */
export function sharedFileStorage(
  d: DeployableIR,
  sys: FileSystemFacts,
): { readonly storage: string; readonly others: readonly string[] } | undefined {
  const storage = canRecordUploads(d) ? fileStorage(d, sys) : undefined;
  if (storage === undefined) return undefined;
  const others = sys.deployables
    .filter((o) => o.name !== d.name && fileStorage(o, sys) === storage)
    .map((o) => o.name);
  return others.length > 0 ? { storage, others } : undefined;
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
