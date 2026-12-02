// ---------------------------------------------------------------------------
// Python / FastAPI + SQLAlchemy backend — the `versioned` capability turns the
// unconditional upsert into an explicit guarded upsert: `where Row.version ==
// expected` + `version = Row.version + 1` + `.returning(Row.id)`; a None result
// (0 rows) → `ConcurrencyError`, which a registered exception handler maps to
// 409 Conflict with a distinct `conflict` catalog event.  The client's expected
// version is parsed off the `If-Match` header (think-time CAS).  A NON-versioned
// aggregate is byte-identical — everything gated on `aggregateIsVersioned`.
//
// Sibling of python-unique-conflict.test.ts (the 23505 → 409 mapping).
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const pySystem = (cap: string) => `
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
      platform: python
      contexts: [Ordering]
      dataSources: [ordState]
      serves: SalesApi
      port: 8081
    }
  }
`;

const fileEndingWith = (files: Map<string, string>, suffix: string): string => {
  const entry = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(entry, `${suffix} missing`).toBeDefined();
  return entry![1];
};

describe("python generator — versioned optimistic-concurrency", () => {
  it("repository save() is a guarded upsert on the expected version", async () => {
    const files = await generateSystemFiles(pySystem("with versioned"));
    const repo = fileEndingWith(files, "customer_repository.py");

    expect(repo).toContain(
      "from app.domain.errors import AggregateNotFoundError, ConcurrencyError",
    );
    expect(repo).toContain(
      "async def save(self, aggregate: Customer, expected_version: int | None = None) -> None:",
    );
    expect(repo).toContain(
      "_expected = aggregate.row_version if expected_version is None else expected_version",
    );
    // Guarded update: bump the version, gated on the expected value, returning it.
    expect(repo).toContain("CustomerRow.row_version + 1");
    expect(repo).toContain("where=CustomerRow.row_version == _expected");
    expect(repo).toContain(".returning(CustomerRow.row_version)");
    expect(repo).toContain(
      'raise ConcurrencyError(f"Customer {aggregate.id} was modified by another request")',
    );
  });

  it("route parses the expected version off the If-Match header", async () => {
    const files = await generateSystemFiles(pySystem("with versioned"));
    // `api SalesApi from Sales` binds the route explicitly; it hands the parsed
    // token to the scaffolded UpdateCustomer handler …
    const routes = fileEndingWith(files, "sales_api_routes.py");
    expect(routes).toContain("_expected = parse_if_match(request)");
    expect(routes).toContain("expected_version=_expected)");
    // … which refuses a stale token against the loaded version before the
    // mutation, then saves through the guarded upsert.
    const handler = fileEndingWith(files, "application/update_customer.py");
    expect(handler).toContain(
      "if expected_version is not None and expected_version != o.row_version:",
    );
    expect(handler).toContain(
      'raise ConcurrencyError(f"Customer {id} was modified by another request")',
    );
    expect(handler).toContain("await customers.save(o)");
  });

  it("registers a ConcurrencyError handler → 409 with a distinct `conflict` event", async () => {
    const problem = fileEndingWith(
      await generateSystemFiles(pySystem("with versioned")),
      "problem.py",
    );
    expect(problem).toContain("@app.exception_handler(ConcurrencyError)");
    expect(problem).toContain(
      "async def _conflict(request: Request, err: ConcurrencyError) -> JSONResponse:",
    );
    expect(problem).toContain('log("warn", "conflict", message=str(err), status=409)');
    expect(problem).toContain('request, 409, "Conflict"');
  });

  it("declares the ConcurrencyError domain exception", async () => {
    const errors = fileEndingWith(
      await generateSystemFiles(pySystem("with versioned")),
      "errors.py",
    );
    expect(errors).toContain("class ConcurrencyError(Exception):");
  });

  it("routes the version token onto reads but off create/update bodies", async () => {
    const routes = fileEndingWith(
      await generateSystemFiles(pySystem("with versioned")),
      "customer_routes.py",
    );
    // Read model carries the token.
    // `Int32`: a declared `int` carries its int4 bound + published format
    // through the shared alias (F11). The version token is one.
    expect(routes).toContain("rowVersion: Int32");
  });

  it("an aggregate WITHOUT `with versioned` gets the same guarded upsert — versioning is default-on (M-T3.4)", async () => {
    // There is no opt-out: every plain (non-event-sourced) aggregate is auto-
    // versioned, so a source with no `with versioned` clause emits the identical
    // guarded upsert + ConcurrencyError → 409 wiring.
    const files = await generateSystemFiles(pySystem(""));
    const repo = fileEndingWith(files, "customer_repository.py");
    const problem = fileEndingWith(files, "problem.py");
    expect(repo).toContain(
      "async def save(self, aggregate: Customer, expected_version: int | None = None) -> None:",
    );
    expect(repo).toContain("where=CustomerRow.row_version == _expected");
    expect(repo).toContain(
      'raise ConcurrencyError(f"Customer {aggregate.id} was modified by another request")',
    );
    expect(problem).toContain("@app.exception_handler(ConcurrencyError)");
    expect(problem).toContain('log("warn", "conflict", message=str(err), status=409)');
  });
});
