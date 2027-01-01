// A route answered without sign-in (`requires true` on an `auth: required`
// deployable) verifies no token, so `currentUser` is unbound on it for every
// caller.  Whatever such a route runs that reads the principal fails at run
// time and is refused; what the reference backend serves without a principal
// is accepted.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { anonymousRoutes, entrySurface } from "../../src/ir/plan/entry-surface.js";
import { tenancyViews } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const OPEN = "policy { read Art requires true  write Art requires true }";

/** A system with one signed-in node deployable.  Every handler `members`
 *  declares is routed. */
function sys(members: string, aggregate = ""): string {
  const routes = [...members.matchAll(/(queryHandler|commandHandler) \w+\(\w+: (\w+)\)/g)].map(
    (m, i) => `route ${m[1] === "queryHandler" ? "GET" : "POST"} "/h${i}" send C.${m[2]}`,
  );
  return `system M {
  user { id: guid  dept: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  roles { janitor }
  user Janitor { role: janitor }
  capability byDept { filter this.name == currentUser.dept }
  subdomain D {
    context C has handlers {
      event Ev { who: string }
      aggregate Ref has crud { name: string  filter this.name == currentUser.dept }
      aggregate Doc is byDept has crud { name: string }
      aggregate Art has crud { name: string  ${aggregate} }
      criterion AnyRef of Ref = this.name != ""
      criterion AnyDoc of Doc = this.name != ""
      query Q { n: int }
      command Cm { id: Art id }
      ${members}
    }
  }
  api A has routes(of: D) { ${routes.join(" ")} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: A port: 4000 auth: required }
}`;
}

const query = (body: string, gate = "requires true") =>
  `queryHandler H(q: Q): int ${gate} { ${body} }`;

async function errors(source: string) {
  const { model, doc } = await parseString(source);
  expect((doc.diagnostics ?? []).filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.severity === "error",
  );
}

const isAnonymousRead = (d: { message: string }) => d.message.includes("answered without sign-in");

async function reads(source: string): Promise<string[]> {
  return (await errors(source)).filter(isAnonymousRead).map((d) => {
    expect(d.code).toBe("loom.currentuser-not-in-request-scope");
    return d.message.split(" reads `currentUser`")[0]!;
  });
}

const REFUSED: [string, string, string[]][] = [
  ["a handler's answer", sys(query("return currentUser.dept.length")), ["handler 'H'"]],
  [
    "an emit field",
    sys(`commandHandler H(c: Cm) requires true { emit Ev { who: currentUser.dept } }`),
    ["handler 'H'"],
  ],
  [
    "an argument to an operation",
    sys(
      `commandHandler H(c: Cm) requires true { let a = Art.get(c.id)  a.o(currentUser.dept) }`,
      "operation o(v: string) { name := v }",
    ),
    ["handler 'H'"],
  ],
  [
    "an operation body",
    sys(OPEN, `operation o() { precondition currentUser.dept == "a"  name := "x" }`),
    ["operation 'Art.o'"],
  ],
  [
    "an operation's `when`",
    sys(OPEN, `operation o() when currentUser.dept == "a" { name := "x" }`),
    ["operation 'Art.o'"],
  ],
  [
    "the key a handler's calls are counted by",
    sys(query("return 1", "requires true rateLimited(1, per: days(1), by: currentUser.id)")),
    ["handler 'H'"],
  ],
  [
    "a key the body tests only after it is taken",
    sys(
      query(
        "precondition currentUser != null  return currentUser.dept.length",
        "requires true rateLimited(1, per: days(1), by: currentUser.id)",
      ),
    ),
    ["handler 'H'"],
  ],
  [
    "the key an operation's calls are counted by",
    sys(OPEN, `operation o() rateLimited(1, per: days(1), by: currentUser.id) { name := "x" }`),
    ["operation 'Art.o'"],
  ],
  [
    "a private operation",
    sys(OPEN, "operation o() { p() }  private operation p() { name := currentUser.dept }"),
    ["operation 'Art.p'"],
  ],
  [
    "the gate of an operation a workflow calls",
    sys(
      "workflow W { create(artId: Art id) requires true { let a = Art.get(artId)  a.o() } }",
      `operation o() requires currentUser.dept == "a" { name := "x" }`,
    ),
    ["operation 'Art.o'"],
  ],
  [
    "a workflow body",
    sys(
      "workflow W { create(n: int) requires true { send CreateArt { name: currentUser.dept } } }",
    ),
    ["workflow 'W'"],
  ],
  [
    "a criterion a read filters by",
    sys(`criterion Mine of Art = this.name == currentUser.dept
      ${query("let a = Art.all(Mine)  return a.count")}`),
    ["the criterion read of 'Art'"],
  ],
  [
    "a bare row filter on a read",
    sys(query("let a = Ref.all(AnyRef) ignoring *  return a.count")),
    ["the row filter on 'Ref'"],
  ],
  [
    "a capability filter on a read",
    sys(query("let a = Doc.all(AnyDoc)  return a.count")),
    ["the row filter on 'Doc'"],
  ],
  [
    "a filtered read a domain service makes",
    sys(`domainService S { operation n(): int { let a = Ref.all(AnyRef)  return a.count } }
      ${query("return S.n()")}`),
    ["the row filter on 'Ref'"],
  ],
  [
    "a row filter on a derived read",
    sys("policy { read Ref requires true }"),
    ["the row filter on 'Ref'"],
  ],
  [
    "a row filter whose `exists` looks at rows scoped to the caller",
    sys(OPEN, "filter exists Ref as r where r.name == this.name"),
    ["the row filter on 'Art'"],
  ],
  [
    "a criterion that asks for such a row",
    sys(`criterion Held of Art = exists Doc as d where d.name == this.name
      ${query("let a = Art.all(Held)  return a.count")}`),
    ["the criterion read of 'Art'"],
  ],
  [
    "a claim stamped into an id",
    sys(OPEN, "stamped who: guid  stamp onCreate { who := currentUser.id }"),
    ["the onCreate stamp of 'Art.who'"],
  ],
  [
    "an `observe` body",
    sys(OPEN, "observe onCreate { emit Ev { who: currentUser.dept } }"),
    ["the observe block of 'Art'"],
  ],
  [
    "a server-evaluated default",
    sys(OPEN, "who: string = currentUser.dept"),
    ["the default of 'Art.who'"],
  ],
  [
    "a command record's default",
    sys(`command C2 { who: string = currentUser.dept }
      commandHandler H(c: C2) requires true { emit Ev { who: c.who } }`),
    ["the default of 'C2.who'"],
  ],
  [
    "a projection's `where`",
    sys(
      `projection Pr requires true { n: int from Art where this.name == currentUser.dept select n = count() }`,
    ),
    ["projection 'Pr'"],
  ],
  [
    "a projection a handler reads, over rows scoped to the caller",
    sys(`projection Pr { name: string from Ref select name = this.name }
      ${query("let p = Pr.all()  return p.count")}`),
    ["the row filter on 'Ref'"],
  ],
];

