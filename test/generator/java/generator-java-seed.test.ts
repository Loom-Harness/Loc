// ---------------------------------------------------------------------------
// Java backend — first-boot seeding (database-seeding.md): the
// `<Ctx>SeedRunner` ApplicationRunner, the domain path through
// `<Agg>.create(...)` (positional create-input order, omitted → null),
// the raw explicit-id INSERT path (schema-qualified — java tables live
// in per-module schemas), and the ship-once `_seed` marker.
// Boot-verified end-to-end against Postgres via
// test/e2e/fixtures/java-build/seeding.ddd (incl. idempotent re-boot).
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = readFileSync("test/e2e/fixtures/java-build/seeding.ddd", "utf8");

/** Remove every `seed <name> { … }` block, counting braces.  A `[^}]*` regex
 *  stops at the FIRST inner `}` (seed rows are themselves brace-delimited:
 *  `Widget { name: "Alpha" }`), leaving the rest of the block stranded and the
 *  source syntactically broken — which the old strip did, so this test used to
 *  assert "no seed runner" against a fixture the parser had given up on. */
function stripSeedBlocks(src: string): string {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const m = /seed\s+(?:default|demo|wired raw)\s*\{/.exec(src.slice(i));
    if (!m) {
      out += src.slice(i);
      break;
    }
    out += src.slice(i, i + m.index);
    let j = i + m.index + m[0].length;
    for (let depth = 1; j < src.length && depth > 0; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") depth--;
    }
    i = j;
  }
  return out;
}

const ROOT = "seed_api/src/main/java/com/loom/seedapi";

async function runner(): Promise<string> {
  const files = await generateSystemFiles(SRC);
  return javaFile(files, `${ROOT}/infrastructure/persistence/CatalogSeedRunner.java`)!;
}

describe("java generator — seed runner", () => {
  it("raw rows emit the shared INSERT, schema-qualified for the per-module schema", async () => {
    const s = await runner();
    expect(s).toContain(
      'jdbc.execute("INSERT INTO \\"catalog\\".\\"widgets\\" (\\"id\\", \\"name\\", \\"size\\", \\"tier\\") VALUES (\'11111111-1111-1111-1111-111111111111\', \'Anchor\', 4, \'Free\')");',
    );
    expect(s).toContain('\\"gadgets\\" (\\"id\\", \\"widget_id\\", \\"label\\")');
  });

  it("ships once per dataset via the _seed marker; default always runs, others gate on SEED_DATA", async () => {
    const s = await runner();
    expect(s).toContain('jdbc.execute("CREATE TABLE IF NOT EXISTS \\"_seed\\"');
    expect(s).toContain('return "default".equals(dataset) || requested.contains(dataset);');
    expect(s).toContain('if (alreadySeeded("Catalog/demo")) return;');
    expect(s).toContain('markSeeded("Catalog/wired");');
    expect(s).toContain('System.getenv().getOrDefault("SEED_DATA", "")');
  });

  it("emits no runner when a context declares no seeds", async () => {
    const files = await generateSystemFiles(stripSeedBlocks(SRC));
    const paths = [...files.keys()].filter((k) => k.includes("SeedRunner"));
    expect(paths).toEqual([]);
  });

  it("event-sourced: builds create(...) from the create action's OWN params, not every field (M-T6.52)", async () => {
    // `owner` is the create action's ONLY param; `balance` is a real
    // aggregate FIELD folded by the applier, not a create param.  The OLD
    // emitter built this positional call from `forCreateInput(agg.fields)`
    // (owner AND balance) against `create(String owner)` — javac "cannot be
    // applied" (wrong argument count).
    const src = `
      system EsSeed {
        subdomain Bank {
          context Bank {
            event Opened { account: Account id, owner: string }
            aggregate Account persistedAs: eventLog {
              owner: string
              balance: int
              create open(owner: string) { emit Opened { account: id, owner: owner } }
              apply(e: Opened) { owner := e.owner  balance := 0 }
            }
            repository Accounts for Account { }
            seed default { Account { owner: "seeded-alice" } }
          }
        }
        storage primary { type: postgres }
        resource bankLog { for: Bank, kind: eventLog, use: primary }
        deployable api {
          platform: java
          contexts: [Bank]
          dataSources: [bankLog]
          port: 8080
        }
      }
    `;
    const files = await generateSystemFiles(src);
    const s = javaFile(
      files,
      "api/src/main/java/com/loom/api/infrastructure/persistence/BankSeedRunner.java",
    )!;
    expect(s).toBeDefined();
    expect(s).toContain('accountsRepository.save(Account.create("seeded-alice"));');
    expect(s).not.toContain('Account.create("seeded-alice", null)');
  });
});
