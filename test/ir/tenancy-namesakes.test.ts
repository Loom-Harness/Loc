// A second context may declare an aggregate named like the tenancy's registry, its
// membership or its partnership.  It plays no part in the tenancy, and the first
// one's tenancy is the same as without it; a name that means both is refused.
//
// The code of an app beside such a context is compared in
// `test/generator/unhosted-namesakes.test.ts`.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { EnrichedAggregateIR } from "../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { classifyTenantStance } from "../../src/ir/util/tenant-stance.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";

const PLAIN = readFileSync(
  path.resolve(__dirname, "../fixtures/corpus/tenant-links-sharing.ddd"),
  "utf8",
).replaceAll("__PLATFORM__", "node");

/** Every name outside a context written with its context. */
const NAMED = PLAIN.replace("tenantId: Org id", "tenantId: Orgs.Org id").replace(
  "partnership using Partner(",
  "partnership using Directory.Partner(",
);

const NAMESAKES = `context Shelf has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { title: string }
      aggregate Partner is optimisticallyConcurrent, has crud { title: string }
    }`;

/** `source` with the namesakes in a subdomain of their own, which a second deployable
 *  hosts. */
function beside(source: string, at: "first" | "last"): string {
  const served = source.replace(
    "  test e2e",
    `  api ShelfApi has routes(of: Shelves)
  resource shelfState { for: Shelf, kind: state, use: primary }
  deployable s {
    platform: node  contexts: [Shelf]  resources: [shelfState]  serves: ShelfApi
    port: 4001  auth: required  tenant: user.tenantId
  }
  test e2e`,
  );
  const anchor = at === "first" ? "  subdomain Ops {" : "  api OpsApi";
  expect(served).toContain(anchor);
  return served.replace(anchor, `  subdomain Shelves { ${NAMESAKES} }\n${anchor}`);
}

const errors = async (source: string): Promise<string[]> =>
  (await parseString(source, { validate: true })).errors;

describe("a loop over every row of a namesake of the registry", () => {
  const JOB = readFileSync(
    path.resolve(__dirname, "../fixtures/corpus/per-tenant-job.ddd"),
    "utf8",
  ).replaceAll("__PLATFORM__", "node");

  it("is no loop over the tenants", async () => {
    expect(await errors(JOB)).toEqual([]);
    const own = JOB.replace(
      "context Night has handlers {",
      "context Night has handlers { aggregate Org is optimisticallyConcurrent { title: string }",
    )
      .replace("tenantId: Org id", "tenantId: Directory.Org id")
      .replace("tenancy using Org", "tenancy using Directory.Org");
    // An ordinary read of every row, which a workflow's body may not do.
    const said = validateLoomModel(await buildLoomModel(own)).map((d) => d.code);
    expect(said).toContain("loom.workflow-load-array-unsupported");
  });
});

