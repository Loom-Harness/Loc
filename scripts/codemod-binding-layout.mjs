#!/usr/bin/env node
// Moves `shape:` and `inheritanceUsing:` off aggregate headers onto the
// context's `kind: state` `resource` binding, as the per-aggregate maps the
// language now requires:
//
//   aggregate Cart shape: document { … }
//   abstract aggregate Payment inheritanceUsing: sharedTable { … }
//   resource shop { for: Shopping, kind: state, use: pg }
//
// becomes
//
//   aggregate Cart { … }
//   abstract aggregate Payment { … }
//   resource shop { for: Shopping, kind: state, use: pg,
//                   shape: { Cart: document }, inheritanceUsing: { Payment: sharedTable } }
//
// A binding's old whole-context `shape: <value>` is rewritten to the map that
// lists every state-stored aggregate of that context.  A clause on an
// event-sourced aggregate is dropped: an event log has no table layout to choose.
//
// Usage:  node scripts/codemod-binding-layout.mjs [--dry-run] <file|dir>…
//
// Give it a whole project (every `.ddd` file together): a clause on an aggregate
// whose context is bound in another of the given files is added to that file's
// binding.
//
// Files handled: `.ddd`, `.ddd.txt` (the whole file), `.ts` / `.mts` / `.js` /
// `.mjs` (every string and template literal that holds model source) and
// `.md` (every fenced block).  A context with no `kind: state` binding in the
// same source gets one: a `storage` (a postgres one already present is reused)
// and a `resource`, written inside the source's `system` block, or in a new
// `system` appended to a fragment that has none (top-level contexts fold into
// it).  A clause on an aggregate that sits in no context is left in place and
// reported, so the validator still names it.  Exit code 2 when anything was
// left.

import * as fs from "node:fs";
import * as path from "node:path";

const SHAPES = "relational|embedded|document";
const LAYOUTS = "sharedTable|ownTable";

/** `src` with every string and comment blanked to spaces (newlines kept), so a
 *  regex over it never matches inside either and offsets still line up. */
function mask(src) {
  const out = src.split("");
  let i = 0;
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      let j = i;
      while (j < src.length && src[j] !== "\n") j++;
      blank(i, j);
      i = j;
    } else if (c === "/" && src[i + 1] === "*") {
      const j = src.indexOf("*/", i + 2);
      const end = j < 0 ? src.length : j + 2;
      blank(i, end);
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== "\n") {
        if (src[j] === "\\") j++;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
    } else i++;
  }
  return out.join("");
}

