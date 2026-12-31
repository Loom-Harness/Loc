// The handlers of a context as source: `unfold` opens `has handlers` into one
// `handlers(of: …)` per declaration, and each of those into its records and handlers.

import { TextDocument } from "vscode-languageserver-textdocument";
import { unfoldMacro } from "../../src/api/refactor.js";

export async function withWrittenHandlers(source: string, context: string): Promise<string> {
  const header = new RegExp(`\\bcontext ${context}\\b[^{]*\\bhandlers\\b[^{]*\\{`);
  let text = source;
  while (header.test(text)) {
    const r = await unfoldMacro(text, "handlers", context);
    if (!("edits" in r)) throw new Error(JSON.stringify(r));
    text = TextDocument.applyEdits(TextDocument.create("m.ddd", "ddd", 0, text), [...r.edits]);
  }
  return text;
}

/** Each generated file as its words, sorted: an unfold writes at the end of the body, so
 *  the same declarations can stand in another order. */
export const inAnyOrder = (files: ReadonlyMap<string, string>): Record<string, string> =>
  Object.fromEntries(
    [...files].map(([path, text]) => [path, (text.match(/\w+/g) ?? []).sort().join(" ")]),
  );
