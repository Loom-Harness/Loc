// The two `MIKROORM_SUBSET` narrowings that were not what they said, drained.
//
// The descriptor that refused them (`src/ir/util/find-predicate-capability.ts`,
// deleted in wave C2 packet 2n once its last narrowings were shown to be
// target-neutral holes) refused two queryable shapes under
// `persistence: mikroorm`:
//
//  1. **A queryable scalar intrinsic** ("no scalar intrinsic at all").  REAL —
//     `whereToMikroFilter` had no arm, so `prefix-filter.ddd` was refused at
//     validation and skipped on the behavioural leg.  The FilterQuery
//     vocabulary has no function-call position, but a FilterQuery KEY may be a
//     `raw()` SQL fragment, so every `queryable` catalogue row now renders as
//     the SAME Postgres call the drizzle twin makes (`MIKRO_INTRINSIC_SQL`,
//     listed in `intrinsic-completeness.test.ts` — its absence there is what
//     let the narrowing sit unexamined while five other SQL renderers had arms).
//  2. **`currentUser.<field>`** ("no principal accessor on the MikroORM read
//     path").  The STATED reason was never true — `filterValue` renders
//     `requireCurrentUser().<claim>`.  The real hazard is one layer out: the
//     route CALL and the repository SIGNATURE must agree on arity, or the
//     GENERATED project fails `tsc` with TS2554 — which no descriptor could
//     have named.
//
// (2) is why this suite asserts the route CALL and the repository SIGNATURE
// together: each half is individually plausible and only their disagreement is
// the bug, and it lives in the generated project, where this repo's own `tsc`
// never looks.
//
// (3) **`this.<refColl>.contains(x)` membership** ("needs a correlated join the
//     adapter emits nowhere") was the LAST narrowing, and it went the same way:
//     the stated reason was about the EXISTS SPELLING, not the adapter.  An
//     uncorrelated `id in (select <ownerFk> from <joinTable> where <targetFk> =
//     ?)` raw fragment says the same thing and needs no outer alias — which is
//     what the drizzle twin emits too (`inArray(articles.id, db.select(...))`).
//     Pinned POSITIVELY at the bottom, on the emitted SQL and on its absence
//     from the refusal set.  `MIKROORM_SUBSET` is now the EF Core baseline.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const system = (body: string, opts?: { auth?: boolean }) => `
  system S {
    ${opts?.auth === false ? "" : "user { id: guid  tenantId: string }"}
    subdomain D {
      context C {
        ${body}
      }
    }
    api A from D
    storage primary { type: postgres }
    resource s1 { for: C, kind: state, use: primary }
    deployable api {
      platform: node { persistence: mikroorm }
      contexts: [C]
      dataSources: [s1]
      serves: A
      port: 3000
      ${opts?.auth === false ? "" : "auth: required"}
    }
  }
`;

async function errors(src: string): Promise<string[]> {
  const { model, errors: parseErrors } = await parseString(src, { validate: true });
  if (parseErrors.length > 0) return parseErrors;
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message}`);
}

