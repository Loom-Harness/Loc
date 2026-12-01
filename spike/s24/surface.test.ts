// S24 spike: dump the entrySurface plan fact for spike/s24/model.ddd (OUT=file.json).
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { buildLoomModel } from "../../test/_helpers/index.js";
it("surface", async () => {
  const loom = await buildLoomModel(readFileSync("spike/s24/model.ddd", "utf8"));
  const out: unknown[] = [];
  for (const sys of loom.systems)
    for (const d of sys.deployables) {
      const contexts = sys.subdomains.flatMap((s) => s.contexts).filter((c) => d.contextNames.includes(c.name));
      for (const e of entrySurface({ deployable: d, contexts, sys }).entries)
        out.push({ ...e, gates: e.gates });
    }
  writeFileSync(process.env.OUT ?? "spike/s24/entry-surface.json", JSON.stringify(out, null, 1));
});
