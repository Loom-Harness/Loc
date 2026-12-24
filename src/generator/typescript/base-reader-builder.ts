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
//     global order before it pages.
//
// On MikroORM the scope is declared on the entity schemas (single-table
// inheritance + root-hosted default filters, see mikroorm-schema-filters.ts),
// so the TPH reader is one `em.find(<Root>Row, {}, { orderBy, limit, offset })`
// and states no restriction itself; the ORM hydrates each row as its subclass
// and applies every concrete's guarded filter.

import type { PolymorphicRead } from "../../ir/enrich/read-scope.js";
import { findLadder, ladderPredicates } from "../../ir/plan/gate-ladder.js";
import {
  type PolymorphicReadGate,
  polymorphicReadOperations,
  readLadder,
  readLadderGates,
} from "../../ir/plan/index.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { routeSlot } from "../../ir/util/api-surface.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import { isValueCollectionType } from "../../ir/util/value-collections.js";
import { reasonPhrase, wireStatus } from "../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { lines } from "../../util/code-builder.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { ref, spellMarkers } from "../_imports/symbol.js";
import { jsGlobal, refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { camelId, DOMAIN_NAMES, opGetById, opList, SCHEMA_NAMES } from "../_symbols/plan.js";
import { aggregateWireName, aggregateWireRef } from "./aggregate-wire-names.js";
import { drizzleImportLine, stripStringLiterals } from "./drizzle-imports.js";
import { rowClassOf } from "./emit/mikroorm-entities.js";
import { instanceLocal } from "./instance-names.js";
import {
  aggregateModule,
  authModule,
  barrel,
  NODE_MODULES,
  repositoryModule,
  routesModule,
} from "./layout.js";
import { openRepository } from "./open-repository.js";
import { ownHandle } from "./own-handle.js";
import { synthProjectionFinds } from "./projection-finds.js";
import { recordedAnswer, recordsRow, servedArg, servedParam } from "./read-record.js";
import { renderTsExpr } from "./render-expr.js";
import { hydrateRootExpr } from "./repository-find-hydrate.js";
import {
  drizzleOrderBy,
  drizzleScopeCall,
  drizzleScopeFnName,
  repoTableName,
} from "./repository-find-predicate.js";
import { collectEnums, collectValueObjects } from "./repository-imports-builder.js";
import { DB, T, TT } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

const N = DOMAIN_NAMES.ts;
const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));

/** The `<Base> = Concrete | …` discriminated-union type (TS structural union
 *  of the concrete domain classes). Lives in `domain/<base>.ts`.  `layout`
 *  only tunes the explanatory comment: TPH discriminates on a shared `kind`
 *  column; TPC discriminates structurally across per-concrete tables. */
