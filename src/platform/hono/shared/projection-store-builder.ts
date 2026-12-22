// The folded-projection row store — `host/projection-store.ts`, and the scope
// vocabulary every store opens with, `platform/store.ts`.
//
// A store is the only module that reads or writes its rows.  Everything else
// holds the database as `Db`, a handle with no query method, and opens a store
// over it:
//
//   openTotals(db, scope.of(currentUser)).all()                       // a read
//   foldIntoTotals(db, scope.tenant(t, "fold Paid into Totals"), …)   // a fold
//   openBookings(db).all()                                            // rows with no tenant
//
// A store takes a scope exactly when its rows are scoped (`foldTenancyFor`), so
// a projection that becomes tenant-owned refuses every caller that does not say
// whose rows it reads.  Each store names the kind it takes: a read store takes a
// principal's, so it cannot be opened at boot, and a fold takes one tenant's.
// `scope.system` is for a store of platform rows (the outbox).  The scope is bound when the store is opened: one opened
// store is one principal's view, and nothing on it changes the scope.
//
// `sqlOf` is what turns a `Db` back into a queryable handle.  Only a store
// module may import it.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { mikroProjectionRowClass } from "../../../generator/typescript/emit/mikroorm.js";
import { barrel } from "../../../generator/typescript/layout.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import { renderTsExpr } from "../../../generator/typescript/render-expr.js";
import { T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  type FoldTenancy,
  foldFloorTerms,
  foldTenancyFor,
  foldTenantColumns,
} from "../../../ir/enrich/fold-tenancy.js";
import { foldRowHoldsValue, inboxClaimSql } from "../../../ir/plan/index.js";
import { foldReadRungs } from "../../../ir/plan/row-scope.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { isFlattenedValueObject } from "../../../ir/plan/value-object-columns.js";
import type { EnrichedBoundedContextIR, ExprIR, ProjectionIR } from "../../../ir/types/loom-ir.js";
import { isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { plural } from "../../../util/naming.js";

const N = DOMAIN_NAMES.ts;

export const STORE_FILE = "platform/store.ts";
export const PROJECTION_STORE_FILE = "host/projection-store.ts";
const STORE_MODULE = "~/platform/store";
const PROJECTION_STORE_MODULE = "~/host/projection-store";

/** The opaque database handle, in a type position. */
export const storeDbType = (): string => refType(tsNamed(STORE_MODULE, "Db"));
const scopeValue = (): string => ref(tsNamed(STORE_MODULE, "scope"));

const openName = (p: { name: string }): string => `open${N.type(p.name)}`;
const foldName = (p: { name: string }): string => `foldInto${N.type(p.name)}`;

/** `open<P>(db, scope.of(<principal>))`: the rows of `p` that `principal` may
 *  read.  A projection whose rows carry no tenant opens without a scope. */
export function openProjectionStore(p: ProjectionIR, db: string, principal: string): string {
  const open = ref(tsNamed(PROJECTION_STORE_MODULE, openName(p)));
  return foldTenancyFor(p) ? `${open}(${db}, ${scopeValue()}.of(${principal}))` : `${open}(${db})`;
}

/** The head of a fold's write, up to its key: `foldInto<P>(db, <whose row>, `. */
export function foldIntoProjectionStore(
  p: ProjectionIR,
  db: string,
  tenant: string,
  why: string,
): string {
  const fold = ref(tsNamed(PROJECTION_STORE_MODULE, foldName(p)));
  return foldTenancyFor(p)
    ? `${fold}(${db}, ${scopeValue()}.tenant(${tenant}, ${JSON.stringify(why)}), `
    : `${fold}(${db}, `;
}

/** The type of one stored row, `<P>Row`. */
export const projectionRowType = (p: { name: string }): string =>
  refType(tsNamed(PROJECTION_STORE_MODULE, `${N.type(p.name)}Row`));

/** `platform/store.ts`. */
export function renderStoreModule(usingMikro: boolean, hasPrincipal: boolean): string {
  const real = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    "/** The database as code outside a store holds it: it can be handed to a store,",
    " *  and it has no query method.  A connection and a transaction are both one. */",
    `export interface Db { readonly ${usingMikro ? "transactional" : "transaction"}: unknown }`,
    "",
    "declare const minted: unique symbol;",
    "/** Every row a tenant owns, for a caller with no principal.  `why` names it. */",
    'export type TenantScope = { readonly kind: "tenant"; readonly tenant: string; readonly why: string; readonly [minted]: true };',
    "/** Every row of every tenant.  `why` names the caller. */",
    'export type SystemScope = { readonly kind: "system"; readonly why: string; readonly [minted]: true };',
    ...(hasPrincipal
      ? [
          "/** The rows one principal may read. */",
          `export type PrincipalScope = { readonly kind: "principal"; readonly user: ${TT.User}; readonly [minted]: true };`,
        ]
      : []),
    "",
    "/** Whose rows a store opens over. */",
    "export const scope = {",
    ...(hasPrincipal
      ? [`  of: (user: ${TT.User}) => ({ kind: "principal", user }) as PrincipalScope,`]
      : []),
    '  tenant: (tenant: string, why: string) => ({ kind: "tenant", tenant, why }) as TenantScope,',
    '  system: (why: string) => ({ kind: "system", why }) as SystemScope,',
    "};",
    "",
    "/** The queryable handle behind a `Db`.  For store modules only. */",
    `export function sqlOf(db: Db): ${real} {`,
    `  return db as unknown as ${real};`,
    "}",
    "",
  );
}

