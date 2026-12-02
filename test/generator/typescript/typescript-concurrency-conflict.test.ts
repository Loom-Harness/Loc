// ---------------------------------------------------------------------------
// Hono / Drizzle backend — the `versioned` capability turns the unconditional
// upsert into an optimistic-lock guarded write: an UPDATE conditioned on the
// client's expected `version` (threaded from the `If-Match` header, think-time
// CAS), 0 rows affected → `ConcurrencyError` → 409 Conflict with a distinct
// `conflict` catalog event.  As of M-T3.4 versioning is DEFAULT-ON: every plain
// (non-event-sourced) aggregate gains this guarded write with no `with
// versioned` in source, so the feature is present whether or not the capability
// is spelled out.
//
// Sibling of test/system/unique-index.test.ts (the 23505 → 409 mapping); this
// is the version-token → 409 mapping.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const nodeSystem = (cap: string) => `
  system Shop {
    subdomain Sales {
      context Ordering {
        aggregate Customer ${cap} {
          email: string
          name: string
          operation update(newName: string) { name := newName }
        }
        repository Customers for Customer { }
      }
    }
    api SalesApi from Sales
    storage primarySql { type: postgres }
    resource ordState { for: Ordering, kind: state, use: primarySql }
    deployable api {
      platform: node
      contexts: [Ordering]
      dataSources: [ordState]
      serves: SalesApi
      port: 3001
    }
  }
`;

const fileEndingWith = (files: Map<string, string>, suffix: string): string => {
  const entry = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(entry, `${suffix} missing`).toBeDefined();
  return entry![1];
};

describe("hono/drizzle generator — versioned optimistic-concurrency", () => {
  it("repository save() guards the UPDATE on the expected version", async () => {
    const files = await generateSystemFiles(nodeSystem("with versioned"));
    const repo = fileEndingWith(files, "customer-repository.ts");

    // save() accepts the client's expected version (threaded from If-Match).
    expect(repo).toContain(
      "async save(aggregate: Customer, expectedVersion?: number): Promise<void> {",
    );
    expect(repo).toContain("const expected = expectedVersion ?? aggregate.rowVersion;");

    // Fresh row: plain insert seeding version: 1.
    expect(repo).toContain(
      "await tx.insert(schema.customers).values({ id: aggregate.id as string, email: aggregate.email, name: aggregate.name, rowVersion: 1 });",
    );

    // Existing row: UPDATE conditioned on id AND version, bumping to expected + 1.
    expect(repo).toContain("rowVersion: expected + 1");
    expect(repo).toContain(
      "eq(schema.customers.id, aggregate.id), eq(schema.customers.rowVersion, expected)",
    );
    expect(repo).toContain(".returning({ id: schema.customers.id })");

    // 0 rows → the CAS lost the race.
    expect(repo).toContain(
      'if (updated.length === 0) throw new ConcurrencyError("Customer", aggregate.id as string);',
    );
  });

  it("update route reads If-Match and threads it as the expected version", async () => {
    // `api SalesApi from Sales` — the route carries the header into the
    // scaffolded `UpdateCustomer` handler, which checks it against the loaded
    // row and saves that row's version.
    const files = await generateSystemFiles(nodeSystem("with versioned"));
    const routes = fileEndingWith(files, "salesApi-routes.ts");
    const route = routes.slice(routes.indexOf('operationId: "updateCustomer"'));
    expect(route.slice(0, route.indexOf("\n  );"))).toContain(
      'const __cc: { ifMatch?: string; version?: number } = { ifMatch: httpCtx.req.header("if-match") };',
    );
    const dispatch = fileEndingWith(files, "ordering-dispatch.ts");
    const at = dispatch.indexOf("export async function dispatchUpdateCustomerCommand(");
    expect(at).toBeGreaterThan(-1);
    const handler = dispatch.slice(at, dispatch.indexOf("\n}\n", at));
    // Parsed through the shared `parseIfMatch` (problem-details.ts), not a bare
    // `Number(ifMatch)`: an entity-tag is a QUOTED string, so a client sending
    // back the ETag this API now gives it (`If-Match: "3"`) produced
    // `Number('"3"') === NaN`, matched no row, and answered a spurious 409.
    expect(handler).toContain("const __expected = parseIfMatch(__cc.ifMatch, o.rowVersion);");
    expect(handler).toContain(
      'if (__expected !== o.rowVersion) throw new ConcurrencyError("Customer", cmd.id);',
    );
    expect(handler).not.toContain("Number(");
    expect(handler.indexOf("throw new ConcurrencyError(")).toBeLessThan(
      handler.indexOf("await customers.save(o);"),
    );
  });

  it("onError maps ConcurrencyError to 409 Conflict with a distinct `conflict` event", async () => {
    const routes = fileEndingWith(
      await generateSystemFiles(nodeSystem("with versioned")),
      "customer.routes.ts",
    );
    expect(routes).toContain("ConcurrencyError");
    expect(routes).toContain("if (err instanceof ConcurrencyError) {");
    expect(routes).toContain('event: "conflict", aggregate: "Customer"');
    expect(routes).toContain(
      'return problem(409, "Conflict", err.message, "problem.version-conflict");',
    );
  });

  it("routes the version token onto reads but off create/update bodies", async () => {
    const routes = fileEndingWith(
      await generateSystemFiles(nodeSystem("with versioned")),
      "customer.routes.ts",
    );
    // Read response carries the version token.
    expect(routes).toMatch(
      /CustomerResponse = z\.object\(\{[\s\S]*?rowVersion: z\.number\(\)\.int\(\)/,
    );
    // Create/update inputs drop it (token access).
    const createReq =
      routes.match(/CreateCustomerRequest = z\.object\(\{([\s\S]*?)\}\)/)?.[1] ?? "";
    const updateReq =
      routes.match(/UpdateCustomerRequest = z\.object\(\{([\s\S]*?)\}\)/)?.[1] ?? "";
    expect(createReq).not.toContain("rowVersion");
    expect(updateReq).not.toContain("rowVersion");
  });

  it("an aggregate without `with versioned` still gets the guarded write — default-on (M-T3.4)", async () => {
    const files = await generateSystemFiles(nodeSystem(""));
    const repo = fileEndingWith(files, "customer-repository.ts");
    const routes = fileEndingWith(files, "salesApi-routes.ts");
    const dispatch = fileEndingWith(files, "ordering-dispatch.ts");
    // Versioning is default-on: the guarded write + 409 arm appear without the
    // capability spelled out in source.
    expect(repo).toContain("ConcurrencyError");
    expect(repo).toContain("expectedVersion");
    expect(repo).toContain("rowVersion");
    expect(dispatch).toContain("ConcurrencyError");
    expect(routes).toContain("if-match");
    expect(routes).toContain("if (err instanceof ConcurrencyError) {");
    expect(routes).toContain('event: "conflict"');
  });
});
