// `<context>/read-port.store.ts` — the read port of a context whose rows a context
// of another database of the same deployable reads (`src/ir/plan/read-port.ts`).
//
// The port lives in the producer's folder and always runs on the producer's
// own connection (`databaseHandle`), whatever handle the caller holds: a caller
// inside a transaction holds one of ITS database, which cannot read these rows.
// The producer's by-id read gate, its read scope and its masks are applied here,
// as the ambient caller, so a reader passes ids and holds nothing else of the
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
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { escapeTargetFieldMember } from "../../../util/target-identifiers.js";
import { ref as symbolRef } from "../../_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { drizzleImportLine, stripStringLiterals } from "../drizzle-imports.js";
import { barrel, contextModules, repositoryModule } from "../layout.js";
import { renderTsExpr, renderTsType } from "../render-expr.js";
import { drizzleScopeCall, repoTableName, scopeImportLine } from "../repository-find-predicate.js";
import { T, TT } from "../ts-symbols.js";
import { rowClassOf } from "./mikroorm-entities.js";

const N = DOMAIN_NAMES.ts;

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

/** The port's "these rows, by id, as the caller sees them" method. */
export function rowsMethod(aggregate: string): string {
  return `${lowerFirst(aggregate)}ByIds`;
}

/** The key a withheld member is listed under in a by-ids answer. */
export function hiddenKey(m: { name: string; call?: boolean }): string {
  return m.call ? `${m.name}()` : m.name;
}

/** The query of a projection of another context whose `from` aggregates this
 *  context's rows: the statement the projection reader would run itself on one
 *  database. */
export interface PortSourceRead {
  projection: string;
  params: readonly { name: string; type: TypeIR }[];
  /** Statements ahead of `query`; `db` is the producer's handle. */
  setup: readonly string[];
  query: string;
}

/** The port's method running projection `projection`'s `from` query. */
export function sourceMethod(projection: string): string {
  return `${N.stem(projection)}Source`;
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
    ...port.admits.flatMap((a) => admitsLines(a, e)),
    ...port.rows.flatMap((a) => rowsLines(a, e)),
    ...queries.flatMap((s) => sourceLines(s, e)),
    "};",
  );
  const scan = stripStringLiterals(body);
  return `${lines(
    `// Auto-generated.  The read port of ${ctx.name}: the one way a context of another`,
    "// database of this deployable reads its rows.  Every read runs on this context's",
    "// own database, as the caller, under this context's read gate, row scope and masks.",
    !e.usingMikro && drizzleImportLine(body),
    !e.usingMikro && scopeImportLine(ctx.aggregates, scan),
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

const handleOf = (e: PortEmission): string => `${T.databaseHandle}(${JSON.stringify(e.database)})`;

/** Aggregate `name`'s repository and MikroORM row classes, as importable symbols
 *  of the producer's own folder. */
export const repositoryClass = (name: string): string =>
  symbolRef(tsNamed(repositoryModule(name), `${name}Repository`));
const rowClass = (name: string): string => symbolRef(tsNamed(barrel("entities"), rowClassOf(name)));
const RAW = symbolRef(tsNamed("@mikro-orm/core", "raw"));

/** A source parameter's type; an enum is named through its import. */
function paramType(t: TypeIR): string {
  if (t.kind === "optional") return `${paramType(t.inner)} | null`;
  if (t.kind === "array") return `(${paramType(t.element)})[]`;
  return t.kind === "enum" ? refType(tsNamed(barrel("value-objects"), t.name)) : renderTsType(t);
}

/** The producer's repository on its own database.  A read raises no event, so
 *  the repository gets the dispatcher that drops them. */
const repositoryOf = (agg: EnrichedAggregateIR, e: PortEmission): string =>
  `new ${repositoryClass(agg.name)}(${handleOf(e)}, ${T.NoopDomainEventDispatcher})`;

const PRINCIPAL_LINE = `    const currentUser = ${T.requestContext}()?.currentUser as ${TT.User} | null | undefined;`;

/** `predicate` over the ambient caller.  One that reads the caller refuses an
 *  anonymous request. */
function asCaller(predicate: ExprIR): string {
  const text = renderTsExpr(predicate, { thisName: "this", principalExpr: "currentUser" });
  return /\bcurrentUser\b/.test(text) ? `currentUser != null && (${text})` : text;
}

