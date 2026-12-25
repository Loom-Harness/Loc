// The folded projections' row store — `host/projections.store.ts`.
//
// One pair of functions per projection, and the only module that reads or writes
// its rows:
//
//   openTotals(db, caller).all() / .page(page, size) / .get(key)     // the reads
//   foldIntoTotals(db, tenantScope(tenant, "fold Paid into Totals"), …)  // one event's fold
//
// A projection whose rows carry a tenant (`foldTenancyFor`) takes a scope in
// both, so a caller that does not say whose rows it means does not compile; one
// whose rows carry none takes neither.  Reads compare the scope's `tenant`, the
// tenant the caller works in; the caller names it once, in `openProjectionStore`.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES, tsTableConst } from "../../../generator/_symbols/plan.js";
import { mikroProjectionRowClass } from "../../../generator/typescript/emit/mikroorm.js";
import { barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { storePageLines } from "../../../generator/typescript/list-page.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import { renderModuleExpr as renderTsExpr } from "../../../generator/typescript/render-module-expr.js";
import { T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  type FoldTenancy,
  foldFloorTerms,
  foldTenancyFor,
  foldTenantColumns,
} from "../../../ir/enrich/fold-tenancy.js";
import { foldParts } from "../../../ir/plan/fold-parts.js";
import { foldRowHoldsValue, inboxClaimSql } from "../../../ir/plan/index.js";
import { foldReadRungs } from "../../../ir/plan/row-scope.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { isFlattenedValueObject } from "../../../ir/plan/value-object-columns.js";
import type { EnrichedBoundedContextIR, ExprIR, ProjectionIR } from "../../../ir/types/loom-ir.js";
import { isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import { pagedListReads } from "../../../ir/util/paged-run.js";
import { lines } from "../../../util/code-builder.js";
import { PRINCIPAL_OPERATING_TENANT } from "../../../util/principal.js";
import { foldRowProps, foldSeedLines } from "./fold-row-start.js";

const N = DOMAIN_NAMES.ts;

const openName = (p: { name: string }): string => `open${N.type(p.name)}`;
const foldName = (p: { name: string }): string => `foldInto${N.type(p.name)}`;
const storeRef = (name: string): string => ref(tsNamed(NODE_MODULES.projectionStore, name));

/** `open<P>(db, principalScope(<user>, <its tenant>))`: the rows of `p` that `user`
 *  may read.  With the operating-scope switch gate on, the tenant is the one the
 *  request works in, as every `tenantOwned` table's filter reads it; a header or
 *  path tenant has no claim at all.  Without the gate the claim's tenant is the
 *  only one.  A projection whose rows carry no tenant opens without a scope. */
export function openProjectionStore(
  p: ProjectionIR,
  db: string,
  user: string,
  operatingScope: boolean,
): string {
  const tenancy = foldTenancyFor(p);
  if (!tenancy) return `${storeRef(openName(p))}(${db})`;
  const org = operatingScope ? PRINCIPAL_OPERATING_TENANT : tenancy.claim;
  return `${storeRef(openName(p))}(${db}, ${TS.principalScope}(${user}, String(${user}.${org})))`;
}

/** The head of a fold's write, up to its key: `foldInto<P>(db, <whose row>, `. */
export function foldIntoProjectionStore(
  p: ProjectionIR,
  db: string,
  tenant: string,
  why: string,
): string {
  const fold = storeRef(foldName(p));
  return foldTenancyFor(p)
    ? `${fold}(${db}, ${TS.tenantScope}(${tenant}, ${JSON.stringify(why)}), `
    : `${fold}(${db}, `;
}

/** The type of one stored row, `<P>Row`. */
export const storedProjectionRow = (p: { name: string }): string =>
  refType(tsNamed(NODE_MODULES.projectionStore, `${N.type(p.name)}Row`));

export interface ProjectionStoreArgs {
  readonly usingMikro: boolean;
  readonly tables: SystemTables;
  /** Each fold claims `(consumer, event id)` in the inbox with its write. */
  readonly dedupe: boolean;
  /** The projection's database, on a deployable keeping state in several. */
  readonly databaseOf: (p: ProjectionIR) => string | undefined;
  /** Projections whose completion notice a ui listens to: their fold answers
   *  whether it saved a row, which is when the notice goes out. */
  readonly noticed?: ReadonlySet<string>;
}

/** `host/projections.store.ts`: one store per folded projection. */
export function buildProjectionStoreFile(
  ctx: EnrichedBoundedContextIR,
  args: ProjectionStoreArgs,
): string {
  const folded = ctx.projections.filter(isMaterializedProjection);
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    ...folded.flatMap((p) => renderStore(p, ctx, args)),
  );
}

/** The caller conditions that drop the tenant floor, over the scope's user. */
function acrossTest(rungs: readonly ExprIR[]): string | undefined {
  if (rungs.length === 0) return undefined;
  return rungs
    .map((r) => `(${renderTsExpr(r, { thisName: "this", principalExpr: "within.user" })})`)
    .join(" || ");
}

/** The rows the opened scope's principal may read, as a drizzle condition or
 *  MikroORM filter entries. */
function visibleRows(
  t: FoldTenancy,
  rungs: readonly ExprIR[],
  table: string,
  usingMikro: boolean,
): string {
  // Every term of a fold's floor compares the row's tenant (`foldFloorTerms`); no
  // tenant is the empty name, which is on no row.
  const org = `within.tenant ?? ""`;
  const terms = foldFloorTerms(t).map((f) =>
    usingMikro ? `${f.field}: ${org}` : `${TS.eq}(${table}.${f.field}, ${org})`,
  );
  const floor = usingMikro
    ? `{ ${terms.join(", ")} }`
    : terms.length === 1
      ? terms[0]!
      : `${TS.and}(${terms.join(", ")})`;
  const across = acrossTest(rungs);
  return `  const visible = ${across === undefined ? floor : `${across} ? ${usingMikro ? "{}" : "undefined"} : ${floor}`};`;
}

/** How one stored part of a projection is named and typed. */
function storedPart(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
): { type: string; table: string; rowClass: string; row: string; state: string } {
  const type = N.type(p.name);
  const table = `${TS.schema}.${tsTableConst(p.name)}`;
  const rowClass = ref(tsNamed(barrel("entities"), mikroProjectionRowClass(p)));
  // A field the fold always holds reads as its declared non-null type, though
  // its column stays nullable.  A value-object field has no column of its own
  // name, so only the fields stored as one column narrow.
  const held = p.stateFields
    .filter((f) => foldRowHoldsValue(f) && !isFlattenedValueObject(f.type, ctx))
    .map((f) => JSON.stringify(f.name))
    .join(" | ");
  const stored = usingMikro ? rowClass : `typeof ${table}.$inferSelect`;
  const inserted = usingMikro ? rowClass : `typeof ${table}.$inferInsert`;
  const narrowed = (row: string, required: string): string =>
    held === ""
      ? row
      : `Omit<${row}, ${held}> & { [K in ${held}]${required}: NonNullable<(${row})[K]> }`;
  return { type, table, rowClass, row: narrowed(stored, ""), state: narrowed(inserted, "-?") };
}

/** `with<P>Shared`: a projection's own rows with the shared fields beside them,
 *  read by key.  A key no shared event has touched reads what a fresh row of the
 *  shared table would hold. */
function renderSharedRead(
  p: ProjectionIR,
  shared: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
): string[] {
  const type = N.type(p.name);
  const s = storedPart(shared, ctx, usingMikro);
  const key = p.correlationField!;
  const seeds = foldSeedLines(shared, ctx);
  const entries = seeds.flatMap((sd) => sd.entries);
  const seeded = new Set(entries.map((e) => e.slice(0, e.indexOf(":"))));
  const empty = foldRowProps(shared, ctx).filter((name) => !seeded.has(name));
  const start = `{ ${[...entries, ...empty.map((name) => `${name}: null`)].join(", ")} }`;
  const keys = `rows.map((row) => row.${key})`;
  const read = usingMikro
    ? `await conn.fork({ keepTransactionContext: true }).find(${s.rowClass}, { ${key}: { $in: ${keys} } })`
    : `await conn.select().from(${s.table}).where(${TS.inArray}(${s.table}.${key}, ${keys}))`;
  const conn = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  return [
    `/** \`rows\` with what the shared events of ${p.name} say about each one's key. */`,
    `async function with${s.type}(conn: ${conn}, rows: readonly ${type}Own[]): Promise<${type}Row[]> {`,
    "  if (rows.length === 0) return [];",
    `  const found = ${read};`,
    `  const shared = new ${jsGlobal("Map")}(found.map((row) => [row.${key}, row] as const));`,
    ...seeds.flatMap((sd) => sd.pre),
    `  const start = ${start};`,
    `  return rows.map((row) => ({ ...start, ...shared.get(row.${key}), ...row }) as ${type}Row);`,
    "}",
    "",
  ];
}

function renderStore(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  { usingMikro, tables, dedupe, databaseOf, noticed }: ProjectionStoreArgs,
): string[] {
  const { own, shared } = foldParts(p);
  const { type, table, rowClass, row, state } = storedPart(own, ctx, usingMikro);
  const corr = p.correlationField;
  const tenancy = foldTenancyFor(own);
  const real = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  const handle = ownHandle(databaseOf(p), `${TS.sqlOf}<${real}>(db)`);
  // What a read hands out: the rows as stored, or with the shared fields beside.
  const answered = (rows: string): string =>
    shared
      ? `with${N.type(shared.name)}(conn, ${rows} as ${type}Own[])`
      : `${rows} as ${type}Row[]`;
  const wait = shared ? "await " : "";

  const scoped = tenancy ? `, within: ${TT.PrincipalScope}<${TT.User}>` : "";
  const all = usingMikro
    ? `await conn.fork().find(${rowClass}, ${tenancy ? "visible" : "{}"})`
    : `await conn.select().from(${table})${tenancy ? ".where(visible)" : ""}`;
  const one = usingMikro
    ? `await conn.fork().findOne(${rowClass}, { ${corr}: key${tenancy ? ", ...visible" : ""} })`
    : `await conn.select().from(${table}).where(${
        tenancy
          ? `${TS.and}(${TS.eq}(${table}.${corr}, key), visible)`
          : `${TS.eq}(${table}.${corr}, key)`
      }).limit(1)`;
  const get = !shared
    ? usingMikro
      ? [`      return ((${one}) ?? undefined) as ${type}Row | undefined;`]
      : [`      const rows = ${one};`, `      return rows[0] as ${type}Row | undefined;`]
    : [
        ...(usingMikro
          ? [`      const row = ${one};`, "      const rows = row ? [row] : [];"]
          : [`      const rows = ${one};`]),
        `      return (await ${answered("rows")})[0];`,
      ];
  const reads = [
    `    async all(): Promise<${type}Row[]> {`,
    `      return ${answered(`(${all})`)};`,
    "    },",
    `    async get(key: string): Promise<${type}Row | undefined> {`,
    ...get,
    "    },",
  ];
  const s = shared && storedPart(shared, ctx, usingMikro);

  return [
    ...(s
      ? [
          `type ${type}Own = ${row};`,
          `export type ${type}Row = ${type}Own & Omit<${s.row}, ${JSON.stringify(corr)}>;`,
        ]
      : [`export type ${type}Row = ${row};`]),
    `type ${type}State = ${state};`,
    ...(s ? [`type ${s.type}State = ${s.state};`] : []),
    "",
    ...(shared ? renderSharedRead(p, shared, ctx, usingMikro) : []),
    `/** The ${p.name} rows${tenancy ? " `within` may read" : ""}. */`,
    `export function ${openName(p)}(db: ${TT.Db}${scoped}) {`,
    `  const conn = ${handle};`,
    ...(tenancy ? [visibleRows(tenancy, foldReadRungs(p.name, ctx), table, usingMikro)] : []),
    "  return {",
    ...reads,
    ...(pagedListReads(ctx).projections.has(p.name)
      ? storePageLines(
          {
            rowType: `${type}Row`,
            source: usingMikro ? rowClass : table,
            where: tenancy ? "visible" : undefined,
            order: corr ? [corr] : [],
            rows: `${wait}${answered("rows")}`,
          },
          usingMikro,
        )
      : []),
    "  };",
    "}",
    "",
    ...[own, ...(shared ? [shared] : [])]
      .filter((part) => part.handlers.length > 0)
      .flatMap((part) => {
        const t = storedPart(part, ctx, usingMikro);
        const partTenancy = foldTenancyFor(part);
        return renderFold({
          p: part,
          type: t.type,
          table: t.table,
          rowClass: t.rowClass,
          corr,
          tenantCol: partTenancy ? foldTenantColumns(partTenancy).tenant.field : undefined,
          handle,
          usingMikro,
          tables,
          dedupe,
          answers: noticed?.has(p.name) ?? false,
        });
      }),
  ];
}

/** `foldInto<P>`: load or start the row for `key`, apply the fold, save it, in one
 *  transaction that holds the row.  Folds of one key run at once — two events of
 *  one aggregate, delivered by different routes or to different replicas — and each
 *  computes from the row it read, so without the lock the later write drops the
 *  earlier event.  A key with no row yet has nothing to lock: the seed goes in
 *  first, and whichever fold inserted it, both then wait on the same row. */
function renderFold(a: {
  p: ProjectionIR;
  type: string;
  table: string;
  rowClass: string;
  corr: string | undefined;
  tenantCol: string | undefined;
  handle: string;
  usingMikro: boolean;
  tables: SystemTables;
  dedupe: boolean;
  /** Answer whether a row was saved. */
  answers: boolean;
}): string[] {
  const { type, table, rowClass, corr, tenantCol, usingMikro } = a;
  const omitted = [corr, ...(tenantCol ? [tenantCol] : [])].map((c) => JSON.stringify(c));
  const state = tenantCol ? `Omit<${type}State, ${JSON.stringify(tenantCol)}>` : `${type}State`;
  const keyed = `${corr}: key${tenantCol ? `, ${tenantCol}: within.tenant` : ""}`;
  const body = usingMikro
    ? [
        `const locked = () => tx.findOne(${rowClass}, { ${keyed} }, { lockMode: ${TS.LockMode}.PESSIMISTIC_WRITE });`,
        "let row = await locked();",
        "if (!row) {",
        `  await tx.upsert(${rowClass}, { ...seed, ${keyed} }, { onConflictAction: "ignore" });`,
        "  row = await locked();",
        "}",
        `const state = row as ${type}State;`,
        "apply(state);",
        `await tx.upsert(${rowClass}, state);`,
      ]
    : [
        `const own = ${
          tenantCol
            ? `${TS.and}(${TS.eq}(${table}.${corr}, key), ${TS.eq}(${table}.${tenantCol}, within.tenant))`
            : `${TS.eq}(${table}.${corr}, key)`
        };`,
        `const locked = () => tx.select().from(${table}).where(own).for("update");`,
        "let [row] = await locked();",
        "if (!row) {",
        `  await tx.insert(${table}).values({ ...seed, ${keyed} } as ${type}State).onConflictDoNothing();`,
        "  [row] = await locked();",
        "}",
        `const state = row as ${type}State;`,
        "apply(state);",
        `await tx.update(${table}).set(state).where(own);`,
      ];
  const skipped = a.answers ? " false" : "";
  const claimed = usingMikro
    ? [
        "    if (event.id !== undefined) {",
        `      const claimed = await tx.execute(${JSON.stringify(inboxClaimSql("?", "?", true, a.tables))}, [event.consumer, event.id]);`,
        `      if (claimed.length === 0) return${skipped};`,
        "    }",
      ]
    : [
        "    if (event.id !== undefined) {",
        `      const claimed = await tx.execute(${TS.sql}\`${inboxClaimSql("${event.consumer}", "${event.id}", true, a.tables)}\`);`,
        `      if (claimed.rows.length === 0) return${skipped};`,
        "    }",
      ];
  // Under MikroORM the fold runs on its own fork, so a write the database
  // refuses is dropped with the fork instead of staying in a shared identity
  // map where a later read would serve it.
  const own = usingMikro ? `${a.handle}.fork()` : a.handle;
  return [
    `/** Fold one event into the ${a.p.name} row of \`key\`${tenantCol ? " in `within`'s tenant" : ""}: load it or start`,
    " *  it from `seed`, apply the event, save.  The row stays locked from the read to",
    " *  the commit, so folds of one key that run at once each see the last one's.",
    ...(a.dedupe
      ? [
          " *  The inbox claim commits with the row, so a redelivered event changes nothing",
          " *  and a failed save releases the claim.",
        ]
      : []),
    ...(a.answers ? [" *  Answers whether it saved the row."] : []),
    " */",
    `export async function ${foldName(a.p)}(`,
    `  db: ${TT.Db},`,
    ...(tenantCol ? [`  within: ${TT.TenantScope},`] : []),
    "  key: string,",
    ...(a.dedupe ? ["  event: { consumer: string; id: string | undefined },"] : []),
    `  seed: ${usingMikro ? `Partial<${type}State>` : `Omit<${type}State, ${omitted.join(" | ")}>`},`,
    `  apply: (state: ${state}) => void,`,
    `): Promise<${a.answers ? "boolean" : "void"}> {`,
    `  ${a.answers ? "return " : ""}await ${own}.${usingMikro ? "transactional" : "transaction"}(async (tx) => {`,
    ...(a.dedupe ? claimed : []),
    ...body.map((l) => `    ${l}`),
    ...(a.answers ? ["    return true;"] : []),
    "  });",
    "}",
    "",
  ];
}
