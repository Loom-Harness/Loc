// ---------------------------------------------------------------------------
// Phase ① parse-error reporting — the two things a syntax error has to do.
//
// SAY WHAT IS WRONG, SHORTLY.  Chevrotain's default "no viable alternative"
// message dumps every lookahead path it considered:
//
//     Expecting: one of these possible Token sequences:
//       1. [mantine]
//       2. [shadcn]
//       … 12 more numbered lines …
//     but found: 'mantinee'
//
// That is a machine's working, not a diagnostic — and on wider alternations
// it runs to over a hundred numbered lines.  Every alternative here is a
// CLOSED SET the author was choosing from (design packs, platforms, storage
// kinds, keywords in a member position), so the useful reply is the nearest
// member of that set plus a handful of the rest.  `buildNoViableAltMessage`
// and `buildEarlyExitMessage` below render exactly that, with the candidate
// list capped at `MAX_CANDIDATES`.
//
// POINT AT THE CAUSE.  Loom's parser runs on chevrotain's ALL(*) lookahead,
// which picks an alternative by SIMULATING it against the real token stream.
// So a `Stack { … }` whose body contains a syntax error 17 lines down does
// not fail inside `Stack` — the whole `BuilderCall` alternative simply loses
// the lookahead race to bare `NameRef`, and the error surfaces at `Stack`'s
// own `{`, followed by a run of recovery cascades.  The author is sent to a
// line that is correct.
//
// `refineParseErrorOffset` walks that back: a mismatch ON a `{` whose
// preceding token is a plain name is the signature of a swallowed builder
// call, so we re-parse from that name with the `BuilderCall` rule and take
// the position the inner parse fails at.  The inner parse can hit the same
// shape one level down (`Stack { … Text { … } … }`), so it iterates, and
// each step must move strictly forward — the walk terminates on the
// innermost failure or gives up and keeps the original position.
//
// Layering: `src/language/` (phase ①), imported by `ddd-module.ts` for the
// service bindings.  Node-free, so the playground gets the same messages.
// ---------------------------------------------------------------------------

import type { IRecognitionException, IToken, TokenType } from "chevrotain";
import type { LangiumCoreServices, ParseResult } from "langium";
import { AstUtils, GrammarAST, LangiumParserErrorMessageProvider } from "langium";
import { diagMessage } from "../diagnostics/messages.js";
import { nearestName } from "../util/edit-distance.js";
import { DddGrammar } from "./generated/grammar.js";
import {
  isFieldNameKeyword,
  isGrammarKeyword,
  isNameOnlyKeywordIn,
  isSoftKeyword,
} from "./soft-keywords.js";

/** How many of the expected tokens a message names before it stops.  Five is
 *  enough to show the SHAPE of the closed set (`node`, `dotnet`, `react`, …)
 *  without turning the diagnostic back into a token dump. */
const MAX_CANDIDATES = 5;

/** How many nested builder-call levels the position walk will descend before
 *  giving up.  A page body nests a handful deep; the bound only exists so a
 *  pathological input cannot spin. */
const MAX_REFINEMENT_DEPTH = 24;

/** Keyword token types are minted from the literal they match, so their
 *  `name` IS the source text (`mantine`, `platform`, `{`).  Terminals keep
 *  their grammar name (`ID`, `STRING`, `INT`).  Only the former is worth
 *  quoting back at the author or running a did-you-mean over. */
function isKeywordToken(tt: TokenType): boolean {
  return typeof tt.PATTERN === "string";
}

/** The source text a token type stands for. */
function labelOf(tt: TokenType): string {
  const raw = tt.LABEL ?? tt.name;
  return raw.endsWith(":KW") ? raw.slice(0, raw.length - 3) : raw;
}

/** The distinct FIRST tokens of the lookahead paths, in grammar order.
 *  Only the first token of each path can be the one that was expected HERE;
 *  the rest of a path describes what would follow, which is noise at the
 *  point of failure. */
function firstTokenLabels(paths: TokenType[][]): { keywords: string[]; terminals: string[] } {
  const keywords: string[] = [];
  const terminals: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const head = path[0];
    if (!head) continue;
    const label = labelOf(head);
    if (seen.has(label)) continue;
    seen.add(label);
    (isKeywordToken(head) ? keywords : terminals).push(label);
  }
  return { keywords, terminals };
}