const ACCEPTED: [string, string][] = [
  [
    "a key that tests for a caller",
    sys(
      query(
        "return 1",
        `requires true rateLimited(1, per: days(1), by: currentUser != null ? currentUser.dept : "nobody")`,
      ),
    ),
  ],
  [
    "a route gated on the caller",
    sys(query("return currentUser.dept.length", `requires currentUser.dept == "x"`)),
  ],
  ["an ungated route", sys(query("return currentUser.dept.length", ""))],
  ["a `mask unless` read", sys(OPEN, `secret: string mask unless currentUser.dept == "a"`)],
  [
    "a claim stamped into a text field",
    sys(OPEN, "stamped who: string  stamp onCreate { who := currentUser.dept }"),
  ],
  [
    "a claim stamped into an optional id",
    sys(OPEN, "stamped who: guid?  stamp onCreate { who := currentUser.id }"),
  ],
  ["an update stamp", sys(OPEN, "stamped who: guid?  stamp onUpdate { who := currentUser.id }")],
  [
    "a filter the read drops",
    sys(query("let a = Doc.all(AnyDoc) ignoring byDept  return a.count")),
  ],
  [
    "a row filter whose `exists` looks at rows everybody may read",
    sys(
      `aggregate Open { name: string }  ${OPEN}`,
      "filter exists Open as o where o.name == this.name",
    ),
  ],
  [
    "a block run as a service principal",
    sys(`workflow W { create(n: int) requires true {
      with currentUser = Janitor { send CreateArt { name: currentUser.dept } } } }`),
  ],
];

/** `Desk`'s one projection is open to visitors and reads `Shelf.Doc`. */
const across = (projection: string, filter: string) => `system M {
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Shelf has handlers {
      aggregate Pass { who: string  filter this.who == currentUser.id }
      aggregate Doc has crud { title: string  filter ${filter} }
    }
    context Desk has handlers {
      aggregate Request { doc: Shelf.Doc id  create(doc: Shelf.Doc id) requires true { doc := doc } }
      ${projection}
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource s1 { for: Shelf, kind: state, use: pg }
  resource s2 { for: Desk, kind: state, use: pg }
  deployable d { platform: node contexts: [Shelf, Desk] resources: [s1, s2] serves: A port: 4000 auth: required }
}`;
const JOINED =
  "projection Lines requires true { from Request as r join Shelf.Doc as d on r.doc select id = r.id, title = d.title }";

