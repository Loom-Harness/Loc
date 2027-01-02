// The `intrinsics` family of the diagnostic-message catalog: the call shape of
// built-in operations — scalar intrinsics, collection ops and the built-in
// factories (arity, argument types, parsing, format patterns).
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { type Branched, type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["intrinsic", "word"] as const;

export const messages = {
  "loom.word-search-position": () =>
    "`matches(q, …)` is a query condition: write it in a `criterion`, or in the `where` of a `retrieval` or a `projection`. " +
    "For one string in hand, use `text.contains(q)`.",
  "loom.word-search-args": () =>
    "`matches` takes the text to look for, then the fields to look in, by position: `matches(q, title, note)`.",
  "loom.word-search-args#type": (p: { actual: unknown }) =>
    `\`matches\` takes a string and string fields, got '${p.actual}'.`,
  "loom.word-search-masked": (p: { field: unknown }) =>
    `\`matches\` cannot search '${p.field}': the field has a \`mask unless\`, and a hit would tell a caller who may not read it a word of its value. Leave the field out of the search.`,
  "loom.intrinsic-bare": (p: { member: unknown; signature: unknown }) =>
    `'${p.member}' is an intrinsic operation and needs a call — write '.${p.member}${p.signature})'.`,
  "loom.intrinsic-arity": (p: { member: unknown; expected: unknown; signature: unknown }) =>
    `'${p.member}' takes ${p.expected} argument(s) — signature: ${p.member}${p.signature}.`,
  "loom.intrinsic-arity#collection": (p: {
    member: unknown;
    expected: unknown;
    got: unknown;
    signature: unknown;
  }) =>
    `'${p.member}' takes ${p.expected} argument(s), got ${p.got} — ${p.member}: ${p.signature}. ` +
    `An argument it does not take is never read.`,
  "loom.intrinsic-arity#element-pick": (p: { member: unknown; got: unknown }) =>
    `'${p.member}' takes 0 argument(s), got ${p.got}. An argument it does not take is never ` +
    `read — to pick by a predicate, write '.where(pred).${p.member}'.`,
  "loom.intrinsic-arity#length-call": `'length' is a property and takes 0 argument(s) — write '.count' or '.length' without parentheses.`,
  "loom.intrinsic-arity#zero": `'zero:' is read only by a 'sum' over Money — here it would be ignored.`,
  "loom.intrinsic-arg-type#desc-literal":
    `'sortBy' argument 2 (the descending flag) must be the literal 'true' or 'false' — ` +
    `any other expression is not read and the sort would be ascending.`,
  "loom.intrinsic-arity#sort-keys": (p: { got: unknown }) =>
    `'sortBy(sort: […])' takes 0 argument(s) besides 'sort:', got ${p.got}. ` +
    `An argument it does not take is never read.`,
  "loom.intrinsic-arity#bare": (p: { member: unknown; signature: unknown }) =>
    `'${p.member}' needs a call with its argument(s) — ${p.member}: ${p.signature}.`,
  "loom.intrinsic-named-arg": (p: { member: unknown }) =>
    `'${p.member}' takes positional arguments only.`,
  "loom.intrinsic-arg-type": (
    p: Record<"member" | "i" | "actual" | "signature" | "expected", unknown> & Branched,
  ) =>
    `'${p.member}' argument ${p.i} is '${p.actual}' but the signature ${p.member}${p.signature} expects '${p.expected}'.${misfitBranch(p.branch)}`,
  "loom.intrinsic-format-pattern#not-literal":
    "A `format` pattern must be a string literal, so it is checked when the model compiles " +
    'and prints the same on every backend — write it inline, e.g. `d.format("yyyy-MM-dd")`.',
  "loom.intrinsic-format-pattern#invalid": (p: { pattern: unknown; problem: unknown }) =>
    `"${p.pattern}" is not a format pattern: ${p.problem}.  The fixed, locale-independent ` +
    `tokens are yyyy, MM, dd, HH, mm and ss; any other letter is quoted ('T'), and '' is a quote.`,
  "loom.intrinsic-format-pattern#time-on-date": (p: { pattern: unknown }) =>
    `"${p.pattern}" prints a time of day (HH, mm or ss), but a \`date\` has none — ` +
    `format a \`datetime\` instead, or drop the time tokens.`,
  "loom.intrinsic-parse#outside-context": (p: { member: unknown }) =>
    `'.${p.member}()' parses text in domain code, inside a context — it answers with the context's ` +
    `built-in \`ParseError\` on failure, so it has no meaning here.`,
  "loom.intrinsic-parse#call": (p: { member: unknown }) =>
    `'.${p.member}' is a parse method: call it with no arguments, '.${p.member}()', and \`match\` ` +
    `its result — the parsed value or a \`ParseError\`.`,
  "loom.intrinsic-parse#internal": (p: { member: unknown }) =>
    `'.${p.member}()' is internal to the built-in parse service and throws on text it has not ` +
    `checked — parse with the matching \`to…()\` method and \`match\` its result instead.`,
  "loom.intrinsic-unknown": (p: { name: unknown; member: unknown; known: unknown }) =>
    `'${p.name}' has no intrinsic '.${p.member}()'${p.known}.`,
} as const satisfies Record<string, MessageEntry>;
