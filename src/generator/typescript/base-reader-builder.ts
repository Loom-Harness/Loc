// Polymorphic base reader for an aggregate-inheritance hierarchy
// (aggregate-inheritance.md), either layout, plus the route that serves it.
//
// An abstract base has no user repository (the validator forbids one — abstract
// aggregates aren't instantiated), but the point of inheritance is polymorphic
// access: "reference any Vehicle, query all Vehicles".  This emitter generates a
// read-only `<Base>Repository` returning the `Car | Truck` union, and the
// `GET /api/<bases>` route that answers it as a paged list of tagged rows.
//
// The read is the polymorphic-read fact (`polymorphicReadFor`,
// `src/ir/enrich/read-scope.ts`).  On drizzle, which has no inheritance mapping
// and no global filter, every restriction is spelled in the reader:
//
//   - TPH: ONE select over the shared table.  The root's restrictions apply to
//     every row; each concrete's own restrictions apply root-hosted and
//     `kind`-guarded (`kind <> 'Car' OR <pred>`), so a filtered row of any
//     subtype never reaches the result.  The order (`id`) and the page window
//     are the database's, over the whole hierarchy.  Each row hydrates as the
//     concrete its `kind` names.
//   - TPC: one table per concrete, so the reader runs each concrete's own read
//     (which applies that concrete's whole scope) and merges them in the one
//     global order.  A page merges ids first and loads its own rows alone.
//
// On MikroORM the scope is declared on the entity schemas (single-table
// inheritance + root-hosted default filters, see mikroorm-schema-filters.ts),
// so the TPH reader is one `em.find(<Root>Row, {}, { orderBy, limit, offset })`
// and states no restriction itself; the ORM hydrates each row as its subclass
// and applies every concrete's guarded filter.

import type { PolymorphicRead } from "../../ir/enrich/read-scope.js";
import { servesDerivedRoute } from "../../ir/plan/derived-surface.js";
import { findLadder, ladderPredicates } from "../../ir/plan/gate-ladder.js";
import {
  type PolymorphicReadGate,
  polymorphicReadOperations,
  readLadder,
  readLadderGates,
} from "../../ir/plan/index.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
} from "../../ir/types/loom-ir.js";
import { isMiddleTphBase } from "../../ir/util/inheritance.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import { isValueCollectionType } from "../../ir/util/value-collections.js";
import { reasonPhrase, wireStatus } from "../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { lines } from "../../util/code-builder.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { ref } from "../_imports/symbol.js";
import { jsGlobal, refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { camelId, DOMAIN_NAMES, opGetById, opList, SCHEMA_NAMES } from "../_symbols/plan.js";
import { aggregateWireName, aggregateWireRef } from "./aggregate-wire-names.js";
import { rowClassOf } from "./emit/mikroorm-entities.js";
import { mikroRows } from "./emit/mikroorm-rows.js";
import { mikroQueryMember } from "./emit/mikroorm-work.js";
import { readOnlyRow } from "./gates-builder.js";
import { instanceLocal } from "./instance-names.js";
import {
  aggregateModule,
  authModule,
  barrel,
  baseQueryModule,
  baseRoutesModule,
  NODE_MODULES,
  repositoryModule,
  schemasModule,
} from "./layout.js";
import {
  OWN_CALLER,
  openOnWork,
  queryMember,
  repositoryRef,
  STORE_WORK,
  workMember,
} from "./open-repository.js";
import { synthProjectionFinds } from "./projection-finds.js";
import { recordedAnswer, recordsRow, servedArg, servedParam } from "./read-record.js";
import { domainClassType, renderModuleExpr } from "./render-module-expr.js";
import { drizzleOrderBy, drizzleScopeCall, repoTableName } from "./repository-find-predicate.js";
import { calledFunctions, drizzleRows, fromRow } from "./row-functions.js";
import { DB, T, TT } from "./ts-symbols.js";
import { tsNot, tsPlain } from "./ts-syntax.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

const N = DOMAIN_NAMES.ts;
const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));

/** The `<Base> = Concrete | …` discriminated-union type (TS structural union
 *  of the concretes' read-only rows). Lives in `domain/<base>.ts`.  `layout`
 *  only tunes the explanatory comment: TPH discriminates on a shared `kind`
 *  column; TPC discriminates structurally across per-concrete tables. */
