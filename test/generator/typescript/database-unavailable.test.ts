// The wiring around `platform/obs/database.ts` (its behaviour is run in
// `test/kit/node-database.test.ts`), which no booted case reaches, because none
// takes its own database away: every error handler of the app asks it first,
// and every pool is watched.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const corpus = (name: string): string =>
  readFileSync(new URL(`../../fixtures/corpus/${name}.ddd`, import.meta.url), "utf8").replaceAll(
    "__PLATFORM__",
    "node",
  );

const model = (members: string, platform = "node", extra = "", wired = "") => `system Shop {
  subdomain Core {
    context Work has handlers {
      ${members}
    }
  }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  ${extra}
  deployable d { platform: ${platform} contexts: [Work] resources: [state${wired}] serves: WorkApi port: 4000 }
}
language Domain { term Entry { plural: Entries } }`;

const ENTRY = "aggregate Entry has crud { note: string }";

const sourcesOf = async (source: string): Promise<[string, string][]> =>
  [...(await generateSystemFiles(source))].filter(([p]) => p.endsWith(".ts"));

describe("node: a request that gets no database connection", () => {
  // With it goes the transaction the database refused, whose answer is booted
  // (`test/behavioral/save-order.mjs`) on two of these handlers only.
  it("is asked about first in every error handler", async () => {
    let handlers = 0;
    for (const source of [
      model(ENTRY),
      ...[
        "projection-aggregation",
        "projection-fold-statements",
        "projection-explicit-dispatcher",
      ].map(corpus),
    ]) {
      for (const [path, text] of await sourcesOf(source)) {
        for (const at of text.matchAll(/(?:\.onError\(|return )\(err, c\) => \{\n(.*)\n(.*)\n/g)) {
          handlers++;
          // The workflow router notes the run that failed, and asks `answerErrors`.
          if (path.endsWith("host/workflows.ts")) {
            expect(text, path).toContain("return answerError(err, c);");
            continue;
          }
          expect(at[1], path).toContain(
            "const refused = databaseUnavailable(err, c) ?? refusedCommit(err, c);",
          );
          expect(at[2], path).toContain("if (refused) return refused;");
        }
        expect(
          text.match(/(?:\.onError\((?!answerErrors\()|return \(err, c\) => )/g)?.length ?? 0,
          path,
        ).toBe(text.match(/ = databaseUnavailable\(err, c\)|return answerError\(/g)?.length ?? 0);
      }
    }
    expect(handlers).toBeGreaterThan(5);
  });

  it.each([
    ["node", "host/index.ts", "watchDatabase(new pg.Pool("],
    ["node { persistence: mikroorm }", "mikro-orm.config.ts", "onPoolCreated: watchDatabase"],
  ])("%s watches its pool", async (platform, file, wiring) => {
    const text = (await sourcesOf(model(ENTRY, platform))).find(([p]) => p.endsWith(file))![1];
    expect(text).toContain(wiring);
  });

  it.each([
    ["only its database", model(ENTRY), false],
    [
      "hand-written code",
      model("aggregate Entry has crud { note: string operation send() extern { } }"),
      true,
    ],
    [
      "files",
      model(
        ENTRY,
        "node",
        "storage disk { type: localDisk } resource files { for: Work, kind: objectStore, use: disk }",
        ", files",
      ),
      true,
    ],
  ])("an app that reaches %s", async (_name, source, outside) => {
    const text = (await sourcesOf(source)).find(([p]) => p.endsWith("platform/obs/service.ts"))![1];
    expect(text).toContain(`CALLS_OTHER_SYSTEMS: boolean = ${outside};`);
  });
});
