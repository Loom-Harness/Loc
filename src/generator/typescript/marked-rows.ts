// The rows of an aggregate as its repository hands them out and takes them back:
// the types of the gates module (`gates-builder.ts`), spelled for a store.
//
//   async getById(id): Promise<LoadedOrder>       every load
//   async save(row: ChangedOrder)                 what an act returned: updates only
//   async insert(row: NewOrder)                   what the create returned: inserts
//                                                 only, and answers the stored row
//   async saveAll(rows: ChangedOrder[])           several, written in id order; where a
//                                                 handler does (`save-order.ts`)
//   async remove(row: RemovedOrder)               what the destroy returned
//
// A store holds the class instance behind each of them, and is the one place that
// writes it.

import { savesAsRead } from "../../ir/plan/list-judged.js";
import { writesTogether } from "../../ir/plan/save-order.js";
import { asksWriteRules } from "../../ir/plan/tenant-writes.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import {
  hasSavePreconditions,
  refusesAlways,
  savePreconditionTokenField,
} from "../../ir/util/save-preconditions.js";
import { tenantField } from "../../ir/util/tenant-field.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { gateNames, tenantArgs } from "./gates-builder.js";
import { keptAs } from "./kept-as.js";
import { aggregateGatesModule } from "./layout.js";
import { openOnWork } from "./open-repository.js";
import { domainClassType } from "./render-module-expr.js";
import { deletesByRowVersion } from "./repository-guarded-write.js";
import { EXPECTED_PARAM, expectedParam } from "./save-precondition-repo.js";
import { tenantOfDelete } from "./stored-row.js";
import { T } from "./ts-symbols.js";

const rowType = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  kind: "loaded" | "changed" | "fresh" | "removed",
): string => refType(tsNamed(aggregateGatesModule(agg.name), gateNames(agg, ctx)[kind]));

/** The type of a row a load answers. */
export const storedRowType = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): string =>
  rowType(agg, ctx, "loaded");

/** The row types the port of a repository tells apart. */
export type PortRowTypes = Readonly<Record<"loaded" | "changed" | "fresh" | "removed", string>>;
export const portRowTypes = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): PortRowTypes => ({
  loaded: rowType(agg, ctx, "loaded"),
  changed: rowType(agg, ctx, "changed"),
  fresh: rowType(agg, ctx, "fresh"),
  removed: rowType(agg, ctx, "removed"),
});

/** `expr`, an instance built from a stored row, marked as loaded on `work`: outside its
 *  entry no act takes it. */
export const markLoaded = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  expr: string,
  work = "this.#work",
): string =>
  `${T.asLoaded}(${work}, ${expr}${tenantArgs(agg, ctx)}) as unknown as ${storedRowType(agg, ctx)}`;

/** The answer of `getById`, which has asked the write rules about the row it `found`. */
export const markAdmitted = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): string =>
  asksWriteRules(agg, ctx) ? `    return ${T.admitted}(this.#work, found);` : "    return found;";

/** `save`, `insert`, `saveAll` where a handler writes several rows together, and the
 *  head of the private write they share: `aggregate` is the instance the body writes, and
 *  `isNew` whether the row is not stored yet.  A row no gated function made what the
 *  method takes is refused before anything is read; where every update is refused, the
 *  write itself refuses it by its declared error. */
