import * as fs from "node:fs"; import * as path from "node:path";
import { CORPUS } from "../../test/fixtures/corpus/manifest.ts";
import { generateCorpusCase, corpusProjectDirs } from "../../test/fixtures/corpus/harness.ts";
export async function gen(outRoot: string, s: number, n: number) {
  const only = process.env.SPIKE_ONLY?.split(",");
  const feats = CORPUS.filter((f) => f.backends.includes("node")).map((f) => f.id).filter((id) => !only || only.includes(id)).filter((_, i) => i % n === s);
  for (const id of feats) {
    try {
      const files = await generateCorpusCase(id, "node");
      const dirs = corpusProjectDirs(id);
      for (const [rel, c] of files) {
        if (!dirs.some((d) => rel.startsWith(d + "/"))) continue;
        const abs = path.join(outRoot, id, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, c);
      }
      fs.writeFileSync(path.join(outRoot, id, ".dirs"), dirs.join("\n"));
    } catch (e: any) { fs.appendFileSync(path.join(outRoot, "GENFAIL"), id + "\t" + String(e.stack).slice(0, 600) + "\n"); }
  }
}
