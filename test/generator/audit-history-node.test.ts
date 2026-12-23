// Entity history — the node/Hono read path (docs/audit.md).
//
// An audit row's `before`/`after` snapshots are written server-side inside the
// command's transaction, where there is no caller to mask against, so they hold
// raw values for every field, and every guard the entity read has must be
// re-established on the history read explicitly.  The guards' RUNTIME claims —
// the masked field's entry dropped (not redacted) for a caller the mask refuses
// and kept for one it admits, the inherited gate's 403 ahead of the row lookup,
// stamps / `version` / `id` never in a diff, no route on an unaudited aggregate
// — are asserted on every backend's booted wire by the corpus case
// `test/fixtures/corpus/audit-history-guarded.ddd` and its golden.  What stays
// here is what that wire cannot see: emission shape, the anonymous caller
// (the behavioural harness has none), and the per-target spellings below.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

/** An audited aggregate with a masked field, a stamp, and a `versioned`
 *  counter — one of each thing the diff boundary must suppress. */
const MASKED = `system S {
  roles { hr }
  user { id: string  role: string  permissions: string[] }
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
  deployable api { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 8080  auth: required }
}
language Domain { term Employee { plural: Employees } }
`;

async function emitFiles(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

const routesOf = (files: Map<string, string>, agg: string): string => {
  for (const [p, c] of files) if (p.endsWith(`/${agg}.routes.ts`)) return c;
  throw new Error(`no routes file for ${agg}; have ${[...files.keys()].join(", ")}`);
};

describe("entity history — node route surface", () => {
  it("filters the trail on the target TYPE too, oldest first", async () => {
    const routes = routesOf(await emitFiles(MASKED), "employee");
    // The type half of the pair the write side indexes.  With uuid ids a read
    // keyed on `target_id` alone returns the same rows, so no wire golden can
    // tell the two apart — this is its only witness.  Oldest first: a timeline
    // reads forwards, and a dropped ORDER BY usually still returns insertion
    // order, so the wire would not catch that either.
    expect(routes).toContain('eq(schema.auditRecordsOf.C.Employee.targetType, "Employee")');
    expect(routes).toContain("orderBy(schema.auditRecordsOf.C.Employee.at)");
  });

  it("emits the shared shape module once, with no aggregate knowledge in it", async () => {
    const files = await emitFiles(MASKED);
    const mod = [...files].find(([p]) => p.endsWith("audit/history.ts"))?.[1];
    expect(mod).toBeDefined();
    expect(mod).toContain("export interface AuditEntry");
    expect(mod).toContain("export const AuditEntryResponse");
    expect(mod).toContain("export function auditValueChanged");
    // Shape-only: one copy serves every audited aggregate.
    expect(mod).not.toContain("Employee");
  });
});

describe("entity history — negative authz", () => {
  it("is fail-closed on an unauthenticated caller", async () => {
    const files = await emitFiles(MASKED);
    const routes = routesOf(files, "employee");
    const dispatch = [...files].find(([p]) => p.endsWith("c/dispatch.ts"))?.[1] ?? "";
    // `?? null` → the guard's `currentUser !== null` short-circuits → every
    // masked entry drops.  Same fail-closed shape as `toWireMasked`.
    expect(dispatch).toContain("const __hUser = currentUser ?? null;");
    expect(routes).toContain("currentUser !== null &&");
  });

  it("declares the inherited gate's 403 in the route's OpenAPI responses", async () => {
    const files = await emitFiles(MASKED);
    const routes = [...files].find(([p]) => p.endsWith("a/routes.ts"))?.[1] ?? "";
    const handler = routes.slice(routes.indexOf('path: "/employees/{id}/history"'));
    expect(handler).toContain('403: { description: "Forbidden"');
  });
});

describe("entity history — aggregates that serve none", () => {
  it("emits no shared history module when nothing is audited", async () => {
    const files = await emitFiles(
      MASKED.replace("aggregate Employee audited", "aggregate Employee"),
    );
    expect([...files.keys()].some((p) => p.endsWith("audit/history.ts"))).toBe(false);
  });
});
