// `snapshot(x)` / `changes(a, b)` on the node target (decisions:
// `src/ir/plan/snapshot.ts`).
//
// A snapshot is built by the aggregate's own `toSnapshot(since?)`, from the same
// wire projection `toWire` renders, so a snapshot value and an entity read agree
// on every serialized form (enum names, camelCase value-object members, ISO
// datetimes).  `changes` is one self-contained function expression, so a call
// needs no import wherever it stands.

import {
  SNAPSHOT_REDUCED_KEY,
  SNAPSHOT_SET_KEY,
  type SnapshotMember,
  snapshotMembers,
} from "../../../ir/plan/snapshot.js";
import type { AggregateIR, BoundedContextIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { wireProjectionEntity } from "../repository-wire-builder.js";

const REDUCED = JSON.stringify(SNAPSHOT_REDUCED_KEY);
const SET = JSON.stringify(SNAPSHOT_SET_KEY);

/** The aggregate's `toSnapshot(since?)` method. */
export function renderToSnapshot(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  className: string,
): string[] {
  const members = snapshotMembers(ctx.payloads, agg);
  const entry = (m: SnapshotMember): string =>
    m.sensitive
      ? `    ${JSON.stringify(m.name)}: { [${REDUCED}]: prior === undefined ? null : JSON.stringify(now.${m.name} ?? null) !== JSON.stringify(prior.${m.name} ?? null), [${SET}]: now.${m.name} != null },`
      : `    ${JSON.stringify(m.name)}: now.${m.name},`;
  return lines(
    "  /** The wire-shaped snapshot of this row: each `sensitive` member holds only",
    "   *  whether it changed since `since`, never its value. */",
    `  toSnapshot(since?: ${className}): Record<string, unknown> {`,
    `    const wire = (root: ${className}) => (${wireProjectionEntity(agg, "root", ctx)}) as Record<string, any>;`,
    "    const now = wire(this);",
    "    const prior = since === undefined ? undefined : wire(since);",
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
    `const reduced = (v: any) => v !== null && typeof v === "object" && ${REDUCED} in v;`,
    "const out: { field: string; before: unknown; after: unknown }[] = [];",
    "for (const k of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {",
    "const b = before?.[k] ?? null;",
    "const a = after?.[k] ?? null;",
    `if (reduced(a) || reduced(b)) { if (reduced(a) && (a[${REDUCED}] === true || (a[${REDUCED}] === null && before == null && a[${SET}] === true))) out.push({ field: k, before: null, after: null }); continue; }`,
    "if (JSON.stringify(b) !== JSON.stringify(a)) out.push({ field: k, before: b, after: a });",
    "}",
    "return out;",
    `})(${before}, ${after})`,
  ].join(" ");
}
