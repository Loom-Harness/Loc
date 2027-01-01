// A tenancy's registry, membership and partnership are looked up by context and name.
//
// Another context may declare an aggregate of the same name.  A reader that compares
// the bare name takes it for the registry, so it scopes the rows of the wrong table or
// leaves those of the right one open.  One place finds each declaration
// (`src/language/tenancy-scope.ts`), and one answers whether a declaration or an id is
// the bound one (`src/ir/util/tenancy-registry.ts`).

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const HOMES = new Set(["src/language/tenancy-scope.ts", "src/ir/util/tenancy-registry.ts"]);

/** A bare name compared, looked for, or taken aside to be. */
const BY_NAME = [
  /[!=]==\s*[\w.!?[\]()]*\bregistryName\b/g,
  /\bregistryName\s*[!=]==/g,
  /\.(?:has|includes)\([^()\n]*\bregistryName\b/g,
  /\b(?:const|let)\s+\w+(?::[^=\n]+)?\s*=\s*[^;\n]*\bregistryName\b/g,
  /\b(?:const|let)\s*\{[^}]*\bregistryName\b[^}]*\}\s*=/g,
  /\bbindings\??\.(?:membership|partnership)\??\.name\b/g,
  /\b[Rr]egistry\??\.\$refText/g,
  /\bbinding\??\.name\b/g,
  /\b(?:membership|members?|partner\w*|registry)[?!]?\.aggregate\.name\s*[!=]==/g,
  /[!=]==\s*(?:this\.)?(?:membership|members?|partner\w*|registry)[?!]?\.aggregate\.name\b/g,
  /\.(?:has|includes)\([^()\n]*\b(?:membership|members?|partner\w*|registry)[?!]?\.aggregate\.name\b/g,
];

const ALLOWED: Record<string, { n: number; why: string }> = {
  "src/conformance/probes.ts": { n: 1, why: "the name, for the messages of a probe" },
  "src/conformance/sweep-facts.ts": { n: 1, why: "the table of the membership" },
  "src/ir/enrich/enrichments.ts": { n: 2, why: "a tenancy: no two have a registry of one name" },
  "src/ir/enrich/demo-tenant.ts": { n: 1, why: "in the membership's context, asked above" },
  "src/ir/plan/access-record.ts": { n: 1, why: "a rule of the registry's own context" },
  "src/ir/plan/row-openings.ts": { n: 1, why: "in the membership's context, asked beside it" },
  "src/ir/plan/tenant-compare.ts": {
    n: 1,
    why: "the name, where a refused model has no one registry",
  },
  "src/ir/util/renamed-declarations.ts": { n: 2, why: "a node's shape, then both parts" },
  "src/ir/util/tenancy-view.ts": { n: 4, why: "a tenancy: no two have a registry of one name" },
  "src/ir/validate/checks/tenant-scope-checks.ts": { n: 1, why: "the name, for a message" },
  "src/language/print/print-structural.ts": { n: 1, why: "the block, as it is written" },
  "src/language/typing/decl-index.ts": { n: 2, why: "whether a membership is bound at all" },
  "src/language/validators/tenancy.ts": { n: 3, why: "the written names, for the messages" },
  "src/platform/hono/shared/emit.ts": { n: 1, why: "a cached read, whose context is compared too" },
  "src/system/e2e-render.ts": { n: 2, why: "a tenancy: no two have a registry of one name" },
  "src/system/frozen-tenant-view.ts": { n: 1, why: "the type of a claim, which is a tenant's" },
};

const code = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

const byName = (text: string): number =>
  BY_NAME.reduce((n, p) => n + [...code(text).matchAll(p)].length, 0);

const files = readdirSync(path.join(ROOT, "src"), { recursive: true, encoding: "utf8" })
  .map((f) => `src/${f.split(path.sep).join("/")}`)
  .filter((f) => f.endsWith(".ts") && !f.startsWith("src/language/generated/"));

describe("what a tenancy binds", () => {
  it("is found by its context and its name", () => {
    const found = Object.fromEntries(
      files
        .filter((f) => !HOMES.has(f))
        .map((f) => [f, byName(readFileSync(path.join(ROOT, f), "utf8"))] as const)
        .filter(([, n]) => n > 0),
    );
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.n])));
    expectReach("files of src", files.length, 1000);
  });

  it("reads each spelling of a lookup by name", () => {
    for (const text of [
      "aggregates.find((a) => a.name === sys.tenancy?.registryName)",
      "if (tenancy.registryName === agg.name) return;",
      "const registry = sys.tenancy?.registryName;",
      "const { registryName: registry } = sys.tenancy;",
      "a.name === sys.tenancy?.bindings?.membership?.name",
      "if (t.registry.$refText === agg.name) return;",
      "if (entry.binding?.name === host.name) return;",
      "members?.aggregate.name === agg.name ? members : undefined",
      "aggregates.map((a) => (a.name === membership.aggregate.name ? keyed(a) : a))",
      "names.has(partnerLink.aggregate.name)",
    ])
      expect(byName(text), text).toBeGreaterThan(0);
  });
});
