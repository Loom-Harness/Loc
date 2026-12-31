// `<context>/read-port.store.ts` — the read port of a context whose rows a context
// of another database of the same deployable reads (`src/ir/plan/read-port.ts`).
//
// The port lives in the producer's folder and always runs on the producer's
// own database (`work.on`), whichever one the caller's `work` is on: a caller
// inside a transaction holds one of ITS database, which cannot read these rows.
// The producer's by-id read gate, its read scope and its masks are applied here,
// as the caller, so a reader passes ids and holds nothing else of the
// producer.

import { type JoinedMember, maskCovers } from "../../../ir/plan/gathered-read.js";
import {
  admitsByExistence,
  type ReadPort,
  type ReadPortAggregate,
  type ReadPortRows,
} from "../../../ir/plan/read-port.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { isTphConcrete, rootBaseOf, tphConcretesOf } from "../../../ir/util/inheritance.js";
import { tenantFieldName } from "../../../ir/util/tenant-field.js";
import { isTenantData } from "../../../ir/util/tenant-stance.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { escapeTargetFieldMember } from "../../../util/target-identifiers.js";
import { ref as symbolRef } from "../../_imports/symbol.js";
import { jsGlobal, tsImportSlot, tsNamed } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { barrel, contextModules, NODE_MODULES, repositoryModule } from "../layout.js";
import { openOnWork, STORE_WORK } from "../open-repository.js";
import { concreteName } from "../read-record.js";
import { mikroCount, probedRows } from "../referenced-rows.js";
import { renderModuleExpr, renderModuleType } from "../render-module-expr.js";
import {
  drizzleOp,
  drizzleRowsScope,
  readScopeUsesPrincipal,
  repoTableName,
} from "../repository-find-predicate.js";
import { T, TT } from "../ts-symbols.js";
import { eventRowClassOf, rowClassOf } from "./mikroorm-entities.js";

const N = DOMAIN_NAMES.ts;

/** The `work` of the reader, whose caller the port reads as.  Reserved: a projection's
 *  parameters stand beside it. */
const WORK = "__work";

/** The exported port object of `context`. */
function readPortName(context: string): string {
  return `${N.stem(context)}ReadPort`;
}

/** `context`'s port, as the importable symbol another context's code calls. */
export function readPortRef(context: string): string {
  return symbolRef(tsNamed(contextModules(context).readPort, readPortName(context)));
}

/** The port's "may the caller read every one of these rows" method; for the
 *  tenancy registry, "does every one of these tenants exist". */
export function admitsMethod(
  aggregate: Pick<EnrichedAggregateIR, "name" | "capabilities">,
): string {
  return `${admitsByExistence(aggregate) ? "exists" : "admits"}${aggregate.name}`;
}

/** The port's "does another tenant own one of these rows" method. */
export function rivalMethod(aggregate: { readonly name: string }): string {
  return `rival${aggregate.name}`;
}

/** The port's "these rows, by id, as the caller sees them" method. */
export function rowsMethod(aggregate: string): string {
  return `${lowerFirst(aggregate)}ByIds`;
}

/** The key a withheld member is listed under in a by-ids answer. */
export function hiddenKey(m: { name: string; call?: boolean }): string {
  return m.call ? `${m.name}()` : m.name;
}

/** The member naming the concrete a row of an abstract base is. */
export const CONCRETE = "__concrete";

/** The query of a projection of another context whose `from` reads this
 *  context's rows: the statement the projection reader would run itself on one
 *  database. */
export interface PortSourceRead {
  projection: string;
  /** The port's method running it, on the producer's repository: `sourceMethod`, on
   *  its handle, unless named. */
  method?: string;
  params: readonly { name: string; type: TypeIR }[];
  /** Statements ahead of `query`; `db` is the producer's handle. */
  setup: readonly string[];
  query: string;
}

/** The port's method running projection `projection`'s `from` query. */
export function sourceMethod(projection: string): string {
  return `${N.stem(projection)}Source`;
}

/** The port's method running one page of projection `projection`'s rows. */
export function sourcePageMethod(projection: string): string {
  return `${N.stem(projection)}SourcePage`;
}

type PortAggregate = ReadPortAggregate<EnrichedAggregateIR>;

interface PortEmission {
  ctx: EnrichedBoundedContextIR;
  /** The producer's own database. */
  database: string;
  usingMikro: boolean;
  /** An aggregate's reads evaluate its scope in its repository (event-sourced,
   *  `shape: document`), so the port reads through that. */
  inProcess: (agg: EnrichedAggregateIR) => boolean;
}

/** The text of `port`'s module; `sources` holds the query of each
 *  `port.sources` projection. */
