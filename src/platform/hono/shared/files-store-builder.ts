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

import { ref } from "../../../generator/_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { FILE_KEY_DIGEST_TS, memberNames } from "../../../generator/typescript/file-keys.js";
import {
  barrel,
  NODE_MODULES,
  obsModule,
  repositoryModule,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { openRepository } from "../../../generator/typescript/open-repository.js";
import { renderTsExpr } from "../../../generator/typescript/render-expr.js";
import { fileUrlExpr } from "../../../generator/typescript/repository-wire-builder.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { partTableName } from "../../../ir/enrich/storage-names.js";
import {
  type FilePath,
  type FileStep,
  filePaths,
  fileTables,
  partParentKey,
  type StoredFile,
} from "../../../ir/plan/file-columns.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  SystemIR,
} from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { tableOwnerName } from "../../../ir/util/inheritance.js";
import { byIdRouteFind, isAlwaysDenyGate } from "../../../ir/util/read-gates.js";
import { resolveDataSourceConfig } from "../../../ir/util/resolve-datasource.js";
import { lines } from "../../../util/code-builder.js";

export interface FilesStoreOptions {
  contexts: readonly EnrichedBoundedContextIR[];
  sys: SystemIR;
  resource: string;
  sourceType: string;
  usingMikro: boolean;
  authRequired: boolean;
  /** The database a context's tables are in, on a deployable with several. */
  databaseOf: (context: string) => string | undefined;
  /** The principal member naming the tenant in use; absent without tenancy. */
  tenantMember?: string;
  /** The principal carries an `id`. */
  principalHasId: boolean;
}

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
  return f.event === undefined ? holds : `t.type = '${f.event}' and ${holds}`;
}

/** The `select … as id` arms whose union is the ids of the rows of `h` that hold
 *  the key in a `File` they declare, one per table (`fileTables`).  A candidate
 *  only: the repository read decides who sees it.  An event-sourced aggregate
 *  holds every file its events recorded, because its history keeps them. */
function candidateSelects({ agg, ctx }: Holder, sys: SystemIR, key: string): string[] {
  const prefix = resolveDataSourceConfig(agg, ctx, sys)?.tablePrefix ?? "";
  const qualified = (table: string, schema: string | undefined): string =>
    `${schema ? `"${schema}".` : ""}"${prefix}${table}"`;
  const owner = tableOwnerName(agg, ctx.aggregates);
  return fileTables(agg, ctx, sys).map(({ name, schema, files, rows }) => {
    const from = `from ${qualified(name, schema)} t`;
    const any = `(${files.map((f) => rowHolds(f, key)).join(" or ")})`;
    if (rows.of === "root") return `select t.id as id ${from} where ${any}`;
    if (rows.of === "stream")
      return `select t.stream_id as id ${from} where t.stream_type = '${agg.name}' and ${any}`;
    // Up through the parts to the column naming the root.
    const joins: string[] = [];
    let { parent, fk } = rows;
    let alias = "t";
    while (parent !== owner && parent !== agg.name) {
      const part = agg.parts.find((p) => p.name === parent)!;
      const next = `p${joins.length}`;
      joins.push(
        `join ${qualified(partTableName(part), schema)} ${next} on ${next}.id = ${alias}."${fk}"`,
      );
      alias = next;
      fk = partParentKey(agg, part.name, ctx);
      parent = directParentName(agg, part.name, owner);
    }
    return [`select ${alias}."${fk}" as id ${from}`, ...joins, `where ${any}`].join(" ");
  });
}

/** `host/files.wire.ts`: what an upload answers, the value a `File` field takes. */
export function buildFilesWire(): string {
  return `${lines(
    "// Auto-generated.",
    tsImportSlot(NODE_MODULES.wire),
    "",
    "/** A stored file as its uploader is told of it.  Its address follows from its key. */",
    "export function fileWire(file: { key: string; contentType: string; size: number }) {",
    `  return ${ref(tsNamed(NODE_MODULES.wire, "wire"))}({ url: ${fileUrlExpr("file")}, key: file.key, contentType: file.contentType, size: file.size });`,
    "}",
  )}\n`;
}

