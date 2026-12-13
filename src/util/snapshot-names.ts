// The spellings of the `snapshot(x)` / `changes(a, b)` stdlib calls and of the
// record a snapshot is, shared by the typing pass, lowering and the backends.

/** `snapshot(x)` — the wire-shaped record of an aggregate row. */
export const SNAPSHOT_FN = "snapshot";

/** `changes(a, b)` — the field-level difference of two snapshots. */
export const CHANGES_FN = "changes";

/** The named argument of `snapshot` naming the row a `sensitive` field is
 *  compared against. */
export const SNAPSHOT_SINCE_ARG = "since";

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
