// The policy read gate on a single-row read route, Hono (D-AUTH-OIDC /
// default-deny).  A `policy { read T requires <expr> }` over a
// `getHandler(of: <Criterion>)` read emits an in-handler 403 gate at the top
// of the GET /<plural>/<read> route — the read-side twin of the view gate —
// evaluated against the request's currentUser before the query runs.  An
// ungated aggregate's read emits no gate.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

function sys(readClause: string): string {
  return `
  system Sys {
    roles { agent }
    user { id: string role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain S {
      context Tickets has handlers, getHandler(of: BySubject) {
        aggregate Ticket { subject: string open: bool }
        criterion BySubject(s: string) of Ticket = this.subject == s${readClause ? `\n        policy { read Ticket ${readClause}}` : ""}
      }
    }
    storage primary { type: postgres }
    resource st { for: Tickets, kind: state, use: primary }
    api Api has routes(of: S), getRoute(of: BySubject)
    deployable api { platform: node  contexts: [Tickets]  serves: Api  dataSources: [st]  port: 3000  auth: required }
  }
`;
}

/** The route sends its query record to the context's dispatcher, which runs
 *  the handler body: the gate, then the read.  Returns that body, after
 *  checking the route mounts the read and hands it the request's user. */
async function routesFile(readClause: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(sys(readClause)));
  const file = (suffix: string): string => {
    const path = [...files.keys()].find((k) => k.endsWith(suffix));
    expect(path, `${suffix} not emitted`).toBeDefined();
    return files.get(path!)!;
  };
  const route = file("api/routes.ts");
  expect(route).toContain('path: "/tickets/by_subject",');
  expect(route).toContain("dispatchGetTicketBySubject(db, events, query");
  const dispatch = file("tickets/dispatch.ts");
  if (readClause.includes("currentUser")) {
    expect(route).toContain('.get("currentUser")');
  }
  return dispatch;
}

describe("Hono single-row read requires gate", () => {
  it("emits the 403 gate before the query", async () => {
    const rf = await routesFile("requires currentUser.role == agent ");
    expect(rf).toContain(
      'if (!((!currentUser.isSystem) && (currentUser.role === "agent"))) throw new ForbiddenError("Forbidden: read Ticket requires currentUser.role == \\"agent\\"");',
    );
    const gateIdx = rf.indexOf("throw new ForbiddenError");
    const queryIdx = rf.indexOf("await tickets.findBySubject(query.s, { limit: 1 })");
    expect(gateIdx).toBeGreaterThan(0);
    expect(queryIdx).toBeGreaterThan(gateIdx);
  });

  // A routed queryHandler's `requires currentUser…` gate (the one `getHandler`
  // splices, or a hand-written one) reads `currentUser`, so the route hands the
  // request's user to the dispatcher, which binds it as the user type before
  // the gate reads it — or the project does not type-check.
  it("binds currentUser from the request before the gate reads it", async () => {
    const rf = await routesFile("requires currentUser.role == agent ");
    expect(rf).toContain(
      'const currentUser = caller as import("../platform/auth/user-types").User;',
    );
    expect(rf).toContain(
      'if (!((!currentUser.isSystem) && (currentUser.role === "agent"))) throw new ForbiddenError("Forbidden: read Ticket requires currentUser.role == \\"agent\\"");',
    );
    const gateIdx = rf.indexOf("throw new ForbiddenError");
    const queryIdx = rf.indexOf("await tickets.findBySubject(query.s, { limit: 1 })");
    expect(gateIdx).toBeGreaterThan(0);
    expect(queryIdx).toBeGreaterThan(gateIdx);
  });

  it("emits no gate for an ungated read", async () => {
    const rf = await routesFile("");
    expect(rf).toContain("await tickets.findBySubject(query.s, { limit: 1 })");
    expect(rf).not.toContain("throw new ForbiddenError");
  });

  it("`requires true` emits an always-pass gate without reading currentUser", async () => {
    const rf = await routesFile("requires true ");
    expect(rf).toContain("if (!(true)) throw new ForbiddenError");
  });
});
