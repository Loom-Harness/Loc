#!/usr/bin/env node
// Settings that did nothing are gone, or refused where they do nothing (#6235).
// They are deleted, which keeps the generated app, with one exception: a
// frontend's `auth: required` in front of a backend that requires sign-in
// becomes `auth: ui`, which adds the sign-in, so its file is listed.
//
//   api          urlStyle:                          (and `{ }` it leaves empty)
//   auth         sessions:
//   storage      rabbitmq config: { vhost:, exchange: }   (an emptied `config:` too)
//   resource     isolationLevel: on kind: eventLog
//   deployable   frontend: auth: required, contexts:, origins:
//                backend with no `ui:` / `hosts:`: design:, favicon:
//
// Listed for a person, never edited: page metadata (only a reader of the ui
// knows the landing page), a deployable whose platform is a substitution, a
// file that tests one of the refusals, and docs.
//
// No parse: the grammar that reads these is gone when the pass runs.
//
// Usage:  node scripts/codemod-removed-settings.mjs [--dry-run] <file>…
// Exit code 2 when something is listed.

import * as fs from "node:fs";
import ts from "typescript";

const VALUE = String.raw`(?:\[[^\]]*\]|"(?:[^"\\\n]|\\.)*"|[\w@./-]+)`;
/** A test of a refusal writes the refused clause on purpose. */
const TESTS_A_REFUSAL =
  /loom\.(deployable-clause-misplaced|page-metadata-misplaced|design-pack-ignored)|resource-knob-kind-mismatch#isolation/;
const REFUSAL_FIXTURE =
  /diagnostic-(firing|advice)[^/]*\/loom\.(deployable-clause-misplaced|page-metadata-misplaced|design-pack-ignored|resource-knob)/;
const FRONTEND = /^(web|feliz|flutter)\b/;
const UNBOUND_RENDERS_NOTHING = /^(node|dotnet|java|python)\b/;

/** Comments and strings blanked, so a brace or a word inside one is not read. */
const blank = (text) =>
  text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"/g, (m) =>
    m.startsWith('"') ? `"${" ".repeat(m.length - 2)}"` : m.replace(/[^\n]/g, " "),
  );

/** The body offsets of every block `head` opens, last first. */
function blocks(text, head) {
  const code = blank(text);
  const found = [];
  for (const m of code.matchAll(new RegExp(`${head}\\s*\\{`, "g"))) {
    const from = m.index + m[0].length;
    let depth = 1;
    let to = from;
    for (; to < code.length && depth; to++) depth += { "{": 1, "}": -1 }[code[to]] ?? 0;
    found.push({ start: m.index, from, to: to - 1 });
  }
  return found.reverse();
}

/** The block body with nested blocks blanked: the settings of this block only. */
function own(body) {
  let depth = 0;
  return [...blank(body)]
    .map((c) => {
      if (c === "}") depth--;
      const seen = depth > 0 && c !== "\n" ? " " : c;
      if (c === "{") depth++;
      return seen;
    })
    .join("");
}

/** `text` without the clause at `[from, to)` and the comma that joined it. */
function cut(text, from, to) {
  const before = text.slice(0, from);
  const after = text.slice(to);
  // A clause alone on its line takes the line.
  const alone = /\n[ \t]*$/.exec(before);
  const rest = /^[ \t]*,?[ \t]*(?=\r?\n)/.exec(after);
  if (alone && rest) return before.slice(0, alone.index) + after.slice(rest[0].length);
  const comma = /[ \t]*,[ \t]*$/.exec(before);
  if (comma) return before.slice(0, comma.index) + after;
  return before + after.replace(/^[ \t]*,?[ \t]*/, "");
}

/** Every `key: value` of `keys` among the settings of `[from, to)` itself. */
function remove(text, { from, to }, keys, value = VALUE) {
  let out = text;
  const body = text.slice(from, to);
  const seen = own(body);
  const re = new RegExp(`\\b(?:${keys})\\s*:\\s*`, "g");
  for (const m of [...seen.matchAll(re)].reverse()) {
    const v = new RegExp(`^${value}`).exec(body.slice(m.index + m[0].length));
    if (v) out = cut(out, from + m.index, from + m.index + m[0].length + v[0].length);
  }
  return out;
}

