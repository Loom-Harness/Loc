// Which answers still depend on the ambient principal (ambient-caller.md).
//
//   node run-ambient-caller.mjs               every corpus case somebody signs in to
//   node run-ambient-caller.mjs field-mask    by name
//   LOOM_AMBIENT_READERS_UPDATE=1             rewrite ambient-readers.txt from a full run
//
// Each case runs as `run.mjs` runs it, tests and wire golden, with a stranger in
// the request frame.  ambient-readers.txt names the cases that answer differently.
// It may only shrink: a case that differs and is not in it fails the run, and so
// does one in it that no longer differs.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { featureCases } from "./cases.mjs";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const LIST = at("ambient-readers.txt");
const known = new Set(readFileSync(LIST, "utf8").split("\n").filter(Boolean));

const only = process.argv.slice(2);
const all = (await featureCases("node", "node", at(".work"), "node"))
  .filter((c) => /\bauth\s*:\s*required\b/.test(c.source))
  .map((c) => c.name);
const missing = only.filter((n) => !all.includes(n));
if (missing.length > 0) throw new Error(`no such case, or nobody signs in to it: ${missing.join(", ")}`);
const names = only.length > 0 ? only : all;

const output = await new Promise((done, failed) => {
  const run = spawn("node", [at("run.mjs"), ...names], {
    env: { ...process.env, LOOM_OTHER_AMBIENT_CALLER: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let text = "";
  // The apps' own log lines are left out.
  createInterface({ input: run.stdout }).on("line", (line) => {
    if (line.startsWith("{")) return;
    text += `${line}\n`;
    console.log(line);
  });
  run.on("error", failed);
  run.on("close", () => done(text));
});

/** Each case's own part of the output. */
const parts = new Map(
  output.split("\n▶ ").slice(1).map((p) => [p.split(/\s/, 1)[0], p]),
);
const unrun = names.filter((n) => !/^ {2}[✓✗○⟐⊘] /m.test(parts.get(n) ?? ""));
const differs = names.filter((n) => /^ {2}(✗ |ERROR )/m.test(parts.get(n) ?? ""));
const untouched = names.filter((n) => parts.get(n)?.includes("ambient caller: not replaced"));

if (process.env.LOOM_AMBIENT_READERS_UPDATE === "1" && only.length === 0 && unrun.length === 0)
  writeFileSync(LIST, differs.map((n) => `${n}\n`).join(""));

const listed = process.env.LOOM_AMBIENT_READERS_UPDATE === "1" ? new Set(differs) : known;
const fresh = differs.filter((n) => !listed.has(n));
const stale = names.filter((n) => listed.has(n) && !differs.includes(n) && !unrun.includes(n));
console.log(
  `\nambient caller: ${names.length} case(s), ${differs.length} answer differently, ${untouched.length} not replaced`,
);
const say = (what, cases) => cases.length > 0 && console.log(`✗ ${what}: ${cases.join(", ")}`);
say("answers for the ambient principal, and is not in ambient-readers.txt", fresh);
say("no longer differs: delete it from ambient-readers.txt", stale);
say("did not run", unrun);
process.exit(fresh.length + stale.length + unrun.length > 0 ? 1 : 0);
