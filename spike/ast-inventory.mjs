// AST inventory of window-2 rewrite sites over every tracked .ddd (one file per build,
// like scripts/capture-frontend-snapshot.mjs).  Needs `npx tsc -b` first.
//   node spike/ast-inventory.mjs > spike/out/ast-inventory.json
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AstUtils } from "langium";
import { NodeFileSystem } from "langium/node";
import { URI } from "vscode-uri";
import { createDddServices } from "../out/language/ddd-module.js";
import { lowerModel } from "../out/ir/lower/lower.js";
import { originOf } from "../out/language/macro-origin.js";

const files = execSync("git ls-files '*.ddd'", { encoding: "utf8" }).trim().split("\n");
const bucketOf = (f) =>
  f.startsWith("examples/") ? "examples" : f.startsWith("web/src/examples/") ? "web" : f.startsWith("journey") ? "journey"
  : f.startsWith("test/fixtures/corpus/") ? "corpus" : f.startsWith("test/fixtures/") ? "fixtures" : "otherDdd";
const shipped = (b) => ["examples", "web", "journey"].includes(b);

const tally = {}; const fileSets = {}; const detail = {};
const add = (k, b, f, n = 1, d) => {
  tally[k] ??= {}; tally[k][b] = (tally[k][b] ?? 0) + n;
  fileSets[k] ??= {}; (fileSets[k][b] ??= new Set()).add(f);
  if (d) (detail[k] ??= []).push({ f, ...d });
};
const ctxOf = (n) => { for (let c = n; c; c = c.$container) if (c.$type === "BoundedContext") return c; };
const lineOf = (n) => (n.$cstNode?.range.start.line ?? -1) + 1;

function routeMatch(lit, routes) {
  const segs = lit.split("?")[0].split("#")[0].replace(/\/+$/, "").split("/");
  const hits = [];
  for (const r of routes) {
    const rs = r.route.replace(/\/+$/, "").split("/");
    if (rs.length !== segs.length) continue;
    let ok = true, params = 0;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].startsWith(":")) { params++; continue; }
      if (segs[i].startsWith("${") || segs[i] !== rs[i]) { ok = false; break; }
    }
    if (ok) hits.push({ ...r, params });
  }
  return hits;
}

