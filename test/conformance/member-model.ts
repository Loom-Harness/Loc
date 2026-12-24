// The model the conformance gate's member probes are proved on: the corpus
// fixture `tenant-membership` with what the gate needs of it.
//
//   - `founderRole: admin`: a new tenant's first member is invited by the
//     founding listener, the one way in the model to seat a member of a tenant
//     the gate itself created.
//   - `auth { oidc … }`: the gate's mock issuer is its only credential.
//     `enforcement: opt` keeps the reads as open as under the fixture's
//     dev-stub.
//   - no `test e2e` blocks: the gate generates the server, never runs them.

import { withPlurals } from "../_helpers/plurals.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const AUTH = `
  auth {
    enforcement: opt
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
    }
  }
`;

/** The membership fixture's node source with the gate's changes. */
export function memberGateSource(): string {
  const base = corpusSourceFor("tenant-membership", "node");
  const readers = "profileReaders: MemberProfileReader) }";
  const user =
    "  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }\n";
  const tests = base.indexOf("  test e2e ");
  if (!base.includes(readers) || !base.includes(user) || tests < 0) {
    throw new Error("tenant-membership changed shape: update test/conformance/member-model.ts");
  }
  // the dictionary sits after the tests the slice drops
  return withPlurals(
    `${base.slice(0, tests).trimEnd()}\n}\n`
      .replace(readers, "profileReaders: MemberProfileReader, founderRole: admin) }")
      .replace(user, user + AUTH),
  );
}
