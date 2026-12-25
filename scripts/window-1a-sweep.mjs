#!/usr/bin/env node
// Rewrite window 1A sweep (#6228): moves every `.ddd` in the repo to the new
// header / macro / keyword spellings, one pass per ruled row.
//
//   node scripts/window-1a-sweep.mjs [--rows a,b,...] [--write] [--report f.json] [--parser-out <dir>]
//
// Surfaces swept: tracked `.ddd` files, `.ddd` documents inside backtick
// template literals of `test/**/*.ts` (no-substitution literals only; the
// interpolated ones are listed under `manual`), and ```ddd fences of `docs/**/*.md`.
//
// Edits are SPLICED at CST offsets, never reprinted, so comments, layout and
// every other byte survive (the printer reflows whole nodes).  Every pass reads
// the OLD grammar's AST (`--parser-out` points at a build of the grammar that
// still parses the old spelling; default `out/`), so a file already rewritten
// does not parse there and is reported `unparseable` and left alone: a second
// run changes nothing.  Dry run by default.
//
// Passes (id → issue):
//   header      #7196 + #7277   `with a, b(x)` → `is a, has b(x)`; `implements C` → `is C`;
//                               aggregate `audited` → `is changeAudited`; `auditable` →
//                               `timestamped, attributed`; callable `audited` removed
//   macro-names #7197           handlers → handlers, routes → routes, …
//   valueobject #5827/830       `valueobject` → `valueObject`
//   where       #831            retrieval `where: e` → `where e`
//   event-sourced #829          workflow `eventSourced` → `persistedAs: eventLog`
//   backfill    #5829           migration `T.f = e` → `T.f := e`
//   union       #828            named union `A | B` → `A or B`
//   repository  #7147           `` deleted; `R.verb(` → `A.verb(`
//   serves-none #6228 row       backend deployable without `serves:` gains `serves: none`
//   auditable   #7277           `is auditable` / `ignoring auditable` → `timestamped, attributed`
//   audited     #7277           header `audited` → `is changeAudited`; callable
//                               `audited` removed, its aggregate marked instead
//   sharing     #7197           `has shareable` → `has sharing`
//   gates       #7657           a leading body `requires` run → header `requires` clauses;
//                               `extern { requires e }` → `requires e extern;`
//   disclosures #6228           `scaffoldDisclosures*` → the handler/route names
//   optimistic  #7206           `versioned` → `optimisticallyConcurrent`, written on
//                               every row-stored aggregate (it is no longer spliced)
//
// Not scripted here (hand or later pass; see the plan on #6228): `pages(of: [Api])`
// + `home` (needs the api that serves each domain ref), workflow `step`/`undo`/`final`
// bodies (#7356, by hand), durations (#5828), `shape:` / `inheritanceUsing:` moves (`scripts/codemod-binding-layout.mjs`), suffix-free
// records (#7288), header-clause gates (#7199), frozen-only forms (#7198).

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CstUtils, EmptyFileSystem, GrammarUtils } from "langium";
import ts from "typescript";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.resolve(opt("parser-out") ?? path.join(ROOT, "out"));
const ALL_PASSES = [
  "header",
  "macro-names",
  "valueobject",
  "where",
  "event-sourced",
  "backfill",
  "union",
  "repository",
  "serves-none",
  "sharing",
  "gates",
  "disclosures",
  "auditable",
  "audited",
  "optimistic",
];
const ROWS = new Set((opt("rows") ?? ALL_PASSES.join(",")).split(","));
for (const r of ROWS) if (!ALL_PASSES.includes(r)) throw new Error(`unknown pass ${r}`);

const { createDddServices } = await import(
  pathToFileURL(path.join(OUT, "language/ddd-module.js")).href
);
const parser = createDddServices(EmptyFileSystem).Ddd.parser.LangiumParser;

const PRELUDE_CAPS = [
  "auditable",
  "softDeletable",
  "tenantOwned",
  "tenantRegistry",
  "versioned",
  "appendOnly",
  "accessRecord",
];
const MACRO_RENAMES = {
  handlers: "handlers",
  getHandler: "getHandler",
  pagedHandler: "pagedHandler",
  routes: "routes",
  getRoute: "getRoute",
  pagedRoute: "pagedRoute",
  dashboard: "dashboard",
  shareable: "sharing",
  tenantMembership: "membership",
};
const OLD_WORDS =
  /\b(?:with|implements|valueobject|repository|eventSourced|audited|auditable|scaffold\w*|shareable|tenantMembership)\b|\bwhere\s*:|^\s*\w+\.\w+\s*=[^=]/m;
