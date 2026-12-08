// Layout-move diff — proves a change to WHERE generated code lives is a move
// and nothing else.
//
// `capture-corpus-snapshot.mjs --diff` proves a refactor byte-identical.  A
// layout change cannot be: every path, namespace, package, module name and
// import specifier moves.  This tool generates the same models from two built
// checkouts and explains every difference as one of
//
//   unchanged   same path, same bytes;
//   moved       a file disappeared at one path and the same file, modulo
//               paths/namespaces/imports, appeared at another;
//   regrouped   the remaining code-bearing files of a cell, cut into top-level
//               declaration chunks, are the same multiset of chunks on both
//               sides (a barrel split into one file per context, or the
//               reverse);
//   path-bearing a build/config file (Dockerfile, csproj, package.json, mix.exs,
//               yml, …) whose text names paths: it is expected to change, and
//               its line diff is printed for review.  A code file that matches
//               a counterpart only once every token naming a file or folder of
//               either tree (`db/migrations`, `http/index.ts`) is reduced to a
//               placeholder — a comment or string that spells a moved path —
//               is path-bearing too, with its line diff;
//   CHANGED     anything else — a real content change the layout move did not
//               explain.  Exit 1.
//
// "Modulo paths/namespaces/imports" per language:
//   .ts/.tsx/.js  import / export-from lines dropped; relative specifiers inside
//                 the body (`import("../x.js")`) replaced by a placeholder;
//   .cs           `using` lines dropped; `namespace X;` normalised; every
//                 namespace declared on either side stripped where it
//                 qualifies a name;
//   .java         `package` / `import` lines dropped; every package declared on
//                 either side stripped where it qualifies a name;
//   .py           the module docstring and import lines (parenthesised ones
//                 included) dropped; every
//                 module path of either tree (`app.x.y`) replaced by a
//                 placeholder;
//   .ex/.exs/.heex `alias` lines dropped; every module declared on either side
//                 (`defmodule A.B.C`) reduced to its last segment.  Two
//                 declared modules sharing a last segment are reported, since
//                 the reduction could hide a swap between them.
//
//   node scripts/layout-move-diff.mjs --before <checkout> [--after <checkout>]
//        [--backend node,dotnet,dapper,java,python,vanilla,mikroorm]
//        [--feature <id>[,<id>]] [--ddd <file.ddd>]… [--show] [--json <out>]
//
// Each checkout must be built (`npx tsc -b`): the tool imports its `out/`.
// `--after` defaults to this checkout.  Cells are every corpus fixture × the
// selected backends (`dapper` = dotnet with `persistence: dapper`, `mikroorm`
// = node with `persistence: mikroorm`), plus each `--ddd` model as written.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const BACKENDS = {
  node: "node",
  mikroorm: "node { persistence: mikroorm }",
  dotnet: "dotnet",
  dapper: "dotnet { persistence: dapper }",
  java: "java",
  python: "python",
  vanilla: "elixir design: coreComponents",
};

// ---------------------------------------------------------------- arguments
function parseArgs(argv) {
  const o = {
    before: null,
    after: here,
    backends: Object.keys(BACKENDS),
    features: null,
    ddd: [],
    show: false,
    json: null,
    renames: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--before") o.before = path.resolve(next());
    else if (a === "--after") o.after = path.resolve(next());
    else if (a === "--backend") o.backends = next().split(",");
    else if (a === "--feature") o.features = next().split(",");
    else if (a === "--ddd") o.ddd.push(path.resolve(next()));
    else if (a === "--show") o.show = true;
    else if (a === "--json") o.json = path.resolve(next());
    else if (a === "--rename")
      o.renames.push(
        ...next()
          .split(",")
          .map((p) => p.split("=")),
      );
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.before) throw new Error("--before <checkout> is required");
  for (const b of o.backends) if (!(b in BACKENDS)) throw new Error(`unknown backend ${b}`);
  return o;
}