export function buildBaseUnionFile(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  ctx: BoundedContextIR,
  layout: "sharedTable" | "ownTable" = "sharedTable",
): string {
  const discriminatorNote =
    layout === "sharedTable"
      ? "// (discriminated by the shared table's `kind` column at the data layer)."
      : "// (each concrete is its own table; the union is resolved per-table by the base reader).";
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    `// Polymorphic ${base.name} — the tagged union of its concrete subtypes`,
    discriminatorNote,
    `export type ${base.name} = ${concretes.map((c) => readOnlyRow(c, ctx)).join(" | ")};`,
    "",
  );
}

/** True when a concrete hydrates from its root row alone — no contained part,
 *  `X id[]` reference or value-object collection to load from another table. */
function hydratesFromRow(agg: EnrichedAggregateIR): boolean {
  return (
    agg.contains.length === 0 &&
    !agg.fields.some((f) => isRefCollectionType(f.type) || isValueCollectionType(f.type))
  );
}

/** Where the imports of a base reader go; its text decides which there are. */
const READER_SLOTS: readonly string[] = [
  tsImportSlot("decimal.js"),
  tsImportSlot("drizzle-orm/node-postgres"),
  tsImportSlot("drizzle-orm"),
  tsImportSlot(barrel("schema")),
  tsImportSlot(barrel("read-scopes")),
  tsImportSlot(barrel("entities")),
  tsImportSlot(authModule("user-types")),
  tsImportSlot(barrel("ids")),
  tsImportSlot(barrel("value-objects")),
];

const repoCtor = (n: string): string => ref(tsNamed(repositoryModule(n), `${n}Repository`));
const repoType = (n: string): string => refType(tsNamed(repositoryModule(n), `${n}Repository`));
const repoField = (n: string): string => `${N.stem(n)}Repo`;

