// A query-time projection may read an aggregate declared in ANOTHER context of
// its subdomain.  Its read must apply the source's own read scope — tenant
// floor, `softDeletable`, the projection's `ignoring` — exactly as a projection
// declared beside the source would, because the scope, the table and the
// schema module all belong to the source's HOME context.
//
// java, elixir and .NET emit projections per context, so they resolve the
// source through `ProjectionQueryIR.sourceContext`
// (`src/ir/util/projection-source.ts`) rather than by name in the projection's
// own context, where it is not declared.  node and python read one merged
// context per deployable; they are pinned here too so the five agree.
//
// The per-row (repository-sourced) arm is exercised here on java and elixir; on
// node the corpus fixture `sibling-read-policy` runs it, and python and .NET
// refuse it cross-context
// (`loom.projection-cross-context-source-unsupported`).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const FIXTURE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../fixtures/projection-cross-context-scope.ddd"),
  "utf8",
);

const generate = (platform: string, source = FIXTURE): Promise<Map<string, string>> =>
  generateSystemFiles(source.replace("__PLATFORM__", platformSource(platform)));

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no generated file ending in ${suffix}`);
  return hit[1];
}

describe("cross-context query-time projection — merged-context backends", () => {
  it("node applies the source's read scope to every direct-table read", async () => {
    const qp = file(await generate("node"), "host/query-projections.store.ts");
    expect(qp).toContain(".from(schema.orders).where(orderScope({ by: work.caller }))");
    expect(qp).toContain('.where(orderScope({ ignoring: ["softDeletable"], by: work.caller }))');
  });
});