const BACKEND_PLATFORMS = new Set(["node", "dotnet", "elixir", "java", "python"]);

// ---------------------------------------------------------------- sources
/** Tests whose subject is a retired spelling: they keep it on purpose. */
const KEEP_OLD_SPELLING = new Set([
  "test/language/validation/requires-in-body.test.ts",
  "test/language/validation/planned-builtin-names.test.ts",
  "test/language/validation/removed-auditable.test.ts",
  "test/cli/codemod-binding-layout.test.ts",
  "test/language/parsing/reserved-field-name-widening.test.ts",
  "test/system/diagnostic-firing-census.test.ts",
]);
const git = (c) =>
  execSync(c, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 })
    .trim()
    .split("\n")
    .filter((f) => f && fs.existsSync(path.join(ROOT, f)) && !KEEP_OLD_SPELLING.has(f));

/** `__PLATFORM__` is a corpus template token; swap a same-length token so offsets survive. */
const TOKEN = /__PLATFORM__/g;
const pad = (m) => "node".padEnd(m.length, " ");

/** Every source unit: { kind, file, text, offset, apply(newInnerText) → edits on the file } */
function* units() {
  for (const f of git(
    "git ls-files '*.ddd' 'test/e2e/fixtures/feliz-build/*.ddd.txt' 'test/e2e/fixtures/flutter-build/*.ddd.txt' 'spikes/**/*.ddd.txt' 'test/fixtures/frozen-output/*.ddd.txt'",
  )) {
    yield { kind: "ddd", file: f, text: fs.readFileSync(path.join(ROOT, f), "utf8"), base: 0 };
  }
  for (const f of git("git ls-files 'test/**/*.ts'")) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (!src.includes("`")) continue;
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true);
    const out = [];
    const visit = (n) => {
      if (ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) {
        const start = n.getStart() + 1;
        const end = n.getEnd() - 1;
        const raw = src.slice(start, end);
        if (
          /^\s*(?:system|subdomain)\b|^\s*import\s+"/m.test(
            raw.split("\n").find((l) => l.trim() && !l.trim().startsWith("//")) ?? "",
          ) &&
          raw.includes("{")
        ) {
          out.push({
            kind: ts.isTemplateExpression(n) ? "ts-interp" : "ts",
            file: f,
            text: raw,
            base: start,
            line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
            cooked: ts.isNoSubstitutionTemplateLiteral(n) ? n.text : undefined,
          });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    yield* out;
  }
  for (const f of git("git ls-files 'docs/**/*.md' '*.md'")) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    const re = /^```ddd[^\n]*\n([\s\S]*?)^```/gm;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      yield { kind: "md", file: f, text: m[1], base: m.index + m[0].indexOf("\n") + 1 };
    }
  }
}

// ---------------------------------------------------------------- AST helpers
function walk(node, fn) {
  fn(node);
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith("$")) continue;
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c === "object" && c.$type) walk(c, fn);
    } else if (v && typeof v === "object" && v.$type && k !== "ref") walk(v, fn);
  }
}
const kw = (node, word) => GrammarUtils.findNodesForKeyword(node.$cstNode, word);
const span = (cst) => ({ start: cst.offset, end: cst.end });

/** Delete a whole-line member, or just the span (+ leading blanks) when it shares a line. */
function deleteSpan(text, s, e) {
  let a = s;
  while (a > 0 && (text[a - 1] === " " || text[a - 1] === "\t")) a--;
  let b = e;
  if ((a === 0 || text[a - 1] === "\n") && text[b] === "\n") b++;
  else if (a !== s && text[a - 1] !== "\n") return { start: a, end: e };
  return { start: a, end: b };
}

// ---------------------------------------------------------------- passes
let caps = new Set(PRELUDE_CAPS);

