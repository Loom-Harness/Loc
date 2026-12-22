// `<context>/read-port.ts` — the read port of a context whose rows a context
// of another database of the same deployable reads (`src/ir/plan/read-port.ts`).
//
// The port lives in the producer's folder and always runs on the producer's
// own connection (`databaseHandle`), whatever handle the caller holds: a caller
// inside a transaction holds one of ITS database, which cannot read these rows.
// The producer's by-id read gate and its read scope are applied here, as the
// ambient caller, so a reader passes ids and holds nothing else of the producer.

import type { ReadPort, ReadPortAggregate } from "../../../ir/plan/read-port.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { ref as symbolRef } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { drizzleImportLine, stripStringLiterals } from "../drizzle-imports.js";
import { barrel, contextModules, repositoryModule } from "../layout.js";
import { renderTsExpr } from "../render-expr.js";
import { drizzleScopeCall, repoTableName, scopeImportLine } from "../repository-find-predicate.js";
import { T } from "../ts-symbols.js";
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

/** The port's "may the caller read every one of these rows" method. */
export function admitsMethod(aggregate: string): string {
  return `admits${aggregate}`;
}

type PortAggregate = ReadPortAggregate<EnrichedAggregateIR>;

/** The text of `port`'s module.  `database` is the producer's own database;
 *  `inProcess` says an aggregate's reads evaluate its scope in its repository
 *  (event-sourced, `shape: document`), so the port reads through that. */
export function renderReadPort(
  port: ReadPort<EnrichedBoundedContextIR>,
  database: string,
  usingMikro: boolean,
  inProcess: (agg: EnrichedAggregateIR) => boolean,
): string {
  const ctx = port.context;
  const methods = port.admits.flatMap((a) => admitsLines(a, ctx, database, usingMikro, inProcess));
  const body = lines(
    `/** What a context of another database reads of ${ctx.name}. */`,
    `export const ${readPortName(ctx.name)} = {`,
    ...methods,
    "};",
  );
  const scan = stripStringLiterals(body);
  const rows = port.admits
    .map((a) => rowClassOf(a.aggregate.name))
    .filter((cls) => new RegExp(`\\b${cls}\\b`).test(scan));
  const repositories = port.admits
    .map((a) => a.aggregate.name)
    .filter((name) => new RegExp(`\\bnew ${name}Repository\\(`).test(scan));
  return `${lines(
    `// Auto-generated.  The read port of ${ctx.name}: the one way a context of another`,
    "// database of this deployable reads its rows.  Every read runs on this context's",
    "// own database, as the caller, under this context's read gate and row scope.",
    usingMikro
      ? rows.length > 0 && `import { ${rows.join(", ")} } from "${barrel("entities")}";`
      : /\bschema\./.test(scan) && `import * as schema from "${barrel("schema")}";`,
    !usingMikro && drizzleImportLine(body),
    !usingMikro &&
      scopeImportLine(
        port.admits.map((a) => a.aggregate),
        scan,
      ),
    ...repositories.map((name) => `import { ${name}Repository } from "${repositoryModule(name)}";`),
    "",
    body,
  )}\n`;
}

/** The producer's read gate, as the ambient caller. */
function gateText(a: PortAggregate): string | undefined {
  return a.gate
    ? renderTsExpr(a.gate, {
        thisName: "this",
        principalExpr: `${T.requireCurrentUser}()`,
      })
    : undefined;
}

function admitsLines(
  a: PortAggregate,
  ctx: EnrichedBoundedContextIR,
  database: string,
  usingMikro: boolean,
  inProcess: (agg: EnrichedAggregateIR) => boolean,
): string[] {
  const agg = a.aggregate;
  const gate = gateText(a);
  const handle = `${T.databaseHandle}(${JSON.stringify(database)})`;
  const read = (): string[] => {
    if (inProcess(agg))
      return [
        `    const repo = new ${agg.name}Repository(${handle}, ${T.NoopDomainEventDispatcher});`,
        `    return (await repo.findManyByIds([...wanted].map((id) => ${T.Ids}.${agg.name}Id(id)))).length === wanted.size;`,
      ];
    if (usingMikro)
      return [
        `    const em = ${handle}.fork({ keepTransactionContext: true });`,
        `    return (await em.count(${rowClassOf(agg.name)}, { id: { $in: [...wanted] } })) === wanted.size;`,
      ];
    const table = `schema.${repoTableName(agg, ctx)}`;
    const scope = drizzleScopeCall(agg, ctx);
    const among = `inArray(${table}.id, [...wanted])`;
    return [
      `    const found = await ${handle}.select({ id: ${table}.id }).from(${table}).where(${scope ? `and(${among}, ${scope})` : among});`,
      `    return found.length === wanted.size;`,
    ];
  };
  return [
    `  /** Whether every id names a ${agg.name} the caller may read.  A row out of the`,
    "   *  caller's reach and a row that does not exist answer alike. */",
    `  async ${admitsMethod(agg.name)}(ids: readonly string[]): Promise<boolean> {`,
    "    const wanted = new Set(ids);",
    "    if (wanted.size === 0) return true;",
    ...(gate ? [`    if (!(${gate})) return false;`] : []),
    ...read(),
    "  },",
  ];
}
