// LSP completion for the tenancy claim slot.
//
// A deployable's `tenant: user.<claim>` is a real `[UserField:UserFieldName]`
// cross-reference, so the DEFAULT completion provider walks the scope
// provider — the targeted `ddd-scope.ts` arm that exposes the system's
// `user { … }` fields in that position gives field-name completion for free.
// This pins it (and would catch a scope-arm regression that silently turned
// the slot back into a bare token).

import { NodeFileSystem } from "langium/node";
import { expectCompletion } from "langium/test";
import { describe, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";

// Fresh services per call so the workspace holds exactly one document.
function freshServices() {
  return createDddServices(NodeFileSystem).Ddd;
}

describe("tenancy claim LSP completion", () => {
  it("offers the user-field names after a deployable's `tenant: user.`", async () => {
    const text = `
system Billder {
  user { id: guid  email: string  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Billing {
    tenancy using Organization
    context Accounts {
      aggregate Organization { name: string }
    }
  }
  deployable api { platform: node contexts: [Accounts] port: 3000 auth: required tenant: user.<|>tenantId serves: none }
}
`;
    const completion = expectCompletion(freshServices());
    await completion({
      text,
      index: 0,
      expectedItems: ["id", "email", "tenantId"],
      disposeAfterCheck: true,
    });
  });
});
