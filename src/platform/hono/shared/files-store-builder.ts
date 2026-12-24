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
// Attach is checked on the repository's `save`, the one door every write of an
// aggregate goes through whatever persistence adapter built the class.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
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
import { aggregateTableName, partTableName } from "../../../ir/enrich/storage-names.js";
import { eventLogTable } from "../../../ir/plan/event-log.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
  SystemIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { typeIsFile } from "../../../ir/util/file-field.js";
import { tableOwnerName } from "../../../ir/util/inheritance.js";
import { byIdRouteFind, isAlwaysDenyGate } from "../../../ir/util/read-gates.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../../../ir/util/resolve-datasource.js";
import { valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { FILES_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";

/** `digest`: how a key names its tenant and its uploader.  The tenant purge
 *  (`ops-jobs-builder.ts`) tells a tenant's files by it. */
export const FILE_KEY_DIGEST_TS: readonly string[] = [
  "const digest = (uuid: string, id: string): string =>",
  '  createHash("sha256").update(`${uuid}\\0${id}`).digest("hex").slice(0, 32);',
];

/** A field path on an aggregate's wire shape that ends in a `File`. */
type FilePath = readonly string[];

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

/** The wire paths of every `File` an aggregate holds: its fields, those of its
 *  value objects and those of its contained parts. */
function filePaths(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): FilePath[] {
  const valueObjects = [...ctx.valueObjects, ...(ctx.siblingValueObjects ?? [])];
  const out: FilePath[] = [];
  const seen = new Set<string>();
  const ofType = (t: TypeIR, path: string[]): void => {
    if (t.kind === "optional" || t.kind === "array") {
      ofType(t.kind === "optional" ? t.inner : t.element, path);
      return;
    }
    if (t.kind === "valueobject") {
      if (seen.has(t.name)) return;
      seen.add(t.name);
      ofFields(valueObjects.find((v) => v.name === t.name)?.fields ?? [], path);
      seen.delete(t.name);
      return;
    }
    if (typeIsFile(t)) out.push(path);
  };
  const ofFields = (fields: readonly FieldIR[], path: string[]): void => {
    for (const f of fields) ofType(f.type, [...path, f.name]);
  };
  const ofContains = (owner: Pick<EnrichedAggregateIR, "contains">, path: string[]): void => {
    for (const c of owner.contains) {
      const part = agg.parts.find((p) => p.name === c.partName);
      if (!part || seen.has(part.name)) continue;
      seen.add(part.name);
      ofFields(part.fields, [...path, c.name]);
      ofContains(part, [...path, c.name]);
      seen.delete(part.name);
    }
  };
  ofFields(agg.fields, []);
  ofContains(agg, []);
  return out;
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

/** The `select … as id` arms whose union is the ids of the rows of `h` whose
 *  stored text holds the key.  A candidate only: the repository read decides. */
function candidateSelects(h: Holder, sys: SystemIR, param: string): string[] {
  const { agg, ctx } = h;
  const ds = resolveDataSourceConfig(agg, ctx, sys);
  const prefix = ds?.tablePrefix ?? "";
  const qualified = (table: string, schema: string | undefined): string =>
    `${schema ? `"${schema}".` : ""}"${prefix}${table}"`;
  const match = `to_jsonb(t)::text like ${param}`;
  if (agg.persistedAs === "eventLog") {
    const table = qualified(eventLogTable(ctx.name), resolveContextSchema(ctx, sys));
    return [
      `select t.stream_id as id from ${table} t where t.stream_type = '${agg.name}' and ${match}`,
    ];
  }
  const root = qualified(aggregateTableName(agg, ctx.aggregates), ds?.schema);
  const out = [`select t.id as id from ${root} t where ${match}`];
  if (effectiveSavingShape(agg, ds) !== "relational") return out;
  const owner = tableOwnerName(agg, ctx.aggregates);
  const parentFk = (partName: string): string =>
    `${snake(directParentName(agg, partName, owner))}_id`;
  /** The select of the root id of the rows of part `partName` matching. */
  const fromRows = (table: string, fk: string, parentName: string): string => {
    const joins: string[] = [];
    let alias = "t";
    let column = fk;
    let parent = parentName;
    let depth = 0;
    while (parent !== owner && parent !== agg.name) {
      const part = agg.parts.find((p) => p.name === parent)!;
      const next = `p${depth++}`;
      joins.push(
        `join ${qualified(partTableName(part), ds?.schema)} ${next} on ${next}.id = ${alias}."${column}"`,
      );
      alias = next;
      column = parentFk(part.name);
      parent = directParentName(agg, part.name, owner);
    }
    return [`select ${alias}."${column}" as id from ${table} t`, ...joins, `where ${match}`].join(
      " ",
    );
  };
  for (const part of agg.parts) {
    out.push(
      fromRows(
        qualified(partTableName(part), ds?.schema),
        parentFk(part.name),
        directParentName(agg, part.name, owner),
      ),
    );
  }
  for (const vc of valueCollectionsFor(agg)) {
    out.push(fromRows(qualified(vc.childTable, ds?.schema), `${snake(owner)}_id`, owner));
  }
  for (const part of agg.parts) {
    for (const vc of valueCollectionsFor(part)) {
      out.push(fromRows(qualified(vc.childTable, ds?.schema), vc.parentFk, part.name));
    }
  }
  return out;
}

export function buildFilesStore(o: FilesStoreOptions): string {
  const holders = holdersOf(o.contexts);
  const fn = (name: string): string =>
    ref(tsNamed(resourceModule(o.sourceType), `${o.resource}$${name}`));
  const put = fn("putBytes");
  const get = fn("getBytes");
  const dbType = o.usingMikro ? T.EntityManager : `${TT.NodePgDatabase}<Record<string, unknown>>`;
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
    const selects = candidateSelects({ agg, ctx, paths }, o.sys, o.usingMikro ? "?" : "${pattern}");
    const union = selects.join(" union ");
    const query = o.usingMikro
      ? `(await ${handle}.getConnection().execute(${JSON.stringify(union)}, [${selects.map(() => "pattern").join(", ")}])) as { id: string }[]`
      : `(await ${handle}.execute(${T.sql}\`${union}\`)).rows as { id: string }[]`;
    const idType = `${T.Ids}.${agg.name}Id`;
    return [
      "  {",
      `    paths: ${JSON.stringify(paths)},`,
      `    candidates: async (db: ${dbType}, pattern: string) =>`,
      `      (${query}).map((r) => String(r.id)),`,
      `    visible: async (db: ${dbType}, events: ${events}, id: string) => {`,
      ...(usesUser ? [`      const currentUser = ${T.requireCurrentUser}();`] : []),
      ...(gate === undefined ? [] : [`      if (!(${renderTsExpr(gate)})) return null;`]),
      `      const repo = ${openRepository(repo, `${handle} as never`, "events")};`,
      `      const row = await repo.findById(${idType}(id));`,
      `      return row ? ${wire} : null;`,
      "    },",
      "  },",
    ].join("\n");
  });

  const handle = o.usingMikro ? "em" : "db";
  const guards = holders.map(({ agg, paths }) => {
    const repo = ref(tsNamed(repositoryModule(agg.name), `${agg.name}Repository`));
    return lines(
      "{",
      `  const save = ${repo}.prototype.save;`,
      `  ${repo}.prototype.save = async function (this: ${repo}, ...args: Parameters<typeof save>) {`,
      "    const [aggregate] = args;",
      `    await admitFiles(${JSON.stringify(paths.map((p) => p.map(DOMAIN_NAMES.ts.prop)))}, aggregate, () => this.findById(aggregate.id), (this as unknown as { ${handle}: ${dbType} }).${handle}, (this as unknown as { events: ${events} }).events);`,
      "    return save.apply(this, args);",
      "  };",
      "}",
    );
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
      `  return { url: ${JSON.stringify(`${FILES_PATH}/`)} + key, key, contentType, size: bytes.byteLength };`,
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
      `async function mayRead(db: ${dbType}, events: ${events}, key: string): Promise<boolean> {`,
      "  if (!KEY_SHAPE.test(key)) return false;",
      ...(o.authRequired ? ["  if (principal() === null) return false;"] : []),
      "  const pattern = `%${key}%`;",
      "  let held = false;",
      "  for (const holder of holders) {",
      "    for (const id of await holder.candidates(db, pattern)) {",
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
      "async function admitFiles(",
      "  paths: readonly (readonly string[])[],",
      "  row: unknown,",
      "  stored: () => Promise<unknown>,",
      `  db: ${dbType},`,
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
      `export async function downloadFile(db: ${dbType}, events: ${events}, key: string) {`,
      `  return (await mayRead(db, events, key)) ? await ${get}(key) : null;`,
      "}",
      "",
      ...guards,
    ) + "\n"
  );
}