/** header: split `with …` into `is` / `has`, fold `implements` and the audit flags in. */
function headerPass(ast, text, edits, stats) {
  walk(ast, (n) => {
    const isAgg = n.$type === "Aggregate";
    const calls = n.withClause?.calls ?? [];
    const impl = (n.members ?? []).filter((m) => m.$type === "ImplementsDecl");
    const allImpl = impl;
    const auditedTok = isAgg && n.audited ? kw(n, "audited") : [];
    // callable `audited`: removed outright (#7277 — audit is a property of the data)
    if (!isAgg && n.audited === true) {
      for (const k of kw(n, "audited")) {
        const s = span(k);
        let a = s.start;
        while (a > 0 && text[a - 1] === " ") a--;
        edits.push({
          ...{ start: a, end: s.end },
          text: "",
          pass: "header",
          note: "callable audited removed",
        });
        stats.callableAudited = (stats.callableAudited ?? 0) + 1;
      }
    }
    if (!calls.length && !allImpl.length && !auditedTok.length) return;
    // Source order is kept (`is a, has b, is c`), so expansion order — and with it
    // field order in migrations and on the wire — does not move; canonical grouping is the formatter's job.
    const items = [];
    const addCap = (name) => {
      if (name === "auditable") {
        items.push(["is", "timestamped"], ["is", "attributed"]);
        stats.auditable = (stats.auditable ?? 0) + 1;
      } else items.push(["is", name]);
    };
    for (const c of calls) {
      const old = c.name;
      const nu = ROWS.has("macro-names") && MACRO_RENAMES[old] ? MACRO_RENAMES[old] : old;
      if (caps.has(old) && !c.args?.length) addCap(old);
      else items.push(["has", nu + c.$cstNode.text.slice(old.length)]);
    }
    for (const i of allImpl) {
      addCap(i.cap);
      const d = deleteSpan(text, i.$cstNode.offset, i.$cstNode.end);
      edits.push({ ...d, text: "", pass: "header", note: "implements removed" });
    }
    if (auditedTok.length) {
      items.push(["is", "changeAudited"]);
      for (const k of auditedTok) {
        let a = k.offset;
        while (a > 0 && text[a - 1] === " ") a--;
        edits.push({ start: a, end: k.end, text: "", pass: "header", note: "header audited" });
      }
    }
    // a bare name after a comma continues the previous word
    const seen = new Set();
    let prev = "";
    const clause = items
      .filter(([w, t]) => !seen.has(`${w} ${t}`) && seen.add(`${w} ${t}`))
      .map(([w, t]) => {
        const out = w === prev ? t : `${w} ${t}`;
        prev = w;
        return out;
      })
      .join(", ");
    if (n.withClause) {
      const s = span(n.withClause.$cstNode);
      edits.push({ ...s, text: clause, pass: "header", note: "with → is/has" });
    } else {
      const brace = kw(n, "{")[0];
      if (!brace) return;
      edits.push({
        start: brace.offset,
        end: brace.offset,
        text: `${clause} `,
        pass: "header",
        note: "header insert",
      });
    }
    stats.headers = (stats.headers ?? 0) + 1;
  });
}

/** macro-names: renames outside a `with` clause (the header pass renames inside). */
function macroNamesPass(ast, _text, edits, stats) {
  if (ROWS.has("header")) return; // header rewrites each call's name itself
  walk(ast, (n) => {
    if (n.$type !== "MacroCall" || !MACRO_RENAMES[n.name]) return;
    const s = n.$cstNode.offset;
    edits.push({
      start: s,
      end: s + n.name.length,
      text: MACRO_RENAMES[n.name],
      pass: "macro-names",
    });
    stats.renamed = (stats.renamed ?? 0) + 1;
  });
}

function keywordPass(type, word, replacement, pass) {
  return (ast, _text, edits) => {
    walk(ast, (n) => {
      if (n.$type !== type) return;
      for (const k of kw(n, word)) edits.push({ ...span(k), text: replacement, pass });
    });
  };
}

function wherePass(ast, text, edits) {
  walk(ast, (n) => {
    if (n.$type !== "Retrieval") return;
    for (const k of kw(n, "where")) {
      const m = /^\s*:/.exec(text.slice(k.end));
      if (m)
        edits.push({
          start: k.end + m[0].length - 1,
          end: k.end + m[0].length,
          text: "",
          pass: "where",
        });
    }
  });
}

function backfillPass(ast, _text, edits) {
  walk(ast, (n) => {
    if (n.$type !== "ColumnStep" || n.value === undefined) return;
    for (const k of kw(n, "=")) edits.push({ ...span(k), text: ":=", pass: "backfill" });
  });
}

const CONTRACT_VERBS = new Set([
  "get",
  "find",
  "getBy",
  "findBy",
  "all",
  "remove",
  "history",
  "events",
]);

