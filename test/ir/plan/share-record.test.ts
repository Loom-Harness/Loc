// The share-record proof (`src/ir/plan/share-record.ts`, rows 314, 698, 699):
// which row rules may open rows beyond the caller's tenant, and what each refusal
// names.  What an admitted share DOES at runtime — the grantee reads, the
// forged share opens nothing — is the `policy-row-rules` corpus fixture's job;
// this pins the admission boundary, which no booted tier can see.

import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

const system = (members: string, policy: string) => `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string  steward: string? }
      aggregate Doc is tenantOwned has crud { title: string  reader: string }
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
  "aggregate DocShare is tenantOwned has crud { doc: Doc id  grantee: string  write: bool }";
const GUARDED_SHARE = `aggregate DocShare is tenantOwned has crud(updateOnly: true) {
  doc: Doc id  grantee: string  write: bool
  create(doc: Doc id, grantee: string, write: bool) requires exists Doc for write as x where x.id == doc {
    doc := doc  grantee := grantee  write := write
  }
  destroy { }
}`;
const SHARED = "exists DocShare as s where s.doc == d.id and s.tenantId == d.tenantId";

async function errors(members: string, policy: string): Promise<string[]> {
  const r = await validate(system(members, policy));
  return r.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
}

describe("share rules (row 698)", () => {
  it("admits a share anchored to the row's tenant and addressed to the caller", async () => {
    expect(
      await errors(
        SHARE,
        `allow on Doc as d where ${SHARED} and s.grantee == currentUser.tenantId`,
      ),
    ).toEqual([]);
  });

  it("admits the grantee's rule on the share record itself", async () => {
    expect(
      await errors(
        SHARE,
        `allow on Doc as d where ${SHARED} and s.grantee == currentUser.tenantId
         allow on DocShare as s where s.grantee == currentUser.tenantId`,
      ),
    ).toEqual([]);
  });

  it("refuses a rule on a row that is no share record of any rule", async () => {
    const e = await errors(SHARE, "allow on DocShare as s where s.grantee == currentUser.tenantId");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^loom.policy-cross-tenant-unanchored .*without an `exists`/);
  });

  it("refuses a share not tied to the shared row's tenant", async () => {
    const e = await errors(
      SHARE,
      "allow on Doc as d where exists DocShare as s where s.doc == d.id and s.grantee == currentUser.tenantId",
    );
    expect(e[0]).toMatch(/^loom.policy-cross-tenant-unanchored .*'DocShare' is not tied/);
  });

  it("refuses a share that names no caller", async () => {
    const e = await errors(SHARE, `allow on Doc as d where ${SHARED} and s.write`);
    expect(e[0]).toMatch(/'DocShare' names no caller/);
  });

  it("refuses a share whose record another tenant may write", async () => {
    const e = await errors(
      SHARE,
      `allow on Doc as d where ${SHARED} and s.grantee == currentUser.tenantId
       allow write on DocShare as s where s.grantee == currentUser.tenantId`,
    );
    expect(e.some((m) => /'DocShare' may be written outside its own tenant/.test(m))).toBe(true);
  });

  it("refuses an alternative that goes through no share record", async () => {
    const e = await errors(
      SHARE,
      `allow on Doc as d where d.reader == currentUser.tenantId or (${SHARED} and s.grantee == currentUser.tenantId)`,
    );
    expect(e[0]).toMatch(/without an `exists`/);
  });
});

describe("write shares guard their record's create (row 699)", () => {
  const rule = `allow write on Doc as d where ${SHARED} and s.grantee == currentUser.tenantId and s.write`;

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
      await errors(
        SHARE,
        `allow on Doc as d where ${SHARED} and s.grantee == currentUser.tenantId`,
      ),
    ).toEqual([]);
  });
});

describe("widening is a share record or the registry rung (rows 997, 1004)", () => {
  it("refuses a field-based row rule, on tenant data and on the registry", async () => {
    const doc = await errors("", "allow read on Doc as d where d.reader == currentUser.tenantId");
    expect(doc).toHaveLength(1);
    expect(doc[0]).toMatch(
      /^loom.policy-cross-tenant-unanchored .*without an `exists` over a share record/,
    );
    const org = await errors("", "allow read on Org as o where o.steward == currentUser.tenantId");
    expect(org).toHaveLength(1);
    expect(org[0]).toMatch(/^loom.policy-cross-tenant-unanchored .*the registry rung/);
  });

  it("refuses the removed `crossTenant` word on a policy rule", async () => {
    const e = await errors(
      SHARE,
      `allow crossTenant read on Doc as d where ${SHARED} and s.grantee == currentUser.tenantId`,
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^loom.removed-cross-tenant .*a share record/);
  });

  it("refuses a rung on anything but the tenant registry", async () => {
    const e = await errors("", "allow on Doc when currentUser.role == admin");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^loom.policy-rung-not-registry .*'Doc' is not the `is tenantRegistry`/);
  });
});
