import type {
  EnrichedBoundedContextIR,
  ExprIR,
  SeedRowIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, plural, upperFirst } from "../../../util/naming.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { javaRef } from "../../_imports/java.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import {
  type Entry,
  groupByDataset,
  type SeederAggregate,
  seederAggregates,
  usedAggregates,
} from "../../_persistence/seed-datasets.js";
import { renderSeedRowInsert } from "../../sql-pg.js";
import { javaCalendarDateParse } from "../codec-spelling.js";
import { renderJavaExpr } from "../render-expr.js";
import { configPkg, projectTypesImport } from "../layout.js";

const INSTANT = javaRef("java.time", "Instant");

// ---------------------------------------------------------------------------
// First-boot database seeding (database-seeding.md) — one
// `<Ctx>SeedRunner` ApplicationRunner per context with `seed` blocks.
//
// Per D-SEED-PATH the default path is **through the domain `create`**:
// each row becomes `<agg>Repository.save(<Agg>.create(…))`, so the
// aggregate's invariants run.  Java's `create(...)` factory takes every
// create-input field positionally (unlike .NET's required-only), so a
// row's args are ordered by `forCreateInput` with omitted fields → null.
//
// Per D-SEED-IDEMPOTENCY a `_seed` marker table holds one row per
// applied dataset (ship-once); `default` always runs, others opt in via
// the SEED_DATA env var.  `raw` rows bypass the domain and emit the
// shared cross-backend INSERT (schema-qualified — java tables live in
// per-module schemas, not the search_path).
// ---------------------------------------------------------------------------

export interface SeedCtx {
  basePkg: string;
  /** Package the runner lands in (infrastructure.persistence). */
  pkg: string;
  entityPkgOf: (aggName: string) => string;
  repoPkgOf: (aggName: string) => string;
  /** Migration schema per aggregate — qualifies raw INSERTs. */
  schemaOf: (aggName: string) => string | undefined;
}

export function renderJavaSeedRunner(ctx: EnrichedBoundedContextIR, sctx: SeedCtx): string | null {
  const datasets = groupByDataset(ctx);
  if (datasets.length === 0) return null;
  // The shared seeder model (M-T6.52): which aggregates are seedable, and
  // each one's ordered create-call parameters — the aggregate's full
  // create-input set for a state aggregate, or the event-sourced `create`
  // action's OWN declared params for an event-sourced one.  `renderArgs`
  // used to build every call from `createInputFields(agg)` regardless
  // of shape — on an event-sourced aggregate that is a param-count/name
  // mismatch against the `create` factory's OWN params
  // (`Account.create("seeded-alice", null)` against `create(String owner)`,
  // javac "cannot be applied") — this is what fixes it.
  const aggByName = seederAggregates(ctx);

  const fnBlocks: string[] = [];
  const callLines: string[] = [];
  for (const ds of datasets) {
    const entries = ds.entries.filter((e) => aggByName.has(e.row.aggregate));
    if (entries.length === 0) continue;
    fnBlocks.push(...renderDatasetFn(ds.name, ds.marker, ds.ident, entries, aggByName, sctx));
    callLines.push(`        seed${upperFirst(ds.ident)}(requested);`);
  }
  if (callLines.length === 0) return null;

  const repoFields = usedAggregates(datasets, new Set(aggByName.keys()));
  const repoType = (a: string): string => javaRef(sctx.repoPkgOf(a), `${a}Repository`);
  const ctorParams = [
    "JdbcTemplate jdbc",
    ...repoFields.map((a) => `${repoType(a)} ${repoField(a)}`),
  ].join(", ");
  return lines(
    `package ${sctx.pkg};`,
    ``,
    `import java.util.HashSet;`,
    `import java.util.Set;`,
    ``,
    `import org.springframework.boot.ApplicationArguments;`,
    `import org.springframework.boot.ApplicationRunner;`,
    `import org.springframework.jdbc.core.JdbcTemplate;`,
    `import org.springframework.stereotype.Component;`,
    ``,
    projectTypesImport(sctx.basePkg),
    projectTypesImport(sctx.basePkg),
    projectTypesImport(sctx.basePkg),
    `import ${configPkg(sctx.basePkg)}.CatalogLog;`,
    ``,
    `/** First-boot seed data (database-seeding.md).  Ship-once per dataset`,
    ` *  via the ${RUNTIME_TABLES.seed} marker; re-runs are no-ops.`,
    ` *  \`default\` always runs; other datasets opt in via ${RUNTIME_ENV.seed}. */`,
    `@Component`,
    `public class ${ctx.name}SeedRunner implements ApplicationRunner {`,
    `    private final JdbcTemplate jdbc;`,
    ...repoFields.map((a) => `    private final ${repoType(a)} ${repoField(a)};`),
    ``,
    `    public ${ctx.name}SeedRunner(${ctorParams}) {`,
    `        this.jdbc = jdbc;`,
    ...repoFields.map((a) => `        this.${repoField(a)} = ${repoField(a)};`),
    `    }`,
    ``,
    `    @Override`,
    `    public void run(ApplicationArguments args) {`,
    `        jdbc.execute("CREATE TABLE IF NOT EXISTS \\"${RUNTIME_TABLES.seed}\\" (\\"dataset\\" text PRIMARY KEY, \\"applied_at\\" timestamptz NOT NULL DEFAULT now())");`,
    `        var requested = new HashSet<String>();`,
    `        for (var part : System.getenv().getOrDefault("${RUNTIME_ENV.seed}", "").split(",")) {`,
    `            if (!part.isBlank()) requested.add(part.trim());`,
    `        }`,
    ...callLines,
    `    }`,
    ``,
    ...fnBlocks,
    `    private boolean datasetEnabled(String dataset, Set<String> requested) {`,
    `        return "default".equals(dataset) || requested.contains(dataset);`,
    `    }`,
    ``,
    `    private boolean alreadySeeded(String dataset) {`,
    `        var found = jdbc.queryForList("SELECT 1 FROM \\"${RUNTIME_TABLES.seed}\\" WHERE \\"dataset\\" = ? OR \\"dataset\\" = split_part(?, '/', 2)", Integer.class, dataset, dataset);`,
    `        return !found.isEmpty();`,
    `    }`,
    ``,
    `    private void markSeeded(String dataset) {`,
    `        jdbc.update("INSERT INTO \\"${RUNTIME_TABLES.seed}\\" (\\"dataset\\") VALUES (?)", dataset);`,
    `    }`,
    `}`,
    ``,
  );
}