function repositoryPass(ast, text, edits, stats) {
  const repos = new Map();
  walk(ast, (n) => {
    if (n.$type === "Repository") repos.set(n.name, n);
  });
  if (!repos.size) return;
  for (const r of repos.values()) {
    const d = deleteSpan(text, r.$cstNode.offset, r.$cstNode.end);
    edits.push({ ...d, text: "", pass: "repository", note: "decl removed" });
    stats.repositories = (stats.repositories ?? 0) + 1;
  }
  for (const leaf of CstUtils.streamCst(ast.$cstNode)) {
    if (!leaf.isLeaf && leaf.content) continue;
    const r = repos.get(leaf.text);
    // a context may share the repository's name (`Products`): only a NameRef is a use
    if (!r || leaf.astNode?.$type !== "NameRef") continue;
    // only the head of a contract-verb read (`Products.all(…)`): the same name can
    // be an api handle (`of: Projects.Project.all`) or a local
    const chain = leaf.astNode.$container;
    const first =
      chain?.$type === "PostfixChain" && chain.head === leaf.astNode
        ? chain.suffixes?.[0]
        : undefined;
    if (first?.$type !== "MemberSuffix" || !first.call || !CONTRACT_VERBS.has(first.member))
      continue;
    const inside = [...repos.values()].some(
      (x) => leaf.offset >= x.$cstNode.offset && leaf.end <= x.$cstNode.end,
    );
    if (inside || text[leaf.end] !== ".") continue;
    edits.push({ ...span(leaf), text: r.aggregate.$refText, pass: "repository", note: "use" });
    stats.repoUses = (stats.repoUses ?? 0) + 1;
  }
}

function servesNonePass(ast, text, edits) {
  walk(ast, (n) => {
    if (n.$type !== "Deployable" || (n.serves ?? []).length) return;
    const platform = n.platform ?? n.platformRef;
    const name =
      typeof platform === "string" ? platform : (platform?.name ?? platform?.$cstNode?.text);
    if (!BACKEND_PLATFORMS.has(String(name ?? "").split(/[@\s]/)[0])) return;
    const close = n.$cstNode.end - 1; // the closing `}`
    if (text[close] !== "}") return;
    edits.push({ start: close, end: close, text: "  serves: none\n", pass: "serves-none" });
  });
}

const DISCLOSURE_RENAMES = {
  scaffoldDisclosures: "disclosuresHandler",
  scaffoldDisclosuresApi: "disclosuresRoute",
};

// gates (#7657): a gate lives in the declaration header.  An operation / create / destroy
// body's leading `requires` run, and a handler / workflow-entry body's `requires` run before
// its first statement, become repeated header clauses in source order (`requires a requires b`),
// placed before `when` and before an `extern` that follows the gates.  One clause per statement
// keeps the lowered IR identical: each header clause lowers to its own leading `requires`.
// Anything else (a `requires` after another statement in an operation body) is reported, not moved.
const GATES_MANUAL = [];
let curUnit;
const GATE_OPS = new Set(["Operation", "Create", "Destroy"]);
const GATE_ENTRIES = new Set(["CommandHandler", "QueryHandler", "WorkflowCreateDecl", "OnDecl"]);
function gatesPass(ast, text, edits, stats) {
  walk(ast, (n) => {
    const op = GATE_OPS.has(n.$type);
    if (!op && !GATE_ENTRIES.has(n.$type)) return;
    const body = n.body ?? [];
    let lead = 0;
    while (lead < body.length && body[lead].$type === "RequiresStmt") lead++;
    // an operation's later `requires` has no header spelling that keeps its meaning
    let bound = false;
    for (let i = lead; i < body.length; i++) {
      const t = body[i].$type;
      if (t === "LetStmt" || t === "IfLetStmt") bound = true;
      const stray = [];
      walk(body[i], (x) => x.$type === "RequiresStmt" && stray.push(x));
      if (stray.length && (op || (!bound && t === "RequiresStmt"))) {
        GATES_MANUAL.push(
          `${curUnit?.file}:${curUnit?.line ?? ""} ${n.$type} ${n.name ?? ""}: ${stray[0].$cstNode.text}`,
        );
      }
    }
    if (!lead) return;
    const clauses = body
      .slice(0, lead)
      .map((r) => ` requires ${r.expr.$cstNode.text}`)
      .join("");
    const own = (w) => kw(n, w)[0];
    const externTok = n.extern ? own("extern") : undefined;
    const open = own("{");
    const close = [...kw(n, "}")].pop();
    if (
      n.extern &&
      GATE_ENTRIES.has(n.$type) &&
      externTok &&
      open &&
      close &&
      lead === body.length
    ) {
      // `extern { requires e }` → `requires e extern;`
      let a = externTok.offset;
      while (a > 0 && text[a - 1] === " ") a--;
      edits.push({ start: a, end: a, text: clauses, pass: "gates" });
      let b = open.offset;
      while (b > 0 && text[b - 1] === " ") b--;
      edits.push({ start: b, end: close.end, text: ";", pass: "gates" });
      stats.gates = (stats.gates ?? 0) + lead;
      return;
    }
    const at = own("when") ?? open;
    if (!at) return;
    let a = at.offset;
    while (a > 0 && text[a - 1] === " ") a--;
    edits.push({ start: a, end: a, text: clauses, pass: "gates" });
    // a trailing `// comment` on a moved statement goes above the header
    const lineStart = (o) => text.lastIndexOf("\n", o - 1) + 1;
    const headStart = lineStart(n.$cstNode.offset);
    const indent = /^[ \t]*/.exec(text.slice(headStart))[0];
    const notes = [];
    for (const r of body.slice(0, lead)) {
      let end = r.$cstNode.end;
      const tail = /^[ \t]*(\/\/[^\n]*)/.exec(text.slice(end));
      if (tail) {
        notes.push(tail[1]);
        end += tail[0].length;
      }
      const d = deleteSpan(text, r.$cstNode.offset, end);
      edits.push({ ...d, text: "", pass: "gates" });
    }
    if (notes.length)
      edits.push({
        start: headStart,
        end: headStart,
        text: notes.map((c) => `${indent}${c}\n`).join(""),
        pass: "gates",
      });
    stats.gates = (stats.gates ?? 0) + lead;
  });
}

