// ---------------------------------------------------------------------------
// Phase ① parse-error rewrite — a spelling the language dropped.
//
// The grammar holds only what the language has, so a dropped spelling
// (`menu { … }`, `repository Orders for Order`, `aggregate Order with crud`) is
// a syntax error, and chevrotain's text for it says nothing about the
// replacement.  `removedSpelling` recognises the spelling in the source text at
// the failing token and answers the `loom.removed-*` message that names what to
// write instead, with the diagnostic on the word the author wrote.
//
// It only ever REPLACES a parse error: a spelling is looked for when the parser
// already refused the source, and only where it stopped, so none of these
// patterns can refuse a source that parses.  A dropped word that still reads as
// an ordinary name (a retired capability after `is`, `allow crossTenant on …`)
// is refused on the AST instead (`validators/removed-forms.ts`).
//
// Layering: `src/language/` (phase ①), called by `ddd-document-validator.ts`
// before the other rewrites.  Node-free.
// ---------------------------------------------------------------------------

import { diagMessage } from "../diagnostics/messages.js";
import { openBlocksAt } from "./misplaced-declaration.js";

/** A rewritten parse failure that has a diagnostic code of its own. */
export interface RemovedSpelling {
  offset: number;
  length: number;
  message: string;
  code: string;
}

interface Spelling {
  code: string;
  /** The spelling, over source text whose comments and strings are blanked.
   *  The `word` group is the word the diagnostic lands on. */
  pattern: RegExp;
  /** The header of the innermost open block, where the text alone is also
   *  legal somewhere else. */
  within?: RegExp;
  /** Set where the parser can stop before the `word`, on the pattern's start. */
  fromStart?: true;
  message: (g: Readonly<Record<string, string | undefined>>) => string;
}

const IN_RESOURCE = /(?:^|\s)resource\s+\w+$/;
const IN_TIMER = /(?:^|\s)timerSource\s+\w+$/;
const IN_MIGRATION = /(?:^|\s)migration\s+"[^"]*"$/;
const IN_RETRIEVAL = /(?:^|\s)retrieval\s+\w+[^{}]*$/;
const IN_PAGE = /(?:^|\s)page\s+\w+[^{}]*$/;