describe("a namesake of what a tenancy binds", () => {
  it.each(["first", "last"] as const)("changes no code of the first app (%s)", async (at) => {
    const code = async (source: string) =>
      new Map(
        [...(await generateSystemFiles(source))]
          .filter(([f]) => f.startsWith("d/"))
          .map(([f, text]) => [f, text.replace(/([A-Za-z.]+:)\d+/g, "$1N")]),
      );
    const app = await code(NAMED);
    const other = await code(beside(NAMED, at));
    expect(app.size).toBeGreaterThan(50);
    expect([...app].filter(([f, text]) => other.get(f) !== text).map(([f]) => f)).toEqual([]);
  }, 60_000);

  it.each(["first", "last"] as const)("is no registry and no partnership (%s)", async (at) => {
    const sys = theSystem(await buildLoomModel(beside(NAMED, at)));
    const find = (context: string, name: string): EnrichedAggregateIR =>
      sys.subdomains
        .flatMap((s) => s.contexts)
        .find((c) => c.name === context)!
        .aggregates.find((a) => a.name === name)!;
    expect(classifyTenantStance(find("Orgs", "Org"), "Orgs", sys)).toBe("registry");
    expect(loweredAggregate(find("Orgs", "Org")).contextFilters.length).toBeGreaterThan(0);
    for (const name of ["Org", "Partner"]) {
      const agg = find("Shelf", name);
      expect(classifyTenantStance(agg, "Shelf", sys)).toBe("crossTenant");
      expect(loweredAggregate(agg).contextFilters).toEqual([]);
      expect(agg.capabilities ?? []).not.toContain("tenantRegistry");
      expect(agg.fields.map((f) => f.name)).toEqual(["title", "rowVersion"]);
    }
  });

  it("refuses the bare names it makes ambiguous, and nothing else", async () => {
    const named = (what: string, contexts: string[]) =>
      expect.stringMatching(
        new RegExp(`'${what}' is declared by several contexts.*${contexts.join(".*")}`),
      );
    const said = await errors(beside(PLAIN, "last"));
    expect(said).toEqual(
      expect.arrayContaining([
        named("Org", ["`Orgs\\.Org`", "`Shelf\\.Org`"]),
        named("Partner", ["`Directory\\.Partner`", "`Shelf\\.Partner`"]),
      ]),
    );
    expect(said).toHaveLength(2);
  });

  it("says nothing of the namesake a bare binding does not mean", async () => {
    const bare = beside(NAMED.replace("using Directory.Partner(", "using Partner("), "first");
    expect(await errors(bare)).toEqual([
      expect.stringContaining("Name the context: `Shelf.Partner` or `Directory.Partner`"),
    ]);
  });

  it.each([
    ["Shelf.Org id", "'Shelf.Org id'"],
    ["string", "'string'"],
  ])("spells the type of the claim so that it is accepted (%s)", async (type, typed) => {
    const wrong = beside(NAMED.replace("tenantId: Orgs.Org id", `tenantId: ${type}`), "first");
    const said = validateLoomModel(await buildLoomModel(wrong)).filter(
      (d) => d.code === "loom.tenancy-claim-type-mismatch",
    );
    expect(said.map((d) => d.message)).toEqual([
      expect.stringMatching(
        new RegExp(`it is typed ${typed}.*Declare it as 'tenantId: Orgs\\.Org id'`),
      ),
    ]);
  });

  it.each(["first", "last"] as const)("asks which aggregate an `exists` means (%s)", async (at) => {
    const quantifying = (name: string) =>
      NAMED.replace(
        "policy { allow share on Doc",
        `criterion Known of Doc = exists ${name} as o where o.id == this.tenant\n      $&`,
      );
    expect(await errors(quantifying("Org"))).toEqual([]);
    const homes = at === "first" ? "`Shelf.Org` or `Orgs.Org`" : "`Orgs.Org` or `Shelf.Org`";
    expect(await errors(beside(quantifying("Org"), at))).toContainEqual(
      expect.stringContaining(`Name the context: ${homes}`),
    );
    expect(await errors(beside(quantifying("Orgs.Org"), at))).toEqual([]);
    // The context's own aggregate takes the bare name.
    expect(
      await errors(beside(quantifying("Partner"), at).replace("o.id ==", "o.tenant ==")),
    ).toEqual([]);
  });

  it("asks which registry only within the subdomain of the block", async () => {
    const same = NAMED.replace("    context Orgs has", `    ${NAMESAKES}\n    context Orgs has`);
    expect(await errors(same)).toEqual([
      expect.stringContaining("Name the context: `Shelf.Org` or `Orgs.Org`"),
    ]);
    expect(await errors(same.replace("tenancy using Org ", "tenancy using Orgs.Org "))).toEqual([]);
  });
});

describe("a namesake of the membership on another deployable", () => {
  const MEMBERS = readFileSync(
    path.resolve(__dirname, "../fixtures/corpus/test-members.ddd"),
    "utf8",
  ).replaceAll("__PLATFORM__", "node");
  const GUARD = "membership-invite:";

  it.each(["first", "last"] as const)("gets no guard of a pending invite (%s)", async (at) => {
    const shelves = `subdomain Shelves { context Shelf has handlers {
      aggregate Member is optimisticallyConcurrent, has crud { email: string }
    } }`;
    const anchor = at === "first" ? "  subdomain Shop {" : "  api ShopApi";
    const source = MEMBERS.replace("membership using Member", "membership using Sales.Member")
      .replace(anchor, `  ${shelves}\n${anchor}`)
      .replace(
        "  test e2e",
        `  api ShelfApi has routes(of: Shelves)
  resource shelfState { for: Shelf, kind: state, use: primary }
  deployable s {
    platform: node  contexts: [Shelf]  resources: [shelfState]  serves: ShelfApi
    port: 4001  auth: required  tenant: user.tenantId
  }
  test e2e`,
      );
    const guarded = [...(await generateSystemFiles(source))]
      .filter(([f, text]) => /\/member\.repository\.ts$/.test(f) && text.includes(GUARD))
      .map(([f]) => f.split("/")[0]);
    expect(guarded).toEqual(["d"]);
  }, 60_000);
});