/** Index of the `}` closing the `{` at `open` in `masked`, or -1. */
function closeOf(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "{") depth++;
    else if (masked[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);

/** The `shape: { … }` / `inheritanceUsing: { … }` clauses of one context's plan. */
function clausesOf(e) {
  const clauses = [];
  if (e.shapes.size > 0) {
    clauses.push(`shape: { ${[...e.shapes].map(([a, v]) => `${a}: ${v}`).join(", ")} }`);
  }
  if (e.layouts.size > 0) {
    clauses.push(
      `inheritanceUsing: { ${[...e.layouts].map(([a, v]) => `${a}: ${v}`).join(", ")} }`,
    );
  }
  return clauses;
}

/** The edit that adds `clauses` to the end of binding `b`'s body. */
function bindingInsertion(src, b, clauses) {
  const bodyText = src.slice(b.open + 1, b.close);
  const lastNonWs = bodyText.search(/\S\s*$/);
  const at = b.open + 1 + lastNonWs + 1;
  const lastCh = bodyText[lastNonWs];
  if (bodyText.includes("\n")) {
    const lines = bodyText.split("\n").filter((l) => l.trim() !== "");
    const indent = /^[ \t]*/.exec(lines[lines.length - 1] ?? "")?.[0] ?? "  ";
    return { from: at, to: at, text: clauses.map((c) => `\n${indent}${c}`).join("") };
  }
  return { from: at, to: at, text: (lastCh === "," ? " " : ", ") + clauses.join(", ") };
}

/** The `kind: state` bindings of `src`, by the context each is `for:`. */
function stateBindingsOf(src) {
  const masked = mask(src);
  const bindings = new Map();
  for (const m of masked.matchAll(/\bresource\s+(\w+)\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(masked, open);
    if (close < 0) continue;
    const body = masked.slice(open + 1, close);
    const forCtx = /\bfor\s*:\s*(\w+)/.exec(body)?.[1];
    const kind = /\bkind\s*:\s*(\w+)/.exec(body)?.[1];
    if (forCtx && kind === "state" && !bindings.has(forCtx)) {
      bindings.set(forCtx, { name: m[1], open, close, body });
    }
  }
  return bindings;
}

/** The contexts `src` binds with a `kind: state` resource. */
export function stateBoundContexts(src) {
  return [...stateBindingsOf(src).keys()];
}

/** `src` with `plan` ({ shapes, layouts } maps) added to the state binding of `ctx`. */
export function addToBinding(src, ctx, plan) {
  const b = stateBindingsOf(src).get(ctx);
  if (!b) return src;
  const ed = bindingInsertion(src, b, clausesOf(plan));
  return src.slice(0, ed.from) + ed.text + src.slice(ed.to);
}

/** Transform one model source.  Returns `{ out, notes }`; `notes` lists what
 *  could not be placed (the clause stays in `out`). */
export function transformSource(src, opts = {}) {
  if (!/\baggregate\b/.test(src) || !/\b(shape|inheritanceUsing)\s*:/.test(src)) {
    return { out: src, notes: [], deferred: [] };
  }
  const external = opts.external ?? new Map();
  const deferred = [];
  const masked = mask(src);
  const notes = [];

  // Contexts and their spans.
  const contexts = [];
  for (const m of masked.matchAll(/\bcontext\s+(\w+)\b[^{};]*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(masked, open);
    if (close > 0) contexts.push({ name: m[1], start: m.index, end: close });
  }
  const contextAt = (pos) =>
    contexts.filter((c) => c.start < pos && pos < c.end).sort((a, b) => b.start - a.start)[0];

  // Aggregate headers carrying a layout clause.
  /** @type {{ctx:string, agg:string, shape?:string, layout?:string, edits:{from:number,to:number}[]}[]} */
  const headers = [];
  /** every aggregate by context, with its persistedAs, for a scalar binding shape */
  const aggregatesByCtx = new Map();
  for (const m of masked.matchAll(/\baggregate\s+(\w+)\b([^{};]*)\{/g)) {
    const ctx = contextAt(m.index);
    const headStart = m.index + m[0].indexOf(m[2]);
    const head = m[2];
    const eventLog = /\bpersistedAs\s*:\s*eventLog\b/.test(head);
    if (ctx) {
      const list = aggregatesByCtx.get(ctx.name) ?? [];
      list.push({ name: m[1], eventLog });
      aggregatesByCtx.set(ctx.name, list);
    }
    const edits = [];
    let shape;
    let layout;
    const sm = new RegExp(`\\s*\\bshape\\s*:\\s*(${SHAPES})\\b(?:[ \\t]*,)?`).exec(head);
    if (sm) {
      shape = sm[1];
      edits.push({ from: headStart + sm.index, to: headStart + sm.index + sm[0].length });
    }
    const lm = new RegExp(`\\s*\\binheritanceUsing\\s*:\\s*(${LAYOUTS})\\b(?:[ \\t]*,)?`).exec(
      head,
    );
    if (lm) {
      layout = lm[1];
      edits.push({ from: headStart + lm.index, to: headStart + lm.index + lm[0].length });
    }
    if (edits.length > 0) {
      headers.push({ ctx: ctx?.name, agg: m[1], shape, layout, eventLog, edits });
    }
  }

  // State bindings by context.
  const bindings = stateBindingsOf(src);

  // Entries per context: header clauses, then a scalar binding shape over them.
  const plan = new Map();
  const entryOf = (ctx) => {
    let e = plan.get(ctx);
    if (!e) {
      e = { shapes: new Map(), layouts: new Map() };
      plan.set(ctx, e);
    }
    return e;
  };
  const edits = [];
  for (const h of headers) {
    if (!h.ctx) {
      notes.push(
        `aggregate '${h.agg}': no enclosing context — move its ${[h.shape && "shape", h.layout && "inheritanceUsing"].filter(Boolean).join(" and ")} onto a \`kind: state\` resource by hand`,
      );
      continue;
    }
    for (const ed of h.edits) edits.push({ ...ed, text: "" });
    // An event-sourced aggregate takes no layout entry (it is a stream with no
    // table layout to choose; under a `sharedTable` base its `ownTable` is
    // derived), so its old clause is dropped, not moved.
    if (h.eventLog) continue;
    const e = entryOf(h.ctx);
    if (h.shape) e.shapes.set(h.agg, h.shape);
    if (h.layout) e.layouts.set(h.agg, h.layout);
  }
  for (const [ctxName, b] of bindings) {
    const scalar = new RegExp(`\\bshape\\s*:\\s*(${SHAPES})\\b`).exec(b.body);
    if (scalar) {
      const e = entryOf(ctxName);
      for (const a of aggregatesByCtx.get(ctxName) ?? []) {
        if (!a.eventLog) e.shapes.set(a.name, scalar[1]);
      }
      // Drop the scalar clause (and one adjoining comma/space).
      const from = b.open + 1 + scalar.index;
      let to = from + scalar[0].length;
      const tail = /^[ \t]*,?/.exec(masked.slice(to));
      to += tail ? tail[0].length : 0;
      edits.push({ from, to, text: "" });
    }
  }

  // A context with no state binding gets a `resource` (and a `storage`, unless
  // the source has a postgres one).
  // A context bound in another of the given files has its clauses added there.
  for (const [ctxName, e] of plan) {
    if (!bindings.has(ctxName) && external.has(ctxName) && clausesOf(e).length > 0) {
      deferred.push({ ctx: ctxName, file: external.get(ctxName), plan: e });
      plan.delete(ctxName);
    }
  }
  let unbound = [...plan].filter(([c, e]) => !bindings.has(c) && clausesOf(e).length > 0);
  if (unbound.length > 0 && /^\s*import\s+"/m.test(src)) {
    // A file that imports others is part of a project: its binding may sit in
    // another file, so a second one written here would duplicate it.
    for (const [ctxName, e] of unbound) {
      notes.push(
        `context '${ctxName}' has no \`kind: state\` resource in this file, and the file imports others — add ${clausesOf(e).join(" and ")} to the resource that binds it`,
      );
      for (const h of headers) {
        if (h.ctx === ctxName) {
          for (let i = edits.length - 1; i >= 0; i--) {
            if (h.edits.some((he) => he.from === edits[i].from && he.to === edits[i].to)) {
              edits.splice(i, 1);
            }
          }
        }
      }
    }
    unbound = [];
  }
  if (unbound.length > 0) {
    const used = new Set([...masked.matchAll(/\b(?:storage|resource)\s+(\w+)/g)].map((m) => m[1]));
    const fresh = (base) => {
      let n = base;
      for (let k = 2; used.has(n); k++) n = `${base}${k}`;
      used.add(n);
      return n;
    };
    const storage = /\bstorage\s+(\w+)\s*\{[^}]*\btype\s*:\s*postgres\b/.exec(masked)?.[1];
    const storageName = storage ?? fresh("pg");
    const decls = [];
    if (!storage) decls.push(`storage ${storageName} { type: postgres }`);
    for (const [ctxName, e] of unbound) {
      decls.push(
        `resource ${fresh(`${lowerFirst(ctxName)}State`)} { for: ${ctxName}, kind: state, use: ${storageName}, ${clausesOf(e).join(", ")} }`,
      );
    }
    const sys = /\bsystem\s+\w+\s*\{/.exec(masked);
    const close = sys ? closeOf(masked, sys.index + sys[0].length - 1) : -1;
    if (sys && close > 0) {
      const lineStart = src.lastIndexOf("\n", close - 1) + 1;
      const closeIndent = /^[ \t]*/.exec(src.slice(lineStart, close))?.[0] ?? "";
      const blank = src.slice(lineStart, close).trim() === "";
      const indent = `${closeIndent}  `;
      edits.push({
        from: blank ? lineStart : close,
        to: blank ? lineStart : close,
        text: blank
          ? `${decls.map((d) => `${indent}${d}\n`).join("")}`
          : `\n${decls.map((d) => `${indent}${d}\n`).join("")}${closeIndent}`,
      });
    } else {
      const sysName = fresh("Storage");
      edits.push({
        from: src.length,
        to: src.length,
        text: `\nsystem ${sysName} {\n${decls.map((d) => `  ${d}\n`).join("")}}\n`,
      });
    }
  }

  // An entry the binding already carries is not written twice.
  for (const [ctxName, e] of plan) {
    const b = bindings.get(ctxName);
    if (!b) continue;
    for (const [clause, map] of [
      ["shape", e.shapes],
      ["inheritanceUsing", e.layouts],
    ]) {
      for (const agg of [...map.keys()]) {
        const present = new RegExp(`\\b${clause}\\s*:\\s*\\{[^}]*\\b${agg}\\s*:`).test(b.body);
        if (present) map.delete(agg);
      }
    }
  }

  // Insert the maps into each existing binding.
  for (const [ctxName, e] of plan) {
    const b = bindings.get(ctxName);
    const clauses = clausesOf(e);
    if (!b || clauses.length === 0) continue;
    edits.push(bindingInsertion(src, b, clauses));
  }

  let out = src;
  for (const ed of edits.sort((a, b) => b.from - a.from || b.to - a.to)) {
    out = out.slice(0, ed.from) + ed.text + out.slice(ed.to);
  }
  return { out, notes, deferred };
}

/** Rewrite every string / template literal of a script that holds model source. */
function transformScript(src) {
  const notes = [];
  let out = "";
  let i = 0;
  let last = 0;
  const flush = (from, to) => {
    const lit = src.slice(from, to);
    const r = transformSource(lit);
    notes.push(...r.notes);
    out += src.slice(last, from) + r.out;
    last = to;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const j = src.indexOf("*/", i + 2);
      i = j < 0 ? src.length : j + 2;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== "\n") {
        if (src[j] === "\\") j++;
        j++;
      }
      flush(i + 1, j);
      i = j + 1;
    } else if (c === "`") {
      let j = i + 1;
      let depth = 0;
      while (j < src.length) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (depth === 0 && src[j] === "`") break;
        if (src[j] === "$" && src[j + 1] === "{") depth++;
        else if (depth > 0 && src[j] === "}") depth--;
        j++;
      }
      flush(i + 1, j);
      i = j + 1;
    } else i++;
  }
  out += src.slice(last);
  return { out, notes };
}

/** Rewrite every fenced block of a markdown file. */
function transformMarkdown(src) {
  const notes = [];
  const out = src.replace(/(```[^\n]*\n)([\s\S]*?)(\n```)/g, (_m, open, body, close) => {
    const r = transformSource(body);
    notes.push(...r.notes);
    return open + r.out + close;
  });
  return { out, notes };
}

function transformFile(file, text, external) {
  if (/\.ddd(\.txt)?$/.test(file)) return transformSource(text, { external });
  if (/\.(m?ts|m?js)$/.test(file)) return { ...transformScript(text), deferred: [] };
  if (/\.md$/.test(file)) return { ...transformMarkdown(text), deferred: [] };
  return { out: text, notes: [], deferred: [] };
}

function* walk(p) {
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(p)) {
      if (e === "node_modules" || e === ".git" || e === "out") continue;
      yield* walk(path.join(p, e));
    }
  } else yield p;
}