export interface ProjectionStoreArgs {
  readonly usingMikro: boolean;
  readonly tables: SystemTables;
  /** Each fold claims `(consumer, event id)` in the inbox with its write. */
  readonly dedupe: boolean;
  /** The projection's database, on a deployable keeping state in several. */
  readonly databaseOf: (p: ProjectionIR) => string | undefined;
}

/** `host/projection-store.ts`: one store per folded projection. */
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
  const claims = foldFloorTerms(t).map((f) => ({
    field: f.field,
    value: `String(within.user.${f.claim})`,
  }));
  const terms = claims.map((c) =>
    usingMikro ? `${c.field}: ${c.value}` : `${TS.eq}(${table}.${c.field}, ${c.value})`,
  );
  const floor = usingMikro
    ? `{ ${terms.join(", ")} }`
    : terms.length === 1
      ? terms[0]!
      : `${TS.and}(${terms.join(", ")})`;
  const across = acrossTest(rungs);
  return `  const visible = ${across === undefined ? floor : `${across} ? ${usingMikro ? "{}" : "undefined"} : ${floor}`};`;
}

function renderStore(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  { usingMikro, tables, dedupe, databaseOf }: ProjectionStoreArgs,
): string[] {
  const type = N.type(p.name);
  const table = `${TS.schema}.${N.stem(plural(p.name))}`;
  const rowClass = ref(tsNamed(barrel("entities"), mikroProjectionRowClass(p)));
  const corr = p.correlationField;
  if (corr === undefined) throw new Error(`folded projection '${p.name}' has no key`);
  const tenancy = foldTenancyFor(p);
  const tenantCol = tenancy ? foldTenantColumns(tenancy).tenant.field : undefined;
  const database = databaseOf(p);
  const handle =
    database === undefined
      ? `${ref(tsNamed(STORE_MODULE, "sqlOf"))}(db)`
      : ownHandle(database, `${ref(tsNamed(STORE_MODULE, "sqlOf"))}(db)`);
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

  const scoped = tenancy ? `, within: ${refType(tsNamed(STORE_MODULE, "PrincipalScope"))}` : "";
  const reads = usingMikro
    ? [
        `    async all(): Promise<${type}Row[]> {`,
        `      return (await conn.fork().find(${rowClass}, ${tenancy ? "visible" : "{}"})) as ${type}Row[];`,
        "    },",
        `    async get(key: string): Promise<${type}Row | undefined> {`,
        `      return ((await conn.fork().findOne(${rowClass}, { ${corr}: key${tenancy ? ", ...visible" : ""} })) ?? undefined) as ${type}Row | undefined;`,
        "    },",
      ]
    : [
        `    async all(): Promise<${type}Row[]> {`,
        `      return (await conn.select().from(${table})${tenancy ? ".where(visible)" : ""}) as ${type}Row[];`,
        "    },",
        `    async get(key: string): Promise<${type}Row | undefined> {`,
        `      const rows = await conn.select().from(${table}).where(${
          tenancy
            ? `${TS.and}(${TS.eq}(${table}.${corr}, key), visible)`
            : `${TS.eq}(${table}.${corr}, key)`
        }).limit(1);`,
        `      return rows[0] as ${type}Row | undefined;`,
        "    },",
      ];

  return [
    `export type ${type}Row = ${narrowed(stored, "")};`,
    `type ${type}State = ${usingMikro ? rowClass : narrowed(inserted, "-?")};`,
    "",
    `/** The ${p.name} rows${tenancy ? " `within` may read" : ""}. */`,
    `export function ${openName(p)}(db: ${storeDbType()}${scoped}) {`,
    `  const conn = ${handle};`,
    ...(tenancy ? [visibleRows(tenancy, foldReadRungs(p.name, ctx), table, usingMikro)] : []),
    "  return {",
    ...reads,
    "  };",
    "}",
    "",
    ...(p.handlers.length === 0
      ? []
      : renderFold({
          p,
          type,
          table,
          rowClass,
          corr,
          tenantCol,
          handle,
          usingMikro,
          tables,
          dedupe,
        })),
  ];
}

