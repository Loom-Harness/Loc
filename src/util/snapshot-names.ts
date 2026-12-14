// The spellings of the `snapshot(x)` / `changes(a, b)` / `typeName(x)` stdlib
// calls and of the record a snapshot is, shared by the typing pass, lowering and the backends.

/** `snapshot(x)` — the wire-shaped record of an aggregate row. */
export const SNAPSHOT_FN = "snapshot";

/** `changes(a, b)` — the field-level difference of two snapshots. */
export const CHANGES_FN = "changes";

/** `typeName(x)` — the name of the aggregate row `x` is, as a string: how
 *  capability source names its host (`targetType` of an audit entry). */
export const TYPE_NAME_FN = "typeName";

/** Name of the snapshot record of aggregate `agg` (`Order` → `OrderSnapshot`). */
export function snapshotTypeName(agg: string): string {
  return `${agg}Snapshot`;
}

/** The aggregate a snapshot record name belongs to, or undefined when `name`
 *  is not a snapshot record name. */
export function snapshotAggregateOf(name: string): string | undefined {
  return name.length > "Snapshot".length && name.endsWith("Snapshot")
    ? name.slice(0, -"Snapshot".length)
    : undefined;
}
