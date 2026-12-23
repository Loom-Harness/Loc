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
import {
  type FilePath,
  type FileStep,
  filePaths,
  filesInFields,
  filesInParts,
  filesInType,
  memberNames,
} from "../../../generator/typescript/file-keys.js";
import {
  barrel,
  NODE_MODULES,
  obsModule,
  repositoryModule,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { renderTsExpr } from "../../../generator/typescript/render-expr.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { aggregateTableName, partTableName } from "../../../ir/enrich/storage-names.js";
import { eventLogTable, foldedEventNames } from "../../../ir/plan/event-log.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { voLeaves } from "../../../ir/plan/value-object-columns.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
  SystemIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { tableOwnerName } from "../../../ir/util/inheritance.js";
import { byIdRouteFind, isAlwaysDenyGate } from "../../../ir/util/read-gates.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../../../ir/util/resolve-datasource.js";
import { isValueCollectionType, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";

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

/** The columns of a table row `t` that store the `File`s of `fields`, each as
 *  the condition that it holds `key`.  A value object is stored as one column
 *  per leaf; a list of value objects is a child table of its own. */
function columnConditions(
  fields: readonly { name: string; type: TypeIR }[],
  ctx: EnrichedBoundedContextIR,
  key: string,
): string[] {
  const holds = (column: string, type: TypeIR): string[] =>
    filesInType(type, ctx).map(({ many, below }) => {
      const value = holding(below, key);
      return many
        ? `to_jsonb(t."${column}") @> jsonb_build_array(${value})`
        : `t."${column}" @> ${value}`;
    });
  return fields.flatMap((f) => {
    if (isValueCollectionType(f.type)) return [];
    const leaves = voLeaves(f.name, f.type, ctx);
    return leaves.length > 0
      ? leaves.flatMap((l) => holds(l.column, l.type))
      : holds(snake(f.name), f.type);
  });
}

/** The `select … as id` arms whose union is the ids of the rows of `h` that hold
 *  the key in a `File` they declare.  A candidate only: the repository read
 *  decides who sees it.  An event-sourced aggregate holds every file its events
 *  recorded, because its history keeps them. */
function candidateSelects(h: Holder, sys: SystemIR, key: string): string[] {
  const { agg, ctx } = h;
  const ds = resolveDataSourceConfig(agg, ctx, sys);
  const prefix = ds?.tablePrefix ?? "";
  const qualified = (table: string, schema: string | undefined): string =>
    `${schema ? `"${schema}".` : ""}"${prefix}${table}"`;
  const any = (conditions: readonly string[]): string => `(${conditions.join(" or ")})`;
  if (agg.persistedAs === "eventLog") {
    const table = qualified(eventLogTable(ctx.name), resolveContextSchema(ctx, sys));
    const folded = new Set(foldedEventNames(agg));
    const recorded = ctx.events
      .filter((e) => folded.has(e.name))
      .flatMap((e) =>
        filesInFields(e.fields, ctx).map(
          (path) => `t.type = '${e.name}' and t.data @> ${holding(path, key)}`,
        ),
      );
    if (recorded.length === 0) return [];
    return [
      `select t.stream_id as id from ${table} t where t.stream_type = '${agg.name}' and ${any(recorded)}`,
    ];
  }
  const root = qualified(aggregateTableName(agg, ctx.aggregates), ds?.schema);
  const shape = effectiveSavingShape(agg, ds);
  if (shape === "document") {
    const inside = h.paths.map((path) => `t.data @> ${holding(path, key)}`);
    return [`select t.id as id from ${root} t where ${any(inside)}`];
  }
  if (shape === "embedded") {
    // The root's fields are columns, and each containment is one JSON column.
    const own = agg.fields.flatMap((f) => {
      const leaves = voLeaves(f.name, f.type, ctx);
      if (leaves.length === 0 && !isValueCollectionType(f.type)) {
        return columnConditions([f], ctx, key);
      }
      // The migration and the row type name a root value object's columns
      // differently, so its member is looked up in the row as one value: a
      // column that is not there holds nothing, where naming it would fail
      // the lookup for every holder.
      const members =
        leaves.length > 0
          ? leaves.map((l) => ({ name: l.column, type: l.type }))
          : [{ name: snake(f.name), type: f.type }];
      return filesInFields(members as FieldIR[], ctx).map(
        (path) => `to_jsonb(t) @> ${holding(path, key)}`,
      );
    });
    const parts = filesInParts(agg, agg, ctx).map(
      ([step, ...below]) => `t."${snake(step!.name)}" @> ${memberHolding(step!, below, key)}`,
    );
    const inside = [...own, ...parts];
    return [`select t.id as id from ${root} t where ${any(inside)}`];
  }
  const out: string[] = [];
  const own = columnConditions(agg.fields, ctx, key);
  if (own.length > 0) out.push(`select t.id as id from ${root} t where ${any(own)}`);
  const owner = tableOwnerName(agg, ctx.aggregates);
  const parentFk = (partName: string): string =>
    `${snake(directParentName(agg, partName, owner))}_id`;
  /** The select of the root id of the matching rows of a child table. */
  const fromRows = (
    table: string,
    fk: string,
    parentName: string,
    conditions: readonly string[],
  ): void => {
    if (conditions.length === 0) return;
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
    out.push(
      [
        `select ${alias}."${column}" as id from ${table} t`,
        ...joins,
        `where ${any(conditions)}`,
      ].join(" "),
    );
  };
  // A list of value objects names its columns with no field prefix.
  const element = (fields: readonly FieldIR[], name: string): string[] => {
    const list = fields.find((f) => f.name === name)!.type;
    const of = list.kind === "optional" ? list.inner : list;
    return of.kind === "array"
      ? voLeaves("", of.element, ctx).flatMap((l) =>
          columnConditions([{ name: l.column, type: l.type }], ctx, key),
        )
      : [];
  };
  for (const part of agg.parts) {
    fromRows(
      qualified(partTableName(part), ds?.schema),
      parentFk(part.name),
      directParentName(agg, part.name, owner),
      columnConditions(part.fields, ctx, key),
    );
  }
  for (const vc of valueCollectionsFor(agg)) {
    fromRows(
      qualified(vc.childTable, ds?.schema),
      `${snake(owner)}_id`,
      owner,
      element(agg.fields, vc.fieldName),
    );
  }
  for (const part of agg.parts) {
    for (const vc of valueCollectionsFor(part)) {
      fromRows(
        qualified(vc.childTable, ds?.schema),
        vc.parentFk,
        part.name,
        element(part.fields, vc.fieldName),
      );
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
      ? `(await ${conn}(${handle}).getConnection().execute(${JSON.stringify(union)}, [${[...union.matchAll(/\?::text/g)].map(() => "key").join(", ")}])) as { id: string }[]`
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
      `      const repo = new ${repo}(${handle} as never, events);`,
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
      "",
      "/** The principal of the request in flight; null for an anonymous caller. */",
      `const principal = (): ${user} | null => (requestContext()?.currentUser ?? null) as ${user} | null;`,
      "",
      "const digest = (uuid: string, id: string): string =>",
      '  createHash("sha256").update(`${uuid}\\0${id}`).digest("hex").slice(0, 32);',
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
      '  return { url: "/files/" + key, key, contentType, size: bytes.byteLength };',
      "}",
      "",
      "/** Every `File` key at `paths` of a wire value. */",
      "function keysAt(paths: readonly (readonly string[])[], wire: unknown): Set<string> {",
      "  const out = new Set<string>();",
      "  const walk = (value: unknown, path: readonly string[]): void => {",
      "    if (Array.isArray(value)) {",
      "      for (const item of value) walk(item, path);",
      "      return;",
      "    }",
      '    if (typeof value !== "object" || value === null) return;',
      "    const [head, ...tail] = path;",
      "    if (head !== undefined) walk((value as Record<string, unknown>)[head], tail);",
      '    else if (typeof (value as { key?: unknown }).key === "string") out.add((value as { key: string }).key);',
      "  };",
      "  for (const path of paths) walk(wire, path);",
      "  return out;",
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
      "      if (wire !== null && keysAt(holder.paths, wire).has(key)) return true;",
      "    }",
      "  }",
      "  return !held && mintedFor(key, true);",
      "}",
      "",
      "/** Refuse a save that brings in a key from another tenant, one the writer",
      " *  may not read, or one naming no object.  A key the stored row holds is",
      " *  kept. */",
      "export async function assertAttachable(",
      "  paths: readonly (readonly string[])[],",
      "  wire: unknown,",
      "  stored: () => Promise<unknown>,",
      `  db: ${TT.Db},`,
      `  events: ${events},`,
      "): Promise<void> {",
      "  if (keysAt(paths, wire).size === 0) return;",
      "  const before = await stored();",
      "  // Field by field: a key moved to another field is a new one there, so it",
      "  // cannot slip past the mask of the field it came from.",
      "  for (const path of paths) {",
      "    const held = keysAt([path], before);",
      "    for (const key of keysAt([path], wire)) {",
      "      if (held.has(key)) continue;",
      `      if (!mintedFor(key, false) || !(await mayRead(db, events, key)) || !(await ${get}(key))) {`,
      `        throw new ${T.DomainError}("a file must be one you uploaded, or one you may read");`,
      "      }",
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
      `  return (await mayRead(db, events, key)) ? await ${get}(key) : null;`,
      "}",
    ) + "\n"
  );
}
