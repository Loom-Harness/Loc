// What a database holds of the migrations it applied, judged by the emitted runner
// against a chain as it is now.

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { migrationUnits } from "../../src/generator/typescript/emit/migrations.js";
import {
  type ChainEntry,
  chainMigrations,
  dropForkTails,
  EMPTY_CHAIN,
  entryPath,
  type MigrationChain,
  parseChain,
  parseForkedChain,
  serializeEntry,
} from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (fields = "") => `
system S {
  subdomain Stock { context Stock has handlers { aggregate Price { base: int ${fields} } } }
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable d { platform: node, serves: none, contexts: [Stock], resources: [st], port: 4000 }
}`;

interface Judged {
  tag: string;
  entry?: string;
  older?: string[];
}
type Refuse = (
  chain: string,
  entries: Map<number, Judged>,
  applied: { created_at: number; entry: string | null }[],
) => void;

/** `refuseReplaced` of the emitted runner. */
let refuseReplaced: Refuse;
beforeAll(async () => {
  const files = await generateSystemFiles(model());
  const runner = [...files].find(([, text]) => text.includes("function refuseReplaced("))![1];
  const from = runner.indexOf("function refuseReplaced(");
  const source = runner.slice(from, runner.indexOf("\n}", from) + 2);
  refuseReplaced = new Function(`${ts.transpile(source)}; return refuseReplaced;`)() as Refuse;
});

describe("the identity a formula made", () => {
  const starts = (stored: string | null) => () =>
    refuseReplaced(
      "contexts/Stock",
      new Map([[1, { tag: "initial", entry: "3:now", older: ["1:was", "2:is"] }]]),
      [{ created_at: 1, entry: stored }],
    );

  it.each(["3:now", "2:is", "1:was"])("%s is the migration under its own formula", (stored) => {
    expect(starts(stored)).not.toThrow();
  });
  it.each(["3:other", "2:other", "1:other"])("%s is another migration", (stored) => {
    expect(starts(stored)).toThrow(/already applied another migration/);
  });
  it.each(["4:later", null])("%s is not judged", (stored) => {
    expect(starts(stored)).not.toThrow();
  });
});

describe("a chain that changed after a database applied it", () => {
  const record = async (chain: MigrationChain, fields: string, name: string, now: string) => ({
    entries: [
      ...chain.entries,
      ...recordPendingMigrations(await buildLoomModel(model(fields)), chain, { name, now }),
    ],
  });
  const files = (entries: readonly ChainEntry[]) =>
    entries.map((e) => ({ name: entryPath(e), content: serializeEntry(e) }));
  const unitsOf = (chain: MigrationChain) =>
    migrationUnits(chainMigrations(chain).filter((m) => m.chain === "context"));

  /** Starts an app with the chain `now` on a database that applied `applied`. */
  const start = (applied: MigrationChain, now: MigrationChain) => () =>
    refuseReplaced(
      "contexts/Stock",
      new Map(
        unitsOf(now).map((u, i) => [
          i,
          { tag: u.tag, entry: u.identities.at(-1)!, older: [...u.identities.slice(0, -1)] },
        ]),
      ),
      unitsOf(applied).map((u, i) => ({ created_at: i, entry: u.identities.at(-1)! })),
    );

  const initial = () => record(EMPTY_CHAIN, "", "initial", "20270101000000");

  it("starts when the chain only grew", async () => {
    const chain = await initial();
    expect(start(chain, await record(chain, "a: int?", "a", "20270102000000"))).not.toThrow();
  });

  it("refuses an entry that was edited", async () => {
    const chain = await initial();
    const edited = parseChain(
      files(chain.entries).map((f) => ({
        ...f,
        content: f.content.replaceAll('"base"', '"kind"'),
      })),
    );
    expect(start(chain, edited)).toThrow(/already applied another migration/);
  });

  it("after a rebase of two heads, starts where the kept branch ran and refuses where the moved one did", async () => {
    const chain = await initial();
    const a = await record(chain, "a: int?", "a", "20270102000000");
    const b = await record(chain, "b: int?", "b", "20270103000000");
    const both = files([...new Set([...a.entries, ...b.entries])]);
    expect(() => parseChain(both)).toThrow(/two heads/);
    const { kept } = dropForkTails(parseForkedChain(both)!, 1);
    const rebased = await record(kept, "a: int? b: int?", "b", "20270104000000");
    expect(start(a, rebased)).not.toThrow();
    expect(start(b, rebased)).toThrow(/already applied another migration/);
  });
});
