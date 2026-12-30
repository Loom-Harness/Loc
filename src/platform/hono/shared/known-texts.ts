// `platform/outbox/known-texts.ts`: the texts a dead letter may show word for word.
//
// A refusal's text is a literal where the generated code raises it, so the finished files
// say which there are.  An author's error of the same class has another text, or this very
// one, and then it quotes no value.

import { lines } from "../../../util/code-builder.js";

const LITERAL = /("(?:[^"\\]|\\.)*")/.source;
const REFUSALS = [
  new RegExp(`\\bnew (?:DomainError|ForbiddenError|DisallowedError)\\(\\s*${LITERAL}`, "g"),
  // The value object's name comes first.
  new RegExp(`\\bnew ValueObjectInvariantError\\(\\s*"[^"]*",\\s*${LITERAL}`, "g"),
];
const CALL = new RegExp(
  `\\b(?:callPort|upstreamCall|upstreamTransfer)(?:<[^()]*>)?\\(\\s*${LITERAL},\\s*${LITERAL}`,
  "g",
);

export function renderKnownTexts(files: Iterable<readonly [string, string]>): string {
  const rules = new Set<string>();
  const calls = new Set<string>();
  for (const [path, text] of files) {
    if (!path.endsWith(".ts")) continue;
    for (const refusal of REFUSALS)
      for (const [, said] of text.matchAll(refusal)) rules.add(JSON.parse(said!) as string);
    for (const [, port, op] of text.matchAll(CALL))
      calls.add(`${JSON.parse(port!) as string}.${JSON.parse(op!) as string}`);
  }
  const listed = (all: ReadonlySet<string>): string[] =>
    [...all].sort().map((one) => `    ${JSON.stringify(one)},`);
  return lines(
    "// Auto-generated.",
    "// What a dead letter may say word for word: the refusals of the model's rules, and the",
    "// calls of other systems by name.  No text here quotes a value.",
    'import type { KnownTexts } from "./letter-text";',
    "",
    "export const KNOWN_TEXTS: KnownTexts = {",
    "  rules: new Set<string>([",
    ...listed(rules),
    "  ]),",
    "  calls: new Set<string>([",
    ...listed(calls),
    "  ]),",
    "};",
    "",
  );
}