export function renderReadPort(
  port: ReadPort<EnrichedBoundedContextIR>,
  sources: readonly PortSourceRead[],
  opts: Omit<PortEmission, "ctx">,
): string {
  const ctx = port.context;
  const e: PortEmission = { ctx, ...opts };
  const served = new Set(port.sources.map((p) => p.name));
  const queries = sources.filter((s) => served.has(s.projection));
  const body = lines(
    port.rows.some((r) => r.masks.length > 0) && [
      "/** What a masked member holds for a caller its mask refuses.  `never`, because a",
      " *  reader may use the member only after checking `hidden`. */",
      "const withheld = null as never;",
      "",
    ],
    `/** What a context of another database reads of ${ctx.name}. */`,
    `export const ${readPortName(ctx.name)} = {`,
    ...port.admits.flatMap((a) => [...admitsLines(a, e), ...(a.rivals ? rivalLines(a, e) : [])]),
    ...port.rows.flatMap((a) => rowsLines(a, ctx)),
    ...queries.flatMap((s) => sourceLines(s, e)),
    "};",
  );
  return `${lines(
    `// Auto-generated.  The read port of ${ctx.name}: the one way a context of another`,
    "// database of this deployable reads its rows.  Every read runs on this context's",
    "// own database, as the caller, under this context's read gate, row scope and masks.",
    tsImportSlot("drizzle-orm"),
    tsImportSlot(barrel("read-scopes")),
    "",
    body,
  )}\n`;
}

/** Whether a lookup of `agg`'s rows by id goes through its repository rather than
 *  its table: its rows live in no table (an event stream), or its read scope is
 *  evaluated in its repository (`shape: document`).  `existsOnly` applies no
 *  scope, so a document is then read off its table. */
export function byIdThroughRepository(
  agg: Pick<AggregateIR, "persistedAs" | "savingShape">,
  existsOnly: boolean,
): boolean {
  return agg.persistedAs === "eventLog" || (agg.savingShape === "document" && !existsOnly);
}

/** `read`, which names its handle `db`, on the producer's own database as the caller. */
function onOwnDatabase(e: PortEmission, read: readonly string[]): string[] {
  const handle = e.usingMikro
    ? `${symbolRef(tsNamed(NODE_MODULES.callerFilters, "managerFor"))}(${T.sqlOf}<${TT.EntityManager}>(__handle), ${WORK}.caller)`
    : `${T.sqlOf}<${TT.NodePgDatabase}<typeof ${TT.schema}>>(__handle)`;
  return [
    `    return ${WORK}.on(${JSON.stringify(e.database)}).run(async (__handle) => {`,
    `      const db = ${handle};`,
    ...read.map((l) => `  ${l}`),
    "    });",
  ];
}

/** Aggregate `name`'s repository and MikroORM row classes, as importable symbols
 *  of the producer's own folder. */
export const repositoryClass = (name: string): string =>
  symbolRef(tsNamed(repositoryModule(name), `${name}Repository`));
const rowClass = (name: string): string => symbolRef(tsNamed(barrel("entities"), rowClassOf(name)));

/** A source parameter's type. */
function paramType(t: TypeIR): string {
  if (t.kind === "optional") return `${paramType(t.inner)} | null`;
  if (t.kind === "array") return `(${paramType(t.element)})[]`;
  return renderModuleType(t);
}

/** The producer's repository, which works on its own database. */
const repositoryOf = (agg: EnrichedAggregateIR): string =>
  openOnWork(repositoryClass(agg.name), WORK);

const PRINCIPAL_LINE = `    const currentUser = ${T.stampedBy}(${WORK}.caller).currentUser;`;

/** `predicate` over the caller.  One that reads the caller refuses an
 *  anonymous request. */
function asCaller(predicate: ExprIR): string {
  const text = renderModuleExpr(predicate, { thisName: "this", principalExpr: "currentUser" });
  return /\bcurrentUser\b/.test(text) ? `currentUser != null && (${text})` : text;
}

function admitsLines(a: PortAggregate, e: PortEmission): string[] {
  const agg = a.aggregate;
  const rows = probedRows(agg, e.ctx);
  const gate = a.gate ? asCaller(a.gate) : undefined;
  const read = (): string[] => {
    if (byIdThroughRepository(agg, !!a.existsOnly))
      return [
        `    const repo = ${repositoryOf(agg)};`,
        `    return (await repo.findManyByIds([...wanted].map((id) => ${T.Ids}.${agg.name}Id(id)))).length === wanted.size;`,
      ];
    if (e.usingMikro)
      return onOwnDatabase(e, [
        `    return (${mikroCount("db", rows, "[...wanted]", !!a.existsOnly)}) === wanted.size;`,
      ]);
    const table = `${T.schema}.${repoTableName(rows[0]!, e.ctx)}`;
    const scope = a.existsOnly
      ? undefined
      : drizzleRowsScope(rows, e.ctx, { by: `${WORK}.caller` });
    const among = `${drizzleOp("inArray")}(${table}.id, [...wanted])`;
    return onOwnDatabase(e, [
      `    const found = await db.select({ id: ${table}.id }).from(${table}).where(${scope ? `${T.and}(${among}, ${scope})` : among});`,
      `    return found.length === wanted.size;`,
    ]);
  };
  return [
    ...(a.existsOnly
      ? [
          `  /** Whether every id names a ${agg.name}.  The registry is global: a row may name an`,
          "   *  org other than the caller's. */",
        ]
      : [
          `  /** Whether every id names a ${agg.name} the caller may read.  A row out of the`,
          "   *  caller's reach and a row that does not exist answer alike. */",
        ]),
    `  async ${admitsMethod(agg)}(${WORK}: ${STORE_WORK}, ids: readonly string[]): Promise<boolean> {`,
    `    const wanted = new ${jsGlobal("Set")}(ids);`,
    "    if (wanted.size === 0) return true;",
    ...(gate ? [PRINCIPAL_LINE, `    if (!(${gate})) return false;`] : []),
    // Nobody reads a row whose scope asks who the caller is.
    ...(!a.existsOnly && rows.some((r) => readScopeUsesPrincipal(r, e.ctx))
      ? [`    if (${T.stampedBy}(${WORK}.caller).currentUser === null) return false;`]
      : []),
    ...read(),
    "  },",
  ];
}

