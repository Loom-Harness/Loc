// `snapshot(x)` / `changes(a, b)` on the node target (decisions:
// `src/ir/plan/snapshot.ts`).
//
// A snapshot is built by the aggregate's own `toSnapshot()`, from the same
// wire projection its serializer renders, so a snapshot value and an entity read agree
// on every serialized form (enum names, camelCase value-object members, ISO
// datetimes).  `changes` is one self-contained function expression, so a call
// needs no import wherever it stands.

import { addressTenantField, rowLinksFile } from "../../../ir/plan/file-links.js";
import {
  type SnapshotMember,
  snapshotMemberForm,
  snapshotMembers,
} from "../../../ir/plan/snapshot.js";
import type { AggregateIR, BoundedContextIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { rowAddressedTo, wireProjectionEntity } from "../repository-wire-builder.js";
import { TT } from "../ts-symbols.js";

/** The aggregate's `toSnapshot()` method. */
export function renderToSnapshot(agg: AggregateIR, ctx: BoundedContextIR): string[] {
  const members = snapshotMembers(ctx, agg);
  // It is kept, and read by others: the address of a file names the row's tenant, whoever acted.
  const kept = addressTenantField(agg, ctx) !== undefined;
  // An observer that records the snapshot says who acted; a body that compares two has nobody.
  const viewer = rowLinksFile(agg, ctx)
    ? `${kept ? "_viewer" : "viewer"}: ${TT.User} | null = null`
    : "";
  const entry = (m: SnapshotMember): string => {
    switch (snapshotMemberForm(m).kind) {
      case "value":
        return `    ${JSON.stringify(m.name)}: now.${m.name},`;
    }
  };
  return lines(
    "  /** The wire-shaped snapshot of this row. */",
    `  toSnapshot(${viewer}): Record<string, unknown> {`,
    `    const now = (${wireProjectionEntity(agg, "this", ctx, { to: rowAddressedTo(agg, "this", ctx, kept ? "null" : "viewer") })}) as Record<string, any>;`,
    "    return {",
    ...members.map(entry),
    "    };",
    "  }",
    "",
  ).split("\n");
}

/** `changes(a, b)`: one `{ field, before, after }` per member that differs; a
 *  member missing from either side reads as null. */
export function renderChangesCall(before: string, after: string): string {
  return [
    "((before: Record<string, any> | null | undefined, after: Record<string, any> | null | undefined) => {",
    "const out: { field: string; before: unknown; after: unknown }[] = [];",
    `for (const k of new Set<string>([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {`,
    "const b = before?.[k] ?? null;",
    "const a = after?.[k] ?? null;",
    "if (JSON.stringify(b) !== JSON.stringify(a)) out.push({ field: k, before: b, after: a });",
    "}",
    "return out;",
    `})(${before}, ${after})`,
  ].join(" ");
}