const projectionFindNames = (base: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string[] =>
  synthProjectionFinds(base.name, ctx).map((f) => f.name);

/** The reads other emitters call on a base by name: the bulk load of a
 *  projection `join`, and each query-time projection `from <Base>`.  Both merge
 *  the concrete repositories' own reads, so every concrete's whole read scope
 *  applies, in the one global `id` order. */
function mergedReadLines(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  finds: readonly string[],
): string[] {
  const merged = (name: string, params: string, args: (c: EnrichedAggregateIR) => string) => [
    `  async ${name}(${params}): Promise<${domainClassType(base)}[]> {`,
    `    const results = await Promise.all([`,
    ...concretes.map((c) => `      this.${repoField(c.name)}.${name}(${args(c)}),`),
    `    ]);`,
    `    const merged: ${domainClassType(base)}[] = results.flat();`,
    `    return merged.sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : (a.id as string) > (b.id as string) ? 1 : 0));`,
    `  }`,
    "",
  ];
  // A projection's parameters are the same on every concrete's find.
  const first = concretes[0]!.name;
  return [
    ...merged(
      "findManyByIds",
      `ids: ${TT.Ids}.${base.name}Id[]`,
      (c) => `ids as unknown as ${TT.Ids}.${c.name}Id[]`,
    ),
    ...finds.flatMap((name) =>
      merged(name, `...args: Parameters<${repoType(first)}["${name}"]>`, () => "...args"),
    ),
  ];
}

/** The read-only `<Base>Repository` for a TPH (`sharedTable`) hierarchy: one
 *  select over the shared table per read, dispatching each row on `kind`. */
export function buildBaseReaderFile(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  ctx: EnrichedBoundedContextIR,
  read: PolymorphicRead,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
): string {
  const table = repoTableName(base, ctx);
  // The root's restrictions and each subtype's own, kind-guarded: the generated
  // scope helper of the polymorphic read (`db/read-scopes.ts`).
  const scope = drizzleScopeCall(base, ctx, OWN_CALLER);
  const where = (extra?: string): string => {
    const terms = [extra, scope].filter((t): t is string => !!t);
    if (terms.length === 0) return "";
    return `.where(${terms.length === 1 ? terms[0] : `${T.and}(${terms.join(", ")})`})`;
  };
  const orderBy = drizzleOrderBy(table);
  const byConcrete = new Map(concretes.map((c) => [c.name, c]));
  // A concrete with child tables loads them through its own repository's bulk
  // loader (`findManyByIds`) for the ids this read selected; one round-trip per
  // such concrete, never per row.
  const childLoaded = read.variants
    .map((v) => byConcrete.get(v.aggregate)!)
    .filter((c) => !hydratesFromRow(c));
  const dispatchArms = read.variants.flatMap((v) => {
    const c = byConcrete.get(v.aggregate)!;
    const arm = JSON.stringify(v.discriminator);
    return hydratesFromRow(c)
      ? [
          `        case ${arm}: return [${fromRow(c, ctx, { ...drizzleRows(c, ctx), below: undefined }).root("root", "maps")}];`,
        ]
      : [
          `        case ${arm}: {`,
          `          const hit = ${N.stem(c.name)}ById.get(root.id);`,
          `          return hit ? [hit] : [];`,
          `        }`,
        ];
  });
  const body = lines(
    `// Polymorphic ${base.name} reader (TPH / sharedTable): ONE select over the`,
    `// shared table applies the root's restrictions and each subtype's own,`,
    `// kind-guarded, in one global order; each row hydrates as its \`kind\`.`,
    `// Read-only; writes go through the per-concrete repos.`,
    `export class ${base.name}Repository {`,
    ...concretes.map((c) => `  private readonly ${repoField(c.name)}: ${repoType(c.name)};`),
    ...workMember(database).slice(0, -1),
    ...concretes.map(
      (c) => `    this.${repoField(c.name)} = ${openOnWork(repoCtor(c.name), "this.#work")};`,
    ),
    `  }`,
    "",
    ...queryMember(DB),
    `  async findById(id: ${TT.Ids}.${base.name}Id): Promise<${domainClassType(base)} | null> {`,
    `    const rows = await this.#query((__conn) => __conn.select().from(${T.schema}.${table})${where(`${T.eq}(${T.schema}.${table}.id, id)`)});`,
    `    return (await this.hydrate(rows))[0] ?? null;`,
    `  }`,
    "",
    `  async findAll(): Promise<${domainClassType(base)}[]> {`,
    `    const rows = await this.#query((__conn) => __conn.select().from(${T.schema}.${table})${where()}.orderBy(${orderBy}));`,
    `    return this.hydrate(rows);`,
    `  }`,
    "",
    `  async findPage(page: number, pageSize: number): Promise<{ items: ${domainClassType(base)}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
    `    const offset = (page - 1) * pageSize;`,
    `    const countRows = await this.#query((__conn) => __conn.select({ value: ${T.count}() }).from(${T.schema}.${table})${where()});`,
    `    const total = Number(countRows[0]?.value ?? 0);`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await this.#query((__conn) => __conn.select().from(${T.schema}.${table})${where()}.orderBy(${orderBy}).limit(pageSize).offset(offset));`,
    `    return { items: await this.hydrate(rows), page, pageSize, total, totalPages };`,
    `  }`,
    "",
    ...mergedReadLines(base, concretes, projectionFindNames(base, ctx)),
    "",
    `  private async hydrate(rows: (typeof ${T.schema}.${table}.$inferSelect)[]): Promise<${domainClassType(base)}[]> {`,
    ...childLoaded.flatMap((c) => [
      `    const ${N.stem(c.name)}Ids = rows.filter((r) => r.kind === ${JSON.stringify(c.name)}).map((r) => ${T.Ids}.${c.name}Id(r.id));`,
      `    const ${N.stem(c.name)}ById = new ${jsGlobal("Map")}((await this.${repoField(c.name)}.findManyByIds(${N.stem(c.name)}Ids)).map((a) => [a.id as string, a]));`,
    ]),
    `    return rows.flatMap((root): ${domainClassType(base)}[] => {`,
    `      switch (root.kind) {`,
    ...dispatchArms,
    `        default: return [];`,
    `      }`,
    `    });`,
    `  }`,
    `}`,
  );
  const made = concretes.flatMap((c) => fromRow(c, ctx).functions);
  const fullBody = lines(
    `type ${DB} = ${TT.NodePgDatabase}<typeof ${T.schema}>;`,
    "",
    ...calledFunctions(made, body),
    body,
  );
  return lines("// Auto-generated.  Do not edit by hand.", ...READER_SLOTS, "", fullBody, "");
}

/** `<base>.wire.ts` — the serializer of a polymorphic row: the concrete's own
 *  wire under its tag, the tagged-union shape (docs/payloads.md).
 *
 *    export function vehicleWire(root: Vehicle) {
 *      if (root instanceof Car) return wireArm("Car", carWire(root));
 *      …
 *    }
 *
 *  A concrete in `masked` redacts under the caller's principal, so the base read
 *  hides exactly what that concrete's own read does. */
export function buildBaseWireFile(
  base: EnrichedAggregateIR,
  read: PolymorphicRead,
  masked: ReadonlySet<string>,
  ctx: EnrichedBoundedContextIR,
): string {
  const recorded = new Set(
    ctx.aggregates.filter((a) => !a.isAbstract && recordsRow(a, ctx)).map((a) => a.name),
  );
  const records = read.variants.some((v) => recorded.has(v.aggregate));
  const param = `${masked.size > 0 ? `, currentUser: ${TT.User} | null` : ""}${records ? servedParam() : ""}`;
  const arm = ref(tsNamed(NODE_MODULES.wire, "wireArm"));
  const instance = instanceLocal(base);
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    `export function ${aggregateWireName(base.name)}(${instance}: ${refType(tsNamed(aggregateModule(base.name), base.name))}${param}) {`,
    ...read.variants.map((v) => {
      const wire = `${aggregateWireRef(v.aggregate)}(${instance}${masked.has(v.aggregate) ? ", currentUser" : ""}${recorded.has(v.aggregate) ? servedArg : ""})`;
      return `  if (${instance} instanceof ${ref(tsNamed(aggregateModule(v.aggregate), v.aggregate))}) return ${arm}(${JSON.stringify(v.tag)}, ${wire});`;
    }),
    `  throw new Error("unknown ${base.name} subtype");`,
    "}",
    "",
  );
}

