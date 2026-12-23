// How the emitted code names an aggregate's `File` paths
// (`src/ir/plan/file-columns.ts`), and the first line of the save that asks the
// file store whether the writer may take a new key (`host/files.store.ts`).

import { type FilePath, filePaths } from "../../ir/plan/file-columns.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { T } from "./ts-symbols.js";

/** The paths as the emitted module holds them. */
export const memberNames = (paths: readonly FilePath[]): string[][] =>
  paths.map((p) => p.map((s) => s.name));

/** The first statement of the `save` of an aggregate holding a `File`: a key the
 *  stored row does not hold must be one the writer may read.  It runs before
 *  anything is written or any event is pulled. */
export function attachCheckLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  handle: "this.db" | "this.em",
): string[] {
  const paths = filePaths(agg, ctx);
  if (paths.length === 0) return [];
  return [
    `    await ${T.assertAttachable}(${JSON.stringify(memberNames(paths))}, this.toWire(aggregate), async () => {`,
    "      const stored = await this.findById(aggregate.id);",
    "      return stored ? this.toWire(stored) : null;",
    `    }, ${handle}, this.events);`,
  ];
}
