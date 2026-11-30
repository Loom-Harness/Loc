// S15 spike: dump entrySurface of corpus features (FEATS=a,b OUT=file.json).
import { it } from "vitest";
import { writeFileSync } from "node:fs";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { buildLoomModel } from "../../test/_helpers/index.js";
import { corpusSourceFor } from "../../test/fixtures/corpus/harness.js";
it("surfaces", async () => {
  const feats = (process.env.FEATS ?? "").split(",").filter(Boolean);
  const out: Record<string, unknown> = {};
  for (const f of feats) {
    try {
      const loom = await buildLoomModel(corpusSourceFor(f, "node"));
      for (const sys of loom.systems) for (const d of sys.deployables) {
        const contexts = sys.subdomains.flatMap((s) => s.contexts).filter((c) => d.contextNames.includes(c.name));
        if (!contexts.length) continue;
        const s = entrySurface({ deployable: d, contexts, sys });
        out[`${f}/${d.name}`] = s.entries.map((e) => ({ kind: e.kind, trig: e.trigger, principal: e.principal, tenancy: e.tenancy, gates: e.gates.length, rows: e.rowScopes, owner: e.owner }));
      }
    } catch (e) { out[f] = String(e); }
  }
  writeFileSync(process.env.OUT!, JSON.stringify(out, null, 1));
});