function admitsLines(a: PortAggregate, e: PortEmission): string[] {
  const agg = a.aggregate;
  const gate = a.gate ? asCaller(a.gate) : undefined;
  const read = (): string[] => {
    if (byIdThroughRepository(agg, !!a.existsOnly))
      return [
        `    const repo = ${repositoryOf(agg, e)};`,
        `    return (await repo.findManyByIds([...wanted].map((id) => ${T.Ids}.${agg.name}Id(id)))).length === wanted.size;`,
      ];
    if (e.usingMikro)
      return [
        `    const em = ${handleOf(e)}.fork({ keepTransactionContext: true });`,
        `    return (await em.count(${rowClass(agg.name)}, { id: { $in: [...wanted] } }${a.existsOnly ? ", { filters: false }" : ""})) === wanted.size;`,
      ];
    const table = `${T.schema}.${repoTableName(agg, e.ctx)}`;
    const scope = a.existsOnly ? undefined : drizzleScopeCall(agg, e.ctx);
    const among = `inArray(${table}.id, [...wanted])`;
    return [
      `    const found = await ${handleOf(e)}.select({ id: ${table}.id }).from(${table}).where(${scope ? `and(${among}, ${scope})` : among});`,
      `    return found.length === wanted.size;`,
    ];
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
    `  async ${admitsMethod(agg)}(ids: readonly string[]): Promise<boolean> {`,
    `    const wanted = new ${jsGlobal("Set")}(ids);`,
    "    if (wanted.size === 0) return true;",
    ...(gate ? [PRINCIPAL_LINE, `    if (!(${gate})) return false;`] : []),
    ...read(),
    "  },",
  ];
}

function rowsLines(a: ReadPortRows<EnrichedAggregateIR>, e: PortEmission): string[] {
  const agg = a.aggregate;
  const gate = a.gate ? asCaller(a.gate) : undefined;
  const masks = a.masks.map((m) => ({ key: hiddenKey(m), sees: asCaller(m.maskUnless) }));
  const usesCaller = [gate ?? "", ...masks.map((m) => m.sees)].some((t) =>
    /\bcurrentUser\b/.test(t),
  );
  const found = `await ${repositoryOf(agg, e)}.findManyByIds([...new ${jsGlobal("Set")}(ids)].map((id) => ${T.Ids}.${agg.name}Id(id)))`;
  const entry = (m: JoinedMember): string => {
    const name = m.call ? m.name : escapeTargetFieldMember("ts", m.name);
    const value = m.call ? `r.${name}.bind(r)` : `r.${name}`;
    const masked = a.masks.some((k) => maskCovers(k, m));
    return `${name}: ${masked ? `hidden.has(${JSON.stringify(hiddenKey(m))}) ? withheld : ${value}` : value}`;
  };
  return [
    `  /** The ${agg.name} rows of \`ids\` the caller may read, by id, with the members the`,
    masks.length > 0
      ? "   *  readers use.  `hidden` names the ones a mask withholds from this caller. */"
      : "   *  readers use. */",
    `  async ${rowsMethod(agg.name)}(ids: readonly string[]) {`,
    ...(usesCaller ? [PRINCIPAL_LINE] : []),
    `    const found = ${gate ? `${gate} ? ${found} : []` : found};`,
    ...(masks.length > 0 ? ["    const hidden = new Set<string>();"] : []),
    ...masks.map((m) => `    if (!(${m.sees})) hidden.add(${JSON.stringify(m.key)});`),
    `    const rows = new ${jsGlobal("Map")}(found.map((r) => [r.id as string, { ${a.members.map(entry).join(", ")} }]));`,
    masks.length > 0
      ? "    return { rows, hidden: hidden as ReadonlySet<string> };"
      : "    return { rows };",
    "  },",
  ];
}

/** `name` where a statement spells it bare: not a member, and not inside a symbol
 *  marker already. */
const bare = (name: string): RegExp => new RegExp(`(?<![\\uE000-\\uF8FF\\w."])${name}`, "g");

function sourceLines(s: PortSourceRead, e: PortEmission): string[] {
  // The statement arrives with these names spelled bare, as the projection reader
  // of a one-database deployable writes them; each becomes its import.
  const bound: [RegExp, string][] = [
    [bare("requireCurrentUser\\("), `${T.requireCurrentUser}(`],
    [bare("schema\\."), `${T.schema}.`],
    [bare("raw\\("), `${RAW}(`],
    ...e.ctx.aggregates.map((a): [RegExp, string] => [
      bare(`${rowClassOf(a.name)}\\b`),
      rowClass(a.name),
    ]),
  ];
  const text = [...s.setup, `    return await ${s.query};`].map((l) =>
    bound.reduce((acc, [name, symbol]) => acc.replace(name, () => symbol), l),
  );
  const usesCaller = text.some((l) => /\bcurrentUser\b/.test(l));
  return [
    `  /** The rows projection ${s.projection} aggregates, computed in this database. */`,
    `  async ${sourceMethod(s.projection)}(${s.params.map((p) => `${p.name}: ${paramType(p.type)}`).join(", ")}) {`,
    ...(usesCaller ? [`    const currentUser = ${T.requireCurrentUser}();`] : []),
    `    const db = ${handleOf(e)};`,
    ...text,
    "  },",
  ];
}
