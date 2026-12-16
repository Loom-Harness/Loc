// `scaffoldHandlers` over a query-time projection whose parameters the query
// string carries as one scalar (ruling 947): every kind the derived projection
// route checks (`queryParamCheck`) — decimal, money, date, datetime, guid, an
// enum, an optional `T?` — takes a `<Handler>Query` record, so the read is
// routed.  An array or value-object parameter has no query-string spelling and
// keeps no scaffolded read.  The behavioural witness is corpus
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
  .replace("context Runs {", "context Runs with scaffoldHandlers {")
  .replace(
    "api RunsApi with scaffoldApi(of: Matching)",
    "api RunsApi with scaffoldApi(of: Matching)",
  );

// `Qualifying` as the fixture declares it names fields and a non-aggregate
// `select`: the route answers rows while a body read of it is one row, so no
// handler is scaffolded for it.  The shorthand form answers rows on both.
const SHORTHAND = BASE.replace(
  /projection Qualifying\(([^)]*)\) \{[^}]*\}/,
  "projection Qualifying($1) { from MatchResult as m where m.score >= minScore && m.qualifies == q && m.matchedOn >= since }",
);

const WITH_EXTRA = SHORTHAND.replace(
  "      projection Qualifying(",
  `      enum Tier { gold, silver }
      projection ByTier(tier: Tier, note: string?, lo: money, at: datetime, who: guid) {
        from MatchResult as m
        where m.score >= lo && m.qualifies
        select n = count
        n: int
      }
      projection Listed(ids: string[]) {
        from MatchResult as m
        select n = count
        n: int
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

describe("scaffoldHandlers over a parameterised query-time projection", () => {
  it("reads one with decimal, bool and date parameters", async () => {
    expect(SHORTHAND).not.toBe(BASE);
    const { handlers, records, codes } = await declared(SHORTHAND);
    expect(handlers).toContain("ListQualifying");
    const q = records.find((r) => r.name === "ListQualifyingQuery");
    expect(q?.text).toMatch(/minScore: decimal/);
    expect(q?.text).toMatch(/since: date/);
    expect(codes).toEqual([]);
  });

  it("reads one with an enum, an optional, money, datetime and guid parameter", async () => {
    const { handlers, records, codes } = await declared(WITH_EXTRA);
    expect(codes).toEqual([]);
    expect(handlers).toContain("GetByTier");
    const q = records.find((r) => r.name === "GetByTierQuery")?.text ?? "";
    expect(q).toMatch(/tier: Tier/);
    expect(q).toMatch(/note: string\?/);
  });

  it("scaffolds no read for a projection whose route and body read disagree on its shape", async () => {
    const { handlers } = await declared(BASE);
    expect(handlers).not.toContain("GetQualifying");
    expect(handlers).not.toContain("ListQualifying");
  });

  it("scaffolds no read for an array parameter", async () => {
    const { handlers } = await declared(WITH_EXTRA);
    expect(handlers).not.toContain("GetListed");
    expect(handlers).not.toContain("ListListed");
  });
});
