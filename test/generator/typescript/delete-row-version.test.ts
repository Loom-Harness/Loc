// A `versioned` aggregate's `delete` removes only the version that was loaded:
// the predicate is on the DELETE itself, so an update committed between the
// load and the delete answers 409 instead of being removed unseen.
//
// Text assertions: the race needs two database connections, which no booted
// tier here has (the behavioural leg runs on one).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const source = (persistence: string) => `language S {
  term Doc { plural: Docs }
  term Line { plural: Lines }
  term Memo { plural: Memos }
}
system S {
  subdomain Docs {
    context Docs has handlers {
      aggregate Doc is optimisticallyConcurrent has crud {
        title: string
        entity Line { note: string }
        contains lines: Line[]
      }
      aggregate Memo is optimisticallyConcurrent has crud { body: string }
    }
  }
  api A has routes(of: Docs)
  storage pg { type: postgres }
  resource st { for: Docs, kind: state, use: pg, shape: { Memo: document } }
  deployable d {
    platform: node${persistence}
    contexts: [Docs]
    resources: [st]
    serves: A
    port: 4000
  }
}`;

const file = (files: Map<string, string>, suffix: string): string =>
  [...files.entries()].find(([p]) => p.endsWith(suffix))?.[1] ?? "";

const deleteBody = (repo: string): string =>
  /async #delete\([\s\S]*?\n {2}\}/.exec(repo)?.[0] ?? "";

describe("node delete of a versioned aggregate", () => {
  it("carries the loaded version on the DELETE (drizzle)", async () => {
    const files = await generateSystemFiles(source(""));
    for (const name of ["doc", "memo"]) {
      const body = deleteBody(file(files, `docs/${name}.repository.ts`));
      expect(body, name).toContain("expectedVersion?: number");
      expect(body, name).toContain(".rowVersion, expectedVersion)");
      expect(body, name).toContain("throw new ConcurrencyError(");
    }
    expect(file(files, "docs/doc.repository.ts")).toContain(
      "await removed(row, this.#delete(row.id, expectedVersion ?? row.rowVersion));",
    );
  });

  it("carries it in the MikroORM delete, root before children", async () => {
    const files = await generateSystemFiles(source(" { persistence: mikroorm }"));
    const doc = deleteBody(file(files, "docs/doc.repository.ts"));
    expect(doc).toContain("{ rowVersion: expectedVersion }");
    expect(doc.indexOf("ConcurrencyError")).toBeLessThan(doc.indexOf("LineRow"));
    expect(deleteBody(file(files, "docs/memo.repository.ts"))).toContain(
      "{ rowVersion: expectedVersion }",
    );
  });
});
