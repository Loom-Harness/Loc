// Route-table capture + diff — the wire half of the #4057 parity gate.
//
// `capture-corpus-snapshot.mjs` compares bytes; the `from S` → explicit-macro
// flip changes the emission LAYOUT on purpose (one api router + bus +
// dispatch instead of one router per aggregate), so bytes can never match.
// What must match is what a caller sees, route by route (ruling 599).  This
// script generates every corpus cell and reads, out of node's emitted Hono
// routers, one row per served route:
//
//   METHOD /full/path  operationId · tags · path params · request schema ·
//   success status + schema · declared codes · ETag set · If-Match read ·
//   log events · metrics
//
// The handler body is read together with the dispatch function it calls, so
// a behaviour that moves from the route into `<ctx>-dispatch.ts` still
// counts.  Every other backend's cell records only whether it generates.
//
//   node scripts/route-table.mjs <corpusDir> <out.json> [--only a,b]
//   node scripts/route-table.mjs --diff <before.json> <after.json> [--ignore tags,codes] [-v]
//
// Pair it with `scripts/api-flip-sweep.mjs`: capture the corpus, capture the
// swept copy, diff.  Exit 1 on any differing cell.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeFileSystem } from "langium/node";
import { URI } from "vscode-uri";
import { enrichLoomModel } from "../out/ir/enrich/enrichments.js";
import { lowerModel } from "../out/ir/lower/lower.js";
import { validateLoomModel } from "../out/ir/validate/validate.js";
import { createDddServices } from "../out/language/ddd-module.js";
import { generateSystems, withHatchStubs } from "../out/system/index.js";

/** The platform clause as source text: Elixir renders its ui, so it names its design. */
const platformSource = (p) => (p === "elixir" ? "elixir design: coreComponents" : p);

const PLATFORM_CLAUSE = {
  node: "node",
  dotnet: "dotnet",
  java: "java",
  python: "python",
  vanilla: "elixir",
};

const squash = (s) => s.replace(/\s+/g, " ").trim();

/** Balanced-bracket slice starting at `open` (an index of `(`/`{`/`[`). */
function balanced(text, open) {
  const pairs = { "(": ")", "{": "}", "[": "]" };
  const stack = [];
  let q = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === "\\") i++;
      else if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") q = ch;
    else if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return text.slice(open, i + 1);
    }
  }
  return text.slice(open);
}

/** Resolve a schema expression: a bare const name → its definition, recursively once. */
function resolveSchema(expr, consts) {
  const e = squash(expr);
  if (/^[A-Za-z_$][\w$]*$/.test(e) && consts.has(e)) return consts.get(e);
  return e;
}

function constsOf(files) {
  const consts = new Map();
  for (const text of files) {
    for (const m of text.matchAll(/(?:export )?const (\w+) = (z\.)/g)) {
      // The definition runs to the `;` that ends the statement at depth 0.
      let i = m.index + m[0].length - 2;
      let depth = 0;
      let q = null;
      for (; i < text.length; i++) {
        const ch = text[i];
        if (q) {
          if (ch === "\\") i++;
          else if (ch === q) q = null;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === "`") q = ch;
        else if ("({[".includes(ch)) depth++;
        else if (")}]".includes(ch)) depth--;
        else if (ch === ";" && depth === 0) break;
      }
      consts.set(m[1], squash(text.slice(m.index + m[0].length - 2, i)));
    }
  }
  return consts;
}

