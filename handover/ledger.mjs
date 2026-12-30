// Re-declare the comment-only frozen changes on top of what main already declares for the file.
import fs from "node:fs";
import { hashFrozenSources, readLedger } from "../scripts/frozen-emitters.mjs";
const note = "Comments only: they spell a field with its access word in front, as the language does (#8913).";
const cur = hashFrozenSources();
for (const e of readLedger()) {
  if (!(e.path in cur) || cur[e.path] === e.hash) continue;
  const why = e.why.includes(note) ? e.why : `${e.why} ${note}`;
  fs.writeFileSync(e.file, JSON.stringify({ kind: e.kind, why, reviewUntil: e.reviewUntil, hash: cur[e.path] }, null, 2) + "\n");
  console.log(e.file);
}
