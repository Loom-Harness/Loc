// An UNSORTED criterion read — `Reqs.find(ByUnit(code))` (the first match, read
// as the list retrieval with limit 1) and `Reqs.all(ByUnit(code))` — reads in
// `id` order on every backend.  Left to the database's physical order, two
// matching rows come back in whatever order the heap holds them, which moves
// when an update rewrites a row, so `find` answered a different row from run
// to run and from backend to backend.  The order is `readSortFor`'s: the
// declared `sort:` terms plus the `id` tie-break, or `id` alone.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system O {
  subdomain S {
    context C has handlers {
      aggregate Req has crud { unitCode: string  note: string }
      criterion ByUnit(code: string) of Req = this.unitCode == code
      query NoteByUnit { code: string }
      queryHandler NoteByUnit(q: NoteByUnit): string {
        let r = Req.find(ByUnit(q.code))
        return r != null ? r.note : "none"
      }
      query AllByUnit { code: string }
      queryHandler AllByUnit(q: AllByUnit): Req[] { let rs = Req.all(ByUnit(q.code)) return rs }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] serves: A port: 4000 }
}
`;

async function fileOf(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src(platform)));
  const hit = [...files.entries()].find(([k]) => k.endsWith(suffix));
  expect(hit, `${platform}: no file ending ${suffix}`).toBeDefined();
  return hit![1];
}

describe("unsorted criterion retrieval reads in id order on every backend", () => {
  it("node: drizzle orderBy(asc(id))", async () => {
    const repo = await fileOf("node", "/req.repository.ts");
    expect(repo).toContain(
      ".where(byUnitCriterion(code)).orderBy(asc(schema.reqs.id)).$dynamic();",
    );
  });
});
