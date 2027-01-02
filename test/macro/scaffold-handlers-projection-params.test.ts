// `handlers` over a query-time projection whose parameters the query
// string carries as one scalar (ruling 947): every kind the derived projection
// route checks (`queryParamCheck`) — decimal, money, date, datetime, guid, an
// enum, a list of one of those, an optional `T?` — takes a `<Handler>Query`
// record, so the read is routed.  A value-object parameter has no query-string
// spelling and keeps no scaffolded read.  The behavioural witness is corpus
// `projection-params`.

import { readFileSync } from "node:fs";
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isPayloadDecl, isQueryHandler } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { lspCodes } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const BASE = readFileSync("test/fixtures/corpus/projection-params.ddd", "utf8")
  .replace("__PLATFORM__", platformSource("node"))
  .replace("context Runs {", "context Runs has handlers {")
  .replace("api RunsApi has routes(of: Matching)", "api RunsApi has routes(of: Matching)");

// `Qualifying` without its `select` lines, and as the fixture declares it, with
// one: both answer rows.
const SHORTHAND = BASE.replace(
  /projection Qualifying\(([^)]*)\) \{[^}]*\}/,
  "projection Qualifying($1) { from MatchResult as m where m.score >= minScore and m.qualifies == q and m.matchedOn >= since }",
);

const WITH_EXTRA = SHORTHAND.replace(
  "      projection Qualifying(",
  `      enum Tier { gold, silver }
      projection ByTier(tier: Tier, note: string?, lo: money, at: datetime, who: guid) {
        from MatchResult as m
        where m.qualifies
        select n = count
      }
      projection Listed(ids: string[]) {
        from MatchResult as m
        select n = count
      }
      projection Qualifying(`,
);

const declared = async (src: string) => {
  const { model, diagnostics } = await parseString(src, { validate: true });
  const nodes = [...AstUtils.streamAllContents(model)];
  return {
    handlers: nodes.filter(isQueryHandler).map((n) => n.name),
    records: nodes.filter(isPayloadDecl).map((n) => ({ name: n.name, text: printStructural(n) })),
    codes: lspCodes(diagnostics),
  };
};

describe("handlers over a parameterised query-time projection", () => {
  it("reads one with decimal, bool and date parameters", async () => {
    expect(SHORTHAND).not.toBe(BASE);
    const { handlers, records, codes } = await declared(SHORTHAND);
    expect(handlers).toContain("ListQualifying");
    const q = records.find((r) => r.name === "ListQualifying");
    expect(q?.text).toMatch(/minScore: decimal/);
    expect(q?.text).toMatch(/since: date/);
    expect(codes).toEqual([]);
  });

  it("reads one with an enum, an optional, money, datetime and guid parameter", async () => {
    const { handlers, records, codes } = await declared(WITH_EXTRA);
    expect(codes).toEqual([]);
    expect(handlers).toContain("GetByTier");
    const q = records.find((r) => r.name === "GetByTier")?.text ?? "";
    expect(q).toMatch(/tier: Tier/);
    expect(q).toMatch(/note: string\?/);
  });

  it("reads one with a per-row select as rows", async () => {
    const { handlers, codes } = await declared(BASE);
    expect(handlers).toContain("ListQualifying");
    expect(codes).toEqual([]);
  });

  it("reads one with a list parameter", async () => {
    const { handlers, records, codes } = await declared(WITH_EXTRA);
    expect(codes).toEqual([]);
    expect(handlers).toContain("GetListed");
    expect(records.find((r) => r.name === "GetListed")?.text).toMatch(/ids: string\[\]/);
  });
});