export function buildBaseUnionFile(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  layout: "sharedTable" | "ownTable" = "sharedTable",
): string {
  const imports = concretes.map(
    (c) => `import type { ${c.name} } from "${aggregateModule(c.name)}";`,
  );
  const discriminatorNote =
    layout === "sharedTable"
      ? "// (discriminated by the shared table's `kind` column at the data layer)."
      : "// (each concrete is its own table; the union is resolved per-table by the base reader).";
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...imports,
    "",
    `// Polymorphic ${base.name} — the tagged union of its concrete subtypes`,
    discriminatorNote,
    `export type ${base.name} = ${concretes.map((c) => c.name).join(" | ")};`,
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

/** One module a generated file may import from: the names it offers, each a
 *  value (`import { X }`) or type-only; or a whole-module import. */
interface ImportSpec {
  from: string;
  values?: readonly string[];
  types?: readonly string[];
  namespace?: string;
}

/** The import block DERIVED from the rendered body: a module is imported iff a
 *  name it offers is used in `body` (string contents ignored), and its line
 *  names exactly the used ones — so an import and its usage cannot drift. */
function derivedImports(body: string, specs: readonly ImportSpec[]): string[] {
  // A name referenced through its symbol is scanned as spelled.
  const scan = stripStringLiterals(spellMarkers(body));
  const used = (n: string): boolean => new RegExp(`(^|[^\\w$.])${n}\\b`).test(scan);
  return specs.flatMap((spec) => renderImport(spec, used));
}

function renderImport(spec: ImportSpec, used: (n: string) => boolean): string[] {
  if (spec.namespace) {
    return used(spec.namespace) ? [`import * as ${spec.namespace} from "${spec.from}";`] : [];
  }
  const values = (spec.values ?? []).filter(used);
  const types = (spec.types ?? []).filter(used);
  if (values.length === 0 && types.length === 0) return [];
  if (values.length === 0) return [`import type { ${types.join(", ")} } from "${spec.from}";`];
  const names = [...values, ...types.map((t) => `type ${t}`)];
  return [`import { ${names.join(", ")} } from "${spec.from}";`];
}

const repoCtor = (n: string): string => `${n}Repository`;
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
    `  async ${name}(${params}): Promise<${base.name}[]> {`,
    `    const results = await Promise.all([`,
    ...concretes.map((c) => `      this.${repoField(c.name)}.${name}(${args(c)}),`),
    `    ]);`,
    `    const merged: ${base.name}[] = results.flat();`,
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
      merged(name, `...args: Parameters<${repoCtor(first)}["${name}"]>`, () => "...args"),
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
  const scope = drizzleScopeCall(base, ctx);
  const where = (extra?: string): string => {
    const terms = [extra, scope].filter((t): t is string => !!t);
    if (terms.length === 0) return "";
    return `.where(${terms.length === 1 ? terms[0] : `and(${terms.join(", ")})`})`;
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
      ? [`        case ${arm}: return [${hydrateRootExpr(c, "root", ctx)}];`]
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
    `  private readonly db: ${DB};`,
    ...concretes.map((c) => `  private readonly ${repoField(c.name)}: ${repoCtor(c.name)};`),
    `  constructor(db: ${DB}, events: ${TT.DomainEventDispatcher}) {`,
    `    this.db = ${ownHandle(database)};`,
    ...concretes.map(
      (c) => `    this.${repoField(c.name)} = ${openRepository(repoCtor(c.name), "db", "events")};`,
    ),
    `  }`,
    "",
    `  async findById(id: ${TT.Ids}.${base.name}Id): Promise<${base.name} | null> {`,
    `    const rows = await this.db.select().from(schema.${table})${where(`eq(schema.${table}.id, id)`)};`,
    `    return (await this.hydrate(rows))[0] ?? null;`,
    `  }`,
    "",
    `  async findAll(): Promise<${base.name}[]> {`,
    `    const rows = await this.db.select().from(schema.${table})${where()}.orderBy(${orderBy});`,
    `    return this.hydrate(rows);`,
    `  }`,
    "",
    `  async findPage(page: number, pageSize: number): Promise<{ items: ${base.name}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
    `    const offset = (page - 1) * pageSize;`,
    `    const countRows = await this.db.select({ value: count() }).from(schema.${table})${where()};`,
    `    const total = Number(countRows[0]?.value ?? 0);`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await this.db.select().from(schema.${table})${where()}.orderBy(${orderBy}).limit(pageSize).offset(offset);`,
    `    return { items: await this.hydrate(rows), page, pageSize, total, totalPages };`,
    `  }`,
    "",
    ...mergedReadLines(base, concretes, projectionFindNames(base, ctx)),
    "",
    `  private async hydrate(rows: (typeof schema.${table}.$inferSelect)[]): Promise<${base.name}[]> {`,
    ...childLoaded.flatMap((c) => [
      `    const ${N.stem(c.name)}Ids = rows.filter((r) => r.kind === ${JSON.stringify(c.name)}).map((r) => ${T.Ids}.${c.name}Id(r.id));`,
      `    const ${N.stem(c.name)}ById = new ${jsGlobal("Map")}((await this.${repoField(c.name)}.findManyByIds(${N.stem(c.name)}Ids)).map((a) => [a.id as string, a]));`,
    ]),
    `    return rows.flatMap((root): ${base.name}[] => {`,
    `      switch (root.kind) {`,
    ...dispatchArms,
    `        default: return [];`,
    `      }`,
    `    });`,
    `  }`,
    `}`,
  );
  // A value object / enum is a value import when the body constructs it or
  // reads a member off it, otherwise type-only.
  const scan = stripStringLiterals(body);
  const voOrEnum = [
    ...new Set(concretes.flatMap((c) => [...collectValueObjects(c, ctx), ...collectEnums(c, ctx)])),
  ];
  const isValueUsed = (n: string): boolean => new RegExp(`new\\s+${n}\\(|\\b${n}\\.\\w`).test(scan);
  const fullBody = lines(`type ${DB} = ${TT.NodePgDatabase}<typeof schema>;`, "", body);
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot("decimal.js"),
    ...derivedImports(fullBody, [{ from: "drizzle-orm/node-postgres", types: ["NodePgDatabase"] }]),
    drizzleImportLine(body),
    ...derivedImports(fullBody, [
      { from: barrel("schema"), namespace: "schema" },
      { from: barrel("read-scopes"), values: [drizzleScopeFnName(base)] },
      { from: barrel("events"), types: ["DomainEventDispatcher"] },
    ]),
    tsImportSlot(authModule("user-types")),
    ...derivedImports(fullBody, [
      { from: barrel("ids"), namespace: "Ids" },
      ...concretes.map((c) => ({ from: `${aggregateModule(c.name)}`, values: [c.name] })),
      {
        from: barrel("value-objects"),
        values: voOrEnum.filter(isValueUsed),
        types: voOrEnum.filter((n) => !isValueUsed(n)),
      },
      ...concretes.map((c) => ({
        from: `${repositoryModule(c.name)}`,
        values: [repoCtor(c.name)],
      })),
      { from: `${aggregateModule(base.name)}`, types: [base.name] },
    ]),
    "",
    fullBody,
    "",
  );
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
 *  global order (`id`), and `findPage` pages the merge, so a page spans
 *  subtypes exactly as one query over a union would. */