/** auditable: `is auditable` → `is timestamped, attributed`, and the same
 *  split in an `ignoring` list.  A `capability auditable` the file declares
 *  itself carries only the fields it writes, so it is reported, not moved. */
const AUDITABLE_SPLIT = "timestamped, attributed";
function auditablePass(ast, _text, edits, stats) {
  walk(ast, (n) => {
    if (n.$type === "MacroCall" && n.name === "auditable") {
      const s = n.$cstNode.offset;
      edits.push({
        start: s,
        end: s + "auditable".length,
        text: AUDITABLE_SPLIT,
        pass: "auditable",
      });
      stats.auditable = (stats.auditable ?? 0) + 1;
    }
    if (!n.bypass?.includes("auditable")) return;
    for (const leaf of CstUtils.streamCst(n.$cstNode)) {
      if (leaf.isLeaf && leaf.text === "auditable") {
        edits.push({ ...span(leaf), text: AUDITABLE_SPLIT, pass: "auditable" });
        stats.auditable = (stats.auditable ?? 0) + 1;
      }
    }
  });
}

/** audited: the header flag becomes `is changeAudited`, a callable's flag is
 *  dropped, and an aggregate that only flagged callables is marked too — it
 *  then records its other writes as well, so those aggregates are reported. */
function auditedPass(ast, text, edits, stats) {
  const drop = (n) => {
    for (const k of kw(n, "audited")) {
      let a = k.offset;
      while (a > 0 && text[a - 1] === " ") a--;
      // a header flag takes its comma with it
      const end = text[k.end] === "," ? k.end + 1 : k.end;
      edits.push({ start: a, end, text: "", pass: "audited" });
      stats.audited = (stats.audited ?? 0) + 1;
    }
  };
  walk(ast, (n) => {
    if (n.$type !== "Aggregate") {
      if (n.audited === true) drop(n);
      return;
    }
    const callables = (n.members ?? []).filter((m) => m.audited === true);
    if (!n.audited && !callables.length) return;
    if (n.audited) drop(n);
    else stats.auditedWidened = (stats.auditedWidened ?? 0) + 1;
    const brace = kw(n, "{")[0];
    const first = n.header?.items?.find((i) => i.word === "is");
    if (first) {
      const at = first.call.$cstNode.offset;
      edits.push({ start: at, end: at, text: "changeAudited, ", pass: "audited" });
    } else {
      // the header items start right after what precedes them
      const head = n.header?.$cstNode.offset ?? brace.offset;
      const tail = n.header ? "is changeAudited, " : "is changeAudited ";
      edits.push({ start: head, end: head, text: tail, pass: "audited" });
    }
  });
}

/** A macro-call rename pass over a fixed old → new map. */
function renamePass(map, pass) {
  return (ast, _text, edits, stats) => {
    walk(ast, (n) => {
      if (n.$type !== "MacroCall" || !map[n.name]) return;
      const s = n.$cstNode.offset;
      edits.push({ start: s, end: s + n.name.length, text: map[n.name], pass });
      stats[pass] = (stats[pass] ?? 0) + 1;
    });
  };
}

