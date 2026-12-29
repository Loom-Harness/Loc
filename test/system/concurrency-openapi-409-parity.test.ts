// `is optimisticallyConcurrent` → every backend DECLARES the 409 Conflict response on the
// `update` operation in the OpenAPI it serves (stale `If-Match` → optimistic-
// concurrency conflict).  This is the contract-declaration sibling of the
// runtime 409 arm asserted by the per-backend `*-concurrency-conflict.test.ts`:
// the guarded write throwing 409 at runtime is only half the story — the served
// OpenAPI must advertise it too, or the cross-backend conformance-parity gate
// (test/e2e error-response dimension) diverges (node declared 409, the four
// matrix-driven backends did not — the gap this test pins shut).
//
// An aggregate that applies `optimisticallyConcurrent` declares the 409; one
// is declared on every update op whether or not the source writes
// `is optimisticallyConcurrent`.  Each backend's negative sibling below pins that the
// without the capability does not.

import { describe, expect, it } from "vitest";
import { writeOutRefusals } from "../_helpers/declared-refusals.js";
import { elixirDocumentedOperations } from "../_helpers/elixir-openapi-ops.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string, cap: string) => `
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
      platform: ${platformSource(platform)}
      contexts: [Ordering]
      dataSources: [ordState]
      serves: SalesApi
      port: 3001
    }
  }

language Domain { term Customer { plural: Customers } }
`;

const ELIXIR = "elixir";

const fileMatching = (files: Map<string, string>, pred: (p: string) => boolean): string =>
  [...files.entries()]
    .filter(([p]) => pred(p))
    .map(([, c]) => writeOutRefusals(c))
    .join("\n");

// The stretch of OpenAPI/route source describing the `update` operation — a
// window from the update path/action to the next ~40 lines, so the 409 match
// can't leak in from a sibling route (e.g. the destroy 409).
const updateWindow = (src: string, anchor: RegExp): string => {
  const idx = src.search(anchor);
  return idx < 0 ? "" : src.slice(idx, idx + 1600);
};

describe("versioned → 409 declared on the update op (cross-backend OpenAPI parity)", () => {
  it("Hono declares 409 on the update route", async () => {
    const files = await generateSystemFiles(system("node", "is optimisticallyConcurrent"));
    const routes = fileMatching(files, (p) => p.endsWith("/routes.ts"));
    const win = updateWindow(routes, /path: "\/customers\/\{id\}\/update"/);
    expect(win).toContain('409: { description: "Conflict"');
  });

  it("Hono declares no 409 on the update route without the capability", async () => {
    const files = await generateSystemFiles(system("node", ""));
    const routes = fileMatching(files, (p) => p.endsWith("/routes.ts"));
    const win = updateWindow(routes, /path: "\/customers\/\{id\}\/update"/);
    expect(win).not.toContain('409: { description: "Conflict"');
  });

  it(".NET declares 409 on the UpdateCustomer action", async () => {
    const files = await generateSystemFiles(system("dotnet", "is optimisticallyConcurrent"));
    const ctrl = fileMatching(files, (p) => p.endsWith("CustomersController.cs"));
    const win = updateWindow(
      ctrl,
      /ProducesResponseType[^\n]*\n[^\n]*UpdateCustomer|UpdateCustomer/,
    );
    // The 409 ProducesResponseType decorates the UpdateCustomer action.
    const around = ctrl.slice(
      Math.max(0, ctrl.indexOf("UpdateCustomer") - 400),
      ctrl.indexOf("UpdateCustomer"),
    );
    expect(around).toContain(
      'ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")',
    );
    expect(win).toBeTruthy();
  });

  it(".NET declares no 409 on UpdateCustomer without the capability", async () => {
    const files = await generateSystemFiles(system("dotnet", ""));
    const ctrl = fileMatching(files, (p) => p.endsWith("CustomersController.cs"));
    const around = ctrl.slice(
      Math.max(0, ctrl.indexOf("UpdateCustomer") - 400),
      ctrl.indexOf("UpdateCustomer"),
    );
    expect(around).not.toContain(
      'ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")',
    );
  });

  /** The `@ApiResponse` codes on the Java update mapping, in order. */
  function javaUpdateStatuses(files: Map<string, string>): string[] {
    const ctrl = fileMatching(files, (p) => p.endsWith("CustomersController.java"));
    const block = ctrl.slice(
      ctrl.indexOf('@PostMapping("/{id}/update")'),
      ctrl.indexOf("updateCustomer("),
    );
    return [...block.matchAll(/responseCode = "(\d{3})"/g)].map((m) => m[1]!);
  }

  it("Java declares 409 in the update route's status set", async () => {
    const files = await generateSystemFiles(system("java", "is optimisticallyConcurrent"));
    expect(javaUpdateStatuses(files)).toEqual(["204", "400", "404", "409", "415", "422"]);
  });

  it("Java declares no 409 in the update route without the capability", async () => {
    const files = await generateSystemFiles(system("java", ""));
    expect(javaUpdateStatuses(files)).toEqual(["204", "400", "404", "415", "422"]);
  });

  it("Python declares 409 on the updateCustomer route", async () => {
    const files = await generateSystemFiles(system("python", "is optimisticallyConcurrent"));
    const routes = fileMatching(files, (p) => p.endsWith("/customers.py"));
    const win = updateWindow(routes, /operation_id="updateCustomer"/);
    expect(win).toContain('409: {"model": ProblemDetails');
  });

  it("Python declares no 409 on updateCustomer without the capability", async () => {
    const files = await generateSystemFiles(system("python", ""));
    const routes = fileMatching(files, (p) => p.endsWith("/customers.py"));
    const win = updateWindow(routes, /operation_id="updateCustomer"/);
    expect(win).not.toContain('409: {"model": ProblemDetails');
  });

  it("Phoenix declares 409 on the /customers/{id}/update spec path", async () => {
    const files = await generateSystemFiles(system(ELIXIR, "is optimisticallyConcurrent"));
    const win = elixirDocumentedOperations(files).get("post /api/customers/{id}/update");
    expect(win).toContain("409 => %OpenApiSpex.Response{");
  });

  it("Phoenix declares no 409 on the update spec path without the capability", async () => {
    const files = await generateSystemFiles(system(ELIXIR, ""));
    const win = elixirDocumentedOperations(files).get("post /api/customers/{id}/update");
    expect(win).not.toContain("409 => %OpenApiSpex.Response{");
  });
});
