// Every ```ddd fence a reader can see parses, in the language as it is now.
//
// `first-run-examples-parse.test.ts` VALIDATES the fences that are whole
// programs (`system …`) and syntax-checks `subdomain` / `context` fragments.
// That leaves most fences — a lone aggregate, an operation, a page body, a
// `deployable`, a sketch with `…` — unread, and those are where stale syntax
// accumulates.  This gate asks two questions of every fence.
//
// SYNTAX: is there a minimal host the fragment parses in?  A fence passes
// when, as written or with its elision markers (`…` / `...`) removed, ANY
// host below parses it with no lexer or parser error.  The hosts are the
// places a fragment can legitimately live: as a whole file, split by
// declaration kind into system / subdomain / context / aggregate / ui / api
// members, as statements in an operation or test body, as a page body.
//
// CURRENT: does it avoid every removed form?  A removed name (a retired
// capability, a dropped resource kind) still parses, which makes the syntax
// question blind to it.  The fence is validated in the first host that parses it, and
// any removed-form diagnostic (`REMOVED_FORM`) fails it; so does a read
// through a plural repository name (`Orders.get(id)`), since an aggregate is
// read by its own name (`Order.get(id)`) — in a fragment the aggregate is
// often undeclared, so that check reads the text, and skips a receiver the
// fence also names as a type (a projection is read by its own name).
//
// A fence that fails on purpose (a doc showing an error, a template
// placeholder) or stale syntax awaiting a tracked fix carries an opt-out
// marker on the line right above it:
//
//   <!-- ddd-fence: skip — intentional: <why> -->
//   <!-- ddd-fence: skip — #NNNN -->
//
// The opt-outs ratchet: their count must equal OPT_OUT_CEILING (adding one is
// a reviewed edit of the ceiling; removing one lowers it), a marked fence
// that passes both checks fails, and the adopter-path docs (ADOPTER_DOCS)
// take only `intentional:` opt-outs.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseRawResult, parseString } from "../_helpers/index.js";

const ROOT = join(import.meta.dirname, "..", "..");

/** The docs a newcomer reads in their first hour. */
const ADOPTER_DOCS: readonly RegExp[] = [
  /^README\.md$/,
  /^docs\/README\.md$/,
  /^docs\/language-reference\//,
  /^docs\/page-metamodel\.md$/,
  /^docs\/scaffold-macros\.md$/,
  /^docs\/customization-gradient\.md$/,
  /^examples\/[^/]+\.md$/,
];

/** The number of fences that carry an opt-out marker.  Exact, both ways. */
const OPT_OUT_CEILING = 3;

/** The codes that name a removed or later-version form. */
const REMOVED_FORM = /^loom\.(removed-[a-z-]+|api-from-removed|workflow-steps-later-version)$/;

/** A repository verb on a plural PascalCase receiver: the removed
 *  `repository` declaration's name, where the aggregate's own name goes. */
const PLURAL_REPOSITORY_READ =
  /\b([A-Z][A-Za-z0-9]*[^s]s)\.(get|find|all|getBy|findBy|remove|history|events)\(/g;

// ---------------------------------------------------------------------------

function mdFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "_site" || e.name === "_template") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) mdFiles(p, acc);
    else if (e.name.endsWith(".md")) acc.push(p);
  }
  return acc;
}

const CORPUS = [
  join(ROOT, "README.md"),
  join(ROOT, "CLAUDE.md"),
  ...mdFiles(join(ROOT, ".claude", "skills")),
  ...mdFiles(join(ROOT, "docs")),
  ...mdFiles(join(ROOT, "examples")),
  ...mdFiles(join(ROOT, "journey")),
  ...readdirSync(join(ROOT, "packages"))
    .map((p) => join(ROOT, "packages", p, "README.md"))
    .filter(existsSync),
  join(ROOT, "vscode", "README.md"),
].filter(existsSync);