/** A token image that could be a misspelling of a word — a did-you-mean over
 *  punctuation ("did you mean '!'?" for `?`) is noise, so only word-shaped
 *  images and candidates take part. */
function isWordLike(image: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(image);
}

/** Render the capped candidate list: keywords quoted (they are literal source
 *  text), terminal names angle-bracketed so `<STRING>` reads as a placeholder
 *  rather than a keyword the author could type.  A did-you-mean candidate is
 *  hoisted to the front so the sample always contains the one the author most
 *  likely wanted, even in a wide alternation. */
function renderCandidates(
  keywords: string[],
  terminals: string[],
  suggestion: string | undefined,
): string {
  const ordered = suggestion ? [suggestion, ...keywords.filter((k) => k !== suggestion)] : keywords;
  const all = [...ordered.map((k) => `'${k}'`), ...terminals.map((t) => `<${t}>`)];
  const shown = all.slice(0, MAX_CANDIDATES);
  const hidden = all.length - shown.length;
  return hidden > 0 ? `${shown.join(", ")} (+${hidden} more)` : shown.join(", ");
}

/** The shared body of both alternation failures: what was found, the nearest
 *  legal spelling of it, and a capped sample of what was legal here.
 *
 *  A KEYWORD found where a name was legal gets a different message first —
 *  see {@link reservedNameMessage}.  The candidate dump is the right
 *  reply when the author was choosing from a closed set; it is the wrong one
 *  when they wrote a name of their own and Loom has spoken for the word, and
 *  the alternation case had no equivalent of the mismatched-token path's
 *  reserved-name arm. */
export function unexpectedTokenMessage(
  actual: IToken,
  paths: TokenType[][],
  ruleName?: string,
): string {
  const { keywords, terminals } = firstTokenLabels(paths);
  const reserved = reservedNameMessage(actual, terminals);
  if (reserved) return reserved;
  const suggestion = isWordLike(actual.image)
    ? nearestName(actual.image, keywords.filter(isWordLike))
    : undefined;
  // Where a NAME was legal, every soft keyword is legal too — as that name, not
  // as syntax.  Listing them ('abstract', 'action', 'against', … +237 more)
  // buries the real alternatives under words the author was never choosing
  // between; `<ID>` already stands for all of them.  (The did-you-mean above
  // still sees the full list, so a misspelt soft keyword is still caught.)
  // The colon-guarded soft keywords (`check`, `mask`, …) match through a
  // custom pattern, so they arrive among the TERMINALS (`<check>`) and need
  // the same filter.  A name rule's own extras (`NameCore`'s `create`,
  // `LooseName`'s `from`, …) are dropped too, but only where the failing rule
  // reaches them solely as a name — a keyword that also heads real syntax in
  // that rule stays a candidate.
  const nameLegal = terminals.includes("ID");
  const rule = ruleName ? chevrotainRuleName(ruleName) : undefined;
  const isName = (k: string) =>
    isSoftKeyword(k) || (rule !== undefined && isNameOnlyKeywordIn(rule, k));
  const shown = nameLegal ? keywords.filter((k) => !isName(k)) : keywords;
  const shownTerminals = nameLegal ? terminals.filter((t) => !isSoftKeyword(t)) : terminals;
  return diagMessage("loom.parse-error#unexpected-token", {
    found: actual.image,
    suggestion: suggestion ? ` Did you mean '${suggestion}'?` : "",
    candidates: renderCandidates(shown, shownTerminals, suggestion),
  });
}

/** The grammar rule name behind a chevrotain rule name.  Langium registers
 *  each rule with a zero-width-space suffix so a rule cannot collide with a
 *  chevrotain built-in; the grammar knows it without one. */
function chevrotainRuleName(name: string): string {
  return name.replace(/\u200B$/, "");
}

/** A Loom keyword sitting where a NAME was one of the legal continuations: it
 *  is reserved, and the fix is to rename.
 *
 *  Returns `undefined` when this is not that case, so the ordinary candidate
 *  dump is unchanged for every alternation the author really was choosing
 *  from. */
function reservedNameMessage(actual: IToken, terminals: string[]): string | undefined {
  if (!isKeywordToken(actual.tokenType)) return undefined;
  // PUNCTUATION is a keyword token too — `?`, `{`, `=>` all carry a string
  // PATTERN — and "'?' is a Loom keyword … rename it to '?Ref'" is nonsense.
  // Only a word-shaped image can be a name the author was reaching for.
  if (!isWordLike(actual.image)) return undefined;
  // A name has to have been legal here, or "reserved" is not the diagnosis:
  // `platform: mantinee` wants a closed set, not an identifier.
  if (!terminals.some((t) => t in NAME_TERMINALS)) return undefined;
  return diagMessage("loom.parse-error#reserved-name", {
    found: actual.image,
    expected: "name",
  });
}

