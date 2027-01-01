// The `optimisticallyConcurrent` capability on node/Drizzle: the client sees the version of the
// row, sends it back as `If-Match`, and a save that finds another version answers 409 with the
// `conflict` event.  Without the capability nothing of it reaches the client.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const nodeSystem = (cap: string) => `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Customer ${cap} {
          email: string
          name: string
          operation update(newName: string) { name := newName }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    resource ordState { for: Ordering, kind: state, use: primarySql }
    deployable api {
      platform: node
      contexts: [Ordering]
      resources: [ordState]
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
    const files = await generateSystemFiles(withPlurals(nodeSystem("is optimisticallyConcurrent")));
    const repo = fileEndingWith(files, "/customer.repository.ts");

    // save() accepts the client's expected version (threaded from If-Match).
    expect(repo).toContain(
      "async save(row: ChangedCustomer, expectedVersion?: number): Promise<void> {",
    );
    expect(repo).toContain("const expected = expectedVersion ?? loadedVersion(customer);");

    // Fresh row: plain insert seeding version: 1.
    expect(repo).toContain(
      "await tx.insert(schema.customers).values({ ...customerToRow(customer), rowVersion: 1 });",
    );

    // Existing row: UPDATE conditioned on id AND version, bumping to expected + 1.
    expect(repo).toContain("rowVersion: expected + 1");
    expect(repo).toContain(
      "eq(schema.customers.id, customer.id), eq(schema.customers.rowVersion, expected)",
    );
    expect(repo).toContain(".returning({ id: schema.customers.id })");

    // 0 rows → the CAS lost the race.
    expect(repo).toMatch(
      /if \(updated\.length === 0\) \{[\s\S]*?throw new ConcurrencyError\("Customer", customer\.id as string\);/,
    );
  });

  it("update route reads If-Match and threads it as the expected version", async () => {
    const files = await generateSystemFiles(withPlurals(nodeSystem("is optimisticallyConcurrent")));
    const routes = fileEndingWith(files, "-api/routes.ts");
    const dispatch = fileEndingWith(files, "/dispatch.ts");
    expect(routes).toContain('ifMatch: c.req.header("if-match")');
    // Parsed through the shared `parseIfMatch` (problem-details.ts), not a bare
    // `Number(ifMatch)`: an entity-tag is a QUOTED string, so a client sending
    // back the ETag this API now gives it (`If-Match: "3"`) produced
    // `Number('"3"') === NaN`, matched no row, and answered a spurious 409.
    expect(dispatch).toContain(
      "const expectedVersion = parseIfMatch(concurrency.ifMatch, customer.rowVersion);",
    );
    expect(dispatch).toContain(
      'if (expectedVersion !== customer.rowVersion) throw new ConcurrencyError("Customer", cmd.id);',
    );
    expect(routes + dispatch).not.toContain("Number(ifMatch)");
  });

  it("onError maps ConcurrencyError to 409 Conflict with a distinct `conflict` event", async () => {
    const routes = fileEndingWith(
      await generateSystemFiles(withPlurals(nodeSystem("is optimisticallyConcurrent"))),
      "platform/error-answers.ts",
    );
    expect(routes).toContain("ConcurrencyError");
    expect(routes).toContain("if (err instanceof ConcurrencyError) {");
    expect(routes).toContain('event: "conflict",');
    expect(routes).toContain(
      'return problem(409, "Conflict", err.message, "problem.version-conflict");',
    );
  });

  it("routes the version token onto reads but off create/update bodies", async () => {
    const routes = fileEndingWith(
      await generateSystemFiles(withPlurals(nodeSystem("is optimisticallyConcurrent"))),
      "customer.schemas.ts",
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

  it("without `is optimisticallyConcurrent` the client is told nothing of the counter", async () => {
    const files = await generateSystemFiles(withPlurals(nodeSystem("")));
    expect(fileEndingWith(files, "/customer.repository.ts")).not.toContain("expectedVersion");
    expect(fileEndingWith(files, "platform/error-answers.ts")).not.toContain("ConcurrencyError");
    expect(fileEndingWith(files, "-api/routes.ts")).not.toContain("if-match");
    for (const shown of ["/customer.ts", "customer.schemas.ts", "customer.wire.ts"])
      expect(fileEndingWith(files, shown), shown).not.toMatch(/row_?version/i);
  });

  it("without `is optimisticallyConcurrent` a save expects the version it was loaded at", async () => {
    const files = await generateSystemFiles(withPlurals(nodeSystem("")));
    const repo = fileEndingWith(files, "/customer.repository.ts");
    expect(repo).toContain("const expected = loadedVersion(customer);");
    expect(repo).toContain(
      "eq(schema.customers.id, customer.id), eq(schema.customers.rowVersion, expected)",
    );
    expect(repo).toContain('throw new LostRow("Customer", customer.id as string);');
  });
});