// ---------------------------------------------------------------- generation
async function loadGenerator(root) {
  const out = path.join(root, "out");
  if (!fs.existsSync(path.join(out, "system/index.js"))) {
    throw new Error(`${root} is not built (no out/system/index.js); run npx tsc -b there`);
  }
  const mod = await import(pathToFileURL(path.join(out, "language/ddd-module.js")).href);
  const sys = await import(pathToFileURL(path.join(out, "system/index.js")).href);
  // Each checkout resolves langium from its own node_modules.
  // langium/node is ESM-only and resolves from the checkout's own
  // node_modules, so a one-line shim inside its build dir re-exports it.
  const shim = path.join(out, ".layout-move-diff-shim.mjs");
  fs.writeFileSync(
    shim,
    'export { NodeFileSystem } from "langium/node";\nexport { URI } from "vscode-uri";\n',
  );
  const deps = await import(pathToFileURL(shim).href);
  const langiumNode = deps;
  const vsuri = deps;
  return async (file) => {
    const services = mod.createDddServices(langiumNode.NodeFileSystem).Ddd;
    const doc = await services.shared.workspace.LangiumDocuments.getOrCreateDocument(
      vsuri.URI.file(file),
    );
    await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
    const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
    if (errors.length > 0)
      return { status: "validation-error", messages: errors.map((e) => e.message).sort() };
    try {
      return {
        status: "ok",
        files: sys.withHatchStubs(sys.generateSystems(doc.parseResult.value)),
      };
    } catch (e) {
      return { status: "throw", message: String(e?.message ?? e) };
    }
  };
}

// ---------------------------------------------------------------- normalisation
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
const ext = (p) => {
  const b = path.basename(p);
  const i = b.lastIndexOf(".");
  return i < 0 ? "" : b.slice(i);
};
const CODE = new Set([".ts", ".tsx", ".js", ".mjs", ".cs", ".java", ".py", ".ex", ".exs", ".heex"]);
const isCode = (p) =>
  CODE.has(ext(p)) &&
  !/(^|\/)(mix\.exs|config\/[^/]+\.exs|vite\.config\.ts|vitest\.config\.ts|tsup\.config\.ts|drizzle\.config\.ts|\.formatter\.exs)$/.test(
    p,
  );

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function stripPrefixes(text, prefixes, replacement = "") {
  if (prefixes.length === 0) return text;
  const sorted = [...new Set(prefixes)].sort((a, b) => b.length - a.length);
  const re = new RegExp(`\\b(?:${sorted.map(escapeRe).join("|")})\\.(?=[A-Za-z_])`, "g");
  return text.replace(re, replacement);
}

/** Facts a cell's normaliser needs from BOTH trees (so a name declared on only
 *  one side is still recognised on the other). */
