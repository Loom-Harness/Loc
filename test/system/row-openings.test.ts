// What a caller of another tenant may reach under `rowSecurity: on`
// (`src/ir/plan/row-openings.ts`): the policies of shared rows, of what belongs to them, of
// the share records and of memberships (D-ROW-SECURITY).
//
// A policy may let through more than the rule in the query, and never less: a part of a rule
// it cannot ask is left out.  The booted check is `test/behavioral/row-shares.mjs`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const model = (work: string): string => `
system Shares {
  user { id: string  tenantId: Org id  role: string  team: string  since: date }
  auth { provider: keycloak  enforcement: opt }
  roles { clerk }
  subdomain Core {
    tenancy using Org
    context Directory has handlers { aggregate Org is optimisticallyConcurrent has crud { name: string } policy { write Org requires currentUser.role == clerk } }
    context Work has handlers, multitenancy {
${work}
    }
  }
  api A has routes(of: Core) { }
  storage primary { type: postgres }
  resource ds { for: Directory, kind: state, use: primary }
  resource ws { for: Work, kind: state, use: primary, rowSecurity: on }
  deployable api { platform: node  contexts: [Directory, Work]  resources: [ds, ws]  serves: A  port: 4000  auth: required  tenant: user.tenantId }
}
language Domain {
  term Org { plural: Orgs } term Doc { plural: Docs } term Share { plural: Shares } term Folder { plural: Folders }
  term Line { plural: Lines } term Mark { plural: Marks } term Tag { plural: Tags }
}`;

const DOC = `
  aggregate Tag is optimisticallyConcurrent has crud { word: string }
  aggregate Doc is optimisticallyConcurrent has crud {
    title: string  nick: string?  tags: Tag id[]
    contains lines: Line[]
    entity Line { text: string  contains marks: Mark[] }
    entity Mark { text: string }
  }
  aggregate Share is optimisticallyConcurrent has crud(updateOnly: true) {
    doc: Doc id  grantee: Directory.Org id  person: string  team: string  since: date  nick: string?  write: bool  revoked: bool
    create(doc: Doc id, grantee: Directory.Org id, person: string, team: string, since: date, nick: string?, write: bool, revoked: bool) requires exists Doc for write as d where d.id == doc {
      doc := doc  grantee := grantee  person := person  team := team  since := since  nick := nick  write := write  revoked := revoked
    }
  }`;

interface Secured {
  table: string;
  shownToOthers?: string;
  changedByOthers?: string;
}

/** The openings of each table that has any, and the claims the app sets. */
async function openings(source: string, app = "api") {
  const files = await generateSystemFiles(source);
  const { secured } = JSON.parse(files.get(`${app}/migrations/row-security.json`)!) as {
    secured: Secured[];
  };
  const claims = /ROW_CLAIMS: readonly string\[\] = (.*);/.exec(
    files.get(`${app}/platform/obs/service.ts`)!,
  )![1]!;
  return {
    claims: JSON.parse(claims) as string[],
    read: Object.fromEntries(
      secured.flatMap((t) => (t.shownToOthers ? [[t.table, t.shownToOthers]] : [])),
    ),
    write: Object.fromEntries(
      secured.flatMap((t) => (t.changedByOthers ? [[t.table, t.changedByOthers]] : [])),
    ),
  };
}

const TENANT = "nullif(current_setting('loom.tenant', true), '')::uuid";
const claim = (name: string): string => `nullif(current_setting('loom.claim.${name}', true), '')`;
const TIED = `"row_1"."doc_id" = "docs"."id" and "row_1"."tenant_id" = "docs"."tenant_id"`;
const tie = "s.doc == d.id and s.tenant == d.tenant";
const shared = (where: string): string => `allow on Doc as d where ${where}`;

describe("the openings of a shared row", () => {
  it("follow its share rules, for the row and for what belongs to it", async () => {
    const { read, write, claims } = await openings(
      model(`${DOC}
        policy {
          allow on Share as s where s.grantee == currentTenant
          ${shared(`exists Share as s where ${tie} and s.grantee == currentTenant`)}
          allow write on Doc as d where exists Share as s where ${tie} and s.grantee == currentTenant and s.write and not s.revoked
        }`),
    );
    expect(Object.keys(read).sort()).toEqual(["doc_tags", "docs", "lines", "marks", "shares"]);
    expect(Object.keys(write).sort()).toEqual(["doc_tags", "docs", "lines", "marks"]);
    expect(read.shares).toBe(`"shares"."grantee_id" = ${TENANT}`);
    expect(read.docs).toBe(
      `exists (select from "work"."shares" "row_1" where ((${TIED}) and "row_1"."grantee_id" = ${TENANT}))`,
    );
    expect(write.docs).toMatch(/"row_1"\."write"\) and not "row_1"\."revoked"\)\)$/);
    // Each climbs to its owner, and from there asks the same.
    expect(read.marks).toMatch(
      /^exists \(select from "work"\."lines" "row_1" where \("row_1"\."id" = "marks"\."line_id" and exists \(select from "work"\."docs" "row_2" where \("row_2"\."id" = "row_1"\."doc_id" and exists \(select from "work"\."shares"/,
    );
    expect(claims).toEqual([]);
  });

  it("ask for the claims a rule names", async () => {
    const { read, claims } = await openings(
      model(`${DOC}
        policy {
          allow on Share as s where s.person == currentUser.id or s.team == currentUser.team
          ${shared(`exists Share as s where ${tie} and s.person == currentUser.id`)}
        }`),
    );
    expect(read.shares).toBe(
      `("shares"."person" = ${claim("id")} or "shares"."team" = ${claim("team")})`,
    );
    expect(claims).toEqual(["id", "team"]);
  });

  it("leave out what a policy cannot ask, and never ask for more than the rule", async () => {
    const kept = `exists (select from "work"."shares" "row_1" where ((${TIED}) and "row_1"."grantee_id" = ${TENANT}))`;
    for (const extra of [
      // Two absent values are equal in the model, and not in SQL.
      "s.nick == d.nick",
      `s.nick != "x"`,
      // One side of an `or` says nothing, so neither does the whole.
      `(s.write or s.team != "x")`,
      "not (s.write and s.revoked)",
    ]) {
      const { read } = await openings(
        model(`${DOC}
          policy {
            allow on Share as s where s.grantee == currentTenant
            ${shared(`exists Share as s where ${tie} and s.grantee == currentTenant and ${extra}`)}
          }`),
      );
      expect(read.docs, extra).toBe(kept);
    }
  });

  it("are none where nothing is shared", async () => {
    const { read, write, claims } = await openings(model(DOC));
    expect([read, write, claims]).toEqual([{}, {}, []]);
  });
});

it("a membership is open to its user, to read", async () => {
  const source = corpusSourceFor("fold-operating-org", "node").replace(
    /(for: People, kind: state, use: \w+)/,
    "$1, rowSecurity: on",
  );
  const { read, write, claims } = await openings(source, "d");
  expect(read.members).toBe(`"members"."user" = ${claim("id")}`);
  expect(write).toEqual({});
  expect(claims).toEqual(["id"]);
});
