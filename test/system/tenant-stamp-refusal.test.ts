// Finding F-018 — a principal whose tenancy claim is MISSING must be refused on
// the write path, on every backend, not handed a 500.
//
// The shape of the defect: `is tenantOwned` under `tenancy by user.tenantId`
// gives an aggregate a NOT NULL `tenant_id` column and an `onCreate` stamp that
// fills it from `currentUser.tenantId`.  A token omitting that claim is routine
// (an IdP emits a tenant claim only for users who have a tenant).  Reads then
// behave correctly — `docs/tenancy.md` promises the missing/malformed-claim path
// is "an ordinary empty read on every backend … never a 500" — but the WRITE
// bound null into the NOT NULL column, and what came back was
// `500 {"detail":"internal"}`, naming nothing.
//
// This gate asserts the refusal is emitted at each backend's own stamp site, in
// that backend's own 403 idiom, and that the message names the claim.  It is a
// CROSS-BACKEND test on purpose: the failure it guards is "four backends fixed,
// one forgotten", and a per-backend suite cannot see that.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesOnBackends } from "../_helpers/index.js";
import { pyFile, pyPaths } from "../_helpers/python-layout.js";

const SRC = `
system Multi {
  user { id: string  email: string  tenantId: string }
  auth { enforcement: opt  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") } }

  subdomain S {
    tenancy using Org
    context C {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Widget is tenantOwned, optimisticallyConcurrent has crud { label: string }
      policy { write Org requires currentUser.isSystem }
    }
  }

  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }

  deployable apiNode { platform: node   contexts: [C] dataSources: [cState] auth: required tenant: user.tenantId port: 3001   serves: none
}
}`;

let cached: Map<string, string> | undefined;
async function files(): Promise<Map<string, string>> {
  // One model with one backend, generated once per backend platform, each
  // variant through the shared helper's phase ①/④/⑦ assertions — a model that
  // stopped validating would otherwise let every assertion below read output
  // no user could obtain.
  if (!cached)
    cached = await generateSystemFilesOnBackends(SRC, "apiNode", {
      node: "apiNode",
      dotnet: "apiNet",
      elixir: "apiEx",
      python: "apiPy",
      java: "apiJv",
    });
  return cached;
}

/** The one emitted file whose path ends with `suffix`. */
async function file(suffix: string): Promise<string> {
  const all = await files();
  const py = suffix.endsWith(".py") ? pyPaths(all, suffix) : [];
  const hits = py.length > 0 ? py : dotnetPaths(all, suffix);
  expect(hits, `expected exactly one emitted path ending in ${suffix}`).toHaveLength(1);
  return all.get(hits[0]!)!;
}

describe("a missing tenancy claim refuses the write (F-018)", () => {
  it("node — the shared stamp helper throws ForbiddenError before building the row", async () => {
    const src = await file("api_node/platform/audit-stamp.ts");
    expect(src).toContain(
      'if (currentUser.operatingTenant == null || currentUser.operatingTenant === "") {',
    );
    expect(src).toContain("throw new ForbiddenError(");
    expect(src).toContain('import { ForbiddenError } from "../kernel/errors";');
    // The refusal must come BEFORE the row is assembled, or the null is already
    // in the values and the guard is decoration.
    expect(src.indexOf("throw new ForbiddenError(")).toBeLessThan(
      src.indexOf("tenantId: currentUser.operatingTenant"),
    );
  });

  it("dotnet — the SaveChanges interceptor throws ForbiddenException in the Added arm", async () => {
    const src = await file("Infrastructure/Persistence/AuditableInterceptor.cs");
    expect(src).toContain(
      "if (string.IsNullOrEmpty(RequestContext.Current!.CurrentUser!.OperatingTenant))",
    );
    expect(src).toContain("throw new ForbiddenException(");
    expect(src.indexOf("throw new ForbiddenException(")).toBeLessThan(
      src.indexOf("Property(x => x.TenantId).CurrentValue"),
    );
  });

  it("python — the stamp method raises ForbiddenError and imports it", async () => {
    const src = await file("app/domain/widget.py");
    expect(src).toContain("def _stamp_on_create(self, current_user: User) -> None:");
    expect(src).toContain("if not current_user.operating_tenant:");
    expect(src).toContain("raise ForbiddenError(");
    expect(src).toContain("from app.kernel.errors import ForbiddenError");
    expect(src.indexOf("raise ForbiddenError(")).toBeLessThan(
      src.indexOf("self._tenant_id = current_user.operating_tenant"),
    );
  });

  it("java — the @PrePersist hook throws ForbiddenException before assigning", async () => {
    const src = await file("/Widget.java");
    expect(src).toContain(
      "if (currentUser.operatingTenant() == null || currentUser.operatingTenant().isEmpty()) {",
    );
    expect(src).toContain("throw new ForbiddenException(");
    expect(src.indexOf("throw new ForbiddenException(")).toBeLessThan(
      src.indexOf("this.tenantId = currentUser.operatingTenant();"),
    );
  });

  it("elixir — insert short-circuits to the {:error, {:forbidden, _}} tuple", async () => {
    const repo = await file("lib/api_ex/c/widget_repository.ex");
    expect(repo).toContain("{:error, {:forbidden,");
    expect(repo).toContain("is_nil(current_user.operating_tenant)");
    // …and the controller must ANSWER that tuple.  Without this arm the tuple
    // falls through the `case` and raises, turning the refusal back into the 500
    // it exists to replace — the exact half-fix this assertion exists to catch.
    const ctrl = await file("/widget_controller.ex");
    expect(ctrl).toContain("{:error, {:forbidden, detail}} ->");
    expect(ctrl).toContain(
      'ProblemDetails.problem_response(conn, 403, "Forbidden", detail, "problem.forbidden")',
    );
  });

  it("every backend names the missing operating tenant in its message", async () => {
    // `"internal"` was the whole complaint.  The operator must be able to read
    // the answer off the response without opening a log.
    for (const suffix of [
      "api_node/platform/audit-stamp.ts",
      "Infrastructure/Persistence/AuditableInterceptor.cs",
      "app/domain/widget.py",
      "/Widget.java",
      "lib/api_ex/c/widget_repository.ex",
    ]) {
      const src = await file(suffix);
      // The stamp reads the operating tenant — a derived member, not a token
      // claim — so the message names the operating organization.
      expect(src, suffix).toContain("this request has no operating organization");
      expect(src, suffix).not.toContain('\\"operatingTenant\\" claim');
    }
  });

  it("guards the tenant stamp exactly once", async () => {
    const src = await file("api_node/platform/audit-stamp.ts");
    expect((src.match(/no operating organization/g) ?? []).length).toBe(1);
    // The other refusal is the tenant-less insert's: no principal, no tenant.
    expect((src.match(/throw new ForbiddenError\(/g) ?? []).length).toBe(2);
  });

  it("leaves the tenant REGISTRY's own writes unguarded", async () => {
    // Org is the registry: it carries no tenant stamp at all, so a claim-less
    // principal must still be able to create one.  That is the bootstrap.
    const all = await files();
    const orgDomain = pyFile(all, "app/domain/org.py")!
      .split(/^class /m)
      .find((c) => c.startsWith("Org"))!;
    expect(orgDomain).not.toContain("ForbiddenError");
  });
});
