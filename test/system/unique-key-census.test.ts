// Unique-key census.
//
// The fields a `unique (…)` index covers are decided once, in
// `src/ir/plan/unique-key.ts` (`uniqueKeyFields`): on a `tenantOwned`
// aggregate the key is unique inside each tenant, so its index leads with
// `tenant_id` unless the key says `ignoring tenantOwned`.  `tsc` keeps a
// renderer from reading the key as written (`UniqueKeyIR` does not name it,
// `src/ir/types/lowered.ts`).  What it cannot see is a renderer that stops
// emitting the index, so this holds the files that must ask for the fields.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";

describe("unique-key census — a unique index's fields come from src/ir/plan/unique-key.ts", () => {
  it("the migration chain, the ORM schemas and the TPH index name read the fact", () => {
    const readers = [
      "src/system/migrations-builder.ts",
      "src/generator/typescript/emit/schema.ts",
      "src/generator/typescript/emit/mikroorm-entities.ts",
      "src/ir/util/inheritance.ts",
      "src/ir/util/fk-index-fields.ts",
    ];
    expectReach("files that must ask for the unique key", readers.length, 5);
    for (const f of readers) {
      expect(
        fs.readFileSync(path.join(REPO_ROOT, f), "utf8"),
        `${f} must call uniqueKeyFields`,
      ).toMatch(/\buniqueKeyFields\(/);
    }
  });
});
