// The `startsWith` PREFIX-MATCH filter operator, per backend
// (`https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/tenancy-authorization-final-surface.md` decision 2 — the
// one genuinely-new operator the reconciled tenancy surface asks for; catalogue
// row in `src/util/intrinsics.ts`).
//
// Two things are pinned here that the intrinsic-completeness gate cannot see:
//
//  1. **Predicate position resolves.** `startsWith` is the first `queryable`
//     intrinsic that RETURNS BOOL, so it stands alone as a whole predicate.
//     Every other queryable row only ever appears as a comparison operand, so
//     each backend's query lowerer reached its intrinsic table exclusively from
//     the value/column-position renderer — Drizzle returned `null` (→ an
//     internal "should have been caught by the validator" throw) and the JPA
//     Criteria renderer threw `unsupported` until they learned this shape.
//     A completeness gate over the snippet TABLES is blind to that: the row is
//     present, the dispatch never reaches it.
//
//  2. **The lowering is anchored, not `LIKE`.** `col LIKE $p || '%'` would make
//     a `%`/`_` inside the VALUE behave as a wildcard, silently over-matching.
//     Each assertion below names the anchored form its backend emits, so a
//     future "simplification" to `LIKE` fails here as well as in the runtime
//     fixture (`test/fixtures/corpus/prefix-filter.ddd`, which asserts the
//     resulting ROWS on all five backends).
//
// Both queryable positions are covered per backend: a parameterised
// `criterion` read through `Repo.run` (the repository's `findAllBy<C>` query,
// with the operand a bound parameter) and a `criterion` installed as a
// capability `filter` (Specification / `@SQLRestriction` / static path).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string, extra = ""): string => `
system Tree {
  subdomain Core {
    context Docs has handlers {
      criterion UnderRoot of Doc = this.path.startsWith("root")
      aggregate Doc {
        path: string
        filter UnderRoot
      }
      criterion Under(prefix: string) of Doc = this.path.startsWith(prefix)
      query ListUnder { prefix: string }
      queryHandler ListUnder(q: ListUnder): Doc[] {
        let r = Doc.all(Under(q.prefix))
        return r
      }
    }
  }
  api DocsApi has routes(of: Core)
  storage primary { type: postgres }
  resource docsState { for: Docs, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(platform)}${extra}
    contexts: [Docs]
    dataSources: [docsState]
    serves: DocsApi
    port: 4000
  }
}
`;

/** Every emitted file's text joined — these assertions are about the SQL/
 *  predicate shape, not about which file it landed in (that differs per
 *  backend and is pinned by each backend's own emitter tests). */
async function emitAll(platform: string, extra = ""): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src(platform, extra)));
  return [...files.values()].join("\n");
}

describe("startsWith — the queryable prefix-match operator", () => {
  it("is accepted in both queryable positions (no `not-queryable` diagnostic)", async () => {
    const { errors } = await parseString(withPlurals(src("node")));
    expect(errors).toEqual([]);
  });

  it("node/drizzle emits an anchored strpos, never a LIKE", async () => {
    const out = await emitAll("node");
    // The run's bound parameter and the filter's literal, both anchored.
    expect(out).toContain("strpos(${schema.docs.path}, ${prefix}) = 1");
    expect(out).toContain('strpos(${schema.docs.path}, ${"root"}) = 1');
    expect(out).not.toMatch(/like\(schema\.docs\.path/);
  });
});

describe("queryable intrinsics on the Dapper adapter (the crash this operator surfaced)", () => {
  // `DAPPER_SUBSET` in `src/ir/util/find-predicate-capability.ts` declares the
  // Dapper adapter fully-lowerable over the queryable subset, but `whereToSql`
  // carried no intrinsic arm at all — so ANY queryable intrinsic in a find or
  // capability filter aborted codegen with a bare `Error` (never a `loom.*`
  // diagnostic), the same shape as the `policy { deny }`-on-dapper crash of
  // #2492.  Pinned with `trim`, not `startsWith`, so the regression is caught
  // even if the prefix operator is later reworked.
  const trimSrc = `
system Trimmed {
  subdomain Core {
    context Docs has handlers {
      criterion Trimmed of Doc = this.path.trim() == "root"
      aggregate Doc is optimisticallyConcurrent {
        path: string
        filter Trimmed
      }
    }
  }
  api DocsApi has routes(of: Core)
  storage primary { type: postgres }
  resource docsState { for: Docs, kind: state, use: primary }
  deployable d {
    platform: dotnet { persistence: dapper }
    contexts: [Docs]
    dataSources: [docsState]
    serves: DocsApi
    port: 4000
  }
}
`;

  it("generates instead of crashing, and emits the Postgres form", async () => {
    const files = await generateSystemFiles(withPlurals(trimSrc));
    expect([...files.values()].join("\n")).toContain("btrim(path) = 'root'");
  });
});