/** The name-shaped terminals.  A keyword found where one of these was expected
 *  is the reserved-word case: the author wrote a word Loom has spoken for, in a
 *  position that wanted a name of their own.  `ID` covers declaration and field
 *  names; `STRING` and the numeric terminals are NOT here — a keyword found
 *  where a string literal was expected is an ordinary syntax error. */
const NAME_TERMINALS: Record<string, string> = {
  ID: "name",
};

/**
 * Langium's provider with the two token-dump messages replaced.  The
 * mismatched-token and redundant-input messages are already short, so they
 * keep Langium's wording (and every test that pins it).
 */
export class DddParserErrorMessageProvider extends LangiumParserErrorMessageProvider {
  override buildNoViableAltMessage(options: {
    expectedPathsPerAlt: TokenType[][][];
    actual: IToken[];
    previous: IToken;
    customUserDescription: string;
    ruleName: string;
  }): string {
    const actual = options.actual[0];
    if (!actual) return super.buildNoViableAltMessage(options);
    return unexpectedTokenMessage(actual, options.expectedPathsPerAlt.flat(), options.ruleName);
  }

  override buildEarlyExitMessage(options: {
    expectedIterationPaths: TokenType[][];
    actual: IToken[];
    previous: IToken;
    customUserDescription: string;
    ruleName: string;
  }): string {
    const actual = options.actual[0];
    if (!actual) return super.buildEarlyExitMessage(options);
    return unexpectedTokenMessage(actual, options.expectedIterationPaths, options.ruleName);
  }

  /** A keyword where a NAME was expected — `command File { … }`,
   *  `valueObject Berth { slot: int }` before `slot` was promoted.  Langium's
   *  wording is short, which is why this class otherwise leaves it alone, but
   *  it is short about the token stream: it never says the word is reserved, so
   *  the reader cannot tell a typo from a word Loom has taken.  Every other
   *  mismatch keeps Langium's message (and the tests that pin it). */
  override buildMismatchTokenMessage(options: {
    expected: TokenType;
    actual: IToken;
    previous: IToken;
    ruleName: string;
  }): string {
    // `aggregate X ignoring tenantOwned { … }` — `ignoring` is a clause of a
    // statement, never of a declaration header.
    if (
      options.actual.image === "ignoring" &&
      chevrotainRuleName(options.ruleName) === "Aggregate"
    ) {
      return diagMessage("loom.parse-error#ignoring-on-aggregate", {});
    }
    const role = NAME_TERMINALS[options.expected.name];
    if (role && isKeywordToken(options.actual.tokenType)) {
      return diagMessage("loom.parse-error#reserved-name", {
        found: options.actual.image,
        expected: role,
      });
    }
    return super.buildMismatchTokenMessage(options);
  }
}

// ---------------------------------------------------------------------------
// Position refinement — walking an ALL(*) alternative rejection back to the
// inner token that actually failed.
// ---------------------------------------------------------------------------

/** A refined parse failure: where it really is, and what the inner parse
 *  said about it. */
export interface RefinedParseError {
  /** Absolute offset into the ORIGINAL document text. */
  offset: number;
  /** Length of the offending token, for the diagnostic range. */
  length: number;
  message: string;
}

/**
 * Where the bare name immediately before `braceOffset` starts, or `undefined`
 * when there is none.  This reads the SOURCE, not the exception's
 * `previousToken`: after an ALL(*) alternative loses the lookahead race,
 * `previousToken` is the last token the parser actually consumed, which can
 * be an arbitrary distance back (on the field-test repro it was the `2` of a
 * `level: 2` on the line above).  The text never lies about what precedes the
 * brace.
 *
 * A name directly before `{` is the builder-call signature — `Stack {`,
 * `Text {`.  Soft keywords lex as their own token types, so matching on the
 * characters rather than the token type keeps them in.
 */
function nameStartBefore(text: string, braceOffset: number): number | undefined {
  let i = braceOffset - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  const end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(text[i]!)) i--;
  const start = i + 1;
  if (start >= end) return undefined;
  if (!/[A-Za-z_]/.test(text[start]!)) return undefined;
  return start;
}

