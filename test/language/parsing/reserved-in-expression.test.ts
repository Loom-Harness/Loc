// A keyword where a name was legal is called what it is (`loom.parse-error`):
// a reserved word to rename, while a closed-set position keeps its candidate
// list and did-you-mean.  Every word a name rule admits is readable where it
// is declared.

import { describe, expect, it } from "vitest";
import { extractErrors, parseString } from "../../_helpers/parse.js";

async function errorsOf(src: string): Promise<string> {
  const { doc } = await parseString(src);
  return extractErrors(doc.diagnostics).join("\n");
}

/** A criterion body that READS the name it declares as a parameter. */
const READS_PARAM = (name: string) => `context C {
  aggregate A { startAt: datetime }
  criterion InWindow(${name}: datetime) of A = startAt >= ${name}
}`;

describe("a keyword where a name was legal", () => {
  it("a word accepted as a declared name can be read back (one name rule)", async () => {
    for (const w of ["from", "await", "find", "create", "where", "contains"]) {
      expect(await errorsOf(READS_PARAM(w)), `parameter '${w}'`).toEqual("");
    }
  });

  it("a keyword reserved EVERYWHERE keeps the plain reserved-word message", async () => {
    // `match` is not admitted in either name position, so the asymmetric
    // half would be a lie: there is no declaration of it to point back at.
    const e = await errorsOf(`context C {
      aggregate A { startAt: datetime }
      criterion InWindow(x: datetime) of A = startAt >= match
    }`);
    expect(e).toContain("'match' is a Loom keyword, so it cannot be used as a name here");
  });

  it("a CLOSED-SET alternation still gets the candidate list + did-you-mean", async () => {
    // The ratchet in the other direction: the reserved-word arm must not
    // swallow the case the candidate dump exists for.  No name is legal after
    // a `platform:`, which is one of the grammar's own words or a string.
    const e = await errorsOf(`system S { subdomain M { context C {
      aggregate A { n: string  derived display: string = n }
    } }
    storage p { type: postgres }  resource r { for: C, kind: state, use: p }
    deployable api { platform: nod, contexts: [C], dataSources: [r], port: 3000, serves: none } }`);
    expect(e).toContain("Unexpected 'nod'.");
    expect(e).toContain("Did you mean 'node'?");
    expect(e).toContain("Expected one of:");
    expect(e).not.toContain("is a Loom keyword");
  });

  it("a KEYWORD in a closed-set position keeps the candidate list too", async () => {
    // The case the previous one cannot reach: `nod` lexes as an `ID`, so
    // the reserved arm exits on "not a keyword" before its name-was-legal
    // guard is consulted.  Only a real KEYWORD in a position where no name is
    // legal exercises that guard — and without it, `platform: aggregate` would be
    // reported as a reserved-word problem when the author was choosing from a
    // closed set of platforms.
    const e = await errorsOf(`system S { subdomain M { context C {
      aggregate A { n: string  derived display: string = n }
    } }
    storage p { type: postgres }  resource r { for: C, kind: state, use: p }
    deployable api { platform: aggregate, contexts: [C], dataSources: [r], port: 3000, serves: none } }`);
    expect(e).toContain("Unexpected 'aggregate'.");
    expect(e).toContain("'node'");
    expect(e).not.toContain("is a Loom keyword");
  });

  it("PUNCTUATION is never called a keyword, even though its token is one", async () => {
    // `?`, `{`, `=>` all carry a string PATTERN, so `isKeywordToken` is true
    // for them — and "'?' is a Loom keyword … rename it to '?Ref'" is nonsense.
    // Caught by `parse-error-reporting`'s punctuation case on the first full
    // run of this change; pinned here beside the arm that caused it.
    const e = await errorsOf(`context C {
      aggregate A { n: string }
      criterion Bad(x: int) of A = n == ?
    }`);
    expect(e).toContain("Unexpected '?'");
    expect(e).not.toContain("is a Loom keyword");
  });

  it("an ordinary name in the same position is accepted (the fixture is honest)", async () => {
    // Without this, every assertion above could be passing on a fixture that
    // is broken for some unrelated reason.
    expect(await errorsOf(READS_PARAM("since"))).toEqual("");
  });
});