function dispatchBodies(files) {
  const bodies = new Map();
  for (const text of files) {
    for (const m of text.matchAll(/export async function (dispatch\w+)\(/g)) {
      const brace = text.indexOf("{", text.indexOf(")", m.index) + 1);
      // skip the return-type annotation braces: find the body `{` after `): Promise<…>`
      const sig = text.indexOf(" {\n", m.index);
      bodies.set(m[1], balanced(text, sig >= 0 ? sig + 1 : brace));
    }
  }
  return bodies;
}

function behaviour(body, dispatch) {
  let all = body;
  for (const m of body.matchAll(/\b(dispatch\w+)\(/g)) all += dispatch.get(m[1]) ?? "";
  const sorted = (xs) => [...new Set(xs)].sort();
  return {
    etag: /versionETag|header\("etag"/i.test(all),
    ifMatch: /if-match|parseIfMatch/i.test(all),
    logs: sorted([...all.matchAll(/event: "(\w+)"/g)].map((m) => m[1])),
    metrics: sorted(
      [...all.matchAll(/(recordDomain\w+)\(([^)]*)\)/g)].map((m) => `${m[1]}(${squash(m[2])})`),
    ),
  };
}

/** Rows for one node deployable directory's emitted files. */
function nodeRows(files, dep) {
  // Every module of the deployable: routers live in its api units, the app
  // shell in host/.
  const http = [...files.keys()].filter((p) => p.startsWith(`${dep}/`) && p.endsWith(".ts"));
  const texts = http.map((p) => files.get(p));
  const consts = constsOf(texts);
  const dispatch = dispatchBodies(texts);
  const index = files.get(`${dep}/host/app.ts`) ?? "";
  const rows = [];
  for (const m of index.matchAll(/app\.route\("([^"]*)", (\w+)\(/g)) {
    const [, prefix, fn] = m;
    const file = http.find((p) => files.get(p).includes(`export function ${fn}(`));
    if (!file) continue;
    const text = files.get(file);
    const start = text.indexOf(`export function ${fn}(`);
    const fnText = balanced(text, text.indexOf("{", text.indexOf(")", start)));
    const onErrorAt = fnText.indexOf("app.onError(");
    const onError = onErrorAt >= 0 ? balanced(fnText, onErrorAt + "app.onError".length) : "";
    const errorBehaviour = behaviour(onError, new Map());
    const chunks = fnText.split(/\n {2}app\.openapi\(\n/).slice(1);
    for (const whole of chunks) {
      const chunk = balanced(`(${whole}`, 0);
      const cr = chunk.indexOf("createRoute(");
      if (cr < 0) continue;
      const route = balanced(chunk, cr + "createRoute".length);
      const handler = chunk.slice(cr + route.length);
      const field = (name) => {
        const i = route.search(new RegExp(`\\n\\s*${name}: `));
        if (i < 0) return null;
        const at = route.indexOf(": ", i) + 2;
        const ch = route[at];
        if ("{[".includes(ch)) return squash(balanced(route, at));
        return squash(route.slice(at, route.indexOf("\n", at)).replace(/,$/, ""));
      };
      const method = (field("method") ?? "").replace(/"/g, "").toUpperCase();
      let p = `${prefix}${(field("path") ?? "").replace(/"/g, "")}`.replace(/\/+$/, "") || "/";
      p = p.replace(/\/\//g, "/");
      const request = field("request") ?? "";
      const params = [
        ...(request.match(/params: z\.object\(\{([^}]*)\}/)?.[1] ?? "").matchAll(/(\w+):/g),
      ].map((x) => x[1]);
      const bodySchema = request.match(/"application\/json": \{ schema: (.*?) \} \} \}/)?.[1];
      const querySchema = request.match(/query: ([\w$]+)/)?.[1];
      const responses = field("responses") ?? "";
      const codes = [...responses.matchAll(/(?:^\{|, |\{ )(\d{3}): \{/g)].map((x) => Number(x[1]));
      const success = codes.find((c) => c < 300) ?? null;
      const succSchema = responses.match(
        new RegExp(`${success}: \\{[^}]*schema: ([^}]*?) \\}`),
      )?.[1];
      rows.push({
        key: `${method} ${p}`,
        operationId: (field("operationId") ?? "").replace(/"/g, ""),
        tags: field("tags"),
        params: params.join(","),
        request: bodySchema ? resolveSchema(bodySchema, consts) : null,
        query: querySchema ? resolveSchema(querySchema, consts) : null,
        success:
          success === null
            ? null
            : `${success} ${succSchema ? resolveSchema(succSchema, consts) : "-"}`,
        codes: codes.join(","),
        ...behaviour(handler, dispatch),
        errorLogs: errorBehaviour.logs,
        errorMetrics: errorBehaviour.metrics,
      });
    }
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

async function capture(corpusDir, outFile, only) {
  const features = fs
    .readdirSync(corpusDir)
    .filter((f) => f.endsWith(".ddd"))
    .map((f) => f.slice(0, -4))
    .filter((f) => !only || only.includes(f))
    .sort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-routes-"));
  const cells = {};
  for (const feature of features) {
    const src = fs.readFileSync(path.join(corpusDir, `${feature}.ddd`), "utf8");
    if (!src.includes("__PLATFORM__")) continue;
    for (const [backend, clause] of Object.entries(PLATFORM_CLAUSE)) {
      const key = `${feature}:${backend}`;
      const file = path.join(tmp, `${feature}.${backend}.ddd`);
      fs.writeFileSync(file, src.replaceAll("__PLATFORM__", platformSource(clause)), "utf8");
      const services = createDddServices(NodeFileSystem).Ddd;
      try {
        const doc = await services.shared.workspace.LangiumDocuments.getOrCreateDocument(
          URI.file(file),
        );
        await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
        const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
        if (errors.length > 0) {
          cells[key] = {
            status: "validation-error",
            messages: errors.map((e) => e.message).sort(),
          };
          continue;
        }
        // The IR-level errors `ddd generate` refuses on, too.
        const irErrors = validateLoomModel(
          enrichLoomModel(lowerModel(doc.parseResult.value)),
        ).filter((d) => d.severity === "error");
        if (irErrors.length > 0) {
          cells[key] = {
            status: "validation-error",
            messages: irErrors.map((e) => `${e.code} ${e.message}`).sort(),
          };
          continue;
        }
        const files = withHatchStubs(generateSystems(doc.parseResult.value));
        if (backend !== "node") {
          cells[key] = { status: "ok" };
          continue;
        }
        const deps = [
          ...new Set(
            [...files.keys()]
              .filter((p) => /^[^/]+\/http\/index\.ts$/.test(p))
              .map((p) => p.split("/")[0]),
          ),
        ];
        const rows = {};
        for (const dep of deps.sort()) rows[dep] = nodeRows(files, dep);
        cells[key] = { status: "ok", rows };
      } catch (e) {
        cells[key] = { status: "throw", message: String(e?.message ?? e) };
      }
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.writeFileSync(outFile, `${JSON.stringify({ cells }, null, 1)}\n`, "utf8");
  const n = Object.values(cells);
  console.log(
    `cells ${n.length}: ok ${n.filter((c) => c.status === "ok").length}, failing ${n.filter((c) => c.status !== "ok").length} -> ${outFile}`,
  );
}

const FIELDS = [
  "operationId",
  "tags",
  "params",
  "request",
  "query",
  "success",
  "codes",
  "etag",
  "ifMatch",
  "logs",
  "metrics",
  "errorLogs",
  "errorMetrics",
];

function diff(beforeFile, afterFile, ignore, verbose) {
  const a = JSON.parse(fs.readFileSync(beforeFile, "utf8")).cells;
  const b = JSON.parse(fs.readFileSync(afterFile, "utf8")).cells;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const byCat = new Map();
  const bump = (cat, cell, detail) => {
    if (!byCat.has(cat)) byCat.set(cat, new Map());
    const m = byCat.get(cat);
    if (!m.has(cell)) m.set(cell, []);
    m.get(cell).push(detail);
  };
  const differing = new Set();
  for (const k of keys) {
    const x = a[k] ?? { status: "absent" };
    const y = b[k] ?? { status: "absent" };
    if (x.status !== "ok" || y.status !== "ok") {
      if (x.status !== y.status || (y.status !== "ok" && JSON.stringify(x) !== JSON.stringify(y))) {
        differing.add(k);
        bump(`status:${x.status}->${y.status}`, k, y.message ?? (y.messages ?? []).join(" | "));
      }
      continue;
    }
    if (!x.rows) continue;
    for (const dep of new Set([...Object.keys(x.rows), ...Object.keys(y.rows ?? {})])) {
      const xr = new Map((x.rows[dep] ?? []).map((r) => [r.key, r]));
      const yr = new Map((y.rows?.[dep] ?? []).map((r) => [r.key, r]));
      for (const rk of new Set([...xr.keys(), ...yr.keys()])) {
        const r1 = xr.get(rk);
        const r2 = yr.get(rk);
        if (!r1 || !r2) {
          if (ignore.has("route")) continue;
          differing.add(k);
          bump(r1 ? "route-missing" : "route-extra", k, `${dep} ${rk}`);
          continue;
        }
        for (const f of FIELDS) {
          if (ignore.has(f)) continue;
          if (JSON.stringify(r1[f]) === JSON.stringify(r2[f])) continue;
          differing.add(k);
          bump(f, k, `${dep} ${rk}: ${JSON.stringify(r1[f])} -> ${JSON.stringify(r2[f])}`);
        }
      }
    }
  }
  for (const [cat, cells] of [...byCat].sort((p, q) => q[1].size - p[1].size)) {
    const rows = [...cells.values()].reduce((n, d) => n + d.length, 0);
    console.log(`${cat}: ${cells.size} cells / ${rows} rows`);
    const shown = verbose ? [...cells] : [...cells].slice(0, 3);
    for (const [cell, details] of shown) {
      for (const d of verbose ? details : details.slice(0, 1))
        console.log(`    ${cell}  ${d.slice(0, verbose ? 2000 : 300)}`);
    }
  }
  console.log(
    differing.size === 0
      ? `ROUTE-TABLE IDENTICAL: ${keys.length} cells`
      : `route tables differ: ${differing.size} of ${keys.length} cells`,
  );
  process.exit(differing.size === 0 ? 0 : 1);
}

const argv = process.argv.slice(2);
if (argv[0] === "--diff") {
  const ig = argv.indexOf("--ignore");
  const ignore = new Set(ig >= 0 ? argv[ig + 1].split(",") : []);
  diff(argv[1], argv[2], ignore, argv.includes("-v"));
} else {
  const oi = argv.indexOf("--only");
  const only = oi >= 0 ? argv[oi + 1].split(",") : null;
  if (argv.length < 2) {
    console.error(
      "usage: route-table.mjs <corpusDir> <out.json> [--only a,b] | --diff <a.json> <b.json> [--ignore f,g] [-v]",
    );
    process.exit(2);
  }
  await capture(path.resolve(argv[0]), path.resolve(argv[1]), only);
}