type Fence = {
  readonly rel: string;
  readonly line: number;
  readonly text: string;
  /** The opt-out marker's reason, when the line above the fence carries one. */
  readonly optOut?: string;
};

const OPT_OUT = /^\s*<!-- ddd-fence: skip — (.+?) -->\s*$/;

function fencesOf(file: string): Fence[] {
  const md = readFileSync(file, "utf8");
  const rel = relative(ROOT, file);
  return [...md.matchAll(/```(?:ddd|loom)[^\n]*\n([\s\S]*?)```/g)].map((m) => {
    const before = md.slice(0, m.index).split("\n");
    const above = before[before.length - 2] ?? "";
    return {
      rel,
      line: before.length,
      text: m[1] ?? "",
      optOut: above.match(OPT_OUT)?.[1],
    };
  });
}

// --- the hosts -------------------------------------------------------------

/** Column-0 declaration heads, by the host they belong in. */
const TOP = /^(system|requirement|solution|testCase|import|macro|migration)\b/;
const SUBDOMAIN_MEMBER = /^(context|permissions)\b/;
const CONTEXT_MEMBER =
  /^(abstract\s+)?(aggregate|valueObject|valueobject|enum|event|repository|criterion|retrieval|workflow|commandHandler|queryHandler|error|command|query|response|payload|domainService|projection|policy|channel|filter|stamp|seed)\b/;
const AGGREGATE_MEMBER =
  /^(operation|invariant|private\s+invariant|derived|entity|contains|create|destroy|apply|unique|index|implements|[a-z]\w*\s*:(?!=))/;
const UI_MEMBER = /^(page|component|area|menu|store)\b/;
const PAGE_MEMBER = /^(state|action|(route|title)\s*:)/;
const API_MEMBER = /^route\b/;
const STATEMENT =
  /^(let|for|if|return|emit|expect|precondition|requires|match|[a-z]\w*(\.\w+)*\s*(:=|\+=|-=)|[A-Za-z]\w*(\.\w+)*\()/;
const UI_EXPRESSION = /^[A-Z]\w*\s*[{(]/;
const UI_ARGUMENT = /^(data|empty|loading|trigger):/;

/** Drop a trailing `// …` comment from the last line of `expr` — one that
 *  starts outside a string literal. */
function stripLineComment(expr: string): string {
  let inString = false;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === '"' && expr[i - 1] !== "\\") inString = !inString;
    else if (!inString && c === "/" && expr[i + 1] === "/") {
      const lineEnd = expr.indexOf("\n", i);
      if (lineEnd === -1) return expr.slice(0, i).trimEnd();
    }
  }
  return expr;
}

/** Split a fragment at column-0 declaration heads and put each chunk in the
 *  host its head belongs in.  Continuation lines (indented, closing braces,
 *  comments) stay with the current chunk. */
function byKind(block: string): string {
  const b: Record<string, string[]> = {
    top: [],
    sub: [],
    ctx: [],
    agg: [],
    stmt: [],
    ui: [],
    page: [],
    body: [],
    arg: [],
    api: [],
    sys: [],
  };
  let into = b.sys;
  for (const line of block.split("\n")) {
    if (/^[^\s/}\])]/.test(line)) {
      into = TOP.test(line)
        ? b.top
        : SUBDOMAIN_MEMBER.test(line)
          ? b.sub
          : CONTEXT_MEMBER.test(line)
            ? b.ctx
            : UI_ARGUMENT.test(line)
              ? b.arg
              : AGGREGATE_MEMBER.test(line)
                ? b.agg
                : UI_MEMBER.test(line)
                  ? b.ui
                  : PAGE_MEMBER.test(line)
                    ? b.page
                    : API_MEMBER.test(line)
                      ? b.api
                      : UI_EXPRESSION.test(line)
                        ? b.body
                        : STATEMENT.test(line)
                          ? b.stmt
                          : b.sys;
    }
    into.push(line);
  }
  const join_ = (xs: string[]) => xs.join("\n");
  const aggregate =
    b.agg.length || b.stmt.length
      ? `aggregate DocAgg {\n${join_(b.agg)}\n${b.stmt.length ? `operation docOp() {\n${join_(b.stmt)}\n}\n` : ""}}\n`
      : "";
  const context =
    b.ctx.length || aggregate ? `context DocCtx {\n${join_(b.ctx)}\n${aggregate}}\n` : "";
  const subdomain =
    context || b.sub.length ? `subdomain DocSub {\n${context}${join_(b.sub)}\n}\n` : "";
  // One body expression per column-0 line; a trailing `// …` comment would
  // swallow the separating comma, so it goes first.
  const expressions = [
    ...b.body
      .join("\n")
      .split(/\n(?=\S)/)
      .map((e) => stripLineComment(e).replace(/,\s*$/, ""))
      .filter((e) => e.trim() !== ""),
    ...(b.arg.length ? [`QueryView { of: docRows, ${join_(b.arg)} }`] : []),
  ];
  const page =
    b.page.length || b.body.length || b.arg.length
      ? `page DocPage {\n${join_(b.page)}\n${
          b.body.length || b.arg.length ? `body: Stack {\n${expressions.join(",\n")}\n}\n` : ""
        }}\n`
      : "";
  const ui = b.ui.length || page ? `ui DocUi {\n${join_(b.ui)}\n${page}}\n` : "";
  const api = b.api.length ? `api DocApi has routes(of: DocSub) {\n${join_(b.api)}\n}\n` : "";
  return `${join_(b.top)}\nsystem DocSystem {\n${subdomain}${ui}${api}${join_(b.sys)}\n}\n`;
}