export function rewrite(text, { frozenInput = false } = {}) {
  const notes = [];
  const line = (at) => text.slice(0, at).split("\n").length;
  let out = text;

  for (const b of blocks(out, String.raw`\bapi\s+\w+[^{}\n]*?`)) {
    const without = remove(out, b, "urlStyle", "(?:literal|resource)\\b");
    // A body this emptied loses its braces.
    const emptied = without !== out && /^\s*\}/.test(without.slice(b.from));
    out = emptied
      ? without.slice(0, b.from - 1).replace(/[ \t]+$/, "") +
        without.slice(without.indexOf("}", b.from) + 1)
      : without;
  }
  for (const b of blocks(out, String.raw`\bauth`))
    out = remove(out, b, "sessions", "(?:cookie|jwt)\\b");
  for (const s of blocks(out, String.raw`\bstorage\s+\w+`)) {
    if (!/\btype\s*:\s*rabbitmq\b/.test(own(out.slice(s.from, s.to)))) continue;
    const end = () => blocks(out.slice(s.start), String.raw`\bstorage\s+\w+`).at(-1).to + s.start;
    for (const c of blocks(out.slice(s.from, end()), String.raw`\bconfig\s*:`)) {
      out = remove(out, { from: s.from + c.from, to: s.from + c.to }, "vhost|exchange");
    }
    const empty = /,?[ \t]*\bconfig\s*:\s*\{\s*\}/.exec(out.slice(s.from, end()));
    if (empty)
      out = out.slice(0, s.from + empty.index) + out.slice(s.from + empty.index + empty[0].length);
  }
  for (const b of blocks(out, String.raw`\bresource\s+\w+`)) {
    if (/\bkind\s*:\s*eventLog\b/.test(own(out.slice(b.from, b.to)))) {
      out = remove(out, b, "isolationLevel");
    }
  }
  for (const b of blocks(out, String.raw`\bdeployable\s+[\w$]+`)) {
    const seen = own(out.slice(b.from, b.to));
    const platform = /\bplatform\s*:\s*([^\s,}]+)/.exec(seen)?.[1];
    // A substituted or misspelled platform says nothing; only a frontend writes `targets:`.
    const readable = !!platform && !/[$_"]/.test(platform);
    const frontend = readable ? FRONTEND.test(platform) : /\btargets\s*:/.test(seen);
    if (frontend) {
      if (/\bauth\s*:\s*required\b/.test(seen)) {
        const at = `${line(b.start)}:`;
        const target = /\btargets\s*:\s*(\w+)/.exec(seen)?.[1];
        const backend = target && blocks(out, String.raw`\bdeployable\s+${target}\b`).at(0);
        const guarded =
          backend && /\bauth\s*:\s*required\b/.test(own(out.slice(backend.from, backend.to)));
        if (!backend) notes.push(`${at} hand auth: required, and its backend is not written here`);
        else if (guarded && !frozenInput) {
          const body = out.slice(b.from, b.to);
          out =
            out.slice(0, b.from) +
            body.replace(/\bauth(\s*):(\s*)required\b/, "auth$1:$2ui") +
            out.slice(b.to);
          notes.push(`${at} auth: ui adds the sign-in: check the output`);
        } else out = remove(out, b, "auth", "required\\b");
      }
      // A removal moves the end of the block, so it is found again.
      const again = () => blocks(out.slice(b.start), String.raw`\bdeployable\s+[\w$]+`).at(-1);
      if (/\borigins\s*:/.test(seen))
        notes.push(`${line(b.start)}: hand origins: removed; does the backend need it?`);
      for (const key of ["contexts", "origins"]) {
        const n = again();
        out = remove(out, { from: b.start + n.from, to: b.start + n.to }, key);
      }
    } else if (!/\b(ui|hosts)\s*[:{]/.test(seen) && /\b(design|favicon)\s*:/.test(seen)) {
      // Elixir renders a ui nothing binds, so there both clauses style pages.
      if (!readable) notes.push(`${line(b.start)}: hand deployable with no readable platform`);
      if (!readable || !UNBOUND_RENDERS_NOTHING.test(platform)) continue;
      for (const key of ["design", "favicon"]) {
        const n = blocks(out.slice(b.start), String.raw`\bdeployable\s+[\w$]+`).at(-1);
        out = remove(out, { from: b.start + n.from, to: b.start + n.to }, key);
      }
    }
  }
  // The app has one `index.html`; which page fills it is the ui's to say.
  for (const b of blocks(out, String.raw`\bpage\s+\w+(?:\([^)]*\))?`)) {
    const body = out.slice(b.from, b.to);
    const keys = /\b(description|ogImage|canonical)\s*:/.exec(own(body));
    if (keys && !/\broute\s*:\s*"\/"/.test(body)) {
      notes.push(`${out.slice(0, b.start).split("\n").length}: hand page metadata off "/"`);
    }
  }
  return { out, notes: notes.reverse() };
}

/** Lines a reader has to judge. */
function leftovers(text) {
  const found = [];
  text.split("\n").forEach((l, i) => {
    if (/\b(urlStyle\s*:|sessions\s*:\s*(cookie|jwt)|vhost\s*:|exchange\s*:\s*")/.test(l))
      found.push(`${i + 1}: hand`);
  });
  return found;
}

/** Each string or template literal that opens one of the blocks is a model. */
function rewriteScript(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const edits = [];
  const notes = [];
  const visit = (n) => {
    if (!ts.isTemplateExpression(n) && !ts.isStringLiteralLike(n)) {
      ts.forEachChild(n, visit);
      return;
    }
    const start = n.getStart() + 1;
    const body = text.slice(start, n.end - 1);
    if (!/\b(deployable|api|auth|storage|resource)\b[^{}\n]*\{/.test(body)) return;
    const r = rewrite(body);
    const at = source.getLineAndCharacterOfPosition(start).line;
    for (const note of r.notes) notes.push(note.replace(/^(\d+):/, (_, l) => `${at + Number(l)}:`));
    if (r.out !== body) edits.push({ start, end: n.end - 1, text: r.out });
  };
  visit(source);
  const out = edits.reverse().reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), text);
  return { out, notes };
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
for (const file of args.filter((a) => !a.startsWith("--"))) {
  const text = fs.readFileSync(file, "utf8");
  let r;
  // A fixture named for a refusal writes the refused clause on purpose.
  if (REFUSAL_FIXTURE.test(file)) r = { out: text, notes: [] };
  else if (/\.ddd(\.txt)?$/.test(file))
    r = rewrite(text, { frozenInput: file.includes("fixtures/frozen-output/") });
  else if (/\.(ts|tsx|mjs)$/.test(file) && !TESTS_A_REFUSAL.test(text))
    r = rewriteScript(file, text);
  else r = { out: text, notes: [] };
  if (!REFUSAL_FIXTURE.test(file)) r.notes.push(...leftovers(r.out));
  console.log(`${r.out !== text ? "write" : "same "} ${file}`);
  for (const n of r.notes) console.log(`    ${n}`);
  if (r.notes.length) process.exitCode = 2;
  if (r.out !== text && !dryRun) fs.writeFileSync(file, r.out);
}
