// Every rule `docs/target-language.md` states with a refusal, a warning or an
// absence has a row in `target-language-rules.txt` that says what enforces it.
// Once version 1 is cut, a refusal of something the reference allows is a
// breaking change, so a rule nothing enforces has to show before then.
//
// A row is `<what enforces it> <= <the sentence>`, keyed by the sentence (the
// status cell is not part of it).  What enforces a rule is one of:
//
//   loom.a loom.b          these diagnostics; `diagnostic-firing-census.test.ts`
//                          holds each code to a model that raises it
//   no syntax in ctx: …    there is nothing to write it with: the text does not
//                          parse in that block
//   run time               the generated app; no model can break it
//   tool                   a CLI command or the conformance gate
//   nothing to write       the sentence says what the language has or means
//   unenforced #N until D  nothing yet: the issue, and when to look again
//
// After an edit of the page, `LOOM_RULES_UPDATE=1` moves the row of a reworded
// sentence and writes `todo` for a new one.

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { codeOfMessageKey, DIAGNOSTIC_MESSAGES } from "../../src/diagnostics/messages.js";
import { UNCOVERED } from "./diagnostic-firing-census.data.js";

const at = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const PAGE = fs.readFileSync(at("docs/target-language.md"), "utf8");
const FILE = at("test/system/target-language-rules.txt");
const UPDATE =
  "run `LOOM_RULES_UPDATE=1 npx vitest run test/system/target-language-rules.test.ts`, then fill in each `todo`";