const wrap =
  (...open: string[]) =>
  (block: string) =>
    `${open.map((o) => `${o} {\n`).join("")}${block}\n${"}\n".repeat(open.length)}`;

const HOSTS: readonly ((block: string) => string)[] = [
  (block) => block,
  byKind,
  wrap("system S"),
  wrap("system S", "subdomain D", "context C"),
  wrap("system S", "subdomain D", "context C", "aggregate A"),
  wrap("system S", "subdomain D", "context C", "aggregate A", "operation o()"),
  wrap("system S", "subdomain D", "context C", "workflow w"),
  wrap("system S", 'test e2e "t" against x'),
  wrap("system S", "ui U"),
  wrap("system S", "ui U", "page P"),
  (block) => `system S {\nui U {\npage P {\nbody: ${block}\n}\n}\n}\n`,
];

const parses = (text: string): boolean => {
  const r = parseRawResult(text);
  return r.lexerErrors.length === 0 && r.parserErrors.length === 0;
};

/** The block with its elision markers removed, and the separators they leave
 *  dangling (`{ a, … }` → `{ a }`). */
const deElided = (block: string): string =>
  block.replace(/…|\.\.\./g, "").replace(/,(\s*[}\])])/g, "$1");

/** A fence inside a list item is indented as a whole; drop the common indent
 *  so its declarations sit at column 0, where `byKind` reads their heads. */
function dedent(block: string): string {
  const lines = block.split("\n");
  const indent = Math.min(
    ...lines.filter((l) => l.trim() !== "").map((l) => l.match(/^ */)?.[0].length ?? 0),
  );
  return Number.isFinite(indent) ? lines.map((l) => l.slice(indent)).join("\n") : block;
}

function fenceParses(text: string): boolean {
  return [dedent(text), deElided(dedent(text))].some((variant) =>
    HOSTS.some((host) => parses(host(variant))),
  );
}

/** The first parse error under the split-by-kind host — the most specific
 *  one — for the failure message. */
function firstError(text: string): string {
  const r = parseRawResult(byKind(deElided(dedent(text))));
  return [...r.lexerErrors, ...r.parserErrors][0]?.message ?? "(no error)";
}

