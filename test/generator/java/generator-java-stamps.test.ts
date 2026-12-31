// ---------------------------------------------------------------------------
// Java backend — lifecycle stamps (`stamp onCreate`/`onUpdate`, the
// audit / softDelete capability stamps).  On Java these are PERSIST-TIME via
// idiomatic Spring Data JPA auditing (capability-stamp-dedup-simulation.md §5):
// each stamped field carries a @CreatedDate/@LastModifiedDate (now()) or
// @CreatedBy/@LastModifiedBy (currentUser) annotation, the entity composes
// @EntityListeners(AuditingEntityListener.class) + implements the pure
// `Auditable` marker, and a once-per-app `JpaAuditingConfig` wires
// @EnableJpaAuditing + an AuditorAware<UUID> over the request-scoped
// principal.  There is NO service-called `_stampOn*` method — the listener
// fills the columns at flush.  Principal-referencing (`currentUser`) stamps on
// a deployable WITHOUT auth and stamps on event-sourced aggregates stay
// fail-fast gated (loom.stamp-principal-without-auth).  Boot-verified end-to-end
// against Postgres via test/e2e/fixtures/java-build/stamps.ddd.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = readFileSync("test/e2e/fixtures/java-build/stamps.ddd", "utf8");
const ROOT = "api1/src/main/java/com/loom/api1";

describe("java generator — lifecycle stamps (persist-time JPA auditing)", () => {
  it("a CLAIM-valued principal stamp emits a @PrePersist hook, not @CreatedBy", async () => {
    // `tenantId := currentUser.tenantId` cannot ride @CreatedBy — the
    // AuditorAware<UUID> bean injects the actor ID, not the claim (the tenancy
    // read filter would never match a stamped row).  It becomes an explicit
    // JPA lifecycle callback reading the ambient principal off the same
    // holder the repository's SpEL principal filter resolves through,
    // null-safe so a non-request (seed / system) save stays unstamped.
    const claim = `system TS {
      user { id: guid  tenantId: string }
      auth { provider: keycloak  enforcement: opt }
      subdomain D { context Ledger has handlers {
        stamp onCreate { tenantId := currentUser.tenantId }
        aggregate Account is optimisticallyConcurrent {
          internal tenantId: string
          balance: int
          filter this.tenantId == currentUser.tenantId
        }
      }}
      api A has routes(of: D)
      storage primary { type: postgres }
      resource st { for: Ledger, kind: state, use: primary }
      deployable api1 { platform: java, contexts: [Ledger], resources: [st], serves: A, port: 8081, auth: required }
    }`;
    const files = await generateSystemFiles(claim);
    const entity = javaFile(files, `${ROOT}/features/accounts/Account.java`)!;
    // NOT the Spring auditing annotation path (that would stamp the actor id).
    expect(entity).not.toContain("@CreatedBy");
    expect(entity).not.toContain("@LastModifiedBy");
    // The column keeps the set-once create-event semantics.
    expect(entity).toContain('    @Column(name = "tenant_id", updatable = false)');
    // The lifecycle hook reads the claim off the ambient principal, null-safe.
    expect(entity).toContain("import com.loom.api1.platform.auth.CurrentUserAccessor;");
    expect(entity).toContain("    @PrePersist");
    expect(entity).toContain("    void stampOnCreate() {");
    expect(entity).toContain("        var currentUser = CurrentUserAccessor.currentOrNull();");
    expect(entity).toContain("        if (currentUser == null) return;");
    expect(entity).toContain("        this.tenantId = currentUser.tenantId();");
    // The static accessor the hook reads through exists on the holder.
    const accessor = javaFile(files, `${ROOT}/auth/CurrentUserAccessor.java`)!;
    expect(accessor).toContain("public static User currentOrNull() {");
  });

  it("gates a currentUser stamp on a deployable WITHOUT auth fail-fast", async () => {
    // stamps.ddd's deployable has no `auth: required` — a currentUser
    // stamp there has no request-scoped principal to stamp from.
    const principal = SRC.replace(
      "stamp onCreate { createdAt := now()  updatedAt := now() }",
      "stamp onCreate { createdAt := now()  updatedAt := now()  createdBy := currentUser }",
    )
      .replace(
        "stamped createdAt: datetime",
        "stamped createdAt: datetime\n        stamped createdBy: guid",
      )
      .replace("system ST {", "system ST {\n  user { id: guid  name: string }");
    const loom = await buildLoomModel(principal);
    const errors = validateLoomModel(loom).filter(
      (d) => d.code === "loom.stamp-principal-without-auth",
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]!.message).toContain("no auth");
  });
});
