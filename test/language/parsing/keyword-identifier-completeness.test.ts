// Keyword-as-identifier completeness gate (M-T5.18 Track B).
//
// Loom's house rule is "never steal a domain word": every keyword the grammar
// mints for its own structural syntax must stay usable as an ordinary
// identifier wherever a user would naturally write a domain name (a field, a
// parameter, a member read, …).  Langium tokenizes each keyword literal as its
// own token, so that admissibility is re-established by the one name rule
// (`Name` / `LooseName` in `ddd.langium`); this gate holds it at every position.
//
// This gate closes that hole the same way `print-completeness.test.ts` closes
// the printer hole: enumerate every keyword from the grammar via reflection,
// probe-parse it as an identifier in each position, and assert against a
// committed reality.  Two assertions:
//
//   1. DOMAIN-WORD FLOOR — a curated set of common domain identifiers MUST
//      parse as a field name, a parameter name, and a bare name-ref.  This is
//      the non-negotiable semantic guarantee (you can always declare a field
//      named `state` / `kind` / `money` / `error`), independent of the snapshot.
//
//   2. COVERAGE SNAPSHOT — the full keyword x position matrix is frozen in
//      `keyword-identifier-coverage.snapshot.json`.  Any drift (a NEW keyword,
//      a removed one, or a keyword whose admissibility changed) fails with a
//      diff, forcing a deliberate, reviewed snapshot update — that review IS
//      the checkpoint where "should this new keyword also be soft in position
//      X?" gets asked.  Update with `LOOM_UPDATE_KW_SNAPSHOT=1 npx vitest run
//      test/language/parsing/keyword-identifier-completeness.test.ts`.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { AstUtils, GrammarAST } from "langium";
import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { DddGrammar } from "../../../src/language/generated/grammar.js";
import { lowerFirst, snake, upperFirst } from "../../../src/util/naming.js";
import { regularPlural, withPlurals } from "../../_helpers/plurals.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(here, "keyword-identifier-coverage.snapshot.json");

/** Every identifier-shaped keyword literal the grammar declares, from the
 *  generated grammar AST (the same reflection source `print-completeness`
 *  reads).  Punctuation keywords (`:=`, `->`, `{`, …) are filtered out. */
function grammarKeywords(): string[] {
  const kws = new Set<string>();
  for (const node of AstUtils.streamAllContents(DddGrammar())) {
    if (GrammarAST.isKeyword(node)) {
      const v = node.value;
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) kws.add(v);
    }
  }
  return [...kws].sort();
}

/** One probe per identifier position: the candidate keyword `k` is spliced
 *  into a minimal source at that position, and we assert it PARSES (lexer +
 *  parser only — no linking/validation; we care that the surface admits the
 *  token as an identifier, not that the reference resolves). */
const POSITIONS: Record<string, (k: string) => string> = {
  // aggregate/VO/event field name — `Property.name`
  fieldName: (k) => `context C { aggregate A { ${k}: string } }`,
  // ...the SAME declaration, but not first in the body.  A member rule with a
  // trailing optional keyword clause (`FieldAccess`, the `TypeRef` union /
  // carrier suffixes, `check … message "…"`) swallows a following field NAMED
  // that keyword, because the grammar is newline-insensitive and the
  // repetition-exit is greedy — so `fieldName` alone reports a word as
  // admissible that is only admissible when it happens to come first
  // (pairwise finding F4; closed by `src/language/soft-keyword-colon-guard.ts`).
  // A word must be declarable ANYWHERE in the body, not just at the top of it.
  fieldNameAfterField: (k) => `context C { aggregate A { title: string\n ${k}: string } }`,
  // operation parameter name — `Parameter` -> `LooseName`
  paramName: (k) => `context C { aggregate A { name: string\n operation op(${k}: string) { } } }`,
  // member read after a dot — `MemberName`
  memberAccess: (k) => `context C { aggregate A { name: string\n derived d: string = this.${k} } }`,
  // bare identifier in expression position — `NameRefIdent`
  nameRef: (k) => `context C { aggregate A { name: string\n derived d: string = ${k} } }`,
  // assignment / call statement target — `LValueIdent`
  lValue: (k) => `context C { aggregate A { name: string\n operation op() { ${k} := 1 } } }`,
  // page/component reactive state field name — `StateFieldName`
  stateField: (k) => `system S { ui U { page P { state { ${k}: string } } } }`,
  // migration rename/backfill target — the migration `ColumnStep`'s field slot.
  // The SEVENTH position, and the one this gate did not cover: `ColumnStep`
  // reused the deliberately narrow `UserFieldName` (the `user { }` claim
  // shape) instead of the field-declaration name set, so 81 names you are
  // allowed to DECLARE could never be renamed or backfilled — only
  // `--allow-destructive` (data loss) or a raw `sql "…"` step.  Being able to
  // declare a field named `description` is not a guarantee if you can never
  // rename it, so this is a FLOOR position, not snapshot-only.
  migrationField: (k) =>
    `context C { aggregate A { ${k}: string } }\nmigration "m" { A.${k} -> renamed }`,
  // member-level declared names — the same words a field takes
  operationName: (k) => `context C { aggregate A { name: string\n operation ${k}() { } } }`,
  functionName: (k) => `context C { aggregate A { name: string\n function ${k}(): int = 1 } }`,
  enumValue: (k) => `context C { enum E { ${k}, other } }`,
  // call-argument label — `CallArgName`
  callArg: (k) => `context C { aggregate A { name: string\n operation op() { a.b(${k}: 1) } } }`,
};
const POSITION_KEYS = Object.keys(POSITIONS).sort();

