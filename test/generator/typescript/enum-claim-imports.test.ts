import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// An enum-typed `user { … }` claim, gated on in an operation `requires`: the
// enum type is emitted into the domain tree, but the auth modules and the
// route file spell it, so each must import it; and the "no claim" values the
// auth modules fabricate must be assignable to the enum type.

const SRC = `
system E {
  user { id: string  tier: Tier }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context C has handlers {
      enum Tier { Gold, Silver }
      aggregate Note is optimisticallyConcurrent, has crud {
        body: string
        operation pin() requires currentUser.tier == Gold { emit Pinned { note: id } }
      }
      event Pinned { note: Note id }
      channel Notes { carries: Pinned  delivery: broadcast  retention: ephemeral }
      // A reaction runs as the system principal, which has no claims.
      workflow Copying {
        note: Note id
        create(e: Pinned) by e.note { send CreateNote { body: "copy" } }
      }
      policy { read Note requires true }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  api SApi has routes(of: S)
  deployable api { platform: node, contexts: [C], resources: [st], port: 3000, auth: required, serves: SApi }
}
`;

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no emitted file ends with '${suffix}'`);
  return hit[1];
}

describe("enum-typed user claim (node)", () => {
  it("imports the enum where the claim shape and the requires gate spell it", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "platform/auth/user-types.ts")).toContain(
      'import type { Tier } from "../../host/value-objects";',
    );
    const gates = file(files, ".gates.ts");
    expect(gates).toContain("Tier.Gold");
    expect(gates).toMatch(/import \{[^}]*\bTier\b[^}]*\} from "\.\/value-objects";/);
  });

  it("casts the empty enum claim to the claim type", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "platform/auth/middleware.ts")).toContain(
      'tier: null as unknown as UserClaims["tier"]',
    );
  });
});
