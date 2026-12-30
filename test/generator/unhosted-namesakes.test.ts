// A context no deployable hosts, declaring the names a hosted app uses, changes
// nothing in the app's generated code: every reference finds the declaration it
// names by context and name.  The context stands first and last, since a search by
// the bare name may take the first namesake or the last one.
//
// The assertion is absence of a difference, over code no one fixture exercises at
// run time.  Beside a context the app does host, its events have other names, which
// are no TypeScript identifiers; there the assertion is that every file parses.
//
// `node scripts/namesake-sweep.mjs` asks both of the whole corpus.

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withHostedNamesakes, withNamesakeContext } from "../_helpers/namesake-context.js";

const CORPUS = path.resolve(__dirname, "../fixtures/corpus");

/** Models whose events, tenants, references, reads and api calls cross contexts, and
 *  whose tenancy binds a registry, a membership and a partnership. */
const FIXTURES = [
  "api-call",
  "change-audited",
  "event-org",
  "fold-operating-org",
  "listener-cause",
  "mask-lookups",
  "scaffold-get",
  "tenancy-registry-split",
  "tenant-links-sharing",
  "tenant-membership",
  "timer-each-tenant",
  "workflow-instance-tenancy",
  "workflow-state-references",
  // Pages that name an aggregate, its forms, their links and a browser test.
  "../../../examples/quickstart",
  "../../../web/src/examples/sales-system",
];

/** The code of every deployable.  Docs, contracts and migrations list the extra
 *  context; `Context:123` is an offset into the source. */
async function appCode(source: string): Promise<Map<string, string>> {
  const files = [...(await generateSystemFiles(source))].filter(
    ([f]) => /\.(ts|tsx|sql|json)$/.test(f) && !/(^|\/)(docs|contracts|migrations)\//.test(f),
  );
  return new Map(files.map(([f, text]) => [f, text.replace(/([A-Za-z.]+:)\d+/g, "$1N")]));
}

describe("an unhosted context full of namesakes", () => {
  it.each(FIXTURES)("leaves the generated code of %s alone", async (fixture) => {
    const source = fs
      .readFileSync(path.join(CORPUS, `${fixture}.ddd`), "utf8")
      .replaceAll("__PLATFORM__", "node");
    const app = await appCode(source);
    expect(app.size).toBeGreaterThan(50);
    for (const at of ["first", "last"] as const) {
      const beside = await appCode(withNamesakeContext(source, at));
      const changed = [...app].filter(([f, text]) => beside.get(f) !== text).map(([f]) => f);
      expect(changed, `with the namesakes ${at}`).toEqual([]);
    }
  }, 60_000);

  // `Sales` stands first and unhosted beside two hosted contexts, whose merged
  // code finds the declarer of a fold: its inbox key is its delivery's
  // destination.
  it("leaves the inbox key of a fold in the second hosted context alone", async () => {
    const source = fs
      .readFileSync(path.join(CORPUS, "namesake-contexts.ddd"), "utf8")
      .replaceAll("__PLATFORM__", "node");
    const order = "aggregate Order is optimisticallyConcurrent has crud { code: string }";
    expect(source).toContain(order);
    const beside = await appCode(
      source.replace(
        order,
        `${order}
      projection PlacedOrders key: ref { ref: Order id  code: string?  on(e: Placed) by e.order { code := e.code } }`,
      ),
    );
    const app = await appCode(source);
    expect([...app].filter(([f, text]) => beside.get(f) !== text).map(([f]) => f)).toEqual([]);
  }, 60_000);
});

/** Models whose events, tenants and streams reach every table keyed by an event. */
const HOSTED = ["listener-cause", "namesake-event-tenancy", "policy-system-rule", "tenant-with"];

describe("a hosted context full of namesakes", () => {
  const cases = HOSTED.flatMap((fixture) =>
    (["drizzle", "mikroorm"] as const).map((persistence) => [fixture, persistence] as const),
  );
  it.each(cases)(
    "leaves the code of %s on %s well formed",
    async (fixture, persistence) => {
      const source = fs
        .readFileSync(path.join(CORPUS, `${fixture}.ddd`), "utf8")
        .replaceAll("__PLATFORM__", `node { persistence: ${persistence} }`);
      for (const at of ["first", "last"] as const) {
        const files = await generateSystemFiles(withHostedNamesakes(source, at)!);
        const code = [...files].filter(([f]) => /\.tsx?$/.test(f));
        expect(code.some(([, text]) => text.includes('"Zaa.'))).toBe(true);
        const broken = code.filter(([f, text]) => {
          const file = ts.createSourceFile(f, text, ts.ScriptTarget.Latest);
          return (file as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length > 0;
        });
        expect(
          broken.map(([f]) => f),
          `with the namesakes ${at}`,
        ).toEqual([]);
      }
    },
    60_000,
  );
});