export function buildFilesStore(o: FilesStoreOptions): string {
  const holders = holdersOf(o.contexts);
  const fn = (name: string): string =>
    ref(tsNamed(resourceModule(o.sourceType), `${o.resource}$${name}`));
  const put = fn("putBytes");
  const get = fn("getBytes");
  const conn = `${T.sqlOf}<${o.usingMikro ? TT.EntityManager : TT.NodePgDatabase}>`;
  const events = TT.DomainEventDispatcher;
  const user = o.authRequired ? TT.User : "never";
  const tenantOf = o.tenantMember ? `String(user?.${o.tenantMember} ?? "")` : `""`;
  const idOf = o.principalHasId
    ? `String((user?.isSystem ? user.causedBy : user?.id) ?? "")`
    : `""`;

  const holderBlocks = holders.map(({ agg, ctx, paths }) => {
    const repo = ref(tsNamed(repositoryModule(agg.name), `${agg.name}Repository`));
    // The gate of the aggregate's own by-id read, default-deny included, so a
    // file is never read where the row is refused.
    const gate = byIdRouteFind(
      ctx.repositories.find((r) => r.aggregateName === agg.name),
    )?.requires;
    // With several databases, a holder is read on its own database's
    // connection: the handle in hand may be another's transaction.
    const database = o.databaseOf(ctx.name);
    const handle =
      database === undefined ? "db" : `${T.databaseHandle}(${JSON.stringify(database)})`;
    const wire =
      aggregateWireMasked(agg) && o.authRequired
        ? "repo.toWireMasked(row, currentUser)"
        : "repo.toWire(row)";
    const usesUser = wire.includes("Masked") || (gate !== undefined && !isAlwaysDenyGate(gate));
    const selects = candidateSelects(
      { agg, ctx, paths },
      o.sys,
      o.usingMikro ? "?::text" : "${key}::text",
    );
    const union = selects.join(" union ");
    const query = o.usingMikro
      ? `(await ${conn}(${handle}).execute(${JSON.stringify(union)}, [${[...union.matchAll(/\?::text/g)].map(() => "key").join(", ")}])) as { id: string }[]`
      : `(await ${conn}(${handle}).execute(${T.sql}\`${union}\`)).rows as { id: string }[]`;
    const idType = `${T.Ids}.${agg.name}Id`;
    return [
      "  {",
      `    paths: ${JSON.stringify(memberNames(paths))},`,
      `    candidates: async (db: ${TT.Db}, key: string) =>`,
      `      (${query}).map((r) => String(r.id)),`,
      `    visible: async (db: ${TT.Db}, events: ${events}, id: string) => {`,
      ...(usesUser ? [`      const currentUser = ${T.requireCurrentUser}();`] : []),
      ...(gate === undefined ? [] : [`      if (!(${renderTsExpr(gate)})) return null;`]),
      `      const repo = ${openRepository(repo, `${handle} as never`, "events")};`,
      `      const row = await repo.findById(${idType}(id));`,
      `      return row ? ${wire} : null;`,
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
      ...holders.map((h) => tsImportSlot(repositoryModule(h.agg.name))),
      tsImportSlot(barrel("events"), { inlineType: true }),
      `import { requestContext } from "${obsModule("als")}";`,
      tsImportSlot(NODE_MODULES.errors),
      tsImportSlot(NODE_MODULES.wire),
      "",
      "/** The principal of the request in flight; null for an anonymous caller. */",
      `const principal = (): ${user} | null => (requestContext()?.currentUser ?? null) as ${user} | null;`,
      "",
      ...FILE_KEY_DIGEST_TS,
      "",
      "/** The two shapes a stored key has: minted here, or a bare uuid. */",
      "const KEY_SHAPE =",
      "  /^(?:[0-9a-f]{32}~[0-9a-f]{32}~)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;",
      "",
      "/** Whether `key` was minted for this tenant (and, asked, this uploader). */",
      "function mintedFor(key: string, uploader: boolean): boolean {",
      '  const [tenant, owner, uuid, ...rest] = key.split("~");',
      "  if (!tenant || !owner || !uuid || rest.length > 0) return false;",
      "  const user = principal();",
      `  if (tenant !== digest(uuid, ${tenantOf})) return false;`,
      `  return !uploader || owner === digest(uuid, ${idOf});`,
      "}",
      "",
      "/** Store an upload and name it for the caller. */",
      "export async function uploadFile(bytes: Uint8Array, contentType: string) {",
      "  const user = principal();",
      "  const uuid = randomUUID();",
      `  const key = \`\${digest(uuid, ${tenantOf})}~\${digest(uuid, ${idOf})}~\${uuid}\`;`,
      `  await ${put}(key, bytes, contentType);`,
      "  return { key, contentType, size: bytes.byteLength };",
      "}",
      "",
      "interface FileRef { url: string; key: string; contentType: string; size: number }",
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
      "/** Whether the caller may read `key`: through a row they can read that",
      " *  shows it, or, while no row holds it, as its uploader. */",
      `async function mayRead(db: ${TT.Db}, events: ${events}, key: string): Promise<boolean> {`,
      "  if (!KEY_SHAPE.test(key)) return false;",
      ...(o.authRequired ? ["  if (principal() === null) return false;"] : []),
      "  let held = false;",
      "  for (const holder of holders) {",
      "    for (const id of await holder.candidates(db, key)) {",
      "      held = true;",
      "      const wire = await holder.visible(db, events, id);",
      "      if (wire !== null && holder.paths.some((p) => filesAt(p, wire).some((f) => f.key === key))) return true;",
      "    }",
      "  }",
      "  return !held && mintedFor(key, true);",
      "}",
      "",
      "/** Refuse a save that brings in a key from another tenant, one the writer",
      " *  may not read, or one naming no object.  A key the stored row holds is",
      " *  kept.  The client names a file by its key alone: its address, type and",
      " *  size are written here, from the stored row or the object store. */",
      "export async function admitFiles(",
      "  paths: readonly (readonly string[])[],",
      "  row: unknown,",
      "  stored: () => Promise<unknown>,",
      `  db: ${TT.Db},`,
      `  events: ${events},`,
      "): Promise<void> {",
      "  if (paths.every((path) => filesAt(path, row).length === 0)) return;",
      "  const before = await stored();",
      "  // Field by field: a key moved to another field is a new one there, so it",
      "  // cannot slip past the mask of the field it came from.",
      "  for (const path of paths) {",
      "    const held = new Map<string, FileRef>(filesAt(path, before).map((f) => [f.key, f]));",
      "    for (const file of filesAt(path, row)) {",
      "      let facts: { contentType: string; size: number } | undefined = held.get(file.key);",
      "      if (!facts && mintedFor(file.key, false) && (await mayRead(db, events, file.key))) {",
      `        facts = (await ${get}(file.key)) ?? undefined;`,
      "      }",
      "      if (!facts) {",
      `        throw new ${T.DomainError}("a file must be one you uploaded, or one you may read");`,
      "      }",
      `      Object.assign(file, { url: ${fileUrlExpr("file")}, contentType: facts.contentType, size: facts.size });`,
      "    }",
      "  }",
      "}",
      "",
      "const holders = [",
      ...holderBlocks,
      "];",
      "",
      "/** The stored object `key`, for a caller entitled to it; else null, the",
      " *  same answer as for a key that names nothing. */",
      `export async function downloadFile(db: ${TT.Db}, events: ${events}, key: string) {`,
      "  if (!(await mayRead(db, events, key))) return null;",
      `  const object = await ${get}(key);`,
      `  return object && ${ref(tsNamed(NODE_MODULES.wire, "release"))}(object);`,
      "}",
    ) + "\n"
  );
}