describe("`currentUser` on a route answered without sign-in", () => {
  it.each([
    ["joins", JOINED, "this.title == currentUser.id"],
    ["joins, scoped by an `exists`,", JOINED, "exists Pass as p where p.who == this.title"],
    [
      "reads",
      "projection Lines requires true { from Shelf.Doc as d select title = d.title }",
      "this.title == currentUser.id",
    ],
  ])("refuses a projection that %s another context's caller-scoped rows", async (_n, p, filter) => {
    expect(await reads(across(p, filter))).toEqual(["the row filter on 'Doc'"]);
  });

  it("accepts it where the other context's rows ask for no caller", async () => {
    expect(await errors(across(JOINED, `this.title != ""`))).toEqual([]);
  });

  it.each(REFUSED)("refuses %s", async (_name, source, sites) => {
    expect(await reads(source)).toEqual(sites);
  });

  it.each(ACCEPTED)("accepts %s", async (_name, source) => {
    expect(await errors(source)).toEqual([]);
  });

  it("names every anonymous route that reaches one place, once", async () => {
    const hits = (await errors(sys("policy { read Ref requires true }"))).filter(isAnonymousRead);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("GET /api/ref/{id}, GET /api/ref");
  });

  it("keeps a permission probe behind the read gate its body evaluates", async () => {
    const src = sys(
      `policy { read Art requires currentUser.dept == "a"  write Art requires true }`,
      `operation o() when name != "" { name := "x" }`,
    );
    const { model } = await parseString(src);
    const loom = enrichLoomModel(lowerModel(model));
    const sys0 = tenancyViews(loom.systems[0]!)[0]!;
    const open = anonymousRoutes(
      entrySurface({
        deployable: sys0.deployables[0]!,
        contexts: sys0.subdomains.flatMap((s) => s.contexts),
        sys: sys0,
      }),
    );
    expect(open.filter((r) => r.includes("/art"))).not.toContain("GET /api/art/{id}/can_o");
    // The same operation with no read gate keeps the probe open.
    const { model: bare } = await parseString(
      src.replace(/read Art requires [^ ]+ == "a"/, "read Art requires true"),
    );
    const bareSys = tenancyViews(enrichLoomModel(lowerModel(bare)).systems[0]!)[0]!;
    expect(
      anonymousRoutes(
        entrySurface({
          deployable: bareSys.deployables[0]!,
          contexts: bareSys.subdomains.flatMap((s) => s.contexts),
          sys: bareSys,
        }),
      ),
    ).toContain("GET /api/art/{id}/can_o");
  });

  it("accepts the fix the message names", async () => {
    const src = sys(query("return currentUser.dept.length", `requires currentUser.dept != ""`));
    expect(await errors(src)).toEqual([]);
  });
});

describe("a query another context handles", () => {
  /** `GET /h` of `Desk`, which answers what the query it sends to `Shelf` does. */
  const across = (
    shelf: string,
    title = "title: string",
    tenancy = "",
    gate = "requires true",
  ) => `system M {
  roles { staff }
  user { id: string  role: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    ${tenancy}
    context Tenants has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.role == staff }
    }
    context Shelf has handlers {
      aggregate Doc ${tenancy ? "is tenantOwned " : ""}has crud { ${title} }
      criterion Ds of Doc = this.title != ""
      published query Tk { n: int }
      ${shelf}
    }
    context Desk has handlers {
      query Q { n: int }
      queryHandler H(q: Q): int ${gate} { let v = send Shelf.Tk { n: 1 }  return v }
    }
  }
  api A has routes(of: D) { route GET "/h" send Desk.Q }
  storage pg { type: postgres }
  resource s1 { for: Shelf, kind: state, use: pg }
  resource s2 { for: Desk, kind: state, use: pg }
  resource s3 { for: Tenants, kind: state, use: pg }
  deployable d {
    platform: node contexts: [Tenants, Shelf, Desk] resources: [s1, s2, s3] serves: A port: 4000
    auth: required ${tenancy ? "tenant: user.tenantId" : ""}
  }
}`;
  const COUNT =
    "queryHandler T(k: Tk): int { let r = Doc.all(Ds, page: {offset: 0, limit: 5})  return r.count }";

  it.each([
    [
      "a row filter",
      across(COUNT, "title: string  filter this.title == currentUser.id"),
      "the row filter on 'Doc'",
    ],
    [
      "the gate of its handler",
      across("queryHandler T(k: Tk): int requires currentUser.role == staff { return 1 }"),
      "handler 'T'",
    ],
    [
      "its answer",
      across("queryHandler T(k: Tk): int { return currentUser.id.length }"),
      "handler 'T'",
    ],
    [
      "a query that handler sends on",
      across(
        "query On { n: int }  queryHandler U(o: On): int { return currentUser.id.length }  " +
          "queryHandler T(k: Tk): int { let v = send On { n: 1 }  return v }",
      ),
      "handler 'U'",
    ],
  ])("is refused for a visitor over %s", async (_, source, site) => {
    expect(await reads(source)).toEqual([site]);
    const found = (await errors(source)).filter(isAnonymousRead);
    expect(found[0]!.source).toBe(`Shelf/${site}`);
    expect(found[0]!.message).toContain("GET /api/h");
    expect(
      await reads(source.replace("int requires true {", 'int requires currentUser.id != "" {')),
    ).toEqual([]);
  });

  it("is refused over the rows of a tenant", async () => {
    const source = across(COUNT, "title: string", "tenancy using Org");
    const found = await errors(source);
    expect(found.map((d) => d.code)).toEqual(["loom.anonymous-route-tenant-data"]);
    expect(found[0]!.message).toContain("GET /api/h");
    expect(found[0]!.message).toContain("'Doc'");
  });

  it("is accepted where it reads neither", async () => {
    expect(await errors(across(COUNT))).toEqual([]);
  });
});
