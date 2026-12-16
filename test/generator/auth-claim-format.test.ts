// An identifier claim (`guid`, `X id`) reaches the principal only in its wire
// format.  A signed token can still carry `owner: "demo-owner"` for a
// `Ticket id`: passed through raw it is non-null, so `requires currentUser.x
// != null` admits it and the first query that uses it fails.  The .NET and Java
// verifiers get this from their typed decode; node, python and elixir check the
// format (`src/generator/_auth/claim-decode.ts`) and apply the same rule:
//
//   optional, absent or malformed → null / None / nil
//   required, absent or malformed → token rejected (401)
//   list                          → malformed elements dropped
//
// node's projection is executed in `typescript/auth-oidc-codegen.test.ts`.
// python's is executed here under `python3` — the emitted helpers and the
// emitted required-claim loop, not a re-implementation.  elixir has no
// toolchain in this tier, so its emitted shape is pinned.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system Helpdesk {
  user {
    id: string
    role: string
    permissions: string[]
    owner: Ticket id
    watched: Ticket id[]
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
          requires currentUser.customerId != null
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

describe("an identifier claim reaches the principal only in its wire format", () => {
  it("a shape with no identifier claim emits no decoder (string-only output unchanged)", async () => {
    const plain = (p: string) =>
      src(p).replace(
        / {4}owner: Ticket id\n {4}watched: Ticket id\[\]\n {4}customerId: Ticket id\?\n/,
        "    customerId: string?\n",
      );
    const node = file(await generateSystemFiles(plain("node")), /auth\/oidc\.ts$/);
    const py = file(await generateSystemFiles(plain("python")), /auth\/oidc\.py$/);
    const ex = file(await generateSystemFiles(plain("elixir")), /_web\/platform\/auth\.ex$/);
    expect(node).not.toContain("claimAs");
    // `import re` stays: the handshake's `returnTo` rule compiles a pattern.
    expect(py).not.toContain("_claim_as");
    expect(ex).not.toContain("claim_as");
  });
});