export function buildTpcBaseReaderFile(
  base: EnrichedAggregateIR,
  concretes: EnrichedAggregateIR[],
  ctx: EnrichedBoundedContextIR,
  persistence: "drizzle" | "mikroorm" = "drizzle",
): string {
  const mikro = persistence === "mikroorm";
  const body = lines(
    mikro
      ? `type ${DB} = ${TT.EntityManager};`
      : `type ${DB} = ${TT.NodePgDatabase}<typeof schema>;`,
    "",
    `// Polymorphic ${base.name} reader (TPC / ownTable): each concrete's own read`,
    `// applies that concrete's whole scope; the reads merge in one global \`id\``,
    `// order before paging.  Read-only; writes go through the per-concrete repos.`,
    `export class ${base.name}Repository {`,
    ...concretes.map((c) => `  private readonly ${repoField(c.name)}: ${repoCtor(c.name)};`),
    `  constructor(db: ${DB}, events: ${TT.DomainEventDispatcher}) {`,
    ...concretes.map(
      (c) => `    this.${repoField(c.name)} = ${openRepository(repoCtor(c.name), "db", "events")};`,
    ),
    `  }`,
    "",
    `  async findById(id: ${TT.Ids}.${base.name}Id): Promise<${base.name} | null> {`,
    ...concretes.flatMap((c) => [
      `    const ${repoField(c.name)}Hit = await this.${repoField(c.name)}.findById(id as unknown as ${TT.Ids}.${c.name}Id);`,
      `    if (${repoField(c.name)}Hit) return ${repoField(c.name)}Hit;`,
    ]),
    `    return null;`,
    `  }`,
    "",
    `  async findAll(): Promise<${base.name}[]> {`,
    `    const results = await Promise.all([`,
    ...concretes.map((c) => `      this.${repoField(c.name)}.all(),`),
    `    ]);`,
    `    const merged: ${base.name}[] = results.flat();`,
    `    return merged.sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : (a.id as string) > (b.id as string) ? 1 : 0));`,
    `  }`,
    "",
    `  async findPage(page: number, pageSize: number): Promise<{ items: ${base.name}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
    `    const offset = (page - 1) * pageSize;`,
    `    const merged = await this.findAll();`,
    `    const total = merged.length;`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    return { items: merged.slice(offset, offset + pageSize), page, pageSize, total, totalPages };`,
    `  }`,
    "",
    ...mergedReadLines(base, concretes, projectionFindNames(base, ctx)),
    `}`,
  );
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...derivedImports(body, [
      ...(mikro ? [] : [{ from: "drizzle-orm/node-postgres", types: ["NodePgDatabase"] }]),
      ...(mikro ? [] : [{ from: barrel("schema"), namespace: "schema" }]),
      { from: barrel("events"), types: ["DomainEventDispatcher"] },
    ]),
    tsImportSlot(authModule("user-types")),
    ...derivedImports(body, [
      { from: barrel("ids"), namespace: "Ids" },
      ...concretes.map((c) => ({ from: `${aggregateModule(c.name)}`, values: [c.name] })),
      ...concretes.map((c) => ({
        from: `${repositoryModule(c.name)}`,
        values: [repoCtor(c.name)],
      })),
      { from: `${aggregateModule(base.name)}`, types: [base.name] },
    ]),
    "",
    body,
    "",
  );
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
): string {
  const rootRow = rowClassOf(base.name);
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
          `          const r = row as ${rowClassOf(c.name)};`,
          `          return [${hydrateRootExpr(c, "r", ctx)}];`,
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
    `  private readonly em: ${TT.EntityManager};`,
    ...concretes.map((c) => `  private readonly ${repoField(c.name)}: ${repoCtor(c.name)};`),
    `  constructor(em: ${TT.EntityManager}, events: ${TT.DomainEventDispatcher}) {`,
    `    this.em = em;`,
    ...concretes.map(
      (c) => `    this.${repoField(c.name)} = ${openRepository(repoCtor(c.name), "em", "events")};`,
    ),
    `  }`,
    "",
    `  async findById(id: ${TT.Ids}.${base.name}Id): Promise<${base.name} | null> {`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const row = await em.findOne(${rootRow}, { id: id as string });`,
    `    return row === null ? null : ((await this.hydrate([row]))[0] ?? null);`,
    `  }`,
    "",
    `  async findAll(): Promise<${base.name}[]> {`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const rows = await em.find(${rootRow}, {}, { orderBy: ${orderBy} });`,
    `    return this.hydrate(rows);`,
    `  }`,
    "",
    `  async findPage(page: number, pageSize: number): Promise<{ items: ${base.name}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const total = await em.count(${rootRow}, {});`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await em.find(${rootRow}, {}, { orderBy: ${orderBy}, limit: pageSize, offset: (page - 1) * pageSize });`,
    `    return { items: await this.hydrate(rows), page, pageSize, total, totalPages };`,
    `  }`,
    "",
    ...mergedReadLines(base, concretes, projectionFindNames(base, ctx)),
    "",
    `  private async hydrate(rows: ${rootRow}[]): Promise<${base.name}[]> {`,
    ...childLoaded.flatMap((c) => [
      `    const ${N.stem(c.name)}Ids = rows.filter((r) => r.kind === ${JSON.stringify(c.name)}).map((r) => ${T.Ids}.${c.name}Id(r.id));`,
      `    const ${N.stem(c.name)}ById = new ${jsGlobal("Map")}((await this.${repoField(c.name)}.findManyByIds(${N.stem(c.name)}Ids)).map((a) => [a.id as string, a]));`,
    ]),
    `    return rows.flatMap((row): ${base.name}[] => {`,
    `      switch (row.kind) {`,
    ...dispatchArms,
    `        default: return [];`,
    `      }`,
    `    });`,
    `  }`,
    `}`,
  );
  const scan = stripStringLiterals(body);
  const voOrEnum = [
    ...new Set(concretes.flatMap((c) => [...collectValueObjects(c, ctx), ...collectEnums(c, ctx)])),
  ];
  const isValueUsed = (n: string): boolean => new RegExp(`new\\s+${n}\\(|\\b${n}\\.\\w`).test(scan);
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot("decimal.js"),
    ...derivedImports(body, [
      {
        from: barrel("entities"),
        values: [rootRow],
        types: concretes.map((c) => rowClassOf(c.name)),
      },
      { from: barrel("events"), types: ["DomainEventDispatcher"] },
    ]),
    tsImportSlot(authModule("user-types")),
    ...derivedImports(body, [
      { from: barrel("ids"), namespace: "Ids" },
      ...concretes.map((c) => ({ from: `${aggregateModule(c.name)}`, values: [c.name] })),
      {
        from: barrel("value-objects"),
        values: voOrEnum.filter(isValueUsed),
        types: voOrEnum.filter((n) => !isValueUsed(n)),
      },
      ...concretes.map((c) => ({
        from: `${repositoryModule(c.name)}`,
        values: [repoCtor(c.name)],
      })),
      { from: `${aggregateModule(base.name)}`, types: [base.name] },
    ]),
    "",
    body,
    "",
  );
}

/** `http/<base>.routes.ts` — `GET /api/<bases>?page=&pageSize=`, the paged
 *  polymorphic read.  Each item is the tagged union of the concretes' own
 *  response DTOs (`{ type: "Car", …CarResponse }`), so a client reads a row's
 *  subtype off `type` exactly as it reads any tagged union. */
export function buildBaseRoutesFile(
  base: EnrichedAggregateIR,
  read: PolymorphicRead,
  masked: ReadonlySet<string>,
  ctx: EnrichedBoundedContextIR,
): string {
  const B = base.name;
  // Every concrete's list-read gate, checked before the load (`readLadder`): a
  // caller who fails any of them gets that concrete's own pre-load 403.
  const handlerHead = baseReadHandlerHead(readLadderGates(readLadder(base, ctx)), masked, "      ");
  // Each route declares the 403 its derived operation answers.
  const forbidden = wireStatus("forbidden", ctx.structuralErrorStatuses);
  const ops = polymorphicReadOperations(base, ctx);
  const forbiddenResponse = (kind: "find" | "getById"): string[] =>
    ops.find((o) => o.kind === kind)?.errorStatuses.includes(forbidden)
      ? [
          `        ${forbidden}: { description: ${JSON.stringify(reasonPhrase(forbidden))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
        ]
      : [];
  const recorded = recordsRow(base, ctx);
  const wireArgs = `${masked.size > 0 ? ", currentUser" : ""}${recorded ? servedArg : ""}`;
  const readName = (kind: "find" | "getById"): string => `${B}.${kind}`;
  const list = `${kit("wirePage")}(result, (r) => ${aggregateWireRef(B)}(r${wireArgs}))`;
  // An explicit route on a base read's slot is mounted first and answers it, so
  // the base router leaves the slot alone: registering it too would overwrite
  // the route's entry in the served OpenAPI document (D-EXPLICIT-ROUTE-WINS).
  const routed = new Set(ctx.explicitRouteSlots);
  const mounts = (kind: "find" | "getById"): boolean =>
    ops.some((o) => o.kind === kind && !routed.has(routeSlot(o.method, o.path)));
  const members = read.variants.map(
    (v) =>
      `${SCHEMA_NAMES.response(v.aggregate)}.extend({ type: z.literal(${JSON.stringify(v.tag)}) })`,
  );
  const body = lines(
    `const ${SCHEMA_NAMES.pageQuery(B)} = z.object({`,
    `  page: z.coerce.number().int().min(1).max(1000000).default(1),`,
    `  pageSize: z.coerce.number().int().min(1).max(500).default(20),`,
    `}).openapi("${SCHEMA_NAMES.pageQuery(B)}");`,
    `export const ${SCHEMA_NAMES.response(B)} = z.discriminatedUnion("type", [${members.join(", ")}]).openapi("${SCHEMA_NAMES.response(B)}");`,
    `export const ${SCHEMA_NAMES.paged(base.name)} = z.object({ items: z.array(${SCHEMA_NAMES.response(B)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("${SCHEMA_NAMES.paged(base.name)}");`,
    "",
    `export function ${N.stem(B)}Routes(repo: ${B}Repository${recorded ? `, db: ${TT.NodePgDatabase}<typeof ${TT.schema}>, events: ${TT.DomainEventDispatcher}` : ""}): ${T.OpenAPIHono} {`,
    `  const app = newApp();`,
    "",
    ...(mounts("find")
      ? [
          `  app.openapi(`,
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
          ...handlerHead,
          `      const params = c.req.valid("query");`,
          `      const result = await repo.findPage(params.page, params.pageSize);`,
          `      return ${kit("answer")}(c, ${recordedAnswer(list, readName("find"), "request")}, 200);`,
          `    },`,
          `  );`,
          "",
        ]
      : []),
    ...(mounts("getById")
      ? byIdRouteLines(B, handlerHead, forbiddenResponse("getById"), wireArgs, readName("getById"))
      : []),
    `  return app;`,
    `}`,
  );
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...derivedImports(body, [
      { from: "@hono/zod-openapi", values: ["OpenAPIHono", "createRoute", "z"] },
      { from: NODE_MODULES.problemDetails, values: ["ProblemDetails", "UuidString", "newApp"] },
      { from: `${repositoryModule(B)}`, types: [`${B}Repository`] },
      { from: barrel("ids"), namespace: "Ids" },
      { from: NODE_MODULES.errors, values: ["AggregateNotFoundError", "ForbiddenError"] },
      ...read.variants.map((v) => ({
        from: `${routesModule(v.aggregate)}`,
        values: [SCHEMA_NAMES.response(v.aggregate)],
      })),
    ]),
    "",
    body,
    "",
  );
}

