// The behavioural tier's OIDC issuer: the emulated provider behind the Node
// kit's loopback host (test/support/fakes/oidc.mjs), configured with the
// tier's two principals.  The generated verifier validates its tokens through
// the real discovery + JWKS path (nothing short-circuits it), and the generated
// login handshake completes against its authorization and token endpoints.

import { randomUUID } from "node:crypto";
import { startTestIssuer } from "../support/bearer.mjs";
import { start } from "../support/fakes/oidc.mjs";

/** The tier's principals.  `agent` satisfies every `auth-oidc` gate; `visitor`
 *  is authenticated but not authorized — same issuer, same key, same `sub`
 *  shape, so a 403 from it cannot be a verifier failure (which is a 401). */
export const BEHAVIOURAL_PERSONAS = [
  {
    username: "agent",
    claims: {
      sub: "00000000-0000-0000-0000-000000000000",
      realm_access: { roles: ["agent"] },
      access: { role: "agent" },
      email: "agent@example.com",
      permissions: ["support.close"],
      // The optional claim `take()` is gated on (`auth-oidc.ddd`); `visitor`
      // OMITS it — an absent optional claim must read as null.
      agentId: "agent-1",
      // The optional `Ticket id?` claim `assign()` is gated on; `visitor`
      // omits it (see `malformedId` below).
      assignee: "00000000-0000-0000-0000-0000000000a1",
    },
  },
  {
    username: "visitor",
    claims: {
      sub: "00000000-0000-0000-0000-0000000000ff",
      realm_access: { roles: ["visitor"] },
      access: { role: "visitor" },
      email: "visitor@example.com",
      permissions: [],
    },
  },
];

/** How long the tier's tokens live, in seconds.  One set serves the whole run,
 *  and a full corpus on a busy machine takes longer than the issuer's default
 *  hour; a case that starts after the expiry answers 401 everywhere. */
const RUN_LIFETIME_S = 24 * 3600;

/** Start the issuer.  `issuer` / `env` → the backend's OIDC env; `token` →
 *  E2E_BEARER_TOKEN (the authorized principal); `unauthorizedToken` → the
 *  authenticated-but-not-authorized one.  The authorization endpoint signs
 *  `agent` in without a login page.  Every other caller is a
 *  `bearer` token of the same issuer.
 *
 *  `malformedId` gives `visitor` an `assignee` that is no UUID.  A frozen backend
 *  reads it as absent (403 at the gate), so the frozen legs ask for it; node
 *  refuses such a token (401), which would hide every other gate from `visitor`. */
export async function startMockIssuer({ malformedId = false } = {}) {
  const personas = BEHAVIOURAL_PERSONAS.map((p) =>
    malformedId && p.username === "visitor"
      ? { ...p, claims: { ...p.claims, assignee: "not-a-uuid" } }
      : p,
  );
  const fake = await startTestIssuer({ personas, autoLogin: "agent" });
  const exp = Math.floor(Date.now() / 1000) + RUN_LIFETIME_S;
  return {
    ...fake,
    token: await fake.mint("agent", { exp }),
    unauthorizedToken: await fake.mint("visitor", { exp }),
    // The accepted token with one difference: it says it is an ID token.
    idToken: await fake.mint("agent", { typ: "ID", exp }),
  };
}

/** The UI tier's login principal: the generated dev realm's `demo` user, which
 *  the emitted Playwright global setup signs in as by default. */
export const DEMO_PERSONA = {
  username: "demo",
  password: "demo",
  claims: { sub: "00000000-0000-0000-0000-0000000000d1", realm_access: { roles: ["user"] } },
};

/** A login principal holding `role`, named after it. */
const rolePersona = (role) => ({ username: role, password: role, claims: { sub: randomUUID(), role, realm_access: { roles: role } } });

/** Start the issuer a signed-in UI suite logs in through: no auto-login, so the
 *  suite's own global setup has to fill the login page.  With `demoRole` the
 *  demo user holds that role; `roles` adds a user for each. */
export async function startLoginIssuer({ demoRole, roles = [] } = {}) {
  const demo = demoRole ? { ...DEMO_PERSONA, claims: { ...DEMO_PERSONA.claims, role: demoRole } } : DEMO_PERSONA;
  return start({ personas: [demo, ...roles.map(rolePersona)], autoLogin: null, audience: "loom-behavioural" });
}
