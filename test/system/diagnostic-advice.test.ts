// The fix a diagnostic suggests has to work.
//
//   - `diagnostic-advice/<key>.ddd.txt` is a model that FOLLOWS the advice of
//     the message `<key>`.  Its first line quotes the advice; the message must
//     still say it, and the model must validate without an error and without
//     that diagnostic.  A language change that breaks the spelling fails here
//     and names the message to reword.
//   - No message suggests a spelling the language removed (`STALE`).
//
// A new message that shows a spelling to write earns a file here.

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { codeOfMessageKey, DIAGNOSTIC_MESSAGES } from "../../src/diagnostics/messages.js";
import { validate } from "../_helpers/versioned.js";

const DIR = fileURLToPath(new URL("./diagnostic-advice/", import.meta.url));

type Key = keyof typeof DIAGNOSTIC_MESSAGES;

/** The message with every parameter printed as its own name. */
function textOf(key: Key): string {
  const entry = DIAGNOSTIC_MESSAGES[key] as string | ((p: unknown) => string);
  if (typeof entry === "string") return entry;
  const params = new Proxy({}, { get: (_t, name) => `<${String(name)}>` });
  return entry(params);
}

const cases = fs
  .readdirSync(DIR)
  .sort()
  .map((file) => {
    const [first = "", ...rest] = fs.readFileSync(DIR + file, "utf8").split("\n");
    return {
      key: file.replace(/\.ddd\.txt$/, "") as Key,
      advice: /^\/\/ advice: (.*)$/.exec(first)?.[1] ?? "",
      source: rest.join("\n"),
    };
  });

/** Spellings that are gone, as a message would suggest them. */
const STALE: readonly (readonly [RegExp, string])[] = [
  [/\bexpect-throws\b/, "expect(…).toThrow()"],
  [/\bRepo\.\w+\(|<Repo>/, "a read goes through the aggregate: `<Aggregate>.get(id)`"],
  [/\bdeclared `?find\b|\brepository `find`|Declare 'find\b/, "there is no `find` declaration"],
  [/`dataSource` (schemas?|declaration)/, "the declaration is `resource`"],
  [/'valueobject'|`valueobject`/, "`valueObject`"],
  [/\ba view, a/, "there is no `view` declaration"],
  [/`?crossTenant`? data/, "shared data is an aggregate that is not `tenantOwned`"],
  [/`with [a-z]\w*`/, "a header applies a capability with `is` / `has`"],
  [/\bString\[\]/, "`string[]`"],
  [/ui <UiName> \{ has /, "`ui <UiName> has pages(of: [...]), home { }`"],
  [/<Agg(regate)?>\.<\w+> = </, "a backfill is assigned with `:=`"],
];

describe("the fix a diagnostic suggests", () => {
  it("has models to try", () => {
    expect(cases.length).toBeGreaterThanOrEqual(51);
  });

  it.each(cases)("$key: the message gives the advice, and following it works", async (c) => {
    expect(c.advice, "the first line is `// advice: <words of the message>`").not.toBe("");
    expect(textOf(c.key)).toContain(c.advice);
    const report = await validate(c.source);
    const code = codeOfMessageKey(c.key);
    expect(
      report.diagnostics
        .filter((d) => d.severity === "error" || d.code === code)
        .map((d) => `${d.code}: ${d.message}`),
    ).toEqual([]);
  });

  it("names no spelling the language removed", () => {
    const found = (Object.keys(DIAGNOSTIC_MESSAGES) as Key[])
      // These messages are about the removed spelling itself.
      .filter((key) => !key.startsWith("loom.removed-"))
      .flatMap((key) =>
        STALE.filter(([re]) => re.test(textOf(key))).map(([, now]) => `${key}: ${now}`),
      );
    expect(found).toEqual([]);
  });
});