/** The read-only `<Base>Repository` for a TPC (`ownTable`) hierarchy.
 *
 *  A TPC base has NO table — each concrete is a standalone table with its own
 *  fully-featured repository, so each concrete's own read applies its whole
 *  scope and loads its whole tree.  `findAll` merges those reads in the one
 *  global order (`id`).
 *
 *  `findPage` answers what one query over a union would.  The rows of page `n` are among
 *  the first `n * pageSize` of each table, so it asks each for its count and those ids,
 *  merges the ids, and loads the rows of the page alone.  A concrete whose restrictions
 *  only run in memory (`inTable` false: a document, an event stream) gives the ids of its
 *  whole read.
 *
 *  A base in the middle of a shared table is read by it too, from the concretes below. */
export function buildTpcBaseReaderFile(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  ctx: EnrichedBoundedContextIR,
  persistence: "drizzle" | "mikroorm",
  /** Whether the concrete's rows are read by one query that applies its whole scope. */
  inTable: (concrete: EnrichedAggregateIR) => boolean,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
): string {
  const mikro = persistence === "mikroorm";
  const queried = concretes.some(inTable);
  const firstIds = (c: EnrichedAggregateIR): string[] => {
    if (!inTable(c)) {
      return [
        `      this.${repoField(c.name)}.all().then((rows) => ({ total: rows.length, ids: rows.map((r) => r.id as string) })),`,
      ];
    }
    if (mikro) {
      const row = ref(tsNamed(barrel("entities"), rowClassOf(c.name)));
      return [
        `      this.#query(async (em) => ({`,
        `        total: await em.count(${row}, {}),`,
        `        ids: (await em.find(${row}, {}, { fields: ["id"], orderBy: { id: "asc" }, limit: end })).map((r) => r.id),`,
        `      })),`,
      ];
    }
    const table = `${T.schema}.${repoTableName(c, ctx)}`;
    const scope = drizzleScopeCall(c, ctx, OWN_CALLER);
    const where = scope ? `.where(${scope})` : "";
    return [
      `      this.#query(async (__conn) => ({`,
      `        total: Number((await __conn.select({ value: ${T.count}() }).from(${table})${where})[0]?.value ?? 0),`,
      `        ids: (await __conn.select({ id: ${table}.id }).from(${table})${where}.orderBy(${T.asc}(${table}.id)).limit(end)).map((r) => r.id),`,
      `      })),`,
    ];
  };
  const body = lines(
    mikro
      ? `type ${DB} = ${TT.EntityManager};`
      : `type ${DB} = ${TT.NodePgDatabase}<typeof ${T.schema}>;`,
    "",
    `// Polymorphic ${base.name} reader (TPC / ownTable): each concrete's own read`,
    `// applies that concrete's whole scope, and they merge in one global \`id\` order.`,
    `// Read-only; writes go through the per-concrete repos.`,
    `export class ${base.name}Repository {`,
    ...concretes.map((c) => `  private readonly ${repoField(c.name)}: ${repoType(c.name)};`),
    ...(queried ? workMember(database).slice(0, -1) : [`  constructor(work: ${STORE_WORK}) {`]),
    ...concretes.map((c) => `    this.${repoField(c.name)} = ${openOnWork(repoCtor(c.name))};`),
    `  }`,
    "",
    ...(queried ? (mikro ? [...mikroQueryMember(), ""] : queryMember(DB)) : []),
    `  async findById(id: ${TT.Ids}.${base.name}Id): Promise<${domainClassType(base)} | null> {`,
    ...concretes.flatMap((c) => [
      `    const ${repoField(c.name)}Hit = await this.${repoField(c.name)}.findById(id as unknown as ${TT.Ids}.${c.name}Id);`,
      `    if (${repoField(c.name)}Hit) return ${repoField(c.name)}Hit;`,
    ]),
    `    return null;`,
    `  }`,
    "",
    // A concrete of a shared table lists its rows a page at a time only.
    ...(isMiddleTphBase(base, ctx.aggregates)
      ? []
      : [
          `  async findAll(): Promise<${domainClassType(base)}[]> {`,
          `    const results = await Promise.all([`,
          ...concretes.map((c) => `      this.${repoField(c.name)}.all(),`),
          `    ]);`,
          `    const merged: ${domainClassType(base)}[] = results.flat();`,
          `    return merged.sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : (a.id as string) > (b.id as string) ? 1 : 0));`,
          `  }`,
          "",
        ]),
    `  async findPage(page: number, pageSize: number): Promise<{ items: ${domainClassType(base)}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
    `    const end = page * pageSize;`,
    `    const found = await Promise.all([`,
    ...concretes.flatMap(firstIds),
    `    ]);`,
    `    const total = found.reduce((sum, f) => sum + f.total, 0);`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const ids = found.flatMap((f) => f.ids).sort().slice(end - pageSize, end);`,
    `    const items = ids.length === 0 ? [] : await this.findManyByIds(ids.map((id) => ${T.Ids}.${base.name}Id(id)));`,
    `    return { items, page, pageSize, total, totalPages };`,
    `  }`,
    "",
    ...mergedReadLines(base, concretes, projectionFindNames(base, ctx)),
    `}`,
  );
  return lines("// Auto-generated.  Do not edit by hand.", ...READER_SLOTS, "", body, "");
}

