// The canonical DELETE of a `versioned` aggregate reads `If-Match` like a named
// operation (`destroyVersionCheck`, src/ir/enrich/version-check.ts): a stale tag
// raises the ConcurrencyError a stale save raises (409).  A non-versioned
// aggregate's DELETE is untouched.
//
// The fixture's `api … from` binds DELETE explicitly: the route parses the tag
// and hands it to the scaffolded Destroy<Agg> handler, which refuses a stale
// one against the loaded version before the delete.
import { describe, expect, it } from "vitest";
import { generateCorpusCase } from "../../fixtures/corpus/harness.js";

/** The text of the first `.py` module function `async def <fn>(`, up to the
 *  next top-level declaration. */
function pyFunction(files: Map<string, string>, fn: string): string {
  for (const [p, text] of files) {
    if (!p.endsWith(".py")) continue;
    const start = text.indexOf(`async def ${fn}(`);
    if (start < 0) continue;
    const next = text.slice(start).search(/\n(?:@|async def |def |class )/);
    return text.slice(start, next < 0 ? undefined : start + next);
  }
  throw new Error(`no ${fn} emitted`);
}

describe("python DELETE of a versioned aggregate", () => {
  it("refuses a stale If-Match tag, row and document shapes alike", async () => {
    const files = await generateCorpusCase("concurrency-two-writers", "python");
    for (const name of ["doc", "memo"]) {
      const route = pyFunction(files, `destroy_${name}_route`);
      expect(route, name).toContain("_expected = parse_if_match(request)");
      expect(route, name).toContain("expected_version=_expected)");
      const handler = pyFunction(files, `destroy_${name}`);
      expect(handler, name).toContain(
        "if expected_version is not None and expected_version != o.row_version:",
      );
      expect(handler, name).toContain("raise ConcurrencyError(");
      // The check precedes the delete.
      expect(handler.indexOf("raise ConcurrencyError("), name).toBeLessThan(
        handler.indexOf(".delete("),
      );
    }
  });
});
