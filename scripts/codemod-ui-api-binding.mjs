// Rewrites models to name an api by its own name in a ui (#6398):
//
//   ui Web { api Sales: SalesApi  page P { … Sales.Order.all … } }
//   deployable web { targets: api  ui: Web { Sales: api } }
// becomes
//   ui Web { page P { … SalesApi.Order.all … } }
//   deployable web { targets: api  ui: Web { SalesApi: api } }
//
// The `api X: Y` member goes, `X.…` in the ui becomes `Y.…`, and each deployable
// that hosts the ui binds exactly the apis the ui names, to its `targets:` (or to
// itself).  Reads any text that holds models: .ddd files, the template strings of
// tests, fenced blocks of docs.  A second run changes nothing.
//
// A test that fills a page body in (`ui Web { … ${body} }`) names a different set of
// apis per case, so its template is wrapped in `bindUiApis(…)`, which writes the
// binding on the finished text (`test/_helpers/bind-ui-apis.ts`).
//
//   node scripts/codemod-ui-api-binding.mjs             rewrite every tracked model
//   node scripts/codemod-ui-api-binding.mjs <file>...   rewrite these files
//   … --check                                           list, exit 1 on any
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Index of the `}` matching the `{` at `open`, skipping quoted strings and
 *  comments; -1 when the block never closes in this text. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/" && text[i - 1] !== ":") {
      const nl = text.indexOf("\n", i);
      if (nl < 0) return -1;
      i = nl;
    } else if (c === '"') {
      const end = /[^\\](?=")|^(?=")/.exec(text.slice(i + 1).split("\n", 1)[0]);
      if (end) i += end.index + end[0].length + 1;
    } else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