/** The read-only `<Base>Repository` for a TPH (`sharedTable`) hierarchy on
 *  MikroORM: ONE `em.find` of the root's single-table-inheritance schema.  The
 *  schema's default filters carry the root's restrictions and every concrete's
 *  own (discriminator-guarded) ones, so this states none of them; the global
 *  order (`id`) and the page window are the database's, over the whole
 *  hierarchy.  Each row hydrates as the concrete its `kind` names. */
export function buildMikroBaseReaderFile(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  ctx: EnrichedBoundedContextIR,
  read: PolymorphicRead,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
): string {
  const rootRow = ref(tsNamed(barrel("entities"), rowClassOf(base.name)));
  const orderBy = `{ ${read.order.map((t) => `${t.field}: ${JSON.stringify(t.direction)}`).join(", ")} }`;
  const byConcrete = new Map(concretes.map((c) => [c.name, c]));
  const childLoaded = read.variants
    .map((v) => byConcrete.get(v.aggregate)!)
    .filter((c) => !hydratesFromRow(c));
  const dispatchArms = read.variants.flatMap((v) => {
    const c = byConcrete.get(v.aggregate)!;
    const arm = JSON.stringify(v.discriminator);
    return hydratesFromRow(c)
      ? [
          `        case ${arm}: {`,
          `          const r = row as ${refType(tsNamed(barrel("entities"), rowClassOf(c.name)))};`,
          `          return [${fromRow(c, ctx, { ...mikroRows(c, ctx), below: undefined }).root("r", "maps")}];`,
          `        }`,
        ]
      : [
          `        case ${arm}: {`,
          `          const hit = ${N.stem(c.name)}ById.get(row.id);`,
          `          return hit ? [hit] : [];`,
          `        }`,
        ];
  });
  const body = lines(
    `// Polymorphic ${base.name} reader (TPH / sharedTable): ONE \`em.find\` of the`,
    `// single-table-inheritance root.  The root schema's default filters apply the`,
    `// root's restrictions and each subtype's own, kind-guarded, in one global`,
    `// order; each row hydrates as its \`kind\`.`,
    `// Read-only; writes go through the per-concrete repos.`,
    `export class ${base.name}Repository {`,
    ...concretes.map((c) => `  private readonly ${repoField(c.name)}: ${repoType(c.name)};`),
    ...workMember(database).slice(0, -1),
    ...concretes.map(
      (c) => `    this.${repoField(c.name)} = ${openOnWork(repoCtor(c.name), "this.#work")};`,
    ),
    `  }`,
    "",
    ...mikroQueryMember(),
    "",
    `  async findById(id: ${TT.Ids}.${base.name}Id): Promise<${domainClassType(base)} | null> {`,
    `    const row = await this.#query((em) => em.findOne(${rootRow}, { id: id as string }));`,
    `    return row === null ? null : ((await this.hydrate([row]))[0] ?? null);`,
    `  }`,
    "",
    `  async findAll(): Promise<${domainClassType(base)}[]> {`,
    `    const rows = await this.#query((em) => em.find(${rootRow}, {}, { orderBy: ${orderBy} }));`,
    `    return this.hydrate(rows);`,
    `  }`,
    "",
    `  async findPage(page: number, pageSize: number): Promise<{ items: ${domainClassType(base)}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
    `    const total = await this.#query((em) => em.count(${rootRow}, {}));`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await this.#query((em) => em.find(${rootRow}, {}, { orderBy: ${orderBy}, limit: pageSize, offset: (page - 1) * pageSize }));`,
    `    return { items: await this.hydrate(rows), page, pageSize, total, totalPages };`,
    `  }`,
    "",
    ...mergedReadLines(base, concretes, projectionFindNames(base, ctx)),
    "",
    `  private async hydrate(rows: ${rootRow}[]): Promise<${domainClassType(base)}[]> {`,
    ...childLoaded.flatMap((c) => [
      `    const ${N.stem(c.name)}Ids = rows.filter((r) => r.kind === ${JSON.stringify(c.name)}).map((r) => ${T.Ids}.${c.name}Id(r.id));`,
      `    const ${N.stem(c.name)}ById = new ${jsGlobal("Map")}((await this.${repoField(c.name)}.findManyByIds(${N.stem(c.name)}Ids)).map((a) => [a.id as string, a]));`,
    ]),
    `    return rows.flatMap((row): ${domainClassType(base)}[] => {`,
    `      switch (row.kind) {`,
    ...dispatchArms,
    `        default: return [];`,
    `      }`,
    `    });`,
    `  }`,
    `}`,
  );
  const made = concretes.flatMap((c) => fromRow(c, ctx, mikroRows(c, ctx)).functions);
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...READER_SLOTS,
    "",
    ...calledFunctions(made, body),
    body,
    "",
  );
}

