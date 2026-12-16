// Two auth-layer parity defects in the generated `user { … }` claim handling
// (claims eval, wave 2 — follow-ups of D16):
//
//   1. `/auth/me` and an id-typed claim.  node / python / elixir answer the
//      bare id string the token carried; .NET and java serialised the
//      strong-id record (no JSON converter / `@JsonValue` — the wire DTOs
//      carry the raw Guid/UUID), so the probe answered
//      `{"agentId": {"value": "…"}}`.
//   2. A REQUIRED `string` claim absent from the token.  node rejects the
//      token (`REQUIRED_CLAIMS`); .NET (`?? string.Empty`) and java
//      (`claimStringOrEmpty`) substituted "", and python / elixir checked no
//      user claim at all — a principal whose required `team` is ""/None.
//      Every backend now rejects (→ 401) over the same required set: the
//      non-optional, non-list fields.
//
// The realm half: the bundled Keycloak realm must keep seeding every required
// claim with a value, or the stricter verifiers 401 the demo users.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system Desk {
  user {
    id: string
    role: string
    team: string
    nick: string?
    agentId: Agent id?
    homeAgent: Agent id
    agents: Agent id[]
  }
  auth {
    enforcement: opt
    provider: keycloak
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
    }
  }
  subdomain Support {
    context Agents {
      aggregate Agent with crudish {
        name: string
      }
      repository Agents for Agent { }
    }
  }
  storage primary { type: postgres }
  resource agentState { for: Agents, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Agents]
    dataSources: [agentState]
    port: 4000
    auth: required
  serves: none
  }
}
`;

function file(files: Map<string, string>, pattern: RegExp): string {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  throw new Error(`no generated file matched ${pattern}`);
}

const REQUIRED = ["sub", "role", "team", "homeAgent"];

/** The claim paths named by a generated required-claims list (each entry is a
 *  bare path or a `(path, format)` pair — the format is another gate's concern). */
function requiredPaths(source: string, decl: RegExp): string[] {
  const body = decl.exec(source)?.[1];
  if (body === undefined) throw new Error(`no required-claims list matched ${decl}`);
  return [...body.matchAll(/"([A-Za-z.]+)"/g)]
    .map((m) => m[1] as string)
    .filter((s) => s !== "uuid");
}

describe("auth parity: /auth/me id claims are bare; a required string claim is required", () => {
  it("node: REQUIRED_CLAIMS names every required scalar claim", async () => {
    const v = file(await generateSystemFiles(src("node")), /auth\/oidc\.ts$/);
    expect(requiredPaths(v, /const REQUIRED_CLAIMS[^\n]*= \[(.*)\];/)).toEqual(REQUIRED);
  });

  it("the bundled realm seeds every required non-sub claim on the demo user", async () => {
    const realm = JSON.parse(
      file(await generateSystemFiles(src("node")), /keycloak\/realm\.json$/),
    ) as {
      clients: { protocolMappers?: { config: Record<string, string> }[] }[];
      users: { username: string; attributes?: Record<string, string[]> }[];
    };
    const mapped = new Set(
      realm.clients.flatMap((c) => (c.protocolMappers ?? []).map((m) => m.config["claim.name"])),
    );
    const demo = realm.users.find((u) => u.username === "demo");
    for (const claim of REQUIRED.filter((p) => p !== "sub")) {
      expect(mapped, claim).toContain(claim);
      expect(demo?.attributes?.[claim]?.[0], claim).toBeTruthy();
    }
  });
});