// ---------------------------------------------------------------------------

/** The first host that parses the fence, as the text to validate. */
function parsingHost(text: string): string | undefined {
  for (const variant of [dedent(text), deElided(dedent(text))])
    for (const host of HOSTS) {
      const source = host(variant);
      if (parses(source)) return source;
    }
  return undefined;
}

/** The removed forms a fence uses, as `code: message` lines. */
async function removedForms(text: string): Promise<string[]> {
  // A receiver the fence also names as a type or declaration (a projection
  // `Totals`, read by its own name) is no repository.
  const plural = [...text.matchAll(PLURAL_REPOSITORY_READ)]
    .filter((m) => !new RegExp(`\\b${m[1]}\\b(?!\\.)`).test(text))
    .map((m) => `plural repository read: ${m[0]}…) — read the aggregate by its own name`);
  const source = parsingHost(text);
  if (!source) return plural;
  const { diagnostics } = await parseString(source, { validate: true });
  const removed = diagnostics
    .filter((d) => REMOVED_FORM.test(String(d.code ?? "")))
    .map((d) => `${String(d.code)}: ${d.message}`);
  return [...new Set([...removed, ...plural])];
}

const fences = CORPUS.flatMap(fencesOf);

/** Every fence's findings: its first parse error, or its removed forms. */
const findings = async (): Promise<Map<Fence, string[]>> => {
  const out = new Map<Fence, string[]>();
  for (const f of fences) {
    if (!fenceParses(f.text)) out.set(f, [`parse: ${firstError(f.text)}`]);
    else {
      const removed = await removedForms(f.text);
      if (removed.length) out.set(f, removed);
    }
  }
  return out;
};

describe("every ```ddd fence in the docs parses, in the current language", () => {
  let found = new Map<Fence, string[]>();
  beforeAll(async () => {
    found = await findings();
  }, 300_000);

  it("reaches a real corpus", () => {
    // A matcher that silently found nothing would pass every check below.
    expect(fences.length).toBeGreaterThan(400);
    expect(new Set(fences.map((f) => f.rel)).size).toBeGreaterThan(40);
    expect(fences.some((f) => f.rel.startsWith(".claude/skills/"))).toBe(true);
  });

  it("every failing fence is fixed or opted out", () => {
    const unmarked = [...found]
      .filter(([f]) => f.optOut === undefined)
      .map(
        ([f, why]) =>
          `${f.rel}:${f.line} — ${why.join("\n      ")}\n    ${f.text.trim().split("\n")[0]}`,
      );
    expect(unmarked, "fix the fence, or mark it `<!-- ddd-fence: skip — … -->`").toEqual([]);
  });

  it("every opted-out fence still fails (the markers ratchet)", () => {
    const stale = fences
      .filter((f) => f.optOut !== undefined && !found.has(f))
      .map((f) => `${f.rel}:${f.line}`);
    expect(stale, "the fence passes now: delete its marker and lower OPT_OUT_CEILING").toEqual([]);
  });

  it("the opt-outs give a reason and match the ceiling exactly", () => {
    const marked = fences.filter((f) => f.optOut !== undefined);
    for (const f of marked)
      expect(f.optOut, `${f.rel}:${f.line}`).toMatch(/^(intentional: .+|#\d+)$/);
    expect(
      marked.length,
      "a new opt-out raises OPT_OUT_CEILING in review; a removed one lowers it",
    ).toBe(OPT_OUT_CEILING);
  });

  it("the adopter-path docs opt out only blocks that are invalid on purpose", () => {
    const bad = fences
      .filter(
        (f) =>
          f.optOut !== undefined &&
          ADOPTER_DOCS.some((re) => re.test(f.rel)) &&
          !f.optOut.startsWith("intentional:"),
      )
      .map((f) => `${f.rel}:${f.line}`);
    expect(bad).toEqual([]);
  });
});
