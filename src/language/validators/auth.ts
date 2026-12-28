// Auth-block checks (D-AUTH-OIDC) — the system-level `auth { … }` block
// that drives the generated OIDC verifier + `/auth/*` handshake.
//
// Block uniqueness ("at most one `auth { … }` per system") is enforced
// alongside the theme-block check in `ddd-validator.ts`; this file owns
// the per-block semantic rules:
//   - requires a `user { … }` block (the claim shape it projects into)
//   - a `provider:` must name a known preset
//   - without a `provider:`, `oidc { … }` needs an `issuer` and a `clientId`
//   - OIDC always needs a `clientId`
//   - `audienceClaim:` is a claim's name
//   - every `claims:` entry must target a real `user { … }` field
//   - a field that is no list may not read a claim that is one: every token would
//     be refused

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { claimHoldsList, KNOWN_PROVIDERS, REFUSED_PROVIDERS } from "../../util/auth-providers.js";
import { type AuthBlock, isUserBlock, type System } from "../generated/ast.js";

export function checkAuthBlock(
  auth: AuthBlock,
  system: Pick<System, "members">,
  accept: ValidationAcceptor,
): void {
  // 1. An auth block needs a user block to define the identity shape.
  const userBlock = system.members.find(isUserBlock);
  if (!userBlock) {
    accept("error", diagMessage("loom.auth-without-user"), {
      node: auth,
      code: "loom.auth-without-user",
    });
    return;
  }
  const userFields = new Set(userBlock.fields.map((f) => f.name));

  // 2. A named provider must be a known one whose access tokens can be checked.
  const provider = auth.provider;
  const refused = REFUSED_PROVIDERS.find((p) => p === provider);
  if (refused !== undefined) {
    accept("error", diagMessage("loom.auth-provider-unsupported"), {
      node: auth,
      property: "provider",
      code: "loom.auth-provider-unsupported",
    });
  } else if (provider !== undefined && !KNOWN_PROVIDERS.includes(provider)) {
    accept(
      "error",
      diagMessage("loom.auth-unknown-provider", {
        provider,
        knownProviders: KNOWN_PROVIDERS.join(", "),
      }),
      { node: auth, property: "provider", code: "loom.auth-unknown-provider" },
    );
  }

  // 3. Issuer + clientId.  A `provider:` supplies what the model leaves out
  //    from the environment; without one both are written.
  if (provider === undefined && auth.oidc?.issuer === undefined) {
    accept("error", diagMessage("loom.auth-missing-issuer"), {
      node: auth,
      property: "oidc",
      code: "loom.auth-missing-issuer",
    });
  }
  if (provider === undefined && auth.oidc?.clientId === undefined) {
    accept("error", diagMessage("loom.auth-missing-client-id"), {
      node: auth,
      property: "oidc",
      code: "loom.auth-missing-client-id",
    });
  }

  // 4. The audience claim is a name.  An empty one would name no claim, and every
  //    token would be refused.
  const claim = auth.oidc?.audienceClaim;
  if (claim !== undefined && !/^\S+$/.test(claim)) {
    accept("error", diagMessage("loom.auth-audience-claim-invalid", { claim }), {
      node: auth.oidc!,
      property: "audienceClaim",
      code: "loom.auth-audience-claim-invalid",
    });
  }

  // 5. Claim mappings must target real user fields.
  for (const entry of auth.claims?.entries ?? []) {
    if (!userFields.has(entry.field)) {
      accept("error", diagMessage("loom.auth-unknown-claim-field", { field: entry.field }), {
        node: entry,
        property: "field",
        code: "loom.auth-unknown-claim-field",
      });
    }
  }
  // 5. The claim each field reads: its mapping's, else the one of its own name.
  for (const field of userBlock.fields) {
    if (field.type.array) continue;
    const entry = auth.claims?.entries.find((e) => e.field === field.name);
    const path = entry?.path ?? field.name;
    const holds = claimHoldsList(path);
    if (holds === undefined) continue;
    if (holds === "list") {
      accept("error", diagMessage("loom.auth-claim-is-list", { field: field.name, path }), {
        node: entry ?? field,
        code: "loom.auth-claim-is-list",
      });
    } else {
      accept("warning", diagMessage("loom.auth-claim-may-be-list", { field: field.name, path }), {
        node: entry ?? field,
        code: "loom.auth-claim-may-be-list",
      });
    }
  }
}