async function file(src: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(src);
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

// ---------------------------------------------------------------------------
// (1) Queryable scalar intrinsics
// ---------------------------------------------------------------------------

const PREFIX = system(`
        criterion UnderRoot of Doc = this.path.startsWith("root")
        aggregate Doc with crudish {
          path: string
          title: string
          filter UnderRoot
        }
        repository Docs for Doc { }
        criterion DocsUnder(prefix: string) of Doc = this.path.startsWith(prefix)
        queryHandler ListDocsUnder(prefix: string): Doc[] {
          let r = Docs.all(DocsUnder(prefix))
          return r
        }
`);

describe("a queryable intrinsic lowers through a raw() fragment", () => {
  it("no longer refuses the shape at validation", async () => {
    expect(await errors(PREFIX)).toEqual([]);
  });

  it("`startsWith` in PREDICATE position is a standalone raw() entry", async () => {
    // The criterion read's own `where` — the prefix is a PARAMETER, so it binds.
    const src = await file(PREFIX, "db/repositories/doc-repository.ts");
    expect(src).toContain('[raw("starts_with(path, ?)", [prefix])]: []');
    expect(src).toContain('import { raw } from "@mikro-orm/core";');
  });

  it("a `criterion` installed as a capability `filter` rides every read", async () => {
    // The criterion's literal argument binds too — it is a VALUE, not SQL text.
    // It is a default schema filter, so it applies to every read of the entity…
    const entities = await file(PREFIX, "db/entities.ts");
    expect(entities).toContain('[raw("starts_with(path, ?)", ["root"])]: []');
    // …including the by-id read, which is where a filter silently not applying
    // is least visible: the read states only its own `where`.
    const src = await file(PREFIX, "db/repositories/doc-repository.ts");
    const byId = src.split("\n").find((l) => l.includes("em.findOne(DocRow, { id: id as string }"));
    expect(byId, "findById reads through the entity's default filters").toBeDefined();
    expect(byId!).not.toContain("starts_with");
  });

  it("`starts_with`, never a LIKE pattern — a `%` in the VALUE is data", async () => {
    // `prefix-filter.ddd`'s own assertion 2: `under({prefix:"root%"})` must
    // match exactly the row whose path literally starts with `root%`, not all
    // five.  `LIKE ? || '%'` gets that wrong on a bound parameter, which is why
    // the spelling — not just the binding — is pinned.
    const src = await file(PREFIX, "db/repositories/doc-repository.ts");
    expect(src).not.toMatch(/\blike\b/i);
  });
});

// ---------------------------------------------------------------------------
// (2) `currentUser.<field>` in a criterion predicate
// ---------------------------------------------------------------------------

const PRINCIPAL = system(`
        aggregate Doc with crudish {
          owner: string
          title: string
        }
        repository Docs for Doc { }
        criterion Mine of Doc = this.owner == currentUser.tenantId
        queryHandler ListMine(): Doc[] {
          let r = Docs.all(Mine())
          return r
        }
        queryHandler GetMine(): Doc {
          if let x = Docs.find(Mine()) { return x } else { notFound "not_found" }
        }
`).replace(
  "api A from D",
  'api A from D {\n      route GET "/docs/mine" -> C.ListMine\n      route GET "/docs/my_one" -> C.GetMine\n    }',
);

describe("a principal-referencing criterion read agrees with its caller", () => {
  it("no longer refuses the shape at validation", async () => {
    expect(await errors(PRINCIPAL)).toEqual([]);
  });

  it("the repository method reads the principal through the ambient accessor", async () => {
    const src = await file(PRINCIPAL, "db/repositories/doc-repository.ts");
    expect(src).toContain(
      "async runFindAllByMine(page?: { offset?: number; limit?: number }): Promise<Doc[]>",
    );
    expect(src).toContain("em.find(DocRow, { owner: requireCurrentUser().tenantId }");
    // The accessor import goes with it — omitting it is TS2304 in the
    // generated project.
    expect(src).toContain('import { requireCurrentUser } from "../../auth/middleware";');
  });

  it("the route CALLS and the method SIGNATURE agree on arity", async () => {
    // The half neither side can check alone: a call passing more arguments
    // than the method declares, or fewer than it requires, is TS2554 in the
    // GENERATED project — green in this repo's own `tsc`, red only in the
    // `hono-build` tier.  Either side alone reads as correct.
    const files = await generateSystemFiles(PRINCIPAL);
    const pick = (suffix: string): string => {
      const key = [...files.keys()].find((k) => k.endsWith(suffix));
      expect(key, `${suffix} not emitted`).toBeDefined();
      return files.get(key!)!;
    };
    const decl = /async runFindAllByMine\(((?:[^()]|\{[^}]*\})*)\)/.exec(
      pick("db/repositories/doc-repository.ts"),
    )?.[1];
    expect(decl, "the repository declares no runFindAllByMine(...)").toBeDefined();
    const params = decl!.split(/,(?![^{]*\})/).filter((x) => x.trim().length > 0);
    const required = params.filter((x) => !/^\s*\w+\?:/.test(x)).length;
    const calls = [
      ...pick("http/a-routes.ts").matchAll(/await docs\.runFindAllByMine\(([^)]*)\)/g),
    ].map((m) => m[1]!);
    // Both handlers call it: the list read and the single-row read.
    expect(calls).toHaveLength(2);
    for (const args of calls) {
      const n = args.split(/,(?![^{]*\})/).filter((x) => x.trim().length > 0).length;
      expect(
        n,
        `route calls runFindAllByMine(${args}) but it declares (${decl})`,
      ).toBeGreaterThanOrEqual(required);
      expect(
        n,
        `route calls runFindAllByMine(${args}) but it declares (${decl})`,
      ).toBeLessThanOrEqual(params.length);
    }
  });

  it("a capability filter still uses the AMBIENT accessor, not the parameter", async () => {
    // Capability filters ride reads that have no principal parameter
    // (`findById`, the bulk id load), so they must not name one.
    const src = system(`
        aggregate Doc with crudish, tenantOwned {
          title: string
        }
        aggregate Org with crudish { name: string  implements tenantRegistry }
        repository Docs for Doc { }
        repository Orgs for Org { }
        policy { write Org requires currentUser.isSystem }
      `).replace("subdomain D {", "tenancy by user.tenantId of Org\n    subdomain D {");
    expect(await file(src, "db/entities.ts")).toContain(
      "tenantId: requireCurrentUser().operatingOrg",
    );
    expect(await file(src, "db/repositories/doc-repository.ts")).not.toContain("currentUser: User");
  });
});

// ---------------------------------------------------------------------------
// The LAST narrowing, drained (C2 packet 2c)
// ---------------------------------------------------------------------------

const MEMBERSHIP_SYSTEM = `
        aggregate Tag with crudish { label: string }
        aggregate Doc with crudish {
          title: string
          tags: Tag id[]
        }
        repository Tags for Tag { }
        repository Docs for Doc { }
        criterion DocsTagged(t: Tag id) of Doc = this.tags.contains(t)
        queryHandler ListDocsTagged(t: Tag id): Doc[] {
          let r = Docs.all(DocsTagged(t))
          return r
        }
    `;

describe("reference-collection membership lowers on MikroORM", () => {
  it("is not refused on the mikroorm adapter", async () => {
    const es = await errors(system(MEMBERSHIP_SYSTEM));
    expect(es, "the membership shape must not be refused on any adapter any more").toEqual([]);
  });

  it("emits the join-table subquery as a raw FilterQuery fragment, with the id bound", async () => {
    const src = await file(system(MEMBERSHIP_SYSTEM), "db/repositories/doc-repository.ts");
    // The predicate itself — an UNCORRELATED `id in (select …)`, because
    // MikroORM names the root table `e0` in the SQL it builds and an EXISTS
    // fragment correlating on `docs.id` would fail with "missing FROM-clause
    // entry".  `?` + the bound param, never the value interpolated into the SQL.
    expect(src).toContain(
      'raw("id in (select __j.doc_id from doc_tags __j where __j.tag_id = ?)", [t])',
    );
    // …and it must NOT have fallen through to the adapter's runtime-throwing
    // stub, which is what the narrowing produced before the gate was added.
    expect(src).not.toContain("not yet supported");
  });
});