function renderDatasetFn(
  dataset: string,
  marker: string,
  ident: string,
  entries: Entry[],
  aggByName: Map<string, SeederAggregate>,
  sctx: SeedCtx,
): string[] {
  const rowLines = entries.map((e) => {
    if (e.raw) {
      const sql = renderSeedRowInsert(e.table, e.row.fields, sctx.schemaOf(e.row.aggregate));
      return `        jdbc.execute(${JSON.stringify(sql)});`;
    }
    const agg = aggByName.get(e.row.aggregate)!;
    const entity = javaRef(sctx.entityPkgOf(e.row.aggregate), e.row.aggregate);
    return `        ${repoField(e.row.aggregate)}.save(${entity}.create(${renderArgs(e.row, agg)}));`;
  });
  return [
    `    private void seed${upperFirst(ident)}(Set<String> requested) {`,
    `        if (!datasetEnabled(${JSON.stringify(dataset)}, requested)) return;`,
    `        if (alreadySeeded(${JSON.stringify(marker)})) return;`,
    ...rowLines,
    `        markSeeded(${JSON.stringify(marker)});`,
    `        CatalogLog.event(${javaLogEvent("seedApplied")}, "dataset", ${JSON.stringify(dataset)});`,
    `    }`,
    ``,
  ];
}

/** Positional `create(…)` args, over the shared seeder model's ordered
 *  `createParams` (M-T6.52) — the aggregate's full create-input set for a
 *  state aggregate, or the event-sourced `create` action's OWN declared
 *  params for an event-sourced one.  Java's factory takes every one of
 *  THOSE positionally; rows omit trailing/middle params → null.  This used
 *  to always read `createInputFields(agg)` — every declared FIELD —
 *  which on an event-sourced aggregate is a different, usually longer, list
 *  than the `create` factory's own params: `Account.create("seeded-alice",
 *  null)` positionally against `create(String owner)` (javac "cannot be
 *  applied", the wrong-arg-count half of M-T6.52). */
function renderArgs(row: SeedRowIR, agg: SeederAggregate): string {
  const byName = new Map(row.fields.map((f) => [f.name, f.value]));
  return agg.createParams
    .map((p) => {
      const v = byName.get(p.name);
      if (!v) return "null";
      return renderSeedValue(v, p.type);
    })
    .join(", ");
}

/** A provided seed value, coerced where the DSL literal and the Java type
 *  diverge: a STRING literal for a `datetime` field parses to an `Instant`
 *  (the factory takes `Instant`, not the wire string). */
function renderSeedValue(value: ExprIR, fieldType: TypeIR): string {
  let t = fieldType;
  while (t.kind === "optional") t = t.inner;
  if (t.kind === "primitive" && t.name === "datetime" && value.kind === "literal") {
    return `${INSTANT}.parse(${renderJavaExpr(value)})`;
  }
  if (t.kind === "primitive" && t.name === "date" && value.kind === "literal") {
    return javaCalendarDateParse(renderJavaExpr(value));
  }
  return renderJavaExpr(value);
}

function repoField(agg: string): string {
  return `${lowerFirst(plural(agg))}Repository`;
}