/** optimistic: `versioned` takes its new name, and every row-stored aggregate
 *  that relied on the default writes the capability last in its `is` list.  A
 *  context that applies it already reaches its aggregates. */
function optimisticPass(ast, _text, edits, stats) {
  const NEW = "optimisticallyConcurrent";
  const OLD = "versioned";
  const rename = (cst) =>
    edits.push({ start: cst.offset, end: cst.offset + OLD.length, text: NEW, pass: "optimistic" });
  const items = (n) => n.header?.items ?? [];
  const applies = (n) => items(n).some((i) => [OLD, NEW].includes(i.call.name));
  const covered = new Set();
  walk(ast, (n) => {
    if (n.$type !== "Aggregate" && applies(n)) walk(n, (c) => covered.add(c));
    for (const i of items(n)) if (i.call.name === OLD) rename(i.call.$cstNode);
  });
  walk(ast, (n) => {
    if (n.$type !== "Aggregate" || n.persistedAs === "eventLog") return;
    if (covered.has(n) || applies(n)) return;
    let word;
    let last;
    for (const i of items(n)) {
      word = i.word ?? word;
      if (word === "is" || i.legacyWith) last = i;
    }
    let at;
    let text;
    if (last) {
      at = last.call.$cstNode.end;
      text = `, ${NEW}`;
    } else if (n.header) {
      at = n.header.$cstNode.offset;
      text = `is ${NEW}, `;
    } else {
      at = kw(n, "{")[0].offset;
      text = `is ${NEW} `;
    }
    edits.push({ start: at, end: at, text, pass: "optimistic" });
    stats.optimistic = (stats.optimistic ?? 0) + 1;
  });
}

const PASS_FNS = {
  header: headerPass,
  "macro-names": macroNamesPass,
  valueobject: keywordPass("ValueObject", "valueobject", "valueObject", "valueobject"),
  where: wherePass,
  "event-sourced": keywordPass(
    "Workflow",
    "eventSourced",
    "persistedAs: eventLog",
    "event-sourced",
  ),
  backfill: backfillPass,
  union: keywordPass("PayloadDecl", "|", "or", "union"),
  repository: repositoryPass,
  "serves-none": servesNonePass,
  sharing: renamePass({ shareable: "sharing" }, "sharing"),
  gates: gatesPass,
  disclosures: renamePass(DISCLOSURE_RENAMES, "disclosures"),
  auditable: auditablePass,
  optimistic: optimisticPass,
  audited: auditedPass,
};

// ---------------------------------------------------------------- driver
function applyEdits(text, edits) {
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 1; i < edits.length; i++) {
    if (edits[i].end > edits[i - 1].start)
      throw new Error(`overlapping edits ${JSON.stringify([edits[i], edits[i - 1]])}`);
  }
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** A fragment (docs fence) is tried bare, then wrapped in the smallest enclosing declarations. */
const WRAPPERS = [
  ["", ""],
  ["system S {\n", "\n}"],
  ["system S {\nsubdomain D {\ncontext C {\n", "\n}\n}\n}"],
  ["system S {\nsubdomain D {\ncontext C {\naggregate A {\n", "\n}\n}\n}\n}"],
];

function countBy(edits) {
  const m = {};
  for (const e of edits) m[e.pass] = (m[e.pass] ?? 0) + 1;
  return m;
}

function sweepText(text0, unit = {}) {
  // `${…}` interpolations become same-length identifiers; an edit touching one is refused
  const holes = [];
  let masked = text0.replace(TOKEN, pad);
  if (unit.kind === "ts-interp") {
    masked = masked.replace(/\$\{[^}]*\}/g, (m, off) => {
      holes.push([off, off + m.length]);
      return `Q${"_".repeat(m.length - 1)}`;
    });
  }
  let wrap = null;
  let r;
  for (const w of unit.kind === "md" || unit.kind === "ts" ? WRAPPERS : [WRAPPERS[0]]) {
    r = parser.parse(w[0] + masked + w[1]);
    if (!r.parserErrors.length && !r.lexerErrors.length) {
      wrap = w;
      break;
    }
  }
  if (!wrap) return { unparseable: true };
  const text = wrap[0] + masked + wrap[1];
  const ast = r.value;
  const edits = [];
  const stats = {};
  for (const id of ALL_PASSES) if (ROWS.has(id)) PASS_FNS[id](ast, text, edits, stats);
  if (!edits.length) return { text: text0, edits: 0, stats };
  // the platform token was padded for parsing; edits are offset-stable, so splice the ORIGINAL
  const shift = wrap[0].length;
  for (const e of edits) {
    e.start -= shift;
    e.end -= shift;
    if (e.start < 0 || e.end > text0.length)
      return { unparseable: true, reason: "edit outside the fragment" };
    if (holes.some(([a, b]) => e.start < b && e.end > a))
      return { unparseable: true, reason: "edit touches an interpolation" };
  }
  const out = applyEdits(text0, edits);
  return {
    text: out,
    edits: edits.length,
    byPass: countBy(edits),
    stats,
  };
}

