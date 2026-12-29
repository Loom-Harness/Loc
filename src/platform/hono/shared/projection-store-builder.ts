// The folded projections' row store — `host/projections.store.ts`.
//
// One pair of functions per projection, and the only module that reads or writes
// its rows:
//
//   openTotals(work).all() / .page(page, size) / .get(key)           // the reads
//   foldIntoTotals(work, key, …)                                    // one event's fold
//
// Both are for the caller of `work`: a projection whose rows carry a tenant
// (`foldTenancyFor`) shows those of the tenant the caller works in, and a fold, which
// runs as a reaction, writes the row of the tenant its event was raised in.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES, tsTableConst } from "../../../generator/_symbols/plan.js";
import { mikroProjectionRowClass } from "../../../generator/typescript/emit/mikroorm.js";
import { barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { storePageLines } from "../../../generator/typescript/list-page.js";
import { STORE_WORK } from "../../../generator/typescript/open-repository.js";
import { hydrateValueExpr } from "../../../generator/typescript/repository-find-hydrate.js";
import {
  admitStateLines,
  type StateProbe,
  stateRefHelpers,
} from "../../../generator/typescript/state-ref-admission.js";
import { T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  type FoldTenancy,
  foldFloorTerms,
  foldTenancyFor,
  foldTenantColumns,
} from "../../../ir/enrich/fold-tenancy.js";
import { foldParts } from "../../../ir/plan/fold-parts.js";
import { foldRowHoldsValue, inboxClaimSql } from "../../../ir/plan/index.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { isFlattenedValueObject } from "../../../ir/plan/value-object-columns.js";
import type { EnrichedBoundedContextIR, ProjectionIR } from "../../../ir/types/loom-ir.js";
import { isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import { pagedListReads } from "../../../ir/util/paged-run.js";
import { declaredEvent } from "../../../ir/util/view-names.js";
import { lines } from "../../../util/code-builder.js";
import { WORK } from "./body-frame.js";
import { foldRowProps, foldSeedLines } from "./fold-row-start.js";
import { inTsTemplate } from "./inbox-builder.js";
import { computedProjections } from "./read-locals.js";
import { eachOn, onLines } from "./store-on-work.js";

const N = DOMAIN_NAMES.ts;

const openName = (p: { name: string }): string => `open${N.type(p.name)}`;
const foldName = (p: { name: string }): string => `foldInto${N.type(p.name)}`;
const storeRef = (name: string): string => ref(tsNamed(NODE_MODULES.projectionStore, name));

/** `open<P>(work)`: the rows of `p` that the caller of `work` may read. */
export const openProjectionStore = (p: ProjectionIR, work = WORK): string =>
  `${storeRef(openName(p))}(${work})`;

/** The head of a fold's write, up to its key: `foldInto<P>(work, `. */
export const foldIntoProjectionStore = (p: ProjectionIR): string =>
  `${storeRef(foldName(p))}(${WORK}, `;

/** The type of one stored row, `<P>Row`. */
export const storedProjectionRow = (p: { name: string }): string =>
  refType(tsNamed(NODE_MODULES.projectionStore, `${N.type(p.name)}Row`));

const valueName = (p: { name: string }): string => `${N.stem(p.name)}Value`;

/** `<p>Value`: what turns one stored row into the values a body computes on. */
export const projectionRowValue = (p: { name: string }): string => storeRef(valueName(p));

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
  /** The references a fold into the tenant's rows of `p` checks. */
  readonly refsOf: (p: ProjectionIR) => readonly StateProbe[];
}

/** `host/projections.store.ts`: one store per folded projection. */
export function buildProjectionStoreFile(
  ctx: EnrichedBoundedContextIR,
  args: ProjectionStoreArgs,
): string {
  const folded = ctx.projections.filter(isMaterializedProjection);
  const computed = computedProjections(ctx);
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot("drizzle-orm"),
    tsImportSlot(barrel("read-scopes")),
    "",
    ...stateRefHelpers(
      folded.flatMap((p) => args.refsOf(p)),
      args.usingMikro,
    ),
    ...folded.flatMap((p) => renderStore(p, ctx, args)),
    ...folded.filter((p) => computed.has(p.name)).flatMap((p) => renderValue(p, ctx)),
  );
}