export function saveOpening(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  /** The extra parameter of `save`, with its leading comma. */
  params = "",
  /** The body asks whether the row is new. */
  asksNew = true,
): string {
  const passed = params.match(/^, (\w+)/)?.[1];
  const update = `this.#write(row as unknown as ${domainClassType(agg)}${asksNew ? ", false" : ""}${passed ? `, ${passed}` : ""})`;
  return [
    `  async save(row: ${rowType(agg, ctx, "changed")}${params}): Promise<void> {`,
    ...(refusesAlways(agg, "update")
      ? []
      : [
          `    if (!${T.assertPassed}(this.#work, row, "changed", ${JSON.stringify(agg.name)})) return;`,
        ]),
    refusesAlways(agg, "update") ? `    await ${update};` : `    await ${T.saved}(row, ${update});`,
    `  }`,
    "",
    `  async insert(row: ${rowType(agg, ctx, "fresh")}): Promise<${storedRowType(agg, ctx)}> {`,
    `    ${T.assertPassed}(this.#work, row, "new", ${JSON.stringify(agg.name)});`,
    `    await ${T.stored}(row, this.#write(row as unknown as ${domainClassType(agg)}${asksNew ? ", true" : ""}));`,
    `    return row as unknown as ${storedRowType(agg, ctx)};`,
    `  }`,
    "",
    ...(writesTogether(ctx, agg.name)
      ? [
          `  /** Store changed rows in the order of their ids, so that two requests changing the`,
          `   *  same rows wait for each other instead of deadlocking.  Their events go out in the`,
          `   *  order given.  An \`undefined\` is skipped. */`,
          `  async saveAll(rows: readonly (${rowType(agg, ctx, "changed")} | undefined)[]): Promise<void> {`,
          `    await this.#work.inIdOrder(rows, (work, row) => ${openOnWork(`${agg.name}Repository`)}.save(row));`,
          `  }`,
          "",
        ]
      : []),
    asksNew
      ? "  /** Inserts a new row, updates a stored one. */"
      : "  /** Writes the row, new or stored. */",
    `  async #write(aggregate: ${domainClassType(agg)}${asksNew ? ", isNew: boolean" : ""}${params}): Promise<void> {`,
  ].join("\n");
}

/** `remove`, for an aggregate with a destroy.  A row-versioned one is removed at the
 *  version the caller names, else at the row's own. */
export function removeMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  /** An awaited expression over the `work` of the removal: the version the stored root has
   *  now, locked.  Absent for an event-sourced one. */
  version = "",
): string | null {
  if (!canonicalDestroy(agg)) return null;
  const [param, expected] = hasSavePreconditions(agg)
    ? [expectedParam(agg), savePreconditionTokenField(agg) ? `, ${EXPECTED_PARAM}` : ""]
    : deletesByRowVersion(agg)
      ? [`, ${EXPECTED_PARAM}?: number`, `, ${EXPECTED_PARAM} ?? row.${ROW_VERSION_FIELD}`]
      : ["", ""];
  const args = `row.id${tenantOfDelete(agg, ctx).arg}${expected}`;
  return [
    `  async remove(row: ${rowType(agg, ctx, "removed")}${param}): Promise<void> {`,
    `    ${T.assertPassed}(this.#work, row, "removed", ${JSON.stringify(agg.name)});`,
    ...(savesAsRead(agg)
      ? [
          `    await ${T.removed}(row, this.#work.join(async (work) => {`,
          `      await ${T.removeAsRead}(work, ${keptAs(agg, ctx)}, row, async () => ${version});`,
          `      await ${openOnWork(`${agg.name}Repository`)}.#delete(${args});`,
          `    }));`,
        ]
      : [`    await ${T.removed}(row, this.#delete(${args}));`]),
    `  }`,
  ].join("\n");
}

/** `insertAll` of the audit store, for the entries the app itself writes (an observer's,
 *  the record of an override): one INSERT, each entry for the tenant whose row it is
 *  about.  `write` is the store call, over `ROWS`, and `row` one row of it, over `entry`.
 *  Empty for every other aggregate. */
export function insertAllMember(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  write: string,
  row: string,
): string[] {
  if (agg.name !== AUDIT_ENTRY_AGGREGATE) return [];
  const tenanted = tenantField(agg) !== undefined;
  const fresh = rowType(agg, ctx, "fresh");
  const entry = (r: string): string => `(${r} as unknown as ${domainClassType(agg)})`;
  return [
    "",
    `  /** @internal Entries the app itself writes, in one INSERT.  An entry is written once, so`,
    `   *  none is looked up${tenanted ? "; its tenant is the one whose row it is about" : ""}. */`,
    `  async insertAll(rows: readonly { row: ${fresh}${tenanted ? "; tenant: string | null" : ""} }[]): Promise<void> {`,
    "    if (rows.length === 0) return;",
    `    const entries = rows.map(({ row${tenanted ? ", tenant" : ""} }) => ${entry("row")}${tenanted ? "._heldBy(tenant)" : ""});`,
    `    await ${write.replace("ROWS", `entries.map((entry) => (${row}))`)};`,
    "    for (const entry of entries) {",
    `      ${renderHonoStoreLogCall("repositorySave", `aggregate: ${JSON.stringify(agg.name)}, id: entry.id as string`, T.requestLog)}`,
    "    }",
    "  }",
  ];
}