function main(argv) {
  const dry = argv.includes("--dry-run");
  const paths = argv.filter((a) => !a.startsWith("--"));
  if (paths.length === 0) {
    console.error("usage: codemod-binding-layout.mjs [--dry-run] <file|dir>…");
    return 1;
  }
  const files = paths
    .flatMap((p) => [...walk(p)])
    .filter((f) => /\.(ddd|ddd\.txt|m?ts|m?js|md)$/.test(f));
  const texts = new Map(files.map((f) => [f, fs.readFileSync(f, "utf8")]));
  // Which given `.ddd` file binds each context, so a clause whose binding is
  // in another file lands there.
  const boundIn = new Map();
  for (const [f, t] of texts) {
    if (!/\.ddd(\.txt)?$/.test(f)) continue;
    for (const ctx of stateBoundContexts(t)) if (!boundIn.has(ctx)) boundIn.set(ctx, f);
  }
  const results = new Map();
  const deferred = [];
  let left = 0;
  for (const [file, text] of texts) {
    const external = new Map([...boundIn].filter(([, f]) => f !== file));
    const r = transformFile(file, text, external);
    for (const n of r.notes) {
      left++;
      console.error(`${file}: ${n}`);
    }
    results.set(file, r.out);
    deferred.push(...r.deferred);
  }
  for (const d of deferred) {
    results.set(d.file, addToBinding(results.get(d.file) ?? "", d.ctx, d.plan));
  }
  let changed = 0;
  for (const [file, out] of results) {
    if (out === texts.get(file)) continue;
    changed++;
    console.log(`${dry ? "would rewrite" : "rewrote"} ${file}`);
    if (!dry) fs.writeFileSync(file, out);
  }
  console.log(`${changed} file(s) ${dry ? "would change" : "changed"}; ${left} clause(s) left`);
  return left > 0 ? 2 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