/** The tenant of every row the variable `ids` names, whoever it belongs to; `db` is a
 *  handle on the target's database.  A row of the same table that is no `target` counts
 *  as nobody's (`undefined`), so it is refused and does not pass for a missing one. */
export function rowTenantsExpr(
  target: EnrichedAggregateIR,
  producer: EnrichedBoundedContextIR,
  ids: string,
  usingMikro: boolean,
): string {
  const rows = probedRows(target, producer).filter((a) => isTenantData(a));
  // Every type the table holds: `target` may be one of several.
  const pool = producer.aggregates;
  const named = new Set(rows.map((r) => r.name));
  const siblings = isTphConcrete(rows[0]!, pool)
    ? tphConcretesOf(rootBaseOf(rows[0]!, pool), pool).filter((a) => !named.has(a.name))
    : [];
  const field = tenantFieldName(rows[0]!);
  if (target.persistedAs === "eventLog") {
    const stream = JSON.stringify(target.name);
    if (usingMikro) {
      const row = symbolRef(tsNamed(barrel("entities"), eventRowClassOf(producer.name)));
      return `(await db.find(${row}, { streamType: ${stream}, streamId: { $in: ${ids} } }, { filters: false })).map((row) => row.${field})`;
    }
    const log = `${T.schema}.${DOMAIN_NAMES.ts.stem(producer.name)}Events`;
    return `(await db.select({ tenant: ${log}.${field} }).from(${log}).where(${T.and}(${T.eq}(${log}.streamType, ${stream}), ${T.inArray}(${log}.streamId, ${ids})))).map((row) => row.tenant)`;
  }
  const document = target.savingShape === "document";
  const held = document ? `(row.data as Record<string, unknown>).${field}` : `row.${field}`;
  if (usingMikro) {
    // Each type of a shared table has its own row class.
    const read = (r: { name: string }, answer: string): string =>
      `(await db.find(${rowClass(r.name)}, { id: { $in: ${ids} } }, { filters: false })).map((${answer === "undefined" ? "" : "row"}) => ${answer})`;
    const found = [...rows.map((r) => read(r, held)), ...siblings.map((r) => read(r, "undefined"))];
    return found.length === 1 ? found[0]! : `[${found.map((f) => `...${f}`).join(", ")}]`;
  }
  const table = `${T.schema}.${repoTableName(rows[0]!, producer)}`;
  const column = document ? "data" : field;
  if (siblings.length > 0) {
    const isNamed = [...named].map((n) => `row.kind === ${JSON.stringify(n)}`).join(" || ");
    return `(await db.select({ ${column}: ${table}.${column}, kind: ${table}.kind }).from(${table}).where(${T.inArray}(${table}.id, ${ids}))).map((row) => (${isNamed} ? ${held} : undefined))`;
  }
  return `(await db.select({ ${column}: ${table}.${column} }).from(${table}).where(${T.inArray}(${table}.id, ${ids}))).map((row) => ${held})`;
}