// Common DDD field names that HAPPEN to be Loom keywords — these must always
// be declarable/usable as domain identifiers.  Only keywords appear here (a
// non-keyword like `status` never needed protecting); the test guards against
// typos by asserting each is a live grammar keyword.
const DOMAIN_WORD_FLOOR = [
  "action",
  "body",
  "command",
  "config",
  "connection",
  "description",
  "env",
  "error",
  "filter",
  "immutable",
  "instance",
  "internal",
  // `key` was a HARD keyword until M-FT.11 — minted by `Channel`'s `key:`
  // partition-field clause, it stole a field name as ordinary as `title`
  // (`key: string` on any lookup / config aggregate failed to parse, and the
  // error landed on the PREVIOUS line).
  "key",
  "kind",
  "literal",
  "managed",
  "money",
  "parent",
  "query",
  "response",
  "schema",
  "secret",
  "service",
  "stamp",
  "state",
  "store",
  "tenancy",
  "title",
  "token",
  "use",
].sort();
// The floor positions: the "declare or read a domain value" surface, where all
// floor words are (and must stay) admissible.  member-access / l-value / state
// coverage is looser across the six lists and is governed by the snapshot only.
// `fieldNameAfterField` is a floor position too: "you can name a field
// `secret`" is not a guarantee if it only holds when the field comes first.
/** The keywords that are the canonical PLURAL e2e slug of some aggregate name
 *  (`api.<snake(plural(Name))>` / `api.<lowerFirst(plural(Name))>` — the two
 *  plural forms `slugNamesAggregate` in `src/system/e2e-render.ts` accepts).
 *  Derived, not listed: each keyword is un-pluralised by the three inverse
 *  rules of `plural()` and kept when a candidate re-pluralises onto it. */
function pluralSlugKeywords(keywords: readonly string[]): string[] {
  return keywords.filter((k) => {
    const stems = [k.slice(0, -1), k.slice(0, -2), `${k.slice(0, -3)}y`].filter(
      (s) => s.length > 0,
    );
    return stems.some((stem) => {
      const name = upperFirst(stem);
      // the regular plural a model is most likely to declare
      const slug = regularPlural(name);
      return snake(slug) === k || lowerFirst(slug) === k;
    });
  });
}

const FLOOR_POSITIONS = [
  "fieldName",
  "fieldNameAfterField",
  "paramName",
  "nameRef",
  "migrationField",
] as const;

