import { it } from "vitest";
import fs from "node:fs";
import { generateSystemFiles } from "../_helpers/generate.js";
it("x", async () => {
  const src = fs.readFileSync(process.env.F!, "utf8");
  const files = await generateSystemFiles(src);
  const out = process.env.O!;
  fs.rmSync(out, { recursive: true, force: true });
  for (const [p, c] of files) { const f = out + "/" + p; fs.mkdirSync(f.slice(0, f.lastIndexOf("/")), { recursive: true }); fs.writeFileSync(f, c); }
}, 120000);
