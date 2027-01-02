// `host/files.store.ts` — the one place a node app touches its file objects.
//
// A file is private through the row that holds it (docs/target-language.md
// §8):
//   - a download is answered only from a row the caller can read that holds
//     the key, with the `File` field visible under its mask;
//   - a key no row holds is readable only by its uploader, in the uploader's
//     tenant;
//   - a row newly names a key only if the key is from the writer's tenant and
//     the writer could download it now; a field keeps the keys it holds.
//
// So attach never widens who reads a file: the two go through one question.
//
// Ownership is part of the key the server mints, `<tenant>~<uploader>~<uuid>`,
// each digest taken over the uuid and the id: the key names the stored object,
// so it cannot be re-labelled, and no id shows in it.  The digests are not
// secrets: a holder of a key can test an id they already know against it.
//
// A system principal (a reactor) uploads nothing: it acts for the event's
// originator, and reads held files only as the system principal may.  A key no
// row holds stays its uploader's, so deleting the last holder returns it.
//
// Attach is the first line of the `save` of every repository whose aggregate
// holds a file (`attachCheckLines`), the one door every write goes through.
//
// Where uploads are recorded (`src/ir/plan/upload-records.ts`), `isHeld` answers
// the cleanup.  It asks more places than a download does: a workflow's state, a
// folded projection or an undelivered event keeps a file from being deleted, and
// opens it to nobody.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import {
  aggregateShownRef,
  aggregateWireRef,
} from "../../../generator/typescript/aggregate-wire-names.js";
import { acrossTenants } from "../../../generator/typescript/emit/database-handle.js";
import { fileKeyDigest, memberNames } from "../../../generator/typescript/file-keys.js";
import {
  aggregateWireModule,
  barrel,
  NODE_MODULES,
  repositoryModule,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { openAside, STORE_WORK } from "../../../generator/typescript/open-repository.js";
import { recordsRow } from "../../../generator/typescript/read-record.js";
import { CALLER_PARAM } from "../../../generator/typescript/record-wire.js";
import { renderModuleExpr } from "../../../generator/typescript/render-module-expr.js";
import { fileUrlExpr } from "../../../generator/typescript/repository-wire-builder.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { tsNot, tsPlain } from "../../../generator/typescript/ts-syntax.js";
import { partTableName } from "../../../ir/enrich/storage-names.js";
import {
  derivedFileTables,
  type FilePath,
  type FileRowKey,
  type FileStep,
  filePaths,
  fileTables,
  partRowKeys,
  type StoredFile,
} from "../../../ir/plan/file-columns.js";
import { linksFile, wireAsksCaller } from "../../../ir/plan/file-links.js";
import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { UPLOAD_ATTACH_HOURS } from "../../../ir/plan/upload-records.js";
import { visitorReadsFilesOf, visitorsReadFiles } from "../../../ir/plan/visitor-files.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  SystemIR,
} from "../../../ir/types/loom-ir.js";
import { tableOwnerName } from "../../../ir/util/inheritance.js";
import { byIdRouteFind, isAlwaysDenyGate } from "../../../ir/util/read-gates.js";
import { declaredEvent } from "../../../ir/util/view-names.js";
import { lines } from "../../../util/code-builder.js";
import { FILE_REF_TS } from "../../../util/file-ref.js";

export interface FilesStoreOptions {
  contexts: readonly EnrichedBoundedContextIR[];
  sys: SystemIR;
  resource: string;
  sourceType: string;
  usingMikro: boolean;
  authRequired: boolean;
  /** Row-level security is on. */
  rowsSecured: boolean;
  /** The database a context's tables are in, on a deployable with several. */
  databaseOf: (context: string) => string | undefined;
  /** The principal member naming the tenant in use; absent without tenancy. */
  tenantMember?: string;
  /** The principal carries an `id`. */
  principalHasId: boolean;
  /** Present when the deployable records its uploads. */
  uploads?: {
    readonly tables: SystemTables;
    /** Every database of the deployable, on one with several; the first keeps
     *  the records. */
    readonly databases?: readonly string[];
    /** The deployable has an outbox, whose events may carry a key. */
    readonly outbox: boolean;
  };
}

const UPLOAD_EXPIRED = "This file was uploaded too long ago. Upload it again.";

interface Holder {
  agg: EnrichedAggregateIR;
  ctx: EnrichedBoundedContextIR;
  paths: FilePath[];
}

