// -------------------------------------------------------------------------
// Tiny helpers shared by all four shape repositories (relational /
// embedded / document / event-sourced): the `raw(...)` fragment detector,
// the tenant-scoped `maskUserImport` line, and the repository-method
// parameter-type renderer.  Split out of mikroorm.ts by packet 2.6
// (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import type { ReadOrderTerm } from "../../../ir/enrich/read-scope.js";
import { clientSortTieBreak, singleReadOrder } from "../../../ir/plan/index.js";
import type { AggregateIR, FindIR } from "../../../ir/types/loom-ir.js";
import { type ColumnField, columnOf, valueColumn } from "../../../ir/util/column-name.js";
import { tenantField } from "../../../ir/util/tenant-field.js";
import { builtinDescriptor, runtimeTableStore } from "../../../util/builtin-aggregates.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { barrel } from "../layout.js";
import { T } from "../ts-symbols.js";

/** A Row entity class, as a reference: a repository that also names a model
 *  type of that name imports the entity under an alias. */
export const rowRef = (cls: string): string => ref(tsNamed(barrel("entities"), cls));

/** The aggregate whose Row a raw fragment reads. */
export type RowOwner = Pick<AggregateIR, "name" | "builtin" | "fields" | "capabilities">;

/** The table column behind property `field` of `owner`'s Row.  A `raw()`
 *  fragment is past MikroORM's mapping layer, so it names the column itself,
 *  and a built-in aggregate's column is its descriptor's (`DeadLetter.error` is
 *  `last_error`), not the one an authored field gets.  `owner` is absent for a
 *  read-model Row (a workflow's state, a folded projection). */
export function rowColumnName(owner: RowOwner | undefined, field: ColumnField): string {
  return builtinColumn(owner, field.name) ?? columnOf(field);
}

/** `rowColumnName` of a text or enum property, which a query sorts by. */
function sortedColumnName(owner: RowOwner, name: string): string {
  return builtinColumn(owner, name) ?? valueColumn(name);
}

function builtinColumn(owner: RowOwner | undefined, name: string): string | undefined {
  if (!owner?.builtin) return undefined;
  const field = builtinDescriptor(owner.name).fields.find((f) => f.name === name);
  if (field) return field.column;
  return tenantField(owner)?.name === name
    ? runtimeTableStore(owner.name)?.tenantColumn
    : undefined;
}

/** `orderBy: { col: "asc", … }` — an `em.find` option over the row's own
 *  columns. */
export function mikroOrderBy(
  owner: RowOwner,
  terms: readonly ReadOrderTerm[],
  codePoint: ReadonlySet<string> = new Set(),
): string {
  // MikroORM refuses a raw key beside field keys in one object, so a collated
  // order is the array form, one term per object (order preserved).
  if (terms.some((t) => codePoint.has(t.field))) {
    return `orderBy: [${mikroOrderTerms(owner, terms, codePoint)}]`;
  }
  return `orderBy: { ${terms.map((t) => `${t.field}: "${t.direction}"`).join(", ")} }`;
}

/** The `orderBy` array entries of `terms`, one single-key map per term; a text
 *  or enum column sorts by code point (`COLLATE "C"`, the one sort order —
 *  `src/ir/plan/sort-order.ts`), through a `raw()` key. */
export function mikroOrderTerms(
  owner: RowOwner,
  terms: readonly ReadOrderTerm[],
  codePoint: ReadonlySet<string> = new Set(),
): string {
  return terms
    .map((t) =>
      codePoint.has(t.field)
        ? `{ [${T.raw}(${JSON.stringify(`${sortedColumnName(owner, t.field)} collate "C"`)})]: "${t.direction}" }`
        : `{ ${t.field}: "${t.direction}" }`,
    )
    .join(", ");
}

/** The leading `orderBy` entry of a page sorted by the caller's `?sort=` key
 *  (`sortField`, already whitelisted) in `dir`: a text or enum column
 *  (`codePoint`) collates by code point through a `raw()` key, the rest sort
 *  by field.  The column map is a literal so a collated key needs no runtime
 *  casing. */
export function mikroClientSortEntry(
  owner: RowOwner,
  sortField: string,
  fields: readonly string[],
  codePoint: ReadonlySet<string>,
): string {
  const dir = `dir === "desc" ? "desc" : "asc"`;
  const collated = fields.filter((f) => codePoint.has(f));
  if (collated.length === 0) return `{ [${sortField}]: ${dir} }`;
  const columns = collated
    .map((f) => `${JSON.stringify(f)}: ${JSON.stringify(sortedColumnName(owner, f))}`)
    .join(", ");
  return `(((c: Record<string, string>) => Object.hasOwn(c, ${sortField}) ? { [${T.raw}(\`\${c[${sortField}]} collate "C"\`)]: ${dir} } : { [${sortField}]: ${dir} })({ ${columns} }))`;
}

/** The `em.findOne` options of a single-row find: the first-match order, then
 *  its `ignoring` filter switch; `null` when it needs neither. */
export function mikroFindOneOptions(
  owner: RowOwner,
  f: FindIR,
  ignoring: string | null,
): string | null {
  const order = singleReadOrder(f);
  const opts = [order ? mikroOrderBy(owner, order) : null, ignoring].filter((o) => o);
  return opts.length > 0 ? `{ ${opts.join(", ")} }` : null;
}

/** The `orderBy` array entries a page sorted by the caller's `?sort=` key
 *  takes after that key (`clientSortTieBreak`), one single-key map per term so
 *  the terms keep their order. */
export function mikroClientSortTieBreak(): string {
  return clientSortTieBreak()
    .map((t) => `{ ${t.field}: "${t.direction}" }`)
    .join(", ");
}
