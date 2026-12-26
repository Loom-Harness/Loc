// `api X from S` is not part of the language: a whole-subdomain api is
// `api X has routes(of: S)`, and the validator refuses `from` with
// `loom.api-from-removed`.  This census keeps the removed spelling out of every
// tracked model, inline test model, doc and source comment, so no example
// teaches it and no test leans on it.  The files that name it on purpose — to
// refuse it or to prove the refusal — are listed with their reason; an entry
// whose file no longer spells it fails as stale.

import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { FROZEN_SNAPSHOT } from "../_helpers/ddd-corpus.js";

const REPO = resolve(import.meta.dirname, "..", "..");

/** `api <Name> [with …] from <Subdomain>`, the with clause on one or more lines. */
const REMOVED = /\bapi\s+[A-Za-z_]\w*\s+(?:with\s+[^{}]*?\)\s*)?from\s+[A-Z]\w*/;

const ALLOWED: Readonly<Record<string, string>> = {
  "test/system/api-from-removed-census.test.ts": "this census",
  "docs/upgrading-to-v1.md": "shows the old form beside the new one",
  "test/system/diagnostic-firing-census.test.ts": "fires loom.api-from-removed",
  "test/language/validation/api-from-removed.test.ts": "proves the refusal",
};

const tracked = (): string[] =>
  execSync(
    "git ls-files --cached --others --exclude-standard '*.ddd' '*.ddd.txt' '*.ts' '*.mjs' '*.md' '*.langium' ':!src/language/generated/**'",
    { cwd: REPO, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter((f) => f && !FROZEN_SNAPSHOT.test(f) && existsSync(resolve(REPO, f)));

describe("api-from-removed census", () => {
  const files = tracked();
  const spelling = files.filter((f) => REMOVED.test(readFileSync(resolve(REPO, f), "utf8")));

  it("no tracked file spells `api X from S` outside the listed ones", () => {
    expectReach("tracked files scanned", files.length, 3000);
    expect(spelling.filter((f) => !(f in ALLOWED))).toEqual([]);
  });

  it("every listed file still spells it (the list ratchets)", () => {
    expect(Object.keys(ALLOWED).filter((f) => !spelling.includes(f))).toEqual([]);
  });
});