const SPELLINGS: readonly Spelling[] = [
  {
    code: "loom.removed-layout",
    pattern: /\b(?<word>layout)\s+\w+\s*\{/dg,
    message: () => diagMessage("loom.removed-layout", {}),
  },
  {
    code: "loom.removed-layout",
    pattern: /\b(?<word>layout)\s*:\s*\w+/dg,
    within: IN_PAGE,
    message: () => diagMessage("loom.removed-layout", {}),
  },
  {
    code: "loom.removed-menu",
    pattern: /\b(?<word>menu)\s*\{/dg,
    message: () => diagMessage("loom.removed-menu", {}),
  },
  {
    code: "loom.removed-ui-api-param",
    pattern: /\b(?<word>api)\s+(?<name>\w+)\s*:\s*(?<api>\w+)/dg,
    message: (g) => diagMessage("loom.removed-ui-api-param", { name: g.name, api: g.api }),
  },
  {
    code: "loom.removed-ui-channel",
    pattern: /\b(?<word>channel)\s+(?<name>\w+)\s*:\s*(?<ctx>\w+)\s*\.\s*\w+/dg,
    message: (g) => diagMessage("loom.removed-ui-channel", { name: g.name, ctx: g.ctx }),
  },
  {
    code: "loom.removed-repository",
    pattern: /\b(?<word>repository)\s+(?<name>\w+)\s+for\b/dg,
    message: (g) => diagMessage("loom.removed-repository", { name: g.name ?? "" }),
  },
  {
    code: "loom.removed-managed",
    pattern: /\b(?<word>managed)\s+(?<field>\w+)\s*:/dg,
    message: (g) => diagMessage("loom.removed-managed", { field: g.field }),
  },
  {
    code: "loom.removed-implements",
    pattern: /\b(?<word>implements)\s+(?<cap>\w+)/dg,
    message: (g) => diagMessage("loom.removed-implements", { cap: g.cap }),
  },
  {
    code: "loom.removed-valueobject",
    pattern: /\b(?<word>valueobject)\s+\w+\s*\{/dg,
    message: () => diagMessage("loom.removed-valueobject", {}),
  },
  {
    code: "loom.removed-tenancy-by",
    pattern: /\btenancy\s+(?<word>by)\b(?:\s+user\s*\.\s*(?<claim>\w+))?(?:\s+of\s+(?<reg>\w+))?/dg,
    fromStart: true,
    message: (g) =>
      diagMessage("loom.removed-tenancy-by", {
        claim: g.claim ?? "<claim>",
        registry: g.reg ?? "<Registry>",
      }),
  },
  {
    code: "loom.removed-as-tenant",
    pattern: /\b(?<word>as)\s+tenant\b[^{}\n]*\{/dg,
    message: () => diagMessage("loom.removed-as-tenant", {}),
  },
  {
    code: "loom.removed-event-sourced",
    pattern: /\bworkflow\s+\w+\s+(?<word>eventSourced)\b/dg,
    message: () => diagMessage("loom.removed-event-sourced", {}),
  },
  {
    code: "loom.removed-union-bar",
    pattern: /\b(?:payload|command|query|response|error)\s+\w+\s*=[^{}=|]*(?<word>\|)(?!\|)/dg,
    message: () => diagMessage("loom.removed-union-bar", {}),
  },
  {
    code: "loom.removed-operator-symbol",
    pattern: /(?<word>&&|\|\||!(?!=))/dg,
    message: (g) => diagMessage("loom.removed-operator-symbol", { symbol: g.word ?? "" }),
  },
  {
    code: "loom.removed-backfill-equals",
    pattern: /\b\w+\s*\.\s*\w+\s*(?<word>=)(?!=)/dg,
    within: IN_MIGRATION,
    fromStart: true,
    message: () => diagMessage("loom.removed-backfill-equals", {}),
  },
  {
    code: "loom.removed-retrieval-where-colon",
    pattern: /\bwhere\s*(?<word>:)(?!=)/dg,
    within: IN_RETRIEVAL,
    message: () => diagMessage("loom.removed-retrieval-where-colon", {}),
  },
  {
    code: "loom.removed-resource-knob",
    pattern: /\b(?<word>every|retain|ttl)\s*:\s*\d+\b/dg,
    within: IN_RESOURCE,
    message: (g) => diagMessage("loom.removed-resource-knob", { knob: g.word }),
  },
  {
    code: "loom.removed-timer-clause",
    pattern: /\b(?<word>in|overlap)\s*:/dg,
    within: IN_TIMER,
    message: (g) => diagMessage("loom.removed-timer-clause", { clause: g.word }),
  },
  {
    code: "loom.removed-binding-shape-scalar",
    pattern: /\b(?<word>shape)\s*:\s*(?<value>[A-Za-z]\w*)/dg,
    within: IN_RESOURCE,
    message: (g) => diagMessage("loom.removed-binding-shape-scalar", { value: g.value }),
  },
  {
    code: "loom.removed-aggregate-layout-header",
    pattern: /\baggregate\s+\w+\b[^{}]*?\b(?<word>shape|inheritanceUsing)\s*:\s*(?<value>\w+)/dg,
    message: (g) =>
      diagMessage("loom.removed-aggregate-layout-header", { clause: g.word, value: g.value }),
  },
  {
    code: "loom.removed-with-header",
    pattern: /\b(?:aggregate|context|ui|api|event)\s+\w+\b[^{}]*?\b(?<word>with)\s+\w/dg,
    message: () => diagMessage("loom.removed-with-header", {}),
  },
  {
    code: "loom.removed-cross-tenant",
    pattern: /\b(?:aggregate|event)\s+(?<name>\w+)\b[^{}]*?\b(?<word>crossTenant)\b/dg,
    message: (g) => diagMessage("loom.removed-cross-tenant", { name: g.name }),
  },
  {
    code: "loom.removed-cross-tenant",
    pattern: /\ballow\s+(?<word>crossTenant)\s+(?<verb>\w+)\s+on\s+(?<target>\w+)/dg,
    message: (g) =>
      diagMessage("loom.removed-cross-tenant#policy", {
        target: g.target,
        verb: g.verb === "write" ? "write " : "",
      }),
  },
  {
    code: "loom.removed-audited",
    pattern: /\b(?:aggregate|operation|create|destroy)\b[^{}]*?\b(?<word>audited)\b/dg,
    message: () => diagMessage("loom.removed-audited", {}),
  },
  {
    code: "loom.removed-extern-last",
    pattern:
      /\b(?:command|query)Handler\s+(?<name>\w+)[^{};]*?\b(?:requires|when|rateLimited)\b[^{};]*?\b(?<word>extern)\s*[;{]/dg,
    message: (g) => diagMessage("loom.removed-extern-last", { name: g.name }),
  },
  {
    code: "loom.removed-sensitive-of",
    pattern: /\bsensitive\s*\([^()]*\)\s*(?<word>of)\s+\w+/dg,
    message: () => diagMessage("loom.removed-sensitive-of", {}),
  },
  {
    code: "loom.removed-route-arrow",
    pattern: /\broute\s+[A-Z]+\s*(?<word>->)\s*(?<ctx>\w+)\s*\.\s*(?<handler>\w+)/dg,
    message: (g) => diagMessage("loom.removed-route-arrow", { ctx: g.ctx, handler: g.handler }),
  },
  {
    code: "loom.api-from-removed",
    pattern: /\bapi\s+(?<name>\w+)\b[^{}]*?\b(?<word>from)\s+(?<sub>\w+)/dg,
    message: (g) => diagMessage("loom.api-from-removed", { name: g.name, sub: g.sub }),
  },
];

/** `text` with every comment and string blanked to spaces, offsets kept. */
function blanked(text: string): string {
  return text.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
    (m) => m.replace(/[^\n]/g, " "),
  );
}

/** The dropped spelling the parser (or the lexer) stopped on at `offset`:
 *  between the spelling's own word and its end.  `undefined` for any other
 *  failure. */
export function removedSpelling(offset: number, text: string): RemovedSpelling | undefined {
  if (Number.isNaN(offset)) return undefined;
  const source = blanked(text);
  for (const s of SPELLINGS) {
    for (const m of source.matchAll(s.pattern)) {
      const word = m.indices?.groups?.word;
      const from = s.fromStart ? m.index : word?.[0];
      if (!word || from === undefined || from > offset || offset > m.index + m[0].length) continue;
      if (s.within && !s.within.test(openBlocksAt(text, word[0]).at(-1)?.header ?? "")) continue;
      return {
        offset: word[0],
        length: word[1] - word[0],
        message: s.message(m.groups ?? {}),
        code: s.code,
      };
    }
  }
  return undefined;
}
