import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// The `onCreate` lifecycle stamps on the DOCUMENT write path — all backends.
//
// `tenantOwned` declares `tenantId := organizationContext.org` as an onCreate
// stamp.  Every backend lands
// them somewhere on the RELATIONAL path — node in `platform/audit-stamp.ts`
// (`stampInsert`), java via a JPA `@PrePersist` hook, .NET via the EF
// `AuditableInterceptor`.  A `shape: document` aggregate reaches NONE of those:
// it is one opaque jsonb column, not an EF-tracked entity with mapped stamp
// columns and not a JPA entity at all.  Without an explicit stamp the row is
// written with an EMPTY tenantId — invisible to every principal INCLUDING ITS
// CREATOR, because the (correct) read filter compares `"" === currentUser
// .tenantId`: a 201 create, then 404 on every read, update and destroy.
//
// Runtime-proven on the node behavioural leg; this is the unit-tier witness for
// all three.  Python's `_stamp_on_create` is the reference emission.  Elixir
// refuses this crossing by name (`loom.context-filter-no-principal`).
//
// The gate that could NOT see it: the compile tiers (the emission type-checks
// either way) and `policy-document-inapp.test.ts`, which runs the predicate
// over FABRICATED rows that already carry a tenant.
// ---------------------------------------------------------------------------

const FIXTURE = resolve(import.meta.dirname, "..", "fixtures", "corpus", "policy-document.ddd");

/** The corpus fixture is a `__PLATFORM__`-tokenized TEMPLATE, not a source. */
const sourceFor = (platform: string): string =>
  readFileSync(FIXTURE, "utf8").replaceAll("__PLATFORM__", platformSource(platform));

const fileEndingWith = (files: Map<string, string>, suffix: string): string => {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `no emitted file ends with ${suffix}`).toBeDefined();
  return files.get(key as string) as string;
};

describe("document onCreate stamps — node", () => {
  it("stamps the doc payload on the INSERT branch, and only there", async () => {
    const files = await generateSystemFiles(sourceFor("node"));
    const repo = fileEndingWith(files, "/thing.repository.ts");
    expect(repo).toContain('import { stampInsertThing } from "../platform/audit-stamp";');
    expect(repo).toMatch(
      /\.insert\(schema\.things\)\.values\(\{[^}]*data: aggregate\._applyInsertStamps\(stampInsertThing\(data\)\)/,
    );
    // `stampUpdate` STRIPS the create-only fields — right for a relational
    // partial `set`, catastrophic here where the whole blob is rewritten.
    expect(repo).not.toContain("stampUpdate");
  });
});

describe("document onCreate stamps — node/mikroorm (the SIXTH emission site)", () => {
  // `persistence: mikroorm` is a SEPARATE document-repository emitter
  // (emit/mikroorm.ts), not the drizzle builder.  It carried the same bug, and
  // nothing caught it until `policy-document` gained a `test e2e`: that caller
  // runs on EVERY behavioural leg, so `behavioral-mikroorm` went red while
  // drizzle passed.  Five sites had been checked by reading; the sixth was
  // found by running.
  const mikroormSource = (): string =>
    sourceFor("node").replace("platform: node", "platform: node { persistence: mikroorm }");

  it("stamps the doc payload on the INSERT branch, and only there", async () => {
    const files = await generateSystemFiles(mikroormSource());
    const repo = fileEndingWith(files, "/thing.repository.ts");
    expect(repo).toContain('import { stampInsertThing } from "../platform/audit-stamp";');
    expect(repo).toMatch(
      /em\.insert\(ThingRow, \{ id: aggregate\.id as string, data: aggregate\._applyInsertStamps\(stampInsertThing\(data\)\)/,
    );
    // The whole blob is rewritten on update, so a strip would delete the tenant.
    expect(repo).not.toContain("stampUpdate");
    expect(repo).toMatch(
      /nativeUpdate\(ThingRow, \{ id: aggregate\.id as string, rowVersion: expected \}, \{ data,/,
    );
  });
});