/** `read<Base>Page`, `read<Base>`: the reads of an abstract base. */
const pageReader = (B: string): string => `read${B}Page`;
const oneReader = (B: string): string => `read${B}`;
const readerRef = (B: string, reader: string): string => ref(tsNamed(baseQueryModule(B), reader));

/** Which reads of `base` a route answers.  A base read is served where the api writes it
 *  (`plan/base-reads.ts`); any other explicit route on its slot is mounted first and
 *  answers it. */
const mountedReads = (base: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => {
  const ops = polymorphicReadOperations(base, ctx);
  return (kind: "find" | "getById"): boolean =>
    ops.some((o) => o.kind === kind && servesDerivedRoute(ctx, o.method, o.path));
};

/** `<context>/<base>.query.ts` — the polymorphic reads for the caller of `work`: the
 *  gates, the repository's read and the serializer. */
export function buildBaseQueryFile(
  base: EnrichedAggregateIR,
  masked: ReadonlySet<string>,
  ctx: EnrichedBoundedContextIR,
): string {
  const B = base.name;
  // Every concrete's list-read gate, checked before the load (`readLadder`): a
  // caller who fails any of them gets that concrete's own pre-load 403.
  const head = baseReadHead(readLadderGates(readLadder(base, ctx)), masked);
  const mounts = mountedReads(base, ctx);
  const wireArgs = `${masked.size > 0 ? ", currentUser" : ""}${recordsRow(base, ctx) ? servedArg : ""}`;
  const answered = (value: string, kind: "find" | "getById"): string =>
    recordedAnswer(value, `${B}.${kind}`, "work");
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(barrel("ids")),
    tsImportSlot(NODE_MODULES.errors),
    "",
    ...(mounts("find")
      ? [
          `/** One page of every ${B}, each serialized as the subtype it is. */`,
          `export async function ${pageReader(B)}(work: ${STORE_WORK}, page: number, pageSize: number) {`,
          ...head,
          `  const result = await ${openOnWork(repositoryRef(B))}.findPage(page, pageSize);`,
          `  return ${answered(`${kit("wirePage")}(result, (r) => ${aggregateWireRef(B)}(r${wireArgs}))`, "find")};`,
          "}",
          "",
        ]
      : []),
    ...(mounts("getById")
      ? [
          `/** The ${B} of \`id\`, serialized as the subtype it is. */`,
          `export async function ${oneReader(B)}(work: ${STORE_WORK}, id: ${TT.Ids}.${B}Id) {`,
          ...head,
          `  const found = await ${openOnWork(repositoryRef(B))}.findById(id);`,
          `  if (!found) ${tsNotFoundThrow(B, "id")}`,
          `  return ${answered(`${aggregateWireRef(B)}(found${wireArgs})`, "getById")};`,
          "}",
          "",
        ]
      : []),
  );
}

