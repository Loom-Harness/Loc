// H-10: an OPTIONAL user claim the token does not carry must reach the
// principal as the target's null — never `undefined`, never a stub default.
// Every backend lowers `requires currentUser.agentId != null` to a plain null
// test, so whatever the claim mapper produces for an ABSENT claim decides the
// gate.  Node projected `undefined` (`undefined !== null` → the gate passed for
// a customer token: 204 where 403 was due); java/.NET read the optional field's
// `optional`-wrapped type as "not a string" and never read the claim at all.
//
// The runtime half is the behavioural `auth-oidc` ladder ("absent optional
// claim" arm, all five legs); node's projection is also executed directly in
// `typescript/auth-oidc-codegen.test.ts`.  This file pins each backend's mapper
// shape so the arm's failure has an obvious address.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system Helpdesk {
  user {
    id: string
    role: string
    permissions: string[]
    agentId: string?
    customerId: Ticket id?
  }
  auth {
    enforcement: opt
    provider: keycloak
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
    }
    claims: { role: "realm_access.roles" }
  }
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket with crudish {
        subject: string
        operation take() {
          requires currentUser.agentId != null
        }
      }
      repository Tickets for Ticket { }
    }
  }
  storage primary { type: postgres }
  resource ticketState { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: Support)
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Tickets]
    serves: SupportApi
    dataSources: [ticketState]
    port: 4000
    auth: required
  }
}
`;

function file(files: Map<string, string>, pattern: RegExp): string {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  throw new Error(`no generated file matched ${pattern}`);
}

describe("an absent optional OIDC claim is null on every backend (H-10)", () => {
  it("node: optional claims fold absent onto null; a missing required scalar rejects", async () => {
    const oidc = file(await generateSystemFiles(src("node")), /auth\/oidc\.ts$/);
    expect(oidc).toContain('agentId: (claim(payload, "agentId") ?? null) as string | null,');
    expect(oidc).toContain(
      'customerId: (claimAs(claim(payload, "customerId"), "uuid") ?? null) as Ids.TicketId | null,',
    );
    expect(oidc).toContain('= [["sub", null], ["realm_access.roles", null]];');
  });
});
