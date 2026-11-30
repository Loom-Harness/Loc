// Window-2 rewrite inventory: regex site counts per bucket, on the checked-out tree.
//   node spike/inventory.mjs > spike/out/inventory.json
// Buckets: examples/, web/src/examples/, journey*/ , test/fixtures/corpus, test/fixtures other,
// other tracked .ddd (test/e2e, test/behavioral, …), inline models in test/**/*.ts (raw text),
// docs ```ddd blocks (docs/**/*.md + README/CLAUDE), ddd-new templates (src/cli/new-templates.ts).
import { execSync } from "node:child_process";
import fs from "node:fs";

const files = execSync("git ls-files", { encoding: "utf8" }).trim().split("\n");
const bucketOf = (f) => {
  if (f === "src/cli/new-templates.ts") return "new";
  if (f.endsWith(".ddd")) {
    if (f.startsWith("examples/")) return "examples";
    if (f.startsWith("web/src/examples/")) return "web";
    if (f.startsWith("journey")) return "journey";
    if (f.startsWith("test/fixtures/corpus/")) return "corpus";
    if (f.startsWith("test/fixtures/")) return "fixtures";
    return "otherDdd";
  }
  if (f.startsWith("test/") && f.endsWith(".ts") && !f.startsWith("test/fixtures/")) return "testTs";
  if (f.endsWith(".md") && (f.startsWith("docs/") || !f.includes("/"))) return "docs";
  return null;
};
const docBlocks = (t) => [...t.matchAll(/```ddd\n([\s\S]*?)```/g)].map((m) => m[1]).join("\n");

// Each pattern: [id, regex (global), note]
const P = [
  ["money-decl", /\b(valueobject|payload|record|response|command|query|error)\s+Money\b/g, "row 5 / 568: user Money declarations"],
  ["channel-decl", /^\s*channel\s+\w+\s*\{/gm, "row 9: channel blocks"],
  ["channel-delivery", /\bdelivery\s*:\s*(broadcast|queue)\b/g, "row 9: delivery: knob"],
  ["channel-retention", /\bretention\s*:\s*(ephemeral|log|work)\b/g, "row 9: retention: knob"],
  ["channelSource", /\bchannelSource\s+\w+/g, "row 9: channelSource"],
  ["deployable-channels", /\bchannels\s*:\s*\[/g, "row 9/179: deployable channels: lists (stay)"],
  ["ui-channel-binding", /\bchannel\s+\w+\s*:\s*\w+\s*\.\s*\w+/g, "row 11 / E12: UI channel binding"],
  ["timerSource", /\btimerSource\s+\w+/g, "row 10: timers"],
  ["extern-prefix-handler", /\bextern\s+(commandHandler|queryHandler)\b/g, "row 14: extern before the signature"],
  ["extern-from", /\bextern\s+from\s+["'`]/g, "row 14 / 279: hatch `extern from \"path\"`"],
  ["directoryLayout", /\bdirectoryLayout\s*:/g, "row 19"],
  ["error-ParseError", /\berror\s+ParseError\b/g, "row 24 / 308"],
  ["layout-decl", /^\s*layout\s+\w+\s*\{/gm, "row 491: layout X {"],
  ["layout-ref", /\blayout\s*:\s*\w+/g, "row 491: page/ui layout: X"],
  ["menu-block", /\bmenu\s*\{/g, "row 491: menu { (ui block + per-page meta)"],
  ["to-string-internal", /\bto\s*:\s*"\//g, "row 545: to: \"/…\""],
  ["to-string-external", /\bto\s*:\s*"(https?:|mailto:|\/\/)/g, "row 545: external to: (stays)"],
  ["to-string-other", /\bto\s*:\s*"(?!\/|https?:|mailto:)/g, "row 545: to: \"<relative/other>\""],
  ["navigate-string", /\bnavigate\s*\(\s*["`]/g, "row 545: navigate(\"…\")"],
  ["navigate-any", /\bnavigate\s*\(/g, "row 545: navigate( any arg"],
  ["sensitive-use", /\bsensitive\s*\(/g, "row 579 / 241: sensitive(…) tags"],
  ["sensitivity-block", /\bsensitivity\s*\{/g, "row 579: catalogue (new form)"],
  ["create-event-no-by", /\bcreate\s*\(\s*\w+\s*:\s*[\w.]+\s*\)\s*(?!by\b)[{\n]/g, "row 12 / 185: create(e: X) without by (approx)"],
  ["fmt-code", /\{\s*[\w.]+\s*,\s*(number|plural|select|date|time)\b/g, "row 21 / 178: ICU format codes in backtick text (pages + domain, approx)"],
  ["storage-decl", /^\s*storage\s+\w+\s*\{/gm, "row 20: storage blocks (per-file >1 same-kind measured separately)"],
  ["stamp-onUpdate", /\bstamp\s+onUpdate\b/g, "row 569 (#6704 rewrite, listed for completeness)"],
  ["in-tenant-block", /\bin\s+\w+\s*\{\s*$/gm, "row 404: `in o {` (approx)"],
];

const counts = {}; const filesHit = {};
for (const [id] of P) { counts[id] = {}; filesHit[id] = {}; }
const bucketFiles = {};
for (const f of files) {
  const b = bucketOf(f); if (!b) continue;
  let t; try { t = fs.readFileSync(f, "utf8"); } catch { continue; }
  if (b === "docs") t = docBlocks(t);
  bucketFiles[b] = (bucketFiles[b] ?? 0) + 1;
  for (const [id, re] of P) {
    const n = (t.match(re) ?? []).length;
    if (!n) continue;
    counts[id][b] = (counts[id][b] ?? 0) + n;
    filesHit[id][b] = (filesHit[id][b] ?? 0) + 1;
  }
}
const order = ["examples", "web", "journey", "corpus", "fixtures", "otherDdd", "testTs", "docs", "new"];
const rows = P.map(([id, , note]) => ({ id, note, sites: Object.fromEntries(order.map((b) => [b, counts[id][b] ?? 0])), files: Object.fromEntries(order.map((b) => [b, filesHit[id][b] ?? 0])) }));
console.log(JSON.stringify({ head: execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(), bucketFiles, rows }, null, 1));