/** `<api>/<base>.routes.ts` — `GET /api/<bases>?page=&pageSize=`, the paged
 *  polymorphic read.  Each item is the tagged union of the concretes' own
 *  response DTOs (`{ type: "Car", …CarResponse }`), so a client reads a row's
 *  subtype off `type` exactly as it reads any tagged union. */
export function buildBaseRoutesFile(
  base: EnrichedAggregateIR,
  read: PolymorphicRead,
  ctx: EnrichedBoundedContextIR,
): string {
  const B = base.name;
  // Each route declares the 403 its derived operation answers.
  const forbidden = wireStatus("forbidden", ctx.structuralErrorStatuses);
  const ops = polymorphicReadOperations(base, ctx);
  const forbiddenResponse = (kind: "find" | "getById"): string[] =>
    ops.find((o) => o.kind === kind)?.errorStatuses.includes(forbidden)
      ? [
          `        ${forbidden}: { description: ${JSON.stringify(reasonPhrase(forbidden))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
        ]
      : [];
  const mounts = mountedReads(base, ctx);
  const members = read.variants.map(
    (v) =>
      `${ref(tsNamed(schemasModule(v.aggregate), SCHEMA_NAMES.response(v.aggregate)))}.extend({ type: z.literal(${JSON.stringify(v.tag)}) })`,
  );
  const body = lines(
    `const ${SCHEMA_NAMES.pageQuery(B)} = z.object({`,
    `  page: z.coerce.number().int().min(1).max(1000000).default(1),`,
    `  pageSize: z.coerce.number().int().min(1).max(500).default(20),`,
    `}).openapi("${SCHEMA_NAMES.pageQuery(B)}");`,
    `export const ${SCHEMA_NAMES.response(B)} = z.discriminatedUnion("type", [${members.join(", ")}]).openapi("${SCHEMA_NAMES.response(B)}");`,
    `export const ${SCHEMA_NAMES.paged(base.name)} = z.object({ items: z.array(${SCHEMA_NAMES.response(B)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("${SCHEMA_NAMES.paged(base.name)}");`,
    "",
    `export function ${N.stem(B)}Routes(): ${T.OpenAPIHono} {`,
    `  const app = ${ref(tsNamed(NODE_MODULES.problemDetails, "newApp"))}();`,
    "",
    ...(mounts("find")
      ? [
          `  ${T.serve}(app,`,
          `    createRoute({`,
          `      method: "get",`,
          `      path: "/",`,
          `      tags: ["${routeSegmentFor(B)}"],`,
          `      operationId: "${camelId(opList(B))}",`,
          `      request: { query: ${SCHEMA_NAMES.pageQuery(B)} },`,
          `      responses: {`,
          `        200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.paged(base.name)} } } },`,
          ...forbiddenResponse("find"),
          `        ${wireStatus("field-invalid")}: { description: ${JSON.stringify(reasonPhrase(wireStatus("field-invalid")))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
          `      },`,
          `    }),`,
          `    async (c) => {`,
          `      const { page, pageSize } = c.req.valid("query");`,
          `      return ${kit("answer")}(c, await ${readerRef(B, pageReader(B))}(${T.requestWork}(c), page, pageSize), 200);`,
          `    },`,
          `  );`,
          "",
        ]
      : []),
    ...(mounts("getById") ? byIdRouteLines(B, forbiddenResponse("getById")) : []),
    `  return app;`,
    `}`,
  );
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    `import { createRoute, z } from "@hono/zod-openapi";`,
    tsImportSlot(NODE_MODULES.problemDetails),
    tsImportSlot(barrel("ids")),
    tsImportSlot(NODE_MODULES.errors),
    "",
    body,
    "",
  );
}

/** A base read's opening lines: bind the principal when a gate or a
 *  mask reads it, then every concrete's list-read gate, each with the
 *  `Forbidden: find <name>` label that concrete's own route answers. */
function baseReadHead(
  gates: readonly PolymorphicReadGate[],
  masked: ReadonlySet<string>,
): string[] {
  if (gates.length === 0 && masked.size === 0) return [];
  return [
    `  const currentUser = work.caller.user ?? null;`,
    ...gates.map(
      (g) =>
        `  if (!currentUser || ${tsNot(tsPlain(renderModuleExpr(ladderPredicates(findLadder(g.find))[0])))}) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: find ${g.find.name}`)});`,
    ),
  ];
}

/** `GET /api/<bases>/{id}` — TPH only: the shared table carries one identity,
 *  so a base id names exactly one row.  (TPC ids are per concrete.)  The same
 *  restrictions as the list read apply; a row they hide is a 404. */
function byIdRouteLines(B: string, forbiddenResponse: readonly string[]): string[] {
  return [
    `  ${T.serve}(app,`,
    `    createRoute({`,
    `      method: "get",`,
    `      path: "/{id}",`,
    `      tags: ["${routeSegmentFor(B)}"],`,
    `      operationId: "${camelId(opGetById(B))}",`,
    `      request: { params: z.object({ id: ${T.UuidString} }) },`,
    `      responses: {`,
    `        200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.response(B)} } } },`,
    ...forbiddenResponse,
    `        ${wireStatus("not-found")}: { description: ${JSON.stringify(reasonPhrase(wireStatus("not-found")))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
    `        ${wireStatus("field-invalid")}: { description: ${JSON.stringify(reasonPhrase(wireStatus("field-invalid")))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
    `      },`,
    `    }),`,
    `    async (c) => {`,
    `      const { id } = c.req.valid("param");`,
    `      return ${kit("answer")}(c, await ${readerRef(B, oneReader(B))}(${T.requestWork}(c), ${T.Ids}.${B}Id(id)), 200);`,
    `    },`,
    `  );`,
    "",
  ];
}

/** The `createApp` mount line for a routed polymorphic read. */
export function baseRoutesMount(base: EnrichedAggregateIR): string {
  return `  app.route("${API_BASE_PATH}/${routeSegmentFor(base.name)}", ${ref(tsNamed(baseRoutesModule(base.name), `${N.stem(base.name)}Routes`))}());`;
}