// First sweep: harvest `capability` names across every file so `with X` can classify.
const allUnits = [...units()];
/** capability names a `.ddd` file declares, by file (a multi-file system shares its directory's) */
const declared = new Map();
for (const u of allUnits) {
  if (u.kind !== "ddd" || !/\bcapability\s+\w+/.test(u.text)) continue;
  const r = parser.parse(u.text.replace(TOKEN, pad));
  const names = [];
  if (r.value) walk(r.value, (n) => n.$type === "Capability" && names.push(n.name));
  declared.set(u.file, names);
}
function capsFor(u) {
  const s = new Set(PRELUDE_CAPS);
  const own = declared.get(u.file) ?? [];
  for (const n of own) s.add(n);
  if (u.kind === "ddd" && /^\s*import\s+"/m.test(u.text)) {
    for (const [f, names] of declared)
      if (path.dirname(f) === path.dirname(u.file)) for (const n of names) s.add(n);
  } else if (u.kind !== "ddd") {
    // an inline doc / fence declares its own capabilities in-text
    for (const m of u.text.matchAll(/\bcapability\s+(\w+)/g)) s.add(m[1]);
  }
  return s;
}

const report = {
  rows: [...ROWS],
  files: {},
  totals: {},
  unparseable: [],
  manual: [],
  capabilities: [...new Set([...declared.values()].flat())].sort(),
};
const fileEdits = new Map();
for (const u of allUnits) {
  if (u.kind === "ts" && u.cooked !== undefined && u.cooked !== u.text) {
    if (OLD_WORDS.test(u.text)) report.manual.push(`${u.file}:${u.line} (escapes)`);
    continue;
  }
  caps = capsFor(u);
  curUnit = u;
  const r = sweepText(u.text, u);
  if (r.unparseable) {
    const where = `${u.file}${u.line ? `:${u.line}` : ""}`;
    if (u.kind === "ts-interp" || r.reason) {
      if (r.reason || OLD_WORDS.test(u.text))
        report.manual.push(`${where}${r.reason ? ` (${r.reason})` : ""}`);
    } else report.unparseable.push(where);
    continue;
  }
  if (!r.edits) continue;
  const key = u.file;
  (fileEdits.get(key) ?? fileEdits.set(key, []).get(key)).push({
    base: u.base,
    oldText: u.text,
    newText: r.text,
  });
  report.files[`${u.file}${u.line ? `:${u.line}` : ""}`] = {
    edits: r.edits,
    byPass: r.byPass,
    stats: r.stats,
  };
  for (const [p, c] of Object.entries(r.byPass)) report.totals[p] = (report.totals[p] ?? 0) + c;
}

if (flag("write")) {
  for (const [file, changes] of fileEdits) {
    const abs = path.join(ROOT, file);
    let src = fs.readFileSync(abs, "utf8");
    // A template nested in another edited one is left for the next run: splicing
    // both would cut the outer text short by the inner edit's growth.
    const contains = (outer, inner) =>
      outer !== inner &&
      outer.base <= inner.base &&
      inner.base + inner.oldText.length <= outer.base + outer.oldText.length;
    const outermost = changes.filter((c) => !changes.some((o) => contains(o, c)));
    for (const c of outermost.sort((a, b) => b.base - a.base)) {
      src = src.slice(0, c.base) + c.newText + src.slice(c.base + c.oldText.length);
    }
    fs.writeFileSync(abs, src);
  }
}