function holdersOf(contexts: readonly EnrichedBoundedContextIR[]): Holder[] {
  return contexts.flatMap((ctx) =>
    ctx.aggregates
      .filter((a) => !a.isAbstract)
      .map((agg) => ({ agg, ctx, paths: filePaths(agg, ctx) }))
      .filter((h) => h.paths.length > 0),
  );
}

/** The JSON a value of `path` contains when it holds `key`: what `@>` compares a
 *  stored value with, so a list matches when one of its elements does. */
function holding(path: FilePath, key: string): string {
  const [step, ...below] = path;
  if (!step) return `jsonb_build_object('key', ${key})`;
  return `jsonb_build_object('${step.name}', ${memberHolding(step, below, key)})`;
}

/** The JSON the value of member `step` itself contains when it holds `key`. */
function memberHolding(step: FileStep, below: FilePath, key: string): string {
  const inner = holding(below, key);
  return step.many ? `jsonb_build_array(${inner})` : inner;
}

/** The condition that the row `t` holds `key` in `f`. */
function rowHolds(f: StoredFile, key: string): string {
  const value = memberHolding({ name: f.column, many: f.many }, f.below, key);
  const holds = (() => {
    switch (f.as) {
      case "json":
        return `t."${f.column}" @> ${value}`;
      case "json-array":
        return `to_jsonb(t."${f.column}") @> ${value}`;
      case "row-member":
        return `to_jsonb(t) @> jsonb_build_object('${f.column}', ${value})`;
    }
  })();
  return f.event === undefined ? holds : `t.type = '${declaredEvent(f.event)}' and ${holds}`;
}

/** The `select … as id` arms whose union is the ids of the rows of `h` that hold
 *  the key in a `File` they declare, one per table (`fileTables`).  A candidate
 *  only: the repository read decides who sees it.  An event-sourced aggregate
 *  holds every file its events recorded, because its history keeps them. */
function candidateSelects({ agg, ctx }: Holder, sys: SystemIR, key: string): string[] {
  const qualified = (table: string, schema: string | undefined): string =>
    `${schema ? `"${schema}".` : ""}"${table}"`;
  const owner = tableOwnerName(agg, ctx.aggregates);
  return fileTables(agg, ctx, sys).flatMap(({ name, schema, files, rows }) => {
    const from = `from ${qualified(name, schema)} t`;
    const any = `(${files.map((f) => rowHolds(f, key)).join(" or ")})`;
    if (rows.of === "root") return [`select t.id as id ${from} where ${any}`];
    if (rows.of === "stream")
      return [`select t.stream_id as id ${from} where t.stream_type = '${agg.name}' and ${any}`];
    // Up through the parts to the column naming the root, one way per owner a row may have.
    const up = (keys: readonly FileRowKey[], alias: string, joins: readonly string[]): string[] =>
      keys.flatMap(({ parent, fk }) => {
        if (parent === owner || parent === agg.name) {
          const set = keys.length > 1 ? ` and ${alias}."${fk}" is not null` : "";
          return [
            [`select ${alias}."${fk}" as id ${from}`, ...joins, `where ${any}${set}`].join(" "),
          ];
        }
        const part = agg.parts.find((p) => p.name === parent)!;
        const next = `p${joins.length}`;
        const join = `join ${qualified(partTableName(part), schema)} ${next} on ${next}.id = ${alias}."${fk}"`;
        return up(partRowKeys(agg, part.name, ctx), next, [...joins, join]);
      });
    return up(rows.keys, "t", []);
  });
}