/** `foldInto<P>`: load or start the row for `key`, apply the fold, save it. */
function renderFold(a: {
  p: ProjectionIR;
  type: string;
  table: string;
  rowClass: string;
  corr: string;
  tenantCol: string | undefined;
  handle: string;
  usingMikro: boolean;
  tables: SystemTables;
  dedupe: boolean;
}): string[] {
  const { type, table, rowClass, corr, tenantCol, usingMikro } = a;
  const omitted = [corr, ...(tenantCol ? [tenantCol] : [])].map((c) => JSON.stringify(c));
  const state = tenantCol ? `Omit<${type}State, ${JSON.stringify(tenantCol)}>` : `${type}State`;
  const keyed = `${corr}: key${tenantCol ? `, ${tenantCol}: within.tenant` : ""}`;
  const body = (h: string): string[] => {
    if (usingMikro) {
      return [
        `const state = (await ${h}.findOne(${rowClass}, { ${keyed} })) ?? Object.assign(new ${rowClass}(), { ...seed, ${keyed} });`,
        "apply(state);",
        `await ${h}.upsert(${rowClass}, state);`,
      ];
    }
    const where = tenantCol
      ? `${TS.and}(${TS.eq}(${table}.${corr}, key), ${TS.eq}(${table}.${tenantCol}, within.tenant))`
      : `${TS.eq}(${table}.${corr}, key)`;
    const target = tenantCol ? `[${table}.${tenantCol}, ${table}.${corr}]` : `${table}.${corr}`;
    return [
      `const rows = await ${h}.select().from(${table}).where(${where}).limit(1);`,
      `const state = (rows[0] ?? { ...seed, ${keyed} }) as ${type}State;`,
      "apply(state);",
      `await ${h}.insert(${table}).values(state).onConflictDoUpdate({ target: ${target}, set: state });`,
    ];
  };
  const claimed = usingMikro
    ? [
        "    if (event.id !== undefined) {",
        `      const claimed = await tx.execute(${JSON.stringify(inboxClaimSql("?", "?", true, a.tables))}, [event.consumer, event.id]);`,
        "      if (claimed.length === 0) return;",
        "    }",
      ]
    : [
        "    if (event.id !== undefined) {",
        `      const claimed = await tx.execute(${TS.sql}\`${inboxClaimSql("${event.consumer}", "${event.id}", true, a.tables)}\`);`,
        "      if (claimed.rows.length === 0) return;",
        "    }",
      ];
  // Under MikroORM the fold runs on its own fork, so a write the database
  // refuses is dropped with the fork instead of staying in a shared identity
  // map where a later read would serve it.
  const own = usingMikro ? `${a.handle}.fork()` : a.handle;
  return [
    `/** Fold one event into the ${a.p.name} row of \`key\`${tenantCol ? " in `within`'s tenant" : ""}: load it or start`,
    ` *  it from \`seed\`, apply the event, save.${a.dedupe ? "  The inbox claim commits with the row, so a" : ""}`,
    ...(a.dedupe
      ? [" *  redelivered event changes nothing and a failed save releases the claim."]
      : []),
    " */",
    `export async function ${foldName(a.p)}(`,
    `  db: ${storeDbType()},`,
    ...(tenantCol ? [`  within: ${refType(tsNamed(STORE_MODULE, "TenantScope"))},`] : []),
    "  key: string,",
    ...(a.dedupe ? ["  event: { consumer: string; id: string | undefined },"] : []),
    `  seed: ${usingMikro ? `Partial<${type}State>` : `Omit<${type}State, ${omitted.join(" | ")}>`},`,
    `  apply: (state: ${state}) => void,`,
    "): Promise<void> {",
    ...(a.dedupe
      ? [
          `  await ${own}.${usingMikro ? "transactional" : "transaction"}(async (tx) => {`,
          ...claimed,
          ...body("tx").map((l) => `    ${l}`),
          "  });",
        ]
      : [`  const conn = ${own};`, ...body("conn").map((l) => `  ${l}`)]),
    "}",
    "",
  ];
}