/** True when `err` has the swallowed-builder-call signature: the parser choked
 *  ON an opening brace that directly follows a bare name.  That is never a
 *  real "unexpected `{`" — the name+brace pair is a builder call the ALL(*)
 *  lookahead refused because something INSIDE it does not parse. */
function swallowedBuilderCallHead(err: IRecognitionException, text: string): number | undefined {
  const token = err.token;
  if (token?.image !== "{" || Number.isNaN(token.startOffset)) return undefined;
  return nameStartBefore(text, token.startOffset);
}

/** The parser seam the walk needs — just enough of `LangiumParser` to re-run
 *  one rule over a slice of text. */
interface RuleParser {
  parse(input: string, options?: { rule?: string }): ParseResult<object>;
}

/**
 * Walk a parse failure inward to the token that actually broke.
 *
 * Returns `undefined` when the failure is not a swallowed builder call, when
 * the re-parse finds nothing deeper, or when anything throws — in every case
 * the caller keeps chevrotain's original position, so this can only improve a
 * diagnostic, never invent one.
 */
export function refineParseErrorOffset(
  err: IRecognitionException,
  text: string,
  parser: RuleParser,
): RefinedParseError | undefined {
  let base = swallowedBuilderCallHead(err, text);
  if (base === undefined) return undefined;

  let best: RefinedParseError | undefined;
  for (let depth = 0; depth < MAX_REFINEMENT_DEPTH; depth++) {
    let inner: IRecognitionException | undefined;
    try {
      // Parse the builder call from its type name to the end of the file:
      // only the FIRST inner error matters, so trailing text the rule cannot
      // consume is irrelevant.
      inner = parser.parse(text.slice(base), { rule: "BuilderCall" }).parserErrors[0];
    } catch {
      return best;
    }
    if (!inner?.token || Number.isNaN(inner.token.startOffset)) return best;
    const offset = base + inner.token.startOffset;
    // Strictly forward, or the walk is not converging — bail rather than loop.
    if (offset <= (best?.offset ?? err.token.startOffset)) return best;
    best = {
      offset,
      length: Math.max(1, inner.token.image.length),
      message: inner.message,
    };
    if (inner.token.image !== "{") return best;
    const nested = nameStartBefore(text, offset);
    if (nested === undefined) return best;
    base = nested;
  }
  return best;
}

/**
 * A keyword written as a DECLARATION NAME — `event: string` in an aggregate
 * body.  Where the member alternation has no `ID` arm left to try (the body's
 * repetition simply exits), chevrotain reports the word against whatever
 * closes the block: `Expecting token of type '}' but found 'event'`, which
 * reads as an unbalanced brace and never says the word is Loom's.  When the
 * word instead heads a member of its own (`operation: string`), the parser
 * commits to that member and trips on the `:` — `Unexpected ':'`, one token
 * past the cause.
 *
 * The source shape settles both: a word-shaped keyword immediately followed by
 * `:` (not `:=` / `::`) is a name the author was declaring.  So when the
 * failure sits ON such a word, or on the `:` right after one, report the word
 * as a keyword and say how to get past it.  Only for a word that really is
 * refused as a field name (`isFieldNameKeyword`) — `Note title: string` is a
 * missing `{`, not a reserved `title`.  `undefined` for every other failure,
 * so the message is only ever replaced, never invented.
 */
export function reservedDeclarationName(
  err: IRecognitionException,
  text: string,
): RefinedParseError | undefined {
  const token = err.token;
  if (!token || Number.isNaN(token.startOffset)) return undefined;
  let word: string;
  let offset: number;
  if (token.image === ":") {
    if (/^[:=]/.test(text.slice(token.startOffset + 1))) return undefined;
    const before = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(text.slice(0, token.startOffset));
    if (!before?.[1]) return undefined;
    word = before[1];
    offset = before.index;
  } else {
    if (!isKeywordToken(token.tokenType) || !isWordLike(token.image)) return undefined;
    if (!/^\s*:(?![:=])/.test(text.slice(token.startOffset + token.image.length))) return undefined;
    // A mismatch against anything but the body's closing `}` is a real syntax
    // error the keyword merely happens to follow: `timerSource T for: Tick`
    // is a missing `{`, and chevrotain's "Expecting token of type '{'" is
    // exactly right there.  Only the block-exit mismatch is the
    // "declared a field named after a keyword" shape.
    if (
      err.name === "MismatchedTokenException" &&
      !err.message.startsWith("Expecting token of type '}'")
    ) {
      return undefined;
    }
    word = token.image;
    offset = token.startOffset;
  }
  if (!isGrammarKeyword(word) || isFieldNameKeyword(word)) return undefined;
  return {
    offset,
    length: word.length,
    message: diagMessage("loom.parse-error#reserved-name", { found: word, expected: "name" }),
  };
}