/** `host/files.wire.ts`: what an upload answers, the value a `File` field takes. */
export function buildFilesWire(ctx: BoundedContextIR): string {
  const caller = linksFile({ kind: "primitive", name: "File" }, ctx) ? CALLER_PARAM : "";
  return `${lines(
    "// Auto-generated.",
    tsImportSlot(NODE_MODULES.wire),
    "",
    "/** A stored file as its uploader is told of it.  Its address follows from its key. */",
    `export function fileWire(file: { key: string; contentType: string; size: number; name?: string | undefined }${caller}) {`,
    `  return ${ref(tsNamed(NODE_MODULES.wire, "wire"))}({ url: ${fileUrlExpr("file", ctx, "currentUser")}, key: file.key, contentType: file.contentType, size: file.size, ...(file.name === undefined ? {} : { name: file.name }) });`,
    "}",
  )}\n`;
}

/** The work on `database`: its open transaction, or its connection. */
const workOn = (database: string | undefined): string =>
  database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;

/** One query per database: does anything in it hold the key?  One statement
 *  reads one snapshot, so a key that moves between two rows is seen in one.  It
 *  counts, because `exists` has the planner bet on an early match and read the
 *  table, and most keys asked about match nothing. */
function heldQueries(
  o: FilesStoreOptions,
  uploads: NonNullable<FilesStoreOptions["uploads"]>,
  key: string,
): { database: string | undefined; sql: string }[] {
  const names = (table: string): string => `strpos(${table}::text, ${key}) > 0`;
  return (uploads.databases ?? [undefined]).map((database) => {
    const here = o.contexts.filter((c) => o.databaseOf(c.name) === database);
    const selects = [
      ...holdersOf(here).flatMap((h) => candidateSelects(h, o.sys, key)),
      ...here.flatMap((ctx) =>
        derivedFileTables(ctx, o.sys).map(
          (t) =>
            `select 1 from ${t.schema ? `"${t.schema}".` : ""}"${t.name}" t where ${
              t.stream === undefined ? "" : `t.stream_type = '${t.stream}' and `
            }${names("t")}`,
        ),
      ),
      ...(uploads.outbox
        ? [
            `select 1 from ${uploads.tables.ref("outbox")} t where t.dispatched_at is null and ${names("t.payload")}`,
          ]
        : []),
    ];
    return {
      database,
      sql: selects.map((s) => `(select count(*) from (${s}) h) > 0`).join(" or "),
    };
  });
}

/** `isHeld` and the refusal of an old upload. */
function uploadLines(
  o: FilesStoreOptions,
  uploads: NonNullable<FilesStoreOptions["uploads"]>,
  conn: string,
): string[] {
  const asks = heldQueries(o, uploads, o.usingMikro ? "?::text" : "${key}::text")
    .filter((q) => q.sql !== "")
    .map(({ database, sql }) => {
      const query = `select ${sql} as held`;
      const params = [...query.matchAll(/\?::text/g)].map(() => "key").join(", ");
      const rows = o.usingMikro
        ? `(await ${acrossTenants(o.rowsSecured, workOn(database))}.run((db) => ${conn}(db).execute(${JSON.stringify(query)}, [${params}]))) as { held: boolean }[]`
        : `(await ${acrossTenants(o.rowsSecured, workOn(database))}.run((db) => ${conn}(db).execute(${T.sql}\`${query}\`))).rows as { held: boolean }[]`;
      return `  if ((${rows})[0]?.held) return true;`;
    });
  return [
    "/** Whether anything holds `key`: a row of an aggregate, its own history, a",
    " *  workflow's state, a folded projection, or an event not yet delivered.  An",
    " *  error is the caller's: a database that cannot be read has not said no. */",
    `export async function isHeld(work: ${refType(tsNamed(NODE_MODULES.work, "Work"))}<unknown>, key: string): Promise<boolean> {`,
    ...asks,
    "  return false;",
    "}",
    "",
    "/** The JSON pointer to `file` in `holder`, down `path`. */",
    'function pointerTo(file: FileRef, path: readonly string[], holder: unknown, at = ""): string | undefined {',
    "  if (holder === file) return at;",
    "  if (Array.isArray(holder)) {",
    "    for (const [i, item] of holder.entries()) {",
    "      const found = pointerTo(file, path, item, `${at}/${i}`);",
    "      if (found !== undefined) return found;",
    "    }",
    "    return undefined;",
    "  }",
    '  if (typeof holder !== "object" || holder === null) return undefined;',
    "  const [head, ...tail] = path;",
    "  return head === undefined ? undefined : pointerTo(file, tail, (holder as Record<string, unknown>)[head], `${at}/${head}`);",
    "}",
    "",
  ];
}

export function buildFilesStore(o: FilesStoreOptions): string {
  const holders = holdersOf(o.contexts);
  const fn = (name: string): string =>
    ref(tsNamed(resourceModule(o.sourceType), `${o.resource}$${name}`));
  // The first database keeps the upload records.
  const records = workOn(o.uploads?.databases?.[0]);
  const put = fn("putBytes");
  const get = fn("getBytes");
  const conn = `${T.sqlOf}<${o.usingMikro ? TT.EntityManager : TT.NodePgDatabase}>`;
  const tenantOf = o.tenantMember ? `String(user?.${o.tenantMember} ?? "")` : `""`;
  const idOf = o.principalHasId
    ? `String((user?.isSystem ? user.causedBy : user?.id) ?? "")`
    : `""`;
  // Without a sign-in a key names nobody, and no caller is read.
  const work = o.authRequired ? "work" : "_work";
  const uploader = o.authRequired || o.uploads ? "work" : "_work";
  const principal = o.authRequired
    ? [`  const user = ${T.stampedBy}(work.caller).currentUser;`]
    : [];

  const visitors = o.authRequired && visitorsReadFiles(o.contexts, o.sys);

  const holderBlocks = holders.map(({ agg, ctx, paths }) => {
    const repo = ref(tsNamed(repositoryModule(agg.name), `${agg.name}Repository`));
    // The gate of the aggregate's own by-id read, default-deny included, so a
    // file is never read where the row is refused.
    const [gate] = ladderPredicates(
      findLadder(byIdRouteFind(ctx.repositories.find((r) => r.aggregateName === agg.name))),
    );
    // With several databases, a holder is read on its own.
    const database = o.databaseOf(ctx.name);
    const there = workOn(database);
    // A holder's mask decides which of its files the caller is shown.
    const asks = wireAsksCaller(agg, ctx);
    const shown = (recordsRow(agg, ctx) ? aggregateShownRef : aggregateWireRef)(agg.name);
    // Without a sign-in nobody passes a mask.
    const open = visitors && visitorReadsFilesOf(agg, ctx, o.sys);
    const viewer = o.authRequired ? "currentUser" : "null";
    const wire = asks ? `${shown}(row, ${viewer})` : `${shown}(row)`;
    const usesUser = (asks && o.authRequired) || (gate !== undefined && !isAlwaysDenyGate(gate));
    const selects = candidateSelects(
      { agg, ctx, paths },
      o.sys,
      o.usingMikro ? "?::text" : "${key}::text",
    );
    const union = selects.join(" union ");
    const query = o.usingMikro
      ? `(await ${conn}(db).execute(${JSON.stringify(union)}, [${[...union.matchAll(/\?::text/g)].map(() => "key").join(", ")}])) as { id: string }[]`
      : `(await ${conn}(db).execute(${T.sql}\`${union}\`)).rows as { id: string }[]`;
    const idType = `${T.Ids}.${agg.name}Id`;
    // A gate that never holds lets nobody see the row.
    const holds = gate && tsPlain(renderModuleExpr(gate));
    return [
      "  {",
      `    paths: ${JSON.stringify(memberNames(paths))},`,
      ...(visitors ? [`    open: ${open},`] : []),
      `    candidates: (work: ${STORE_WORK}, key: string) =>`,
      `      ${there}.run(async (db) => (${query}).map((r) => String(r.id))),`,
      `    visible: async (work: ${STORE_WORK}, id: string) => {`,
      ...(usesUser
        ? [
            open
              ? `      const { currentUser } = ${T.stampedBy}(work.caller);`
              : `      const currentUser = ${T.userOf}(work.caller);`,
          ]
        : []),
      ...(holds === undefined || holds === "true" || holds === "false"
        ? []
        : [`      if (${tsNot(holds)}) return null;`]),
      ...(holds === "false"
        ? ["      return null;"]
        : [
            `      const repo = ${openAside(repo)};`,
            `      const row = await repo.findById(${idType}(id));`,
            `      return row ? ${wire} : null;`,
          ]),
      "    },",
      "  },",
    ].join("\n");
  });

  return (
    lines(
      "// Auto-generated.",
      "//",
      "// A file is read through a row that holds it (the row's read scope, read",
      "// gate and mask); a key no row holds is its uploader's alone; a row takes",
      "// a new key only from its writer's tenant.  Nothing else reaches the",
      "// object store.",
      'import { createHash, randomUUID } from "node:crypto";',
      tsImportSlot(resourceModule(o.sourceType)),
      tsImportSlot("drizzle-orm"),
      tsImportSlot("drizzle-orm/node-postgres"),
      tsImportSlot("@mikro-orm/postgresql"),
      ...holders.flatMap((h) => [
        tsImportSlot(repositoryModule(h.agg.name)),
        tsImportSlot(aggregateWireModule(h.agg.name)),
      ]),
      tsImportSlot(barrel("value-objects")),
      tsImportSlot(NODE_MODULES.errors),
      tsImportSlot(NODE_MODULES.wire),
      "",
      ...fileKeyDigest("createHash"),
      "",
      "/** Whether `key` was minted for this tenant (and, asked, this uploader). */",
      `function mintedFor(key: string, ${work}: ${STORE_WORK}, uploader: boolean): boolean {`,
      '  const [tenant, owner, uuid, ...rest] = key.split("~");',
      "  if (!tenant || !owner || !uuid || rest.length > 0) return false;",
      ...principal,
      `  if (tenant !== digest(uuid, ${tenantOf})) return false;`,
      `  return !uploader || owner === digest(uuid, ${idOf});`,
      "}",
      "",
      "/** A file's own name as a page may show it: its last path part, without control or",
      " *  direction-changing characters, 255 at most; none when nothing is left.  It is",
      " *  text from outside: no key, path or header is built from it. */",
      "function shownFileName(name: unknown): string | undefined {",
      '  if (typeof name !== "string") return undefined;',
      '  const last = name.split(/[\\\\/]/).pop() ?? "";',
      '  const shown = [...last.replace(/[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}]/gu, "").trim()].slice(0, 255).join("");',
      '  return shown === "" || shown === "." || shown === ".." ? undefined : shown;',
      "}",
      "",
      "/** Store an upload and name it for the caller. */",
      `export async function uploadFile(${uploader}: ${STORE_WORK}, bytes: Uint8Array, contentType: string, name: string) {`,
      ...principal,
      "  const uuid = randomUUID();",
      `  const key = \`\${digest(uuid, ${tenantOf})}~\${digest(uuid, ${idOf})}~\${uuid}\`;`,
      // Before the bytes: a stored file without a record would stay for good.
      ...(o.uploads
        ? [
            `  await ${records}.run((db) => ${T.recordUpload}(db, key, ${o.tenantMember ? `${tenantOf} || null` : "null"}));`,
          ]
        : []),
      `  await ${put}(key, bytes, contentType);`,
      "  return { key, contentType, size: bytes.byteLength, name: shownFileName(name) };",
      "}",
      "",
      `type FileRef = ${FILE_REF_TS};`,
      "",
      "/** The `File`s at `path` of a row or its wire value: the objects themselves. */",
      "function filesAt(path: readonly string[], holder: unknown): FileRef[] {",
      "  if (Array.isArray(holder)) return holder.flatMap((item) => filesAt(path, item));",
      '  if (typeof holder !== "object" || holder === null) return [];',
      "  const [head, ...tail] = path;",
      "  if (head !== undefined) return filesAt(tail, (holder as Record<string, unknown>)[head]);",
      '  return typeof (holder as { key?: unknown }).key === "string" ? [holder as FileRef] : [];',
      "}",
      "",
      ...(o.contexts.some((c) => c.linksNameTenant)
        ? [
            "/** `row` as it is loaded, each file at `paths` remembered as one of the row's tenant,",
            " *  which its `field` names: answered without the row, its address names that tenant. */",
            "export function filesKept<Row extends object>(row: Row, field: keyof Row, paths: readonly (readonly string[])[]): Row {",
            `  for (const path of paths) for (const file of filesAt(path, row)) ${T.keepIn}(file, row[field] as string | null);`,
            "  return row;",
            "}",
            "",
          ]
        : []),
      ...(o.uploads ? uploadLines(o, o.uploads, conn) : []),
      "/** How the caller may read `key`: through a row they can read that shows it,",
      " *  or, while no row holds it, as its uploader; null when they may not. */",
      `async function mayRead(work: ${STORE_WORK}, key: string): Promise<"row" | "uploader" | null> {`,
      `  if (!${T.isFileKey}(key)) return null;`,
      ...(visitors
        ? [
            "  // Somebody who is not signed in reads only what a `requires true` read serves.",
            `  const visitor = ${T.stampedBy}(work.caller).currentUser === null;`,
          ]
        : o.authRequired
          ? [`  if (${T.stampedBy}(work.caller).currentUser === null) return null;`]
          : []),
      "  let held = false;",
      "  for (const holder of holders) {",
      ...(visitors ? ["    if (visitor && !holder.open) continue;"] : []),
      "    for (const id of await holder.candidates(work, key)) {",
      "      held = true;",
      "      const wire = await holder.visible(work, id);",
      '      if (wire !== null && holder.paths.some((p) => filesAt(p, wire).some((f) => f.key === key))) return "row";',
      "    }",
      "  }",
      `  return !held${visitors ? " && !visitor" : ""} && mintedFor(key, work, true) ? "uploader" : null;`,
      "}",
      "",
      "/** Refuse a save that brings in a key from another tenant, one the writer",
      ...(o.uploads
        ? [
            " *  may not read, one naming no object, or an upload that nothing held for",
            ` *  ${UPLOAD_ATTACH_HOURS} hours.  A key the stored row holds is`,
          ]
        : [" *  may not read, or one naming no object.  A key the stored row holds is"]),
      " *  kept.  `sent` is where the events the save sends on hold one, by event",
      " *  name: a key there may also be one the row holds or takes.  The client",
      " *  names a file by its key alone: its address, type and size are written here,",
      " *  from the stored row or the object store.  A file the row holds keeps the name",
      " *  stored with it; a new one takes the name it is sent with. */",
      "export async function admitFiles(",
      "  paths: readonly (readonly string[])[],",
      "  row: unknown,",
      "  stored: () => Promise<unknown>,",
      `  work: ${STORE_WORK},`,
      "  sent: Readonly<Record<string, readonly (readonly string[])[]>> = {},",
      "): Promise<void> {",
      "  const raised = (row as { _events?: readonly { type: string }[] })._events ?? [];",
      "  const inEvents = raised.flatMap((event) =>",
      "    (sent[event.type] ?? []).flatMap((path) => filesAt(path, event).map((file) => ({ file, path, holder: event }))),",
      "  );",
      "  if (inEvents.length === 0 && paths.every((path) => filesAt(path, row).length === 0)) return;",
      "  const before = paths.length === 0 ? null : await stored();",
      "  const admit = async (file: FileRef, own: FileRef | undefined, path: readonly string[], holder: unknown): Promise<void> => {",
      "    let facts: { contentType: string; size: number } | undefined = own;",
      "    if (!facts && mintedFor(file.key, work, false)) {",
      "      const as = await mayRead(work, file.key);",
      ...(o.uploads
        ? [
            "      // The record is asked before the object is read.  The cleanup deletes the",
            "      // object first and its record last, so a record that is already gone means",
            "      // the read finds nothing; read the other way round, a file deleted in",
            "      // between would be taken.",
            `      const late = as === "uploader" && (await ${acrossTenants(o.rowsSecured, records)}.run((db) => ${T.uploadExpired}(db, file.key))) && !(await isHeld(work, file.key));`,
            "      // A copy of a file whose row may go before this save ends.",
            `      if (as === "row") await ${acrossTenants(o.rowsSecured, records)}.run((db) => ${T.uploadCopied}(db, file.key));`,
            `      if (as !== null && !late) facts = (await ${get}(file.key)) ?? undefined;`,
            "      // The writer's own upload, but too old to take, or deleted for its age.",
            '      if (as === "uploader" && !facts) {',
            `        throw new ${T.DomainError}(${JSON.stringify(UPLOAD_EXPIRED)}, "precondition", "field.upload-expired", pointerTo(file, path, holder));`,
            "      }",
          ]
        : [`      if (as !== null) facts = (await ${get}(file.key)) ?? undefined;`]),
      "    }",
      "    if (!facts) {",
      `      throw new ${T.DomainError}("a file must be one you uploaded, or one you may read");`,
      "    }",
      `    Object.assign(file, { url: ${o.contexts[0]!.linksNameTenant ? `${T.savedAddress}(file, ${T.stampedBy}(work.caller).currentUser?.operatingTenant)` : fileUrlExpr("file", o.contexts[0]!, "null")}, contentType: facts.contentType, size: facts.size });`,
      "    const name = shownFileName(own ? own.name : file.name);",
      "    if (name === undefined) delete file.name;",
      "    else file.name = name;",
      "  };",
      "  // Field by field: a key moved to another field is a new one there, so it",
      "  // cannot slip past the mask of the field it came from.",
      "  const known = new Map<string, FileRef>();",
      "  for (const path of paths) {",
      "    const held = new Map<string, FileRef>(filesAt(path, before).map((f) => [f.key, f]));",
      "    for (const file of filesAt(path, row)) {",
      "      await admit(file, held.get(file.key), path, row);",
      "      known.set(file.key, file);",
      "    }",
      "    for (const file of held.values()) known.set(file.key, file);",
      "  }",
      "  for (const { file, path, holder } of inEvents) await admit(file, known.get(file.key), path, holder);",
      "}",
      "",
      "const holders = [",
      ...holderBlocks,
      "];",
      "",
      "/** The stored object `key`, for a caller entitled to it; else null, the",
      " *  same answer as for a key that names nothing. */",
      `export async function downloadFile(work: ${STORE_WORK}, key: string) {`,
      "  if (!(await mayRead(work, key))) return null;",
      `  const object = await ${get}(key);`,
      `  return object && ${ref(tsNamed(NODE_MODULES.wire, "release"))}(object);`,
      "}",
    ) + "\n"
  );
}
