// Entity history — the node/Hono read path (docs/audit.md).
//
// An audit row's `before`/`after` snapshots are written server-side inside the
// command's transaction, so they hold raw values, and `read AuditEntry` decides
// who reads them.  The RUNTIME claims are asserted on a booted app: the gate,
// the values as recorded and the absent `internal` field by
// `test/behavioral/history-read-gate.mjs`; stamps, `version` and `id` never in a
// diff, and no route on an aggregate that keeps no trail, by the corpus case
// `test/fixtures/corpus/audit-history-guarded.ddd` and its golden.  What stays
// here is what that wire cannot see: emission shape.

import { describe, expect, it } from "vitest";
import { writeOutRefusals } from "../_helpers/declared-refusals.js";
import { generateSystemFiles } from "../_helpers/generate.js";

/** An audited aggregate with a masked field, a stamp, and a `versioned`
 *  counter — one of each thing the diff boundary must suppress. */
const MASKED = `system S {
  roles { hr }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    permissions { unmask }
    context C has handlers {
      aggregate Employee is changeAudited, optimisticallyConcurrent, timestamped, attributed {
        name: string
        salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
        create(name: string, salary: decimal) {
          name := name
          salary := salary
        }
        operation rename(name: string) { name := name }
      }
      policy { read Employee requires currentUser.role == hr }
    }
  }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  resources: [st]  serves: A  port: 8080  auth: required }
}
language Domain { term Employee { plural: Employees } }
`;

async function emitFiles(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

describe("entity history — node route surface", () => {
  it("emits the shared shape module once, with no aggregate knowledge in it", async () => {
    // Somebody may read the trail: a history closed to everyone is its refusal alone.
    const files = await emitFiles(
      MASKED.replace("policy { read", "policy { read AuditEntry requires true  read"),
    );
    const mod = [...files].find(([p]) => p.endsWith("audit/history.ts"))?.[1];
    expect(mod).toBeDefined();
    expect(mod).toContain("export const AuditEntryResponse");
    expect(mod).toContain("export function auditValueChanged");
    // Shape-only: one copy serves every audited aggregate.
    expect(mod).not.toContain("Employee");
  });
});

describe("entity history — negative authz", () => {
  it("declares the inherited gate's 403 in the route's OpenAPI responses", async () => {
    const files = await emitFiles(MASKED);
    const routes = [...files].find(([p]) => p.endsWith("a/routes.ts"))?.[1] ?? "";
    const handler = writeOutRefusals(
      routes.slice(routes.indexOf('path: "/employees/{id}/history"')),
    );
    expect(handler).toContain('403: { description: "Forbidden"');
  });
});

describe("entity history — aggregates that serve none", () => {
  it("emits no shared history module when nothing is change-audited", async () => {
    const files = await emitFiles(
      MASKED.replace("aggregate Employee is changeAudited,", "aggregate Employee is"),
    );
    expect([...files.keys()].some((p) => p.endsWith("audit/history.ts"))).toBe(false);
  });
});