/** `<p>Value(row)`: the declared fields of a stored row in their domain form, as a
 *  repository reads an aggregate's.  A `mask unless` field holds its value here, as
 *  an aggregate's does, and so do an `internal` and a `secret` one: what a body does
 *  with them is the mask flow's to refuse (D-MASK-FLOW). */
function renderValue(p: ProjectionIR, ctx: EnrichedBoundedContextIR): string[] {
  // The fold holds a value in every required column, and each is nullable.
  const fields = p.stateFields.map(
    (f) => `${f.name}: ${hydrateValueExpr(f.name, f.type, "row", ctx, f.optional, true)}`,
  );
  return [
    `/** One ${p.name} row as the values a body computes on. */`,
    `export function ${valueName(p)}(row: ${N.type(p.name)}Row) {`,
    `  return { ${fields.join(", ")} };`,
    "}",
    "",
  ];
}

/** The rows the opened scope's principal may read, as a drizzle condition or
 *  MikroORM filter entries. */
function visibleRows(t: FoldTenancy, table: string, usingMikro: boolean): string {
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
  return `  const visible = ${floor};`;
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
    ? `await conn.find(${s.rowClass}, { ${key}: { $in: ${keys} } })`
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
  { usingMikro, tables, dedupe, databaseOf, noticed, refsOf }: ProjectionStoreArgs,
): string[] {
  const { own, shared } = foldParts(p);
  const { type, table, rowClass, row, state } = storedPart(own, ctx, usingMikro);
  const corr = p.correlationField;
  const tenancy = foldTenancyFor(own);
  const real = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  // What a read hands out: the rows as stored, or with the shared fields beside.
  const answered = (rows: string): string =>
    shared
      ? `with${N.type(shared.name)}(conn, ${rows} as ${type}Own[])`
      : `${rows} as ${type}Row[]`;
  const wait = shared ? "await " : "";

  const database = databaseOf(p);
  const there = database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;
  const all = usingMikro
    ? `await conn.find(${rowClass}, ${tenancy ? "visible" : "{}"})`
    : `await conn.select().from(${table})${tenancy ? ".where(visible)" : ""}`;
  const one = usingMikro
    ? `await conn.findOne(${rowClass}, { ${corr}: key${tenancy ? ", ...visible" : ""} })`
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
    `/** The ${p.name} rows${tenancy ? " the caller of `work` may read" : ""}. */`,
    `export function ${openName(p)}(work: ${STORE_WORK}) {`,
    ...(tenancy
      ? [
          `  const { caller: within } = work;`,
          `  ${TS.userOf}(within);`,
          visibleRows(tenancy, table, usingMikro),
        ]
      : []),
    ...onLines(database, real, usingMikro),
    "  return {",
    ...eachOn([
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
    ]),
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
          there,
          real,
          usingMikro,
          tables,
          dedupe,
          answers: noticed?.has(p.name) ?? false,
          probes: partTenancy
            ? refsOf(p).filter((r) => part.stateFields.some((f) => f.name === r.ref.field))
            : [],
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
  /** The `work` on the projection's database. */
  there: string;
  /** The type of its handle. */
  real: string;
  usingMikro: boolean;
  tables: SystemTables;
  dedupe: boolean;
  /** Answer whether a row was saved. */
  answers: boolean;
  /** The references the fold checks before it saves the row. */
  probes: readonly StateProbe[];
}): string[] {
  const { type, table, rowClass, corr, tenantCol, usingMikro } = a;
  const omitted = [corr, ...(tenantCol ? [tenantCol] : [])].map((c) => JSON.stringify(c));
  const state = tenantCol ? `Omit<${type}State, ${JSON.stringify(tenantCol)}>` : `${type}State`;
  const keyed = `${corr}: key${tenantCol ? `, ${tenantCol}: tenant` : ""}`;
  // The references the row held before this event, which are not asked again: none
  // for a row this fold starts.
  const checks = a.probes.length > 0;
  const fields = [...new Set(a.probes.map((p) => p.ref.field))];
  const heldLine = checks
    ? [
        `const held = started ? undefined : { ${fields.map((f) => `${f}: state.${f}`).join(", ")} };`,
      ]
    : [];
  const admitted = admitStateLines(a.probes, {
    work: "work",
    state: "state",
    held: "held",
    pad: "",
  });
  const body = usingMikro
    ? [
        `const locked = () => tx.findOne(${rowClass}, { ${keyed} }, { lockMode: ${TS.LockMode}.PESSIMISTIC_WRITE });`,
        "let row = await locked();",
        ...(checks ? ["const started = !row;"] : []),
        "if (!row) {",
        `  await tx.upsert(${rowClass}, { ...seed, ${keyed} }, { onConflictAction: "ignore" });`,
        "  row = await locked();",
        "}",
        `const state = row as ${type}State;`,
        ...heldLine,
        "apply(state);",
        ...admitted,
        `await tx.upsert(${rowClass}, state);`,
      ]
    : [
        `const own = ${
          tenantCol
            ? `${TS.and}(${TS.eq}(${table}.${corr}, key), ${TS.eq}(${table}.${tenantCol}, tenant))`
            : `${TS.eq}(${table}.${corr}, key)`
        };`,
        `const locked = () => tx.select().from(${table}).where(own).for("update");`,
        "let [row] = await locked();",
        ...(checks ? ["const started = !row;"] : []),
        "if (!row) {",
        `  await tx.insert(${table}).values({ ...seed, ${keyed} } as ${type}State).onConflictDoNothing();`,
        "  [row] = await locked();",
        "}",
        `const state = row as ${type}State;`,
        ...heldLine,
        "apply(state);",
        ...admitted,
        `await tx.update(${table}).set(state).where(own);`,
      ];
  const skipped = a.answers ? " false" : "";
  const namesakes = a.p.handlers.some((h) => declaredEvent(h.event) !== h.event);
  const claimed = usingMikro
    ? [
        "    if (event.id !== undefined) {",
        `      const claimed = await tx.execute(${JSON.stringify(inboxClaimSql("?", "?", true, a.tables, namesakes))}, [event.consumer, event.id]);`,
        `      if (claimed.length === 0) return${skipped};`,
        "    }",
      ]
    : [
        "    if (event.id !== undefined) {",
        `      const claimed = await tx.execute(${TS.sql}\`${inTsTemplate(inboxClaimSql("${event.consumer}", "${event.id}", true, a.tables, namesakes))}\`);`,
        `      if (claimed.rows.length === 0) return${skipped};`,
        "    }",
      ];
  return [
    `/** Fold one event into the ${a.p.name} row of \`key\`${tenantCol ? " in the tenant the caller works in" : ""}: load it or start`,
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
    `  work: ${STORE_WORK},`,
    "  key: string,",
    ...(a.dedupe ? ["  event: { consumer: string; id: string | undefined },"] : []),
    `  seed: ${usingMikro ? `Partial<${type}State>` : `Omit<${type}State, ${omitted.join(" | ")}>`},`,
    `  apply: (state: ${state}) => void,`,
    `): Promise<${a.answers ? "boolean" : "void"}> {`,
    ...(tenantCol
      ? [`  const tenant = ${TS.stampedTenant}(work.caller, "a fold needs a tenant");`]
      : []),
    `  ${a.answers ? "return " : ""}await ${a.there}.transaction((work) => work.run(async (db) => {`,
    `    const tx = ${TS.sqlOf}<${a.real}>(db);`,
    ...(a.dedupe ? claimed : []),
    ...body.map((l) => `    ${l}`),
    ...(a.answers ? ["    return true;"] : []),
    "  }));",
    "}",
    "",
  ];
}