/** The `createApp` imports of a routed polymorphic read: its router and its
 *  reader. */
export function baseRoutesImports(base: EnrichedAggregateIR): string[] {
  return [
    `import { ${N.stem(base.name)}Routes } from "${routesModule(base.name)}";`,
    `import { ${base.name}Repository } from "${repositoryModule(base.name)}";`,
  ];
}

/** The base-read handler's opening lines: bind the principal when a gate or a
 *  mask reads it, then every concrete's list-read gate, each with the
 *  `Forbidden: find <name>` label that concrete's own route answers. */
function baseReadHandlerHead(
  gates: readonly PolymorphicReadGate[],
  masked: ReadonlySet<string>,
  pad: string,
): string[] {
  if (gates.length === 0 && masked.size === 0) return [];
  return [
    `${pad}const currentUser = (c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser") ?? null;`,
    ...gates.map(
      (g) =>
        `${pad}if (!currentUser || !(${renderTsExpr(ladderPredicates(findLadder(g.find))[0])})) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: find ${g.find.name}`)});`,
    ),
  ];
}

/** `GET /api/<bases>/{id}` — TPH only: the shared table carries one identity,
 *  so a base id names exactly one row.  (TPC ids are per concrete.)  The same
 *  restrictions as the list read apply; a row they hide is a 404. */
function byIdRouteLines(
  B: string,
  handlerHead: readonly string[],
  forbiddenResponse: readonly string[],
  wireArgs: string,
  read: string,
): string[] {
  return [
    `  app.openapi(`,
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
    ...handlerHead,
    `      const { id } = c.req.valid("param");`,
    `      const found = await repo.findById(${T.Ids}.${B}Id(id));`,
    `      if (!found) ${tsNotFoundThrow(B, "id")}`,
    `      return ${kit("answer")}(c, ${recordedAnswer(`${aggregateWireRef(B)}(found${wireArgs})`, read, "request")}, 200);`,
    `    },`,
    `  );`,
    "",
  ];
}

/** The `createApp` mount line for a routed polymorphic read. */
export function baseRoutesMount(base: EnrichedAggregateIR, records: boolean): string {
  return `  app.route("${API_BASE_PATH}/${routeSegmentFor(base.name)}", ${N.stem(base.name)}Routes(${openRepository(`${base.name}Repository`, "db", "events")}${records ? ", db, events" : ""}));`;
}