function rivalLines(a: PortAggregate, e: PortEmission): string[] {
  const agg = a.aggregate;
  const rows = probedRows(agg, e.ctx);
  const visible = `${T.Ids}.${rows[0]!.name}Id(id)`;
  return [
    `  /** Whether some id names a ${agg.name} of another tenant that the caller may not read,`,
    "   *  or a row of another type.  An id that names no row is neither. */",
    `  async ${rivalMethod(agg)}(${WORK}: ${STORE_WORK}, ids: readonly string[]): Promise<boolean> {`,
    ...(rows.length === 1
      ? [
          `    const found = new ${jsGlobal("Set")}((await ${repositoryOf(rows[0]!)}.findManyByIds(ids.map((id) => ${visible}))).map((row) => row.id as string));`,
        ]
      : [
          `    const found = new ${jsGlobal("Set")}<string>();`,
          ...rows.map(
            (r) =>
              `    for (const row of await ${repositoryOf(r)}.findManyByIds(ids.map((id) => ${T.Ids}.${r.name}Id(id)))) found.add(row.id as string);`,
          ),
        ]),
    "    const rest = ids.filter((id) => !found.has(id));",
    "    if (rest.length === 0) return false;",
    ...onOwnDatabase(e, [
      `    return ${rowTenantsExpr(agg, e.ctx, "rest", e.usingMikro)}.some((tenant) => tenant !== ${WORK}.caller.tenant);`,
    ]),
    "  },",
  ];
}

function rowsLines(a: ReadPortRows<EnrichedAggregateIR>, ctx: EnrichedBoundedContextIR): string[] {
  const agg = a.aggregate;
  const gate = a.gate ? asCaller(a.gate) : undefined;
  const masks = a.masks.map((m) => ({ key: hiddenKey(m), sees: asCaller(m.seenWhen) }));
  const usesCaller = [gate ?? "", ...masks.map((m) => m.sees)].some((t) =>
    /\bcurrentUser\b/.test(t),
  );
  const found = `await ${repositoryOf(agg)}.findManyByIds([...new ${jsGlobal("Set")}(ids)].map((id) => ${T.Ids}.${agg.name}Id(id)))`;
  const entry = (m: JoinedMember): string => {
    const name = m.call ? m.name : escapeTargetFieldMember("ts", m.name);
    const value = m.call ? `r.${name}.bind(r)` : `r.${name}`;
    const masked = a.masks.some((k) => maskCovers(k, m));
    return `${name}: ${masked ? `hidden.has(${JSON.stringify(hiddenKey(m))}) ? withheld : ${value}` : value}`;
  };
  const members = [
    ...a.members.map(entry),
    ...(a.concretes ? [`${CONCRETE}: ${concreteName(agg, ctx, "r")}`] : []),
  ];
  return [
    `  /** The ${agg.name} rows of \`ids\` the caller may read, by id, with the members the`,
    masks.length > 0
      ? "   *  readers use.  `hidden` names the ones a mask withholds from this caller. */"
      : "   *  readers use. */",
    `  async ${rowsMethod(agg.name)}(${WORK}: ${STORE_WORK}, ids: readonly string[]) {`,
    ...(usesCaller ? [PRINCIPAL_LINE] : []),
    `    const found = ${gate ? `${gate} ? ${found} : []` : found};`,
    ...(masks.length > 0 ? ["    const hidden = new Set<string>();"] : []),
    ...masks.map((m) => `    if (!(${m.sees})) hidden.add(${JSON.stringify(m.key)});`),
    `    const rows = new ${jsGlobal("Map")}(found.map((r) => [r.id as string, { ${members.join(", ")} }]));`,
    masks.length > 0
      ? "    return { rows, hidden: hidden as ReadonlySet<string> };"
      : "    return { rows };",
    "  },",
  ];
}

function sourceLines(s: PortSourceRead, e: PortEmission): string[] {
  const text = [...s.setup, `    return await ${s.query};`];
  const usesCaller = text.some((l) => /\bcurrentUser\b/.test(l));
  return [
    s.method
      ? `  /** The rows projection ${s.projection} reads. */`
      : `  /** The rows projection ${s.projection} aggregates, computed in this database. */`,
    `  async ${s.method ?? sourceMethod(s.projection)}(${[`${WORK}: ${STORE_WORK}`, ...s.params.map((p) => `${p.name}: ${paramType(p.type)}`)].join(", ")}) {`,
    ...(usesCaller ? [`    const currentUser = ${T.userOf}(${WORK}.caller);`] : []),
    // A repository works on its own database by itself.
    ...(s.method ? text : onOwnDatabase(e, text)),
    "  },",
  ];
}
