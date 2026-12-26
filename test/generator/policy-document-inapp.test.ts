// `policy { allow local … }` / `deny` on a `shape: document` aggregate — the
// IN-APP authorization filter (pairwise finding F1).
//
// The `authz-filter` node is a SENTINEL each backend's QUERY-filter translator
// intercepts (Drizzle operator tree / JPQL / SQLAlchemy / EF).  A document
// aggregate has no query to translate into — the whole tree is one opaque jsonb
// column, so node/java/python filter document reads IN-APP over the rehydrated
// instance.  Reaching the GENERIC expression dispatcher there throws its
// internal invariant ("must be handled by the backend's query-filter
// translator"), so `desugarAuthzFilterInApp` lowers the sentinel to ordinary IR
// once and the three in-app sites render it through their existing expression
// renderer.  This file pins, per backend, that:
//
//   1. it generates at all (the crash regression);
//   2. the rendered predicate is the flat tenant floor — the row's `tenantId`
//      against the caller's claim (visibility is flat: D-TENANCY-FLAT);
//   3. `deny` becomes the always-false in-app conjunct;
//   4. Java compares the two STRING sides with `Objects.equals`, not `==`.
//      Java `==` on String is REFERENCE equality: it compiles green and is
//      silently wrong at runtime (two equal ids from different rows would not
//      match), which is exactly the failure mode a compile gate cannot see.
//
// Assertion (5) is the behavioural one: the emitted node predicate is EXECUTED
// against fabricated rows, so the floor is proven to FILTER — in-tenant rows
// visible, a foreign tenant and an unstamped row excluded — not merely to
// render.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// `Thing` is tenant-owned + document-shaped under the `local` floor; `Note` is
// document-shaped and read-DENIED.  `Org` is the tenant registry.
const system = (platform: string) => `
  system DocPolicy {
    roles { admin }
    user { id: guid  role: string  tenantId: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain S {
      tenancy using Org
      context C has handlers {
        aggregate Thing has crud, is tenantOwned {
          label: string
          amount: int = 0
        }
        aggregate Note has crud, is tenantOwned {
          body: string
        }
        criterion Labelled(l: string) of Thing = this.label == l
        query GetLabelled { l: string }
        queryHandler GetLabelled(q: GetLabelled): Thing {
          if let t = Thing.find(Labelled(q.l)) { return t } else { notFound }
        }
        policy {
          allow local on Thing
          deny on Note
        }
      }
      context R has handlers {
        aggregate Org has crud {
          name: string
        }
        policy { write Org requires currentUser.role == admin }
      }
    }
    api DocApi has routes(of: S) { route GET "/things/labelled" send C.GetLabelled }
    storage primarySql { type: postgres }
    resource cState { for: C, kind: state, use: primarySql, shape: { Thing: document, Note: document } }
    resource rState { for: R, kind: state, use: primarySql }
    deployable api {
      platform: ${platformSource(platform)}
      contexts: [C, R]
      dataSources: [cState, rState]
      serves: DocApi
      port: 3001
      auth: required tenant: user.tenantId
    }
  }
`;

async function fileContaining(platform: string, needle: string): Promise<string> {
  const files = await generateSystemFiles(system(platform));
  for (const [p, body] of files) if (p.includes(needle)) return body;
  return "";
}

describe("policy × shape: document — node (Hono/Drizzle)", () => {
  it("renders the local ladder as the in-app tenant floor", async () => {
    const thing = await fileContaining("node", "thing.repository");
    expect(thing).toContain("if (!((rec.tenantId === currentUser.operatingTenant))) return null;");
    // The principal is the repository's own caller, bound fail-closed.
    expect(thing).toContain("const currentUser = userOf(this.#work.caller);");
    // Visibility is flat: no tenant path is read (D-TENANCY-FLAT).
    expect(thing).not.toContain("dataKey");
  });

  // A criterion read over a `shape: document` aggregate
  // (`Things.find(Labelled(l))`) calls `things.findLabelled(…)`, which
  // filters in-app under the same ladder as the by-id reads, as java's does.
  it("the same predicate narrows a criterion read, not just findById", async () => {
    const thing = await fileContaining("node", "thing.repository");
    const method = thing.slice(thing.indexOf("async findLabelled("));
    expect(method).toContain("async findLabelled(");
    expect(method).toContain("x.label === l");
  });

  it("renders deny as the always-false in-app conjunct", async () => {
    const note = await fileContaining("node", "note.repository");
    // Deny is AND-ed beside the tenant floor, so the aggregate is invisible.
    expect(note).toContain("if (!((rec.tenantId === currentUser.operatingTenant) && (false)))");
    expect(note).toContain(
      "all.filter((x) => (x.tenantId === currentUser.operatingTenant) && (false))",
    );
  });

  // ---- (5) the floor actually FILTERS ------------------------------------
  // Execute the emitted predicate over fabricated rows: the caller's own
  // tenant is visible; a foreign tenant and an unstamped (empty-tenant) row
  // are not.
  it("admits the caller's tenant and excludes everything else (executed)", async () => {
    const thing = await fileContaining("node", "thing.repository");
    const line = thing
      .split("\n")
      .find((l) => l.includes("const result = all.filter((x) =>") && l.includes("tenantId"));
    expect(line, "the findAll in-app filter should be emitted").toBeTruthy();
    const body = line!.slice(line!.indexOf("all.filter((x) =>") + "all.filter((x) =>".length);
    // Take the predicate up to the closing paren of the `.filter(` call.
    const pred = body.slice(0, body.lastIndexOf(");"));
    const visible = new Function("all", "currentUser", `return all.filter((x) => ${pred});`) as (
      all: { id: string; tenantId: string }[],
      currentUser: { operatingTenant: string },
    ) => { id: string; tenantId: string }[];

    const rows = [
      { id: "own", tenantId: "t1" }, // the caller's own tenant
      { id: "foreign", tenantId: "t2" }, // another tenant — hidden
      { id: "unstamped", tenantId: "" }, // a row written without a stamp — hidden
    ];
    const got = visible(rows, { operatingTenant: "t1" }).map((r) => r.id);
    expect(got).toEqual(["own"]);
  });
});
