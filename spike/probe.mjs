// Parse probe: substitute one snippet into probe-base.ddd and run `ddd parse`.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
const base = readFileSync("spike/models/probe-base.ddd", "utf8");
const probes = JSON.parse(readFileSync("spike/probes.json", "utf8"));
mkdirSync("spike/out/probe", { recursive: true });
const rows = [];
for (const p of probes) {
  let src = base;
  for (const k of ["UI", "AREA", "ACTION", "BODY"]) src = src.replace(`__${k}__`, p[k.toLowerCase()] ?? (k === "BODY" ? 'Text { "x" }' : ""));
  const f = `spike/out/probe/${p.id}.ddd`;
  writeFileSync(f, src);
  let out;
  try { out = execFileSync("node", ["bin/cli.js", "parse", f], { encoding: "utf8", stdio: "pipe" }); }
  catch (e) { out = (e.stdout ?? "") + (e.stderr ?? ""); }
  const errs = out.split("\n").filter((l) => / error[: ]/.test(l) && !/^0 error/.test(l)).map((l) => l.replace(/^.*?\.ddd:/, "").slice(0, 220));
  const verdict = /OK:/.test(out) ? "PARSES+VALIDATES" : errs.length ? "REFUSED" : "?";
  rows.push({ id: p.id, verdict, first: errs[0] ?? "" });
}
for (const r of rows) console.log(`${r.id.padEnd(22)} ${r.verdict.padEnd(17)} ${r.first}`);
writeFileSync("spike/out/probe/results.json", JSON.stringify(rows, null, 2));