describe("keyword-as-identifier completeness (M-T5.18 Track B)", () => {
  let parse: ReturnType<typeof parseHelper>;
  let parser: ReturnType<typeof createDddServices>["Ddd"]["parser"]["LangiumParser"];
  let coverage: Record<string, string[]>;

  // The matrix asks only whether the text parses, so it runs the parser alone:
  // a document build per cell costs several times as much and adds nothing.
  const parsesClean = (src: string): boolean => {
    const result = parser.parse(withPlurals(src));
    return result.lexerErrors.length === 0 && result.parserErrors.length === 0;
  };

  beforeAll(async () => {
    const { Ddd } = createDddServices(NodeFileSystem);
    parse = parseHelper(Ddd);
    parser = Ddd.parser.LangiumParser;
    coverage = {};
    for (const k of grammarKeywords()) {
      const soft: string[] = [];
      for (const pos of POSITION_KEYS) {
        if (parsesClean(POSITIONS[pos](k))) soft.push(pos);
      }
      coverage[k] = soft;
    }
    // Budget: every keyword at every position, all in this one hook, so the
    // ceiling is generous (a timeout here reports only as "the suite failed").
  }, 300_000);

  it("every DOMAIN_WORD_FLOOR term is a live grammar keyword", () => {
    const keywords = new Set(grammarKeywords());
    const missing = DOMAIN_WORD_FLOOR.filter((w) => !keywords.has(w));
    expect(
      missing,
      `floor words no longer keywords (drop them from the floor): ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("common domain words stay usable as field / param / name-ref identifiers", () => {
    const breaks: string[] = [];
    for (const w of DOMAIN_WORD_FLOOR) {
      const soft = coverage[w] ?? [];
      const missing = FLOOR_POSITIONS.filter((p) => !soft.includes(p));
      if (missing.length > 0) breaks.push(`${w} → not admitted at: ${missing.join(", ")}`);
    }
    expect(
      breaks,
      `A keyword stole a common domain identifier. Re-admit it as a soft keyword in the failing position's rule (LooseName / NameRefIdent / PropertyName):\n  ${breaks.join("\n  ")}`,
    ).toEqual([]);
  });

  // SLUG FLOOR (wave C3 D2).  `aggregate Claim` declares cleanly, but its
  // canonical page-object slug `claims` is the `auth { claims: … }` keyword, so
  // `ui.claims.create()` failed to parse in a `test e2e` block — the aggregate
  // was declarable and unaddressable.  Every keyword that is the plural slug
  // of SOME aggregate name must be admitted after a `.` (`MemberName`).
  it("every keyword that is an aggregate's plural e2e slug parses as a member", async () => {
    const slugs = pluralSlugKeywords(grammarKeywords());
    // Vacuity guard: the defect's own keyword is in the derived set.
    expect(slugs).toContain("claims");
    const breaks = slugs.filter((k) => !(coverage[k] ?? []).includes("memberAccess"));
    expect(
      breaks,
      `A plural-shaped keyword is some aggregate's e2e slug (ui.<slug>) and does not parse after a '.'. Admit it in MemberName (src/language/ddd.langium): ${breaks.join(", ")}`,
    ).toEqual([]);
    // The same slug as a CALL STATEMENT (`ui.claims.file(rec)` on its own
    // line) goes through `LValue`'s tail, not `MemberName`.
    const stmtBreaks: string[] = [];
    for (const k of slugs) {
      const src = `context C { aggregate A { name: string\n operation op() { ui.${k}.go() } } }`;
      if (!parsesClean(src)) stmtBreaks.push(k);
    }
    expect(
      stmtBreaks,
      `A plural-slug keyword does not parse as a call-statement segment (ui.<slug>.<op>(…)). Admit it in LValueTail via PluralSlugKeyword: ${stmtBreaks.join(", ")}`,
    ).toEqual([]);
    // The e2e surface itself, not just the probe position.
    const doc = await parse(
      withPlurals(`system S {
      subdomain D { context C has handlers {
        aggregate Claim is optimisticallyConcurrent, has crud { title: string }
      } }
      api A has routes(of: D)
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
      ui Web has scaffold(subdomains: [D]) { }
      deployable w { platform: web targets: d ui: Web port: 3000 design: shadcn }
      test e2e "addressable" against w {
        let c = ui.claims.create({ title: "x" })
        ui.claims.update(c, { title: "y" })
        expect(ui.claims.getById(c).title).toBe("y")
      }
    }`),
    );
    expect(doc.parseResult.parserErrors.map((e) => e.message)).toEqual([]);
  });

  it("a word declarable as a field is usable in every other name position", () => {
    // One word each, for a real ambiguity: an assignment or call statement
    // cannot start with `notFound` (the `notFound` statement), and a call label
    // is never `sort` (the repository read's sort slot).
    const EXCEPT: Record<string, string[]> = { notFound: ["lValue"], sort: ["callArg"] };
    const breaks: string[] = [];
    for (const [word, admitted] of Object.entries(coverage)) {
      if (!admitted.includes("fieldName")) continue;
      const missing = POSITION_KEYS.filter(
        (p) => !admitted.includes(p) && !EXCEPT[word]?.includes(p),
      );
      if (missing.length > 0) breaks.push(`${word} → not admitted at: ${missing.join(", ")}`);
    }
    expect(breaks).toEqual([]);
  });

  it("keyword identifier-coverage matches the committed snapshot", () => {
    if (process.env.LOOM_UPDATE_KW_SNAPSHOT === "1" || !existsSync(SNAPSHOT)) {
      writeFileSync(SNAPSHOT, `${JSON.stringify(coverage, null, 2)}\n`);
    }
    const expected: Record<string, string[]> = JSON.parse(readFileSync(SNAPSHOT, "utf8"));

    const liveKeys = Object.keys(coverage);
    const snapKeys = Object.keys(expected);
    const added = liveKeys.filter((k) => !(k in expected)).sort();
    const removed = snapKeys.filter((k) => !(k in coverage)).sort();
    const changed = liveKeys
      .filter((k) => k in expected)
      .filter(
        (k) =>
          JSON.stringify(coverage[k].slice().sort()) !== JSON.stringify(expected[k].slice().sort()),
      )
      .map((k) => `${k}: snapshot [${expected[k].join(", ")}] → live [${coverage[k].join(", ")}]`);

    const drift = [
      ...added.map(
        (k) =>
          `+ NEW keyword '${k}' [${coverage[k].join(", ")}] — confirm it's admissible in every identifier position it should be, then update the snapshot`,
      ),
      ...removed.map((k) => `- keyword '${k}' gone from the grammar`),
      ...changed.map((c) => `~ ${c}`),
    ];
    expect(
      drift,
      `Keyword identifier-coverage drifted from the snapshot. If intended, refresh with LOOM_UPDATE_KW_SNAPSHOT=1:\n  ${drift.join("\n  ")}`,
    ).toEqual([]);
  });
});