/**
 * A declared read — `find byRef(r: string): Order?` — inside a block.  There is
 * no such declaration.  Where a block takes fields, `find` reads as a field's
 * name and chevrotain stops at `byRef`, expecting its `:`; elsewhere the member
 * repetition exits at `find`, expecting the closing brace.  Only for
 * `find <name>(`; `undefined` otherwise.
 */
export function declaredFind(
  err: IRecognitionException,
  text: string,
): RefinedParseError | undefined {
  const token = err.token;
  if (!token || Number.isNaN(token.startOffset)) return undefined;
  let offset: number;
  if (token.image === "find") {
    if (!err.message.startsWith("Expecting token of type '}'")) return undefined;
    offset = token.startOffset;
  } else {
    if (!err.message.startsWith("Expecting token of type ':'")) return undefined;
    const before = /\bfind\s+$/.exec(text.slice(0, token.startOffset));
    if (!before) return undefined;
    offset = before.index;
  }
  if (!/^find\s+[A-Za-z_]\w*\s*\(/.test(text.slice(offset))) return undefined;
  return {
    offset,
    length: "find".length,
    message: diagMessage("loom.parse-error#declared-find"),
  };
}

/** The clauses of a projection's query, in the order the grammar takes them. */
const PROJECTION_CLAUSES = ["from", "where", "ignoring", "join", "group", "select"];

/**
 * A projection clause written after one it goes before — `where` after `join`,
 * as SQL has it.  The clause list is already past it, so the block should close
 * and chevrotain expects the brace.
 */
export function projectionClauseOrder(
  err: IRecognitionException,
  text: string,
): RefinedParseError | undefined {
  const token = err.token;
  if (!token || Number.isNaN(token.startOffset)) return undefined;
  const rank = PROJECTION_CLAUSES.indexOf(token.image);
  if (rank < 1 || !err.message.startsWith("Expecting token of type '}'")) return undefined;
  const query = /\bfrom\s([^{}]*)$/.exec(text.slice(0, token.startOffset))?.[1];
  const written = query?.match(/\b(?:where|ignoring|join|group|select)\b/g) ?? [];
  const later = written.find((w) => PROJECTION_CLAUSES.indexOf(w) > rank);
  if (!later) return undefined;
  return {
    offset: token.startOffset,
    length: token.image.length,
    message: diagMessage("loom.parse-error#projection-clause-order", {
      clause: token.image,
      later,
    }),
  };
}

/** `sort: "code"` in a call, `offset` being that of the refused `:`: `sort:` holds the
 *  fields of a repository read, and a call on an api names the column with `sortKey:`. */
export function sortText(offset: number, text: string): RefinedParseError | undefined {
  const word = /[(,]\s*sort\s*$/.exec(text.slice(0, offset));
  if (!word || !/^:\s*["']/.test(text.slice(offset))) return undefined;
  return {
    offset: word.index + word[0].indexOf("sort"),
    length: "sort".length,
    message: diagMessage("loom.parse-error#sort-text"),
  };
}

/** Characters that continue an expression, or open an `if`'s body, after a
 *  `Name { … }` that was meant as a value. */
const AFTER_BUILT_VALUE = /^\s*(?:\{|==|!=|[<>+\-*/%?]|&&|\|\|)/;

/**
 * An `if` condition (or a `requires` gate) holding a form its ladder leaves out
 * (`CondExpr`): a bare ternary, a `match`, a lambda, or a `Name { … }` value,
 * whose `{` would open the `if`'s body.  Each is legal in parentheses.
 */
export function bareConditionForm(
  err: IRecognitionException,
  text: string,
): RefinedParseError | undefined {
  const token = err.token;
  if (!token || Number.isNaN(token.startOffset)) return undefined;
  const before = text.slice(0, token.startOffset);
  const after = text.slice(token.startOffset);
  const open = /(?:^|[^\w.])(if|requires|when)\b(?!\s+let\b)([^{};]*)$/;
  let offset: number | undefined;
  let word = "";
  const found = (m: RegExpExecArray | null): boolean => {
    if (!m || !balanced(m[2]!)) return false;
    word = m[1]!;
    offset = m.index + m[0].indexOf(word);
    return true;
  };
  if (token.image === "if" && /^if\s+match\b[^{;]*\{/.test(after)) {
    word = "if";
    offset = token.startOffset;
  } else if (token.image === "?" || token.image === "=>") {
    const m = open.exec(before);
    if (!m?.[2]?.trim() || !found(m)) return undefined;
  } else if (token.image === "match") {
    if (!found(open.exec(before))) return undefined;
  } else if (token.image === ":") {
    // `if p == Price { amount: 1 } { … }`: the error lands inside the braces.
    const field = /\{\s*[A-Za-z_]\w*\s*$/.exec(before);
    const close = after.indexOf("}");
    if (!field || close < 0 || !AFTER_BUILT_VALUE.test(after.slice(close + 1))) return undefined;
    if (!found(open.exec(before.slice(0, field.index)))) return undefined;
  }
  if (offset === undefined) return undefined;
  return {
    offset,
    length: word.length,
    message: diagMessage("loom.parse-error#bare-condition", { keyword: word }),
  };
}

function balanced(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
  }
  return depth === 0;
}

/** The source text behind a parse result, or `undefined` when the parse
 *  produced no CST to read it from. */
export function sourceTextOf(parseResult: ParseResult<object>): string | undefined {
  const root = (parseResult.value as { $cstNode?: { root?: { fullText?: string } } } | undefined)
    ?.$cstNode?.root;
  return typeof root?.fullText === "string" ? root.fullText : undefined;
}

/** The `LangiumParser` re-parse seam, resolved lazily so the provider never
 *  holds a service reference the browser bundle would keep alive. */
export function ruleParserOf(services: LangiumCoreServices): RuleParser {
  // `RuleParser` names the rule-entry surface `LangiumParser` has at runtime but
  // does not declare in its public type.
  return services.parser.LangiumParser as unknown as RuleParser;
}

/** The field access-modifier keywords (`managed`, `immutable`, …), read off
 *  the grammar's `FieldAccess` rule so a new modifier is covered the moment
 *  it parses. */
const FIELD_ACCESS_KEYWORDS: ReadonlySet<string> = (() => {
  const rule = DddGrammar().rules.find(
    (r): r is GrammarAST.ParserRule => GrammarAST.isParserRule(r) && r.name === "FieldAccess",
  );
  const out = new Set<string>();
  if (rule) {
    for (const n of AstUtils.streamAllContents(rule)) {
      if (GrammarAST.isKeyword(n)) out.add(n.value);
    }
  }
  return out;
})();

/** Exported for the test that pins the derivation. */
export function fieldAccessKeywords(): ReadonlySet<string> {
  return FIELD_ACCESS_KEYWORDS;
}

/**
 * An access modifier written AFTER the field's default — `status: S = Draft
 * managed`.  `Property` is `name ':' type <modifiers> ('=' default)?`, so the
 * property ends at the default and the modifier (a soft keyword) is read as
 * the NEXT field's name; the failure then lands on whatever follows it,
 * wanting that field's `:` — `Expecting token of type ':' but found 'n'`, a
 * line below the cause.  Say the order and point at the modifier.
 * `undefined` for every other failure, so the message is only ever replaced.
 */
export function accessModifierAfterDefault(
  err: IRecognitionException,
  text: string,
): RefinedParseError | undefined {
  const token = err.token;
  if (!token || Number.isNaN(token.startOffset)) return undefined;
  if (!err.message.startsWith("Expecting token of type ':'")) return undefined;
  const m =
    /(?:^|[\n{};])[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*:[ \t]*([^=\n{};:]+?)[ \t]*=[ \t]*([^\n{};]+?)[ \t]+([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(
      text.slice(0, token.startOffset),
    );
  const [, name, type, def, modifier] = m ?? [];
  if (!m || !name || !type || !def || !modifier || !FIELD_ACCESS_KEYWORDS.has(modifier)) {
    return undefined;
  }
  const offset = m.index + m[0].trimEnd().length - modifier.length;
  return {
    offset,
    length: modifier.length,
    message: diagMessage("loom.parse-error#access-modifier-after-default", {
      modifier,
      fixed: `${name}: ${type} ${modifier} = ${def}`,
    }),
  };
}