// Whole-file textual tail for the one-token renames: the AST passes cannot see a document
// whose `${…}` stands for a declaration list, so the keyword in declaration position
// (`<kw> Name {`) is also replaced file-wide in test sources.  The shape is narrow enough
// that prose, identifiers and string literals about the word are left alone.
const TEXT_TAIL = {
  valueobject: [/\bvalueobject(?=\s+(?:[A-Za-z_]\w*)\s*\{)/g, "valueObject"],
};
if (flag("write")) {
  for (const [id, [re, to]] of Object.entries(TEXT_TAIL)) {
    if (!ROWS.has(id)) continue;
    for (const f of git("git ls-files 'test/**/*.ts'")) {
      const abs = path.join(ROOT, f);
      const src = fs.readFileSync(abs, "utf8");
      const out = src.replace(re, to);
      if (out !== src) fs.writeFileSync(abs, out);
    }
  }
}

report.gatesManual = GATES_MANUAL;
// gates, text tail: the inline models of `test/**/*.ts` the AST pass cannot parse
// (interpolated, or holding a deliberate error) are rewritten line by line, for the
// two shapes they use: `<header> { requires e }` on one line, and a header line ending
// in `{` followed by a run of `requires` lines.
const CALLABLE_HEAD =
  /^\s*(?:private\s+)?(?:operation|create|destroy|commandHandler|queryHandler)\b/;
function headerWithGates(head, gates) {
  const clauses = gates.map((g) => ` requires ${g}`).join("");
  const when = head.search(/\swhen\s/);
  if (when >= 0) return head.slice(0, when) + clauses + head.slice(when);
  return head.trimEnd() + clauses;
}
// `operation x() { requires e  stmt … }` inside a one-line model: the gate ends
// at the double space that separates statements in an inline model.
const INLINE_GATE =
  /\b((?:operation|create|destroy|commandHandler|queryHandler)\b[^{}\n`]*?)\s*\{ requires (\S(?:[^{}\n]*?\S)?) {2}(?=\S)/g;
function gatesText(src0) {
  const src = src0.replace(INLINE_GATE, (_m, head, gate) => {
    const when = head.search(/\swhen\s/);
    const h =
      when >= 0
        ? `${head.slice(0, when)} requires ${gate}${head.slice(when)}`
        : `${head} requires ${gate}`;
    return `${h} { `;
  });
  const lines = src.split("\n");
  const out = [];
  // a domain-service operation keeps its body `requires` (not a gate site)
  let depth = 0;
  let serviceDepth = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (serviceDepth < 0 && /\bdomainService\s+\w+\s*\{/.test(line)) serviceDepth = depth;
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (serviceDepth >= 0 && depth <= serviceDepth) serviceDepth = -1;
    if (serviceDepth >= 0 || !CALLABLE_HEAD.test(line)) {
      out.push(line);
      continue;
    }
    const one = /^(.*?)\s*(extern\s*)?\{\s*requires\s+((?:(?! {2})[^{}])+?)\s*\}(\s*)$/.exec(line);
    if (one && !one[1].includes("{")) {
      // an elided body (`{ requires e … }`) keeps its ellipsis in the body
      const elided = /\s*…$/.test(one[3]);
      if (elided) one[3] = one[3].replace(/\s*…$/, "");
      out.push(
        one[2]
          ? `${headerWithGates(one[1], [one[3]])} extern;${one[4]}`
          : `${headerWithGates(one[1], [one[3]])} { ${elided ? "… " : ""}}${one[4]}`,
      );
      continue;
    }
    const open = /^(.*?)\s*\{\s*$/.exec(line);
    if (open && !open[1].includes("{")) {
      const gates = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const m = /^\s*requires\s+(.+?)\s*$/.exec(lines[j]);
        if (!m) break;
        gates.push(m[1]);
      }
      if (gates.length) {
        out.push(`${headerWithGates(open[1], gates)} {`);
        i = j - 1;
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}
if (flag("write") && ROWS.has("gates")) {
  for (const f of git(
    "git ls-files 'test/**/*.ts' '*.ddd' '*.ddd.txt' 'docs/**/*.md' '*.md' '.claude/skills/**/*.md'",
  )) {
    const abs = path.join(ROOT, f);
    const src = fs.readFileSync(abs, "utf8");
    const nu = gatesText(src);
    if (nu !== src) fs.writeFileSync(abs, nu);
  }
}

const outPath = opt("report");
if (outPath) fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `${flag("write") ? "wrote" : "dry-run"}: ${fileEdits.size} files, ` +
    `${
      Object.entries(report.totals)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ") || "no edits"
    }; ` +
    `${report.unparseable.length} unparseable (skipped), ${report.manual.length} manual (interpolated/escaped)`,
);