let parseErr = 0;
for (const f of files) {
  const b = bucketOf(f);
  const services = createDddServices(NodeFileSystem).Ddd;
  let doc;
  try {
    // corpus fixtures are templates over `__PLATFORM__`; measured as node
    const text = fs.readFileSync(f, "utf8").replaceAll("__PLATFORM__", "node");
    doc = services.shared.workspace.LangiumDocumentFactory.fromString(text, URI.file(path.resolve(f)));
    services.shared.workspace.LangiumDocuments.addDocument(doc);
    await services.shared.workspace.DocumentBuilder.build([doc], { validation: false });
  } catch { parseErr++; continue; }
  if (doc.parseResult.parserErrors.length) { add("_parse-error", b, f); continue; }
  const model = doc.parseResult.value;
  let routes = [];
  try {
    const ir = lowerModel(model);
    for (const s of ir.systems ?? []) for (const u of s.uis ?? []) for (const p of u.pages ?? [])
      if (p.route) routes.push({ ui: u.name, page: p.name, area: p.area ?? [], route: p.route, nparams: (p.params ?? []).length });
  } catch { add("_lower-error", b, f); }
  for (const n of AstUtils.streamAst(model)) {
    // authored source only: macro-synthesized nodes (scaffold pages, …) are not rewrite sites
    if (originOf(n) || !n.$cstNode) continue;
    switch (n.$type) {
      case "Layout": add("layout-decl", b, f); break;
      case "LayoutProp": add(n.$container?.$type === "Page" ? "layout-ref-page" : "layout-ref-other", b, f); break;
      case "MenuBlock": add("menu-block-ui", b, f, 1, { links: n.sections.reduce((a, s) => a + s.links.length, 0), line: lineOf(n) }); break;
      case "PageMenuMeta": add("menu-meta-page", b, f); break;
      case "UiChannelParam": add("ui-channel-binding", b, f); break;
      case "Channel": add("channel", b, f); if (n.delivery) add("channel-delivery", b, f); if (n.retention) add("channel-retention", b, f); break;
      case "ChannelSource": add("channelSource", b, f); break;
      case "TimerSource": {
        add("timerSource", b, f);
        const ev = n.event?.ref;
        const extra = ev ? ev.fields.filter((p) => p.name !== "at").map((p) => p.name) : ["<unresolved>"];
        if (extra.length) add("timer-event-extra-fields", b, f, 1, { timer: n.name, event: ev?.name, extra });
        break;
      }
      case "Deployable":
        if (n.channelRefs.length) add("deployable-channels-list", b, f);
        if (n.directoryLayout) add("directoryLayout", b, f);
        break;
      case "WorkflowCreateDecl": {
        const t = n.params[0]?.type?.base;
        const isEvent = t?.$type === "NamedType" && t.target?.ref?.$type === "EventDecl";
        if (isEvent && !n.correlation) add("create-event-no-by", b, f, 1, { line: lineOf(n) });
        break;
      }
      case "CommandHandler": case "QueryHandler":
        if (n.extern) { const t = n.$cstNode?.text ?? ""; add(/^\s*(private\s+)?extern\b/.test(t) ? "extern-handler-prefix" : "extern-handler-infix", b, f); }
        break;
      case "Component": if (n.extern) add("extern-from-component", b, f); break;
      case "UiFunction": add("extern-from-uifunction", b, f); break;
      case "BuilderEntry": {
        if (n.name !== "to") break;
        const v = n.value;
        const txt = v.$cstNode?.text ?? "";
        if (!/^["`]/.test(txt)) { add("link-to-nonstring", b, f); break; }
        const lit = txt.slice(1, -1);
        if (/^(https?:|mailto:|\/\/)/.test(lit)) { add("link-to-external", b, f); break; }
        if (!lit.startsWith("/")) { add("link-to-relative", b, f, 1, { lit, line: lineOf(n) }); break; }
        let hits = routeMatch(lit, routes);
        // the link's own ui first, then the most specific route (fewest :params)
        const ownUi = (() => { for (let c = n; c; c = c.$container) if (c.$type === "Ui") return c.name; })();
        if (hits.some((h) => h.ui === ownUi)) hits = hits.filter((h) => h.ui === ownUi);
        const minP = Math.min(...hits.map((h) => h.params));
        hits = hits.filter((h) => h.params === minP);
        const k = hits.length === 0 ? "link-to-unresolved" : hits.length > 1 ? "link-to-ambiguous" : lit.includes("${") ? "link-to-resolved-template" : "link-to-resolved-literal";
        add(k, b, f, 1, { lit, line: lineOf(n), hit: hits.map((h) => `${h.ui}:${[...h.area, h.page].join(".")}`) });
        break;
      }
      case "NameRef": break;
    }
    // navigate("…") — by CST text on call-shaped nodes headed by `navigate`
    if (n.$type === "PostfixChain" && n.head?.$cstNode?.text === "navigate") {
      const m = (n.$cstNode?.text ?? "").match(/^navigate\s*\(\s*(["`])([^"`]*)\1/);
      if (m) {
        const hits = routeMatch(m[2], routes);
        add(hits.length === 1 ? "navigate-resolved" : "navigate-unresolved", b, f, 1, { lit: m[2], line: lineOf(n) });
      } else add("navigate-nonstring", b, f, 1, { text: (n.$cstNode?.text ?? "").slice(0, 60), line: lineOf(n) });
    }
    // Money declarations
    if (n.name === "Money" && /ValueObject|Payload|Aggregate|Entity/.test(n.$type)) add("money-decl", b, f, 1, { kind: n.$type });
    // Cross-context references written bare
    for (const r of AstUtils.streamReferences(n)) {
      const tgt = r.reference.ref;
      if (!tgt || tgt.$type === "BoundedContext") continue;
      const tc = ctxOf(tgt); if (!tc) continue;
      const sc = ctxOf(n);
      if (sc === tc) continue;
      const text = r.reference.$refText ?? "";
      const qualified = text.includes(".");
      const where = sc ? "from-other-context" : "from-outside-contexts";
      add(`xref-${where}-${qualified ? "qualified" : "bare"}`, b, f, 1,
        !qualified ? { from: sc?.name ?? n.$type, to: `${tc.name}.${text}`, kind: tgt.$type, line: lineOf(n) } : undefined);
    }
  }
  // same-kind storages per file (row 20; per-deployable split not measured)
  const kinds = {};
  for (const n of AstUtils.streamAst(model)) if (n.$type === "Storage") { const k = n.type?.$cstNode?.text ?? String(n.type); kinds[k] = (kinds[k] ?? 0) + 1; }
  for (const [k, c] of Object.entries(kinds)) if (c > 1) add("storage-same-kind-file", b, f, 1, { kind: k, count: c });
}
const out = {};
for (const [k, v] of Object.entries(tally)) {
  const fs_ = Object.fromEntries(Object.entries(fileSets[k]).map(([b, s]) => [b, s.size]));
  const sh = Object.entries(v).filter(([b]) => shipped(b)).reduce((a, [, n]) => a + n, 0);
  out[k] = { sites: v, files: fs_, shippedSites: sh };
}
console.log(JSON.stringify({ head: execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(), totalFiles: files.length, parseErr, tally: out, detail }, null, 1));
