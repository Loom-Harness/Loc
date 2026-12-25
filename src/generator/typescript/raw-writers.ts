// A generated module answers through the kit: `answer()`, `answerEmpty()`,
// `answerProblem()` and their siblings (`kit/node/platform/wire.ts`, `reply.ts`),
// which take a value only a serializer makes.  hono's own writers take anything, so
// one of them in a generated module is a value on the wire that nothing masked or
// encoded.  `TsOutputMap` refuses it as it writes the file.
//
// `tsc` holds the same line inside a route: the context `serve()` hands a handler
// has no `json`.  It cannot hold it where hono hands out its whole context (an error
// handler, a middleware) or for a bare `new Response`; this rule reads those too.
//
// It reads text, so it follows a context only by the name it is bound to: one put in
// another variable (`const k = c; k.json(row)`) or taken apart (`const { json } = c`)
// passes.  No emitter writes that; a new way to receive a context needs a row in
// `BINDERS`.

import { blankTsLiterals } from "../../util/ts-scan.js";
import { NODE_FILES } from "./layout.js";

/** The kit modules that are the way out, and the one that registers a route. */
const DOOR: ReadonlySet<string> = new Set([NODE_FILES.wire, NODE_FILES.reply, NODE_FILES.route]);

const WRITERS = "json|body|text|html|newResponse|redirect|render|notFound";

/** Where hono's whole context, or an event stream, gets a name.  Group 1 is the
 *  name; the scope is the function that follows. */
const BINDERS: readonly { readonly at: RegExp; readonly writers: string }[] = [
  { at: /\bonError\(\s*(?:async\s*)?\(\s*\w+\s*,\s*(\w+)/g, writers: WRITERS },
  { at: /\bnotFound\(\s*(?:async\s*)?\(\s*(\w+)/g, writers: WRITERS },
  { at: /\((\w+)\s*,\s*next\b/g, writers: WRITERS },
  { at: /[(,]\s*(\w+)\s*:\s*Context\b/g, writers: WRITERS },
  {
    at: /\.(?:get|post|put|patch|delete|all|on|use)\(\s*(?:""\s*,\s*)?(?:\w+\s*,\s*)*(?:async\s*)?\(\s*(\w+)\s*\)\s*=>/g,
    writers: WRITERS,
  },
  // A route's handler, after its `createRoute({ … })`.
  { at: /\}\s*\)\s*,\s*async\s*\(\s*(\w+)\s*\)\s*=>/g, writers: WRITERS },
  { at: /\bstreamSSE\(\s*\w+\s*,\s*async\s*\(\s*(\w+)/g, writers: "writeSSE|writeln|write|pipe" },
];

const OPEN = "([{";
const CLOSE = ")]}";

/** The end of the call or declaration that holds the parameter at `from`: past its
 *  parameter list and the body after it. */
function scopeEnd(code: string, from: number): number {
  let depth = 1;
  let i = from;
  for (; i < code.length && depth > 0; i++) {
    if (OPEN.includes(code[i]!)) depth++;
    else if (CLOSE.includes(code[i]!)) depth--;
  }
  // `=> expression` ends with the statement, `{ … }` with its brace.
  for (let bodySeen = false; i < code.length; i++) {
    const c = code[i]!;
    if (OPEN.includes(c)) {
      depth++;
      bodySeen ||= c === "{" && depth === 1;
    } else if (CLOSE.includes(c)) {
      depth--;
      if (depth < 0 || (depth === 0 && c === "}" && bodySeen)) return i + 1;
    } else if (c === ";" && depth === 0) return i;
  }
  return i;
}

/** A raw writer, and where it stands in the blanked code. */
export interface RawWriter {
  readonly text: string;
  readonly at: number;
}

/** The first raw writer in `code` (literals blanked), or undefined.  `__c` is the
 *  name every route builder gives the context; no model name can take it. */
export function rawWriter(code: string): RawWriter | undefined {
  const plain =
    /\bnew Response\(|\bResponse\.(?:json|redirect|error)\(|\b\w+\.openapi\(\s*createRoute\b/.exec(
      code,
    ) ?? new RegExp(`\\b__c\\.(?:${WRITERS})\\((?!\\s*\\))`).exec(code);
  if (plain) return { text: plain[0], at: plain.index };
  for (const { at, writers } of BINDERS)
    for (const m of code.matchAll(at)) {
      const from = m.index + m[0].length;
      const scope = code.slice(from, scopeEnd(code, from));
      const hit = new RegExp(`(?<![.\\w])${m[1]}\\.(?:${writers})\\(`).exec(scope);
      if (hit) return { text: hit[0], at: from + hit.index };
    }
  return undefined;
}

/** The keep-alive of an event stream: it carries no value. */
const PING = /\bwriteSSE\(\{ data: "", event: "ping" \}\)/g;

/** Throws when the module at `path` writes a response past the kit.  Reads `text`
 *  before its reserved locals are respelled: `__c` is the route's context, while a
 *  `c` may be the model's. */
export function assertNoRawWriter(path: string, text: string): void {
  if (DOOR.has(path) || path.endsWith(".test.ts")) return;
  const hit = rawWriter(blankTsLiterals(text.replace(PING, "ping()")));
  if (hit === undefined) return;
  throw new Error(
    `internal: ${path} writes a response with '${hit.text.replace(/\s+/g, " ")}': it answers through 'platform/wire.ts' or 'platform/reply.ts', and registers its routes with 'serve()'`,
  );
}