const UI = /(?<![\w."'`/-])ui\s+(\$\{\w+\}|\w+)(?!\s*:)[^{}\n]*(?:\$\{[^}]*\}[^{}\n]*)*\{/g;
const PARAM = /(?<=^|[\s{;}])(?<!:\s*)api\s+(\w+)\s*:\s*(\w+)[ \t]*[;,]?/g;
/** Segments that follow `<Ctx>.<Type>.` in a catalog key, not in a call. */
const FACET = "(?:field|picker|op|value|name|rule|message)\\b";

/** The ui blocks of `text`: name, and the span between its braces. */
function uiBlocks(text) {
  const out = [];
  for (const m of text.matchAll(UI)) {
    const open = m.index + m[0].length - 1;
    const close = closing(text, open);
    if (close > 0) out.push({ name: m[1], head: m.index, open, close });
  }
  return out;
}

/** `block` without its `api X: Y` members; a line that held only them goes. */
function dropParams(block) {
  const member = "(?<!:\\s*)api\\s+\\w+\\s*:\\s*\\w+[ \\t]*[;,]?";
  return block
    .replace(new RegExp(`^[ \\t]*(?:${member}[ \\t]*)+(?://[^\\n]*)?\\n(?:[ \\t]*\\n)?`, "gm"), "")
    .replace(new RegExp(`(?<![\\w.])${member}[ \\t]*`, "g"), "");
}

/** `alias.` at the root of a chain, spelled `api.`. */
function respell(text, alias, api, tail) {
  if (alias === api) return text;
  return text.replace(
    new RegExp(`(?<![\\w.$"'/])(?<!\\b(?:on|aggregate)\\s+)${alias}(?=\\.${tail})`, "g"),
    api,
  );
}

/** The api parameters gone and their uses respelled.  `fragments`: the text may
 *  keep a page body apart from its ui (a test). */
export function dropApiParams(text, { fragments = true } = {}) {
  const blocks = uiBlocks(text);
  const aliases = new Map();
  for (const b of blocks) {
    for (const m of text.slice(b.open, b.close).matchAll(PARAM)) {
      aliases.set(m[1], aliases.has(m[1]) && aliases.get(m[1]) !== m[2] ? null : m[2]);
    }
  }
  // Inside a ui, the ui's own names decide.
  let out = "";
  let last = 0;
  for (const b of blocks) {
    if (b.head < last) continue;
    let body = text.slice(b.open + 1, b.close);
    const own = [...body.matchAll(PARAM)].map((m) => [m[1], m[2]]);
    if (own.length > 0) {
      body = dropParams(body);
      for (const [alias, api] of own) body = respell(body, alias, api, "\\w");
    }
    out += text.slice(last, b.open + 1) + body;
    last = b.close;
  }
  out += text.slice(last);
  // A binding kept apart from its ui names the handle too.
  if (fragments) {
    out = out.replace(
      /((?<![\w.])ui\s*:\s*(?:\$\{\w+\}|\w+)\s*\{)([^{}]*)(\})/g,
      (_, head, entries, end) => {
        const named = entries.replace(/(\w+)(?=\s*:)/g, (alias) => aliases.get(alias) ?? alias);
        return head + named + end;
      },
    );
  }
  // A page body kept apart from its ui (a test's `body` argument) names the
  // handle as the root of `<Handle>.<Type>.<verb>`, `of: <Handle>.<Type>` or
  // `<Handle>.workflows`.
  // A handle another model of the file declares as an api stays as it is.
  for (const [alias, api] of fragments ? aliases : []) {
    if (!api || new RegExp(`(?<![\\w.])api\\s+${alias}\\s*(?:has\\b|\\{)`).test(text)) continue;
    out = respell(out, alias, api, `[A-Z]\\w*\\.(?!${FACET})[a-z]`);
    out = respell(out, alias, api, "workflows\\b");
    out = out.replace(
      new RegExp(`(\\b(?:of|runs|op):\\s*)${alias}(?=\\.[A-Za-z]\\w*)`, "g"),
      (_, head) => head + api,
    );
  }
  return out;
}

/** Every `ui: <Ui>` clause of a model binds what the ui names. */
export function bindUiApis(text) {
  const declared = [...text.matchAll(/(?<![\w.])api\s+(\w+)(?=\s*(?:has\b|\{|$))/gm)].map(
    (m) => m[1],
  );
  if (declared.length === 0) return text;
  const uis = new Map();
  for (const b of uiBlocks(text)) {
    const head = text.slice(b.head, b.close).replace(/\/\/[^\n]*/g, "");
    // A `${…}` in the block is filled elsewhere in the file.
    const pool = /\$\{/.test(head) ? text.replace(/(?<![\w.])api\s+\w+[^\n]*/g, "") : head;
    const named = declared.filter((a) =>
      new RegExp(
        `(?<![\\w.])${a}\\.\\w|\\b(?:api|of):\\s*\\[?[^\\]\\n)]*(?<![\\w.])${a}\\b(?!\\s*:)`,
      ).test(pool),
    );
    uis.set(b.name, [...new Set([...(uis.get(b.name) ?? []), ...named])]);
  }
  let out = "";
  let last = 0;
  for (const m of text.matchAll(/(?<![\w.])deployable\s+(\$\{\w+\}|\w+)\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = closing(text, open);
    if (close < 0 || open < last) continue;
    const block = text.slice(open, close);
    const backend = /(?<![\w.])targets\s*:\s*(\$\{\w+\}|\w+)/.exec(block)?.[1] ?? m[1];
    // A `hosts:` mount has no binding block, so a ui that names an api is
    // mounted with `ui:`.
    const mounted = block.replace(
      /(?<![\w.])hosts\s*:\s*(?:\[\s*(\w+)\s*,?\s*\]|(\w+))/g,
      (all, listed, bare) => (uis.get(listed ?? bare)?.length ? `ui: ${listed ?? bare}` : all),
    );
    const next = mounted.replace(
      /(?<![\w.])ui\s*:\s*(\$\{\w+\}|\w+)(\s*\{([^{}]*)\})?/g,
      (all, ui, braces, entries) => {
        const named = uis.get(ui);
        if (!named) return all;
        if (named.length === 0) return `ui: ${ui}`;
        const now = [...(entries ?? "").matchAll(/(\w+)\s*:\s*(\w+)/g)].map((e) => e[1]);
        if (now.length === named.length && named.every((a) => now.includes(a))) return all;
        const sep = braces?.includes("\n") ? all : undefined;
        const list = named.map((a) => `${a}: ${backend}`);
        if (!sep) return `ui: ${ui} { ${list.join(", ")} }`;
        const pad = /\n([ \t]*)\S/.exec(entries)?.[1] ?? "  ";
        const end = /\n([ \t]*)$/.exec(entries)?.[1] ?? "";
        return `ui: ${ui} {\n${list.map((l) => pad + l).join(",\n")}\n${end}}`;
      },
    );
    out += text.slice(last, open) + next;
    last = close;
  }
  return out + text.slice(last);
}

/** Bind each whole model `text` writes in one literal; a wrapped one binds
 *  itself. */
function bindLiterals(text, file, ts) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const spans = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && n.expression.getText(source) === "bindUiApis") return;
    if (ts.isTemplateExpression(n) || ts.isStringLiteralLike(n)) {
      const at = n.getStart(source);
      if (uiBlocks(text.slice(at, n.end)).length > 0) spans.push([at, n.end]);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  let out = text;
  for (const [at, end] of spans.reverse()) {
    out = out.slice(0, at) + bindUiApis(out.slice(at, end)) + out.slice(end);
  }
  return out;
}

const HELPER = resolve(dirname(fileURLToPath(import.meta.url)), "../test/_helpers/bind-ui-apis.js");

/** Wrap each template whose ui is filled in per case; `ts` is the `typescript`
 *  module.  The clause inside it goes back to the bare `ui: <Ui>`. */
export function wrapFilledTemplates(text, file, ts) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const hits = [];
  const hosts = (t) => /(?<![\w.])(?:ui|hosts)\s*:\s*\[?\s*(\$\{\w+\}|\w+)/.test(t);
  const declares = (t) =>
    /(?<![\w.])api\s+(\w+|\$\{\w+\})\s+has\b|(?<![\w.])api\s+\w+\s*\{/.test(t);
  // A template spells its binding when it holds the api, the ui whole and the
  // deployable that hosts it; any part filled in from elsewhere needs the
  // finished text.
  const complete = (t) =>
    declares(t) &&
    hosts(t) &&
    uiBlocks(t).length > 0 &&
    !uiBlocks(t).some((b) => /\$\{/.test(t.slice(b.head, b.close)));
  const filled = (t) =>
    /(?<![\w.])system\s+(\w+|\$\{\w+\})\s*\{/.test(t) &&
    declares(text) &&
    hosts(text) &&
    !complete(t);
  const visit = (n) => {
    if (ts.isTemplateExpression(n)) {
      const at = n.getStart(source);
      const t = text.slice(at, n.end);
      const outer = n.parent;
      const wrapped =
        ts.isCallExpression(outer) && outer.expression.getText(source) === "bindUiApis";
      if (!wrapped && filled(t)) hits.push([at, n.end]);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  if (hits.length === 0) return text;
  let out = text;
  for (const [at, end] of hits.reverse()) {
    const t = out
      .slice(at, end)
      .replace(/((?<![\w.])ui\s*:\s*(?:\$\{\w+\}|\w+))\s*\{[^{}`]*\}/g, "$1");
    out = `${out.slice(0, at)}bindUiApis(${t})${out.slice(end)}`;
  }
  if (/import\s*\{[^}]*\bbindUiApis\b/.test(out)) return out;
  let path = relative(dirname(resolve(file)), HELPER);
  if (!path.startsWith(".")) path = `./${path}`;
  const last = [...source.statements].filter(ts.isImportDeclaration).pop();
  const pos = last ? last.end : 0;
  // The imports precede every template, so their offsets are unchanged.
  return `${out.slice(0, pos)}\nimport { bindUiApis } from "${path}";${out.slice(pos)}`;
}

/** Files about the binding itself, or that build it in code: spelled by hand. */
const HAND_SPELLED = new Set([
  "src/cli/new-templates.ts",
  "test/_helpers/api-reads.ts",
  "test/_helpers/bind-ui-apis.ts",
  "test/generator/elixir/i18n-runtime.test.ts",
  "test/language/parsing/hard-position-ast.snapshot.json",
  "test/language/fix-hints.test.ts",
  "test/language/targetable-census.test.ts",
  "test/language/ui-compose-binding-comma.test.ts",
  "test/language/validation/c-tier-mediums.test.ts",
  "test/system/api-binding-validation.test.ts",
  "test/system/clause-census.test.ts",
  "test/system/deployable-composition.test.ts",
  "test/system/diagnostic-firing-census.test.ts",
  "test/system/diagnostic-firing-table-keys.txt",
  "test/system/name-slot-census.rows-c.ts",
  "test/system/name-slot-census.rows-e.ts",
]);

/** Every tracked file that may hold a model. */
function modelFiles() {
  return execFileSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter(
      (f) =>
        /\.(ts|tsx|mts|mjs|txt|html|hbs|ddd)$/.test(f) &&
        !/^(src\/language\/generated|test\/fixtures\/baseline|scripts\/codemod)/.test(f) &&
        !HAND_SPELLED.has(f),
    );
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const check = args[0] === "--check";
  const files = check ? args.slice(1) : args;
  if (files.length === 0) files.push(...modelFiles());
  let changed = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    let next = dropApiParams(text, { fragments: !/\.ddd(\.txt)?$/.test(file) });
    if (/(^|\/)test\/.*\.ts$/.test(file)) {
      const { default: ts } = await import("typescript");
      next = bindLiterals(wrapFilledTemplates(next, file, ts), file, ts);
    } else {
      next = bindUiApis(next);
    }
    if (next === text) continue;
    changed++;
    if (!check) writeFileSync(file, next);
    process.stdout.write(`${file}\n`);
  }
  if (check && changed > 0) process.exit(1);
}
