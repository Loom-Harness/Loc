// The share-record proof (`src/ir/plan/share-record.ts`, rows 314, 698, 699):
// which row rules may open rows beyond the caller's org, and what each refusal
// names.  What an admitted share DOES at runtime — the grantee reads, the
// forged share opens nothing — is the `policy-row-rules` corpus fixture's job;
// this pins the admission boundary, which no booted tier can see.

import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";

const system = (members: string, policy: string) => `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C {
      aggregate Org has crudish { name: string  steward: string? }
      aggregate Doc is tenantOwned has crudish { title: string  reader: string }
      ${members}
      policy { ${policy} }
      policy { write Org requires currentUser.role == admin }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000 auth: required tenant: user.tenantId serves: none }
}`;

const SHARE =
  "aggregate DocShare is tenantOwned has crudish { doc: Doc id  grantee: string  write: bool }";
const GUARDED_SHARE = `aggregate DocShare is tenantOwned has crudish(updateOnly: true) {
  doc: Doc id  grantee: string  write: bool
  create(doc: Doc id, grantee: string, write: bool) {
    requires exists Doc for write as x where x.id == doc
    doc := doc  grantee := grantee  write := write
  }
  destroy { }
}`;
const SHARED = "exists DocShare as s where s.doc == d.id && s.tenantId == d.tenantId";

async function errors(members: string, policy: string): Promise<string[]> {
  const r = await validate(system(members, policy));
  return r.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
}

describe("share rules (row 698)", () => {
  it("admits a share anchored to the row's org and addressed to the caller", async () => {
    expect(
      await errors(SHARE, `allow on Doc as d where ${SHARED} && s.grantee == currentUser.tenantId`),
    ).toEqual([]);
  });

  it("admits the grantee's rule on the share record itself", async () => {
    expect(
      await errors(
        SHARE,
        `allow on Doc as d where ${SHARED} && s.grantee == currentUser.tenantId
         allow on DocShare as s where s.grantee == currentUser.tenantId`,
      ),
    ).toEqual([]);
  });

  it("refuses a rule on a row that is no share record of any rule", async () => {
    const e = await errors(SHARE, "allow on DocShare as s where s.grantee == currentUser.tenantId");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^loom.policy-cross-tenant-unanchored .*without an `exists`/);
  });

  it("refuses a share not tied to the shared row's org", async () => {
    const e = await errors(
      SHARE,
      "allow on Doc as d where exists DocShare as s where s.doc == d.id && s.grantee == currentUser.tenantId",
    );
    expect(e[0]).toMatch(/^loom.policy-cross-tenant-unanchored .*'DocShare' is not tied/);
  });

  it("refuses a share that names no caller", async () => {
    const e = await errors(SHARE, `allow on Doc as d where ${SHARED} && s.write`);
    expect(e[0]).toMatch(/'DocShare' names no caller/);
  });

  it("refuses a share whose record another org may write", async () => {
    const e = await errors(
      SHARE,
      `allow on Doc as d where ${SHARED} && s.grantee == currentUser.tenantId
       allow write on DocShare as s where s.grantee == currentUser.tenantId`,
    );
    expect(e.some((m) => /'DocShare' may be written outside its own org/.test(m))).toBe(true);
  });

  it("refuses an alternative that goes through no share record", async () => {
    const e = await errors(
      SHARE,
      `allow on Doc as d where d.reader == currentUser.tenantId || (${SHARED} && s.grantee == currentUser.tenantId)`,
    );
    expect(e[0]).toMatch(/without an `exists`/);
  });
});

describe("write shares guard their record's create (row 699)", () => {
  const rule = `allow write on Doc as d where ${SHARED} && s.grantee == currentUser.tenantId && s.write`;

  it("refuses a write share whose record any member may create", async () => {
    const e = await errors(SHARE, rule);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^loom.share-create-ungated .*through 'DocShare'/);
  });

  it("refuses a create that requires only reading the shared row", async () => {
    const readOnly = GUARDED_SHARE.replace("exists Doc for write as x", "exists Doc as x");
    const e = await errors(readOnly, rule);
    expect(e[0]).toMatch(/^loom.share-create-ungated /);
  });

  it("admits it once every create requires write on the shared row", async () => {
    expect(await errors(GUARDED_SHARE, rule)).toEqual([]);
  });

  it("asks nothing of a read share's record", async () => {
    expect(
      await errors(SHARE, `allow on Doc as d where ${SHARED} && s.grantee == currentUser.tenantId`),
    ).toEqual([]);
  });
});

describe("crossTenant rules (row 314)", () => {
  it("admits a column compared with the tenancy claim", async () => {
    expect(
      await errors("", "allow crossTenant read on Doc as d where d.reader == currentUser.tenantId"),
    ).toEqual([]);
    expect(
      // A row rule on the registry lets a caller switch into a foreign org, so
      // the system records the switch (`loom.access-record-required`).
      await errors(
        "aggregate AccessRecord is tenantOwned, accessRecord { }",
        "allow crossTenant on Org as o where o.steward == currentUser.tenantId",
      ),
    ).toEqual([]);
  });

  it("admits a share record", async () => {
    expect(
      await errors(
        SHARE,
        `allow crossTenant read on Doc as d where ${SHARED} && s.grantee == currentUser.tenantId`,
      ),
    ).toEqual([]);
  });

  it("refuses a rule the identity provider alone decides", async () => {
    const e = await errors(
      "",
      "allow crossTenant read on Doc as d where d.reader == currentUser.role",
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^loom.policy-cross-tenant-unanchored .*compares no tenancy data/);
  });

  it("refuses an alternative with no anchor beside one with", async () => {
    const e = await errors(
      "",
      `allow crossTenant read on Doc as d where d.reader == currentUser.tenantId || d.title == "public"`,
    );
    expect(e[0]).toMatch(/compares no tenancy data/);
  });
});
