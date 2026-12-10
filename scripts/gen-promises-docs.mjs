// Regenerate `docs/promises.md` from the promise register.
//
//   npm run docs:promises      # = npm run build && node scripts/gen-promises-docs.mjs

import fs from "node:fs";
import path from "node:path";
import { renderPromisesMarkdown } from "../out/system/promises-doc.js";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outPath = path.join(repoRoot, "docs/promises.md");

fs.writeFileSync(outPath, renderPromisesMarkdown(), "utf8");
console.log(`Wrote ${path.relative(repoRoot, outPath)}`);