const STATES_A_RULE =
  /\brefus\w*|\berrors?\b|\bwarn\w*|\blegal only|\bnot allowed|\brequired\b|\bremoved\b|\bnot part of the language|\bthere (?:is|are) no\b|\bmust\b|\bcannot\b|\bmay not\b|`loom\./i;

/** The page's sentences that state a rule: table cells without the first (the
 *  construct) and the last (the status), and the list items. */
function rulesOf(page: string): string[] {
  const out = new Set<string>();
  let fenced = false;
  for (const line of page.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced || line.startsWith("```")) continue;
    let body: string;
    if (line.startsWith("- ")) body = line.slice(2);
    else if (line.startsWith("| ") && !line.startsWith("| -")) {
      const cells = line.split(/(?<!\\)\|/).slice(1, -1);
      body = cells
        .slice(1, cells.length >= 3 ? -1 : undefined)
        .map((c) => c.trim())
        .join(" ");
    } else continue;
    for (const s of body.split(/(?<=[.;:])\s+(?=[A-Z`(])/)) if (STATES_A_RULE.test(s)) out.add(s);
  }
  return [...out];
}

interface Row {
  readonly by: string;
  readonly rule: string;
}

function rowsOf(text: string): Row[] {
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const cut = l.indexOf(" <= ");
      return { by: l.slice(0, cut), rule: l.slice(cut + 4) };
    });
}

/** How much of two sentences is the same words, 0 to 1. */
function likeness(a: string, b: string): number {
  const words = (s: string) => new Set(s.toLowerCase().match(/\w+/g) ?? []);
  const [x, y] = [words(a), words(b)];
  const both = [...x].filter((w) => y.has(w)).length;
  return both / Math.max(x.size, y.size, 1);
}

/** `rows` brought to the page's `rules`, in the page's order. */
function updated(rules: readonly string[], rows: readonly Row[]): string {
  const by = new Map(rows.map((r) => [r.rule, r.by]));
  const orphans = rows.filter((r) => !rules.includes(r.rule));
  return `${rules
    .map((rule) => {
      const known = by.get(rule);
      if (known !== undefined) return `${known} <= ${rule}`;
      const best = orphans
        .map((r) => ({ r, score: likeness(r.rule, rule) }))
        .sort((p, q) => q.score - p.score)[0];
      if (!best || best.score < 0.6) return `todo <= ${rule}`;
      orphans.splice(orphans.indexOf(best.r), 1);
      return `${best.r.by} <= ${rule}`;
    })
    .join("\n")}\n`;
}

const rules = rulesOf(PAGE);
if (process.env.LOOM_RULES_UPDATE)
  fs.writeFileSync(FILE, updated(rules, rowsOf(fs.readFileSync(FILE, "utf8"))));
const rows = rowsOf(fs.readFileSync(FILE, "utf8"));

const PLAIN = new Set(["run time", "tool", "nothing to write"]);
const NO_SYNTAX = /^no syntax in (ctx|agg|sub|api|dep): (.+)$/;
const UNENFORCED = /^unenforced #\d+ until (\d{4}-\d{2}-\d{2})$/;
const isCodes = (by: string): boolean => /^loom\.\S+( loom\.\S+)*$/.test(by);

/** A model with `text` in one of its blocks. */
const modelWith = (block: string, text: string): string => {
  const put = (b: string): string => (b === block ? text : "");
  return `system S {
  subdomain D {
    context C has handlers { aggregate Order has crud { code: string ${put("agg")} } ${put("ctx")} }
    ${put("sub")}
  }
  api A has routes(of: D) { ${put("api")} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 ${put("dep")} }
}
language Domain { term Order { plural: Orders } }`;
};
const parseErrors = async (source: string): Promise<string[]> =>
  (await validate(source)).diagnostics
    .filter((d) => d.code === "loom.parse-error")
    .map((d) => d.message);

describe("the rules of docs/target-language.md", () => {
  it("each have a row that says what enforces them", () => {
    expect(rules.length).toBeGreaterThan(200);
    const listed = new Set(rows.map((r) => r.rule));
    expect(
      rules.filter((r) => !listed.has(r)),
      `rules with no row: ${UPDATE}`,
    ).toEqual([]);
    expect(
      rows.filter((r) => !rules.includes(r.rule)).map((r) => r.rule),
      `rows whose rule is gone from the page: ${UPDATE}`,
    ).toEqual([]);
  });

  it("name an enforcement of a known form", () => {
    expect(
      rows.filter(
        ({ by }) => !PLAIN.has(by) && !isCodes(by) && !NO_SYNTAX.test(by) && !UNENFORCED.test(by),
      ),
    ).toEqual([]);
  });

  it("name codes of the catalog that a model raises", () => {
    const codes = new Set(
      (Object.keys(DIAGNOSTIC_MESSAGES) as (keyof typeof DIAGNOSTIC_MESSAGES)[]).map(
        codeOfMessageKey,
      ),
    );
    const unproved = new Set<string>(UNCOVERED);
    const named = rows.filter((r) => isCodes(r.by)).flatMap((r) => r.by.split(" "));
    expect(named.length).toBeGreaterThan(150);
    expect(named.filter((c) => !codes.has(c) || unproved.has(c))).toEqual([]);
  });

  it("name syntax that does not parse, in a model that otherwise does", async () => {
    expect(await parseErrors(modelWith("", ""))).toEqual([]);
    const absent = rows.flatMap((r) => NO_SYNTAX.exec(r.by) ?? []).length / 3;
    expect(absent).toBeGreaterThan(3);
    for (const { by } of rows) {
      const m = NO_SYNTAX.exec(by);
      if (m) expect(await parseErrors(modelWith(m[1]!, m[2]!)), by).not.toEqual([]);
    }
  });

  it("park a rule nothing enforces for a while only", () => {
    const today = Date.now();
    const halfYear = 183 * 24 * 3600 * 1000;
    const due = rows.flatMap((r) => {
      const until = UNENFORCED.exec(r.by)?.[1];
      if (until === undefined) return [];
      const left = Date.parse(until) - today;
      return left > 0 && left < halfYear ? [] : [`${r.by}: ${r.rule}`];
    });
    expect(due, "enforce the rule, or set a new date within half a year").toEqual([]);
  });
});

describe("the update", () => {
  it("keeps a row, moves a reworded one, asks about a new one and drops a gone one", () => {
    const before: Row[] = [
      { by: "loom.a", rule: "A role is written bare, and a string is an error." },
      { by: "run time", rule: "The gone one is refused." },
    ];
    const after = updated(
      [
        "A role is always written bare, and a string is an error.",
        "Two deployables may not host one context.",
      ],
      before,
    );
    expect(rowsOf(after).map((r) => r.by)).toEqual(["loom.a", "todo"]);
  });

  it("does not read the status cell", () => {
    const row = (status: string) => rulesOf(`| X | It is refused. | ${status} |`);
    expect(row("coming")).toEqual(["It is refused."]);
    expect(row("today")).toEqual(row("coming"));
  });
});

/** Grammar words the page does not name; the language reference documents them. */
const UNNAMED_WORDS =
  "PATCH PUT abstract clientId clientSecret dotnet elixir env favicon feliz flutter java keyPrefix " +
  "ogImage python readonly sessions sql tablePrefix urlStyle valueobject";

describe("the words of the grammar", () => {
  it("are on the page, or listed here and in the language reference", () => {
    const grammar = fs
      .readFileSync(at("src/language/ddd.langium"), "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const words = new Set([...grammar.matchAll(/'([A-Za-z][\w-]*)'/g)].map((m) => m[1]!));
    expect(words.size).toBeGreaterThan(200);
    const has = (text: string, w: string): boolean => new RegExp(`\\b${w}\\b`).test(text);
    expect(
      [...words].filter((w) => !has(PAGE, w)).sort(),
      "a new word is documented in docs/target-language.md",
    ).toEqual(UNNAMED_WORDS.split(" ").sort());
    const dir = at("docs/language-reference/");
    const reference = fs
      .readdirSync(dir)
      .map((f) => fs.readFileSync(dir + f, "utf8"))
      .join("\n");
    expect(UNNAMED_WORDS.split(" ").filter((w) => !has(reference, w))).toEqual([]);
  });
});
