// Census: which field of an aggregate holds its row's tenant is answered in one
// place, `tenantField` (`src/ir/util/tenant-field.ts`).  A live source file that
// spells the name holds a second answer: it goes on reading `tenantId` when the
// lookup answers another field, and the row it reads then belongs to no one.
//
// Comments are not read.  Frozen emitters are out of the scan
// (`live-sources.ts`): the model they emit from spells the field they expect.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dropTsComments } from "../../src/util/ts-scan.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

/** Files that may spell the name, each with why it is not a reader's guess. */
const SPELLERS: Record<string, string> = {
  "src/util/tenant-names.ts": "the names themselves",
  "src/cli/new-templates.ts": "model source: the `user { }` claim of a starter project",
  "src/system/e2e-render.ts": "a comment in the emitted harness showing a claim",
  "src/diagnostics/messages/auth.ts": "text that quotes the model an author writes",
  "src/diagnostics/messages/migration.ts": "text that quotes the model an author writes",
  "src/diagnostics/messages/removed.ts": "text that quotes the model an author writes",
  "src/diagnostics/messages/tenancy.ts": "text that quotes the model an author writes",
};

/** Files that may read the constant instead of asking for an aggregate's field. */
const CONSTANT_READERS: Record<string, string> = {
  "src/util/tenant-names.ts": "the constant itself",
  "src/ir/util/tenant-field.ts": "the lookup",
  "src/ir/util/current-tenant.ts":
    "a comparison between a row's tenant and a registry id, asked with no model at hand",
  "src/language/builtin-dead-letters.ts": "writes the field into a built-in aggregate",
  "src/language/repo-key-tuples.ts": "reads the parsed model, before there is a lowered aggregate",
  "src/language/validators/types.ts": "reads the parsed model, before there is a lowered aggregate",
  "src/macros/prelude.ts": "declares the field",
  "src/macros/stdlib/sharing/sharing.ts": "writes model source that names the field",
  "src/macros/stdlib/tenantMembership/tenantMembership.ts":
    "writes model source that names the field",
};

const spellsName = (code: string): boolean =>
  /(?<![A-Za-z0-9])_?tenantId(?![A-Za-z0-9])/.test(code);
const readsConstant = (code: string): boolean => /\bTENANT_FIELD\b/.test(code);

describe("tenant field census", () => {
  const code = new Map(
    liveSourceFiles("src").map((f) => [
      f,
      dropTsComments(fs.readFileSync(path.join(REPO_ROOT, f), "utf8")),
    ]),
  );
  const filesWhere = (test: (code: string) => boolean): string[] =>
    [...code].filter(([, text]) => test(text)).map(([f]) => f);

  it("reaches the live sources", () => {
    expectReach("live source files", code.size, 1000);
  });

  it("only the listed files spell the tenant field's name", () => {
    expect(
      filesWhere(spellsName),
      "ask `tenantField` / `tenantFieldName` for an aggregate's tenant field; a row no " +
        "aggregate declares reads `RUNTIME_ROW_TENANT`, a claim `DEFAULT_TENANT_CLAIM`",
    ).toEqual(Object.keys(SPELLERS).sort());
  });

  it("only the listed files read the constant instead of the lookup", () => {
    expect(
      filesWhere(readsConstant),
      "a step that holds an aggregate asks `tenantField` (src/ir/util/tenant-field.ts)",
    ).toEqual(Object.keys(CONSTANT_READERS).sort());
  });
});