function collectQualifiers(files) {
  const csNs = [];
  const javaPkg = [];
  const pyMod = [];
  const exMod = [];
  for (const [p, text] of files) {
    const e = ext(p);
    if (e === ".cs")
      for (const m of text.matchAll(/^\s*namespace\s+([\w.]+)\s*[;{]/gm)) csNs.push(m[1]);
    else if (e === ".java")
      for (const m of text.matchAll(/^package\s+([\w.]+)\s*;/gm)) javaPkg.push(m[1]);
    else if (e === ".py") {
      const segs = p.replace(/\.py$/, "").split("/");
      const appIdx = segs.indexOf("app");
      if (appIdx >= 0) {
        const mod = segs.slice(appIdx).filter((s) => s !== "__init__");
        for (let i = 2; i <= mod.length; i++) pyMod.push(mod.slice(0, i).join("."));
      }
    } else if (e === ".ex" || e === ".exs")
      for (const m of text.matchAll(/^\s*defmodule\s+([\w.]+)\s+do/gm)) exMod.push(m[1]);
  }
  return { csNs, javaPkg, pyMod, exMod };
}

/** Every multi-segment path a cell's files are or sit under, project-relative
 *  (the deployable folder dropped), with and without its extension. */
function collectPaths(files) {
  const out = new Set();
  for (const p of files.keys()) {
    const segs = p.split("/").slice(1);
    for (let i = 1; i <= segs.length; i++) {
      const sub = segs.slice(0, i).join("/");
      // A folder (any prefix short of the file) is a path when spelled with
      // its trailing slash; a file or nested folder also bare.
      if (i < segs.length) out.add(`${sub}/`);
      if (i >= 2) {
        out.add(sub);
        out.add(sub.replace(/\.[^./]+$/, ""));
      }
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every token that names one of `paths` reduced to `<path>`. */
function reducePaths(text, paths) {
  if (paths.length === 0) return text;
  const re = new RegExp(
    `(?<![\\w.-])(?:\\.{1,2}/)*(?:${paths.map(escapeRe).join("|")})(?![\\w-])`,
    "g",
  );
  return text.replace(re, "<path>");
}

function normalise(p, text, q) {
  const e = ext(p);
  let t = text;
  if (e === ".ts" || e === ".tsx" || e === ".js" || e === ".mjs") {
    t = t.replace(/^import\s[\s\S]*?\sfrom\s+["'][^"']+["'];?[ \t]*$/gm, "");
    t = t.replace(/^import\s+["'][^"']+["'];?[ \t]*$/gm, "");
    t = t.replace(
      /^export\s+(?:type\s+)?(?:\*|\{[\s\S]*?\})(?:\s+as\s+\w+)?\s+from\s+["'][^"']+["'];?[ \t]*$/gm,
      "",
    );
    t = t.replace(/(["'`])\.{1,2}\/[^"'`]*\1/g, '"<rel>"');
  } else if (e === ".cs") {
    t = t.replace(
      /^\s*(?:global\s+)?using\s+(?:static\s+)?[\w.]+(?:\s*=\s*[\w.<>]+)?\s*;[ \t]*$/gm,
      "",
    );
    t = t.replace(/^(\s*)namespace\s+[\w.]+\s*([;{])/gm, "$1namespace <ns>$2");
    t = stripPrefixes(t, q.csNs);
  } else if (e === ".java") {
    t = t
      .replace(/^package\s+[\w.]+\s*;[ \t]*$/gm, "")
      .replace(/^import\s+(?:static\s+)?[\w.*]+\s*;[ \t]*$/gm, "");
    t = stripPrefixes(t, q.javaPkg);
  } else if (e === ".py") {
    // A module's docstring is its header: a file split into several, or
    // several merged into one, carries one each.
    t = t.replace(/^(?:#[^\n]*\n)*\s*[rRbBuU]?("""|''')[\s\S]*?\1[ \t]*\n/, "");
    t = t.replace(/^from\s+[\w.]+\s+import\s+\([\s\S]*?\)[ \t]*$/gm, "");
    t = t.replace(/^(?:from\s+[\w.]+\s+)?import\s+[^\n(]+$/gm, "");
    const mods = [...new Set(q.pyMod)].sort((a, b) => b.length - a.length);
    if (mods.length)
      t = t.replace(new RegExp(`\\b(?:${mods.map(escapeRe).join("|")})\\b`, "g"), "<mod>");
  } else if (e === ".ex" || e === ".exs" || e === ".heex") {
    t = t.replace(/^\s*alias\s+[^\n]+$/gm, "");
    const mods = [...new Set(q.exMod)].sort((a, b) => b.length - a.length);
    if (mods.length) {
      t = t.replace(
        new RegExp(`\\b(?:${mods.map(escapeRe).join("|")})(?!\\w)(?!\\.[A-Z])`, "g"),
        (m) => m.slice(m.lastIndexOf(".") + 1),
      );
    }
  }
  if (q.paths) t = reducePaths(t, q.paths);
  // Blank-line runs left by dropped lines carry no meaning.
  return `${t
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim()}\n`;
}

/** Top-level declaration chunks: a chunk opens at a column-0 line that is not
 *  a closer.  Language-agnostic on purpose — it only has to agree with itself
 *  on both sides. */
function chunks(norm) {
  const out = [];
  let cur = [];
  for (const line of norm.split("\n")) {
    const opens = /^\S/.test(line) && !/^(?:[}\])]|end\b|\/\/|#|\*|\/\*)/.test(line);
    if (opens && cur.length) {
      out.push(cur.join("\n"));
      cur = [];
    }
    if (line !== "") cur.push(line);
  }
  if (cur.length) out.push(cur.join("\n"));
  // A generated file's header comment (its `// Auto-generated.` line and the
  // comment lines under it) and the empty-module marker repeat in every file
  // a barrel splits into; how many files carry them is the layout's business.
  return out
    .filter(
      (c) =>
        !/^(?:\/\/ Auto-generated\.[^\n]*(?:\n\/\/[^\n]*)*|export \{\};|"""[^\n]*""")$/.test(c),
    )
    .map(sha);
}

function lineDiff(a, b) {
  const x = a.split("\n");
  const y = b.split("\n");
  const inY = new Set(y);
  const inX = new Set(x);
  return [
    ...x.filter((l) => !inY.has(l)).map((l) => `- ${l}`),
    ...y.filter((l) => !inX.has(l)).map((l) => `+ ${l}`),
  ];
}

/** The before side with each `Old=New` module rename a layout forces (a name
 *  that must match its new file) applied to every word-bounded `Old` in the
 *  Elixir sources, so the rename does not hide the move behind a content diff. */
function renameModules(files, renames) {
  if (renames.length === 0) return files;
  const out = new Map();
  for (const [p, t] of files) {
    let u = t;
    if (/\.(?:exs?|heex)$/.test(p))
      for (const [from, to] of renames)
        u = u.replace(new RegExp(`\\b${escapeRe(from)}\\b`, "g"), to);
    out.set(p, u);
  }
  return out;
}

// ---------------------------------------------------------------- one cell
export function explainCell(before, after) {
  const r = { unchanged: 0, moved: [], regrouped: [], pathBearing: [], changed: [], ambiguous: [] };
  const q = collectQualifiers([...before, ...after]);
  // Within ONE side, two declared modules sharing a last segment make the
  // reduction lossy; old/new spellings of one module share it by design.
  for (const side of [before, after]) {
    const lastSeg = new Map();
    for (const m of new Set(collectQualifiers([...side]).exMod)) {
      const s = m.slice(m.lastIndexOf(".") + 1);
      lastSeg.set(s, [...(lastSeg.get(s) ?? []), m]);
    }
    for (const [s, ms] of lastSeg) if (ms.length > 1) r.ambiguous.push(`${s}: ${ms.join(", ")}`);
  }

  const goneB = new Map();
  const newA = new Map();
  for (const [p, t] of before) {
    if (after.get(p) === t) r.unchanged++;
    else goneB.set(p, t);
  }
  for (const [p, t] of after) if (before.get(p) !== t) newA.set(p, t);

  // Non-code files: identical content at another path is a move; anything
  // else is compared at its own path.
  for (const [p, t] of [...goneB]) {
    if (isCode(p)) continue;
    const to = [...newA].find(([p2, t2]) => !isCode(p2) && t2 === t && !before.has(p2))?.[0];
    if (to === undefined) continue;
    goneB.delete(p);
    newA.delete(to);
    r.moved.push(`${p} -> ${to}`);
  }
  for (const [p, t] of [...goneB]) {
    if (isCode(p)) continue;
    goneB.delete(p);
    const t2 = newA.get(p);
    if (t2 !== undefined) newA.delete(p);
    r.pathBearing.push({ path: p, diff: lineDiff(t, t2 ?? "") });
  }
  for (const [p, t] of [...newA]) {
    if (isCode(p)) continue;
    newA.delete(p);
    r.pathBearing.push({ path: p, diff: lineDiff("", t) });
  }

  // Whole-file moves (same normalised text).
  const normB = new Map([...goneB].map(([p, t]) => [p, normalise(p, t, q)]));
  const normA = new Map([...newA].map(([p, t]) => [p, normalise(p, t, q)]));
  const byHashA = new Map();
  for (const [p, n] of normA) byHashA.set(sha(n), [...(byHashA.get(sha(n)) ?? []), p]);
  for (const [p, n] of [...normB]) {
    const cands = byHashA.get(sha(n));
    if (!cands?.length) continue;
    const to = cands.includes(p) ? p : cands[0];
    cands.splice(cands.indexOf(to), 1);
    normB.delete(p);
    normA.delete(to);
    if (to !== p) r.moved.push(`${p} -> ${to}`);
    else r.unchanged++;
  }

  // Files that match only once moved-path text is reduced: path-bearing.
  const qp = { ...q, paths: collectPaths(new Map([...before, ...after])) };
  const pathB = new Map([...normB].map(([p]) => [p, normalise(p, goneB.get(p), qp)]));
  const pathA = new Map([...normA].map(([p]) => [p, normalise(p, newA.get(p), qp)]));
  const byPathHashA = new Map();
  for (const [p, n] of pathA) byPathHashA.set(sha(n), [...(byPathHashA.get(sha(n)) ?? []), p]);
  for (const [p, n] of [...pathB]) {
    const cands = byPathHashA.get(sha(n));
    if (!cands?.length) continue;
    const to = cands.includes(p) ? p : cands[0];
    cands.splice(cands.indexOf(to), 1);
    r.pathBearing.push({
      path: to === p ? p : `${p} -> ${to}`,
      diff: lineDiff(normB.get(p), normA.get(to)),
    });
    normB.delete(p);
    normA.delete(to);
    pathB.delete(p);
    pathA.delete(to);
  }

  // Regrouping: the remaining files' declaration chunks (moved-path text
  // reduced) as multisets.
  const bag = new Map();
  const addAll = (m, d) => {
    for (const [, n] of m) for (const c of chunks(n)) bag.set(c, (bag.get(c) ?? 0) + d);
  };
  addAll(pathB, 1);
  addAll(pathA, -1);
  const unbalanced = [...bag.values()].some((v) => v !== 0);
  if (!unbalanced) {
    if (pathB.size || pathA.size)
      r.regrouped.push(
        `${[...pathB.keys()].join(", ") || "∅"} => ${[...pathA.keys()].join(", ") || "∅"}`,
      );
  } else {
    // Name the files carrying an unmatched chunk on either side.
    const bad = new Set([...bag].filter(([, v]) => v !== 0).map(([c]) => c));
    for (const [p, n] of pathB) {
      if (chunks(n).some((c) => bad.has(c))) {
        const counterpart = pathA.get(p);
        r.changed.push({
          path: p,
          diff:
            counterpart !== undefined
              ? lineDiff(n, counterpart)
              : ["(no counterpart; chunks not found elsewhere)"],
        });
      }
    }
    for (const [p, n] of pathA) {
      if (pathB.has(p)) continue;
      if (chunks(n).some((c) => bad.has(c)))
        r.changed.push({ path: p, diff: ["(new file; chunks not found on the before side)"] });
    }
  }
  return r;
}

// ---------------------------------------------------------------- driver
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const genBefore = await loadGenerator(o.before);
  const genAfter = await loadGenerator(o.after);
  const corpusDir = path.join(o.after, "test/fixtures/corpus");
  const features = (
    o.features ??
    fs
      .readdirSync(corpusDir)
      .filter((f) => f.endsWith(".ddd"))
      .map((f) => f.slice(0, -4))
  ).sort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-move-diff-"));

  const cells = [];
  for (const feature of features) {
    const src = fs.readFileSync(path.join(corpusDir, `${feature}.ddd`), "utf8");
    if (!src.includes("__PLATFORM__")) continue;
    for (const b of o.backends) {
      const file = path.join(tmp, `${feature}.${b}.ddd`);
      fs.writeFileSync(file, src.replaceAll("__PLATFORM__", BACKENDS[b]));
      cells.push({ key: `${feature}:${b}`, backend: b, file });
    }
  }
  for (const f of o.ddd) cells.push({ key: path.relative(o.after, f), backend: "model", file: f });

  const totals = {};
  const report = {};
  let unexplained = 0;
  for (const c of cells) {
    const x = await genBefore(c.file);
    const y = await genAfter(c.file);
    totals[c.backend] ??= {
      cells: 0,
      nonGenerating: 0,
      unchanged: 0,
      moved: 0,
      regrouped: 0,
      pathBearing: 0,
      changed: 0,
      statusChanged: 0,
    };
    const t = totals[c.backend];
    t.cells++;
    if (x.status !== "ok" || y.status !== "ok") {
      if (x.status !== y.status || JSON.stringify(x) !== JSON.stringify(y)) {
        t.statusChanged++;
        unexplained++;
        report[c.key] = {
          status: `${x.status} -> ${y.status}`,
          before: x.messages ?? x.message,
          after: y.messages ?? y.message,
        };
      } else t.nonGenerating++;
      continue;
    }
    const r = explainCell(renameModules(x.files, o.renames), y.files);
    t.unchanged += r.unchanged;
    t.moved += r.moved.length;
    t.regrouped += r.regrouped.length;
    t.pathBearing += r.pathBearing.length;
    t.changed += r.changed.length;
    unexplained += r.changed.length;
    if (
      r.moved.length ||
      r.regrouped.length ||
      r.pathBearing.length ||
      r.changed.length ||
      r.ambiguous.length
    )
      report[c.key] = r;
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  if (o.show) {
    for (const [k, r] of Object.entries(report)) {
      console.log(`\n== ${k}`);
      if (r.status) {
        console.log(`  STATUS ${r.status}`);
        continue;
      }
      for (const m of r.moved) console.log(`  moved      ${m}`);
      for (const g of r.regrouped) console.log(`  regrouped  ${g}`);
      for (const pb of r.pathBearing)
        console.log(`  path-bearing ${pb.path}\n${pb.diff.map((l) => `      ${l}`).join("\n")}`);
      for (const a of r.ambiguous) console.log(`  ambiguous last segment ${a}`);
      for (const ch of r.changed)
        console.log(
          `  CHANGED    ${ch.path}\n${ch.diff
            .slice(0, 40)
            .map((l) => `      ${l}`)
            .join("\n")}`,
        );
    }
  } else {
    for (const [k, r] of Object.entries(report)) {
      if (r.status) console.log(`${k}: STATUS ${r.status}`);
      for (const ch of r.changed ?? []) console.log(`${k}: CHANGED ${ch.path}`);
    }
  }
  console.log(
    "\nbackend   cells  non-gen  unchanged  moved  regrouped  path-bearing  CHANGED  status-changed",
  );
  for (const [b, t] of Object.entries(totals)) {
    console.log(
      `${b.padEnd(9)} ${String(t.cells).padStart(5)} ${String(t.nonGenerating).padStart(8)} ${String(t.unchanged).padStart(10)} ${String(t.moved).padStart(6)} ${String(t.regrouped).padStart(10)} ${String(t.pathBearing).padStart(13)} ${String(t.changed).padStart(8)} ${String(t.statusChanged).padStart(15)}`,
    );
  }
  if (o.json) fs.writeFileSync(o.json, `${JSON.stringify({ totals, report }, null, 1)}\n`);
  console.log(
    unexplained === 0
      ? "\nMOVE-ONLY: every difference is a move, a regrouping or a path-bearing file"
      : `\nNOT move-only: ${unexplained} unexplained difference(s)`,
  );
  process.exit(unexplained === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main();
