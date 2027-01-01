// The uploads of a node deployable (`src/ir/plan/upload-records.ts`): the store
// that records them (`platform/uploads.store.ts`) and the hourly look that
// deletes those no row holds (`host/upload-cleanup.ts`).
//
// The record is written before the bytes, so no stored file goes unrecorded, and
// it is dropped after them, so a failed deletion is tried again.  An error while
// asking who holds a file ends the look: a database that cannot be read never
// counts as "nobody".

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { LogEvents } from "../../../generator/_obs/log-events.js";
import { onPlatformRows } from "../../../generator/typescript/emit/database-handle.js";
import { NODE_MODULES, resourceModule } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import {
  UPLOAD_ATTACH_HOURS,
  UPLOAD_KEEP_HOURS,
  UPLOAD_RECHECK_HOURS,
} from "../../../ir/plan/upload-records.js";
import { lines } from "../../../util/code-builder.js";
import { TENANT_COLUMN } from "../../../util/tenant-names.js";

/** A query: literal SQL chunks and the parameters between them. */
type Query = readonly (string | { readonly p: string })[];

/** `platform/uploads.store.ts`.  A save asks about the one key it brings in, so it
 *  needs no scope; only the cleanup looks at every tenant's uploads. */
export function renderUploadStore(usingMikro: boolean, tables: SystemTables): string {
  const t = tables.ref("upload");
  const run = (parts: Query): string =>
    usingMikro
      ? `conn.execute(${JSON.stringify(parts.map((x) => (typeof x === "string" ? x : "?")).join(""))}, [${parts
          .filter((x): x is { p: string } => typeof x !== "string")
          .map((x) => x.p)
          .join(", ")}])`
      : `conn.execute(${T.sql}\`${parts.map((x) => (typeof x === "string" ? x : `\${${x.p}}`)).join("")}\`)`;
  const rows = (parts: Query): string =>
    usingMikro ? `(await ${run(parts)}) as unknown[]` : `(await ${run(parts)}).rows as unknown[]`;
  const conn = `const conn = ${T.sqlOf}<${usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`;
  const key: Query = [" where key = ", { p: "key" }];
  return lines(
    "// Auto-generated — the uploads, until a row is seen to hold each.",
    "",
    "interface DueUpload {",
    "  key: string;",
    "  /** An earlier look found no row holding it. */",
    "  marked: boolean;",
    "}",
    "",
    "/** Record an upload, before its bytes are stored. */",
    `export async function recordUpload(db: ${TT.Db}, key: string, tenant: string | null): Promise<void> {`,
    `  ${conn}`,
    `  await ${run([`insert into ${t} (key, ${TENANT_COLUMN}) values (`, { p: "key" }, ", ", { p: "tenant" }, ")"])};`,
    "}",
    "",
    `/** Is \`key\` an upload older than ${UPLOAD_ATTACH_HOURS} hours that no look saw a row hold? */`,
    `export async function uploadExpired(db: ${TT.Db}, key: string): Promise<boolean> {`,
    `  ${conn}`,
    `  const found = ${rows([`select 1 from ${t}`, ...key, ` and settled_at is null and uploaded_at < now() - interval '${UPLOAD_ATTACH_HOURS} hours'`])};`,
    "  return found.length > 0;",
    "}",
    "",
    "/** A save copies `key` from a row that holds it: a look that found it unheld starts",
    " *  over.  Until the save has ended the record is locked, and no look deletes the file. */",
    `export async function uploadCopied(db: ${TT.Db}, key: string): Promise<void> {`,
    `  ${conn}`,
    `  await ${run([`update ${t} set unheld_at = null`, ...key, " and unheld_at is not null"])};`,
    "}",
    "",
    "/** The uploads of every tenant, for the cleanup. */",
    `export function openUploads(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  ${conn}`,
    "  return {",
    "    /** The next uploads after `after` that are due a look. */",
    "    async due(after: string): Promise<DueUpload[]> {",
    `      return ${rows([
      `select key, unheld_at is not null as marked from ${t} where key > `,
      { p: "after" },
      ` and settled_at is null and uploaded_at < now() - interval '${UPLOAD_KEEP_HOURS} hours' and (unheld_at is null or unheld_at < now() - interval '${UPLOAD_RECHECK_HOURS} hours') order by key limit 100`,
    ])} as DueUpload[];`,
    "    },",
    "    /** A row holds it: it is never looked at again. */",
    "    async settle(key: string): Promise<void> {",
    `      await ${run([`update ${t} set settled_at = now()`, ...key])};`,
    "    },",
    "    async markUnheld(key: string): Promise<void> {",
    `      await ${run([`update ${t} set unheld_at = now()`, ...key, " and unheld_at is null"])};`,
    "    },",
    "    /** Lock the record to delete its file: false when a save took the mark off, or is",
    "     *  about to. */",
    "    async claim(key: string): Promise<boolean> {",
    `      const found = ${rows([`select 1 from ${t}`, ...key, ` and unheld_at < now() - interval '${UPLOAD_RECHECK_HOURS} hours' for update skip locked`])};`,
    "      return found.length > 0;",
    "    },",
    "    async remove(key: string): Promise<void> {",
    `      await ${run([`delete from ${t}`, ...key])};`,
    "    },",
    "  };",
    "}",
    "",
  );
}

/** `host/upload-cleanup.ts`. */
export function renderUploadCleanup(o: {
  resource: string;
  sourceType: string;
  /** The database that keeps the records, when the state is in several. */
  recordsIn: string | undefined;
  rowsSecured: boolean;
}): string {
  const open = ref(tsNamed(NODE_MODULES.uploadStore, "openUploads"));
  /** One call on the store of a look. */
  const uploads = (call: string): string =>
    o.rowsSecured ? `uploads((uploads) => uploads.${call})` : `uploads.${call}`;
  const del = ref(tsNamed(resourceModule(o.sourceType), `${o.resource}$delete`));
  // A look reads for the system, in no tenant.
  const inLook = (body: string): string =>
    [
      `${ref(tsNamed(NODE_MODULES.work, "withWork"))}(`,
      o.recordsIn ? `(name) => ${T.onDatabase}(name as never, db)` : "db",
      `, ${T.systemScope}("upload cleanup"), ${T.deliveryOf}(${T.NoopDomainEventDispatcher}), ${body})`,
    ].join("");
  const records = o.recordsIn ? `work.on(${JSON.stringify(o.recordsIn)})` : "work";
  const onRecord = (call: string): string =>
    `work.run((tx) => ${T.openUploads}(tx, ${T.systemScope}("upload cleanup")).${call}(key))`;
  const failed = `${T.baseLogger}.${LogEvents.uploadCleanupFailed.level}({ event: ${JSON.stringify(LogEvents.uploadCleanupFailed.event)}, error: err instanceof Error ? err.message : String(err) });`;
  return lines(
    "// Auto-generated.",
    "//",
    `// An upload no row holds is deleted: marked by the first look after ${UPLOAD_KEEP_HOURS}`,
    `// hours, and deleted by a look at least ${UPLOAD_RECHECK_HOURS} hour later that finds it unheld`,
    "// still.  A save that was taking the file at the first look has ended by the",
    "// second, which then finds the row; one that copies it later takes the mark off.",
    "",
    "/** Delete the file `key` and its record, unless a save has just taken it.  The record",
    " *  is locked meanwhile: a save that copies the file waits, and then finds none. */",
    `async function deleteUnheld(work: ${refType(tsNamed(NODE_MODULES.work, "Work"))}<unknown>, key: string): Promise<boolean> {`,
    `  return ${records}.transaction(async (work) => {`,
    `    if (!(await ${onRecord("claim")}) || (await ${T.isHeld}(work, key))) return false;`,
    "    try {",
    `      await ${del}(key);`,
    "    } catch (err) {",
    "      // Its record stays, so the next look tries again.",
    `      ${failed}`,
    "      return false;",
    "    }",
    `    await ${onRecord("remove")};`,
    "    return true;",
    "  });",
    "}",
    "",
    "/** One look at every upload that is due.  A database that cannot be read ends",
    " *  it: what is not known to be unheld stays. */",
    `export async function cleanUploads(db: ${TT.Db}): Promise<void> {`,
    ...(o.rowsSecured
      ? [
          `  const uploads = <T>(ask: (uploads: ReturnType<typeof ${open}>) => Promise<T>): Promise<T> =>`,
          `    ${onPlatformRows(true, undefined, "upload cleanup", (opened) => `ask(${open}(${opened}))`)};`,
        ]
      : [`  const uploads = ${open}(db, ${T.systemScope}("upload cleanup"));`]),
    "  let deleted = 0;",
    '  for (let after = ""; ; ) {',
    `    const due = await ${uploads("due(after)")};`,
    "    for (const { key, marked } of due) {",
    "      after = key;",
    `      if (await ${inLook(`(work) => ${T.isHeld}(work, key)`)}) await ${uploads("settle(key)")};`,
    `      else if (!marked) await ${uploads("markUnheld(key)")};`,
    `      else if (await ${inLook("(work) => deleteUnheld(work, key)")}) deleted += 1;`,
    "    }",
    "    if (due.length === 0) break;",
    "  }",
    `  if (deleted > 0) ${T.baseLogger}.${LogEvents.uploadsCleaned.level}({ event: ${JSON.stringify(LogEvents.uploadsCleaned.event)}, files: deleted });`,
    "}",
    "",
    `export function startUploadCleanup(db: ${TT.Db}): () => void {`,
    "  const look = (): void => {",
    "    cleanUploads(db).catch((err: unknown) => {",
    `      ${failed}`,
    "    });",
    "  };",
    "  // A start looks at once, so a restart never waits a whole interval.",
    "  look();",
    `  const timer = setInterval(look, ${UPLOAD_RECHECK_HOURS * 3_600_000});`,
    "  timer.unref();",
    "  return () => clearInterval(timer);",
    "}",
    "",
  );
}
