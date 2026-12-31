// .NET lifecycle stamping — the EF Core AuditableInterceptor (audit-and-logging.md).
//
// Stamps (`stamp onCreate`/`onUpdate`) are applied by a SaveChangesInterceptor
// before persistence.  Timestamp values (`createdAt := now()`) render as
// `DateTime.UtcNow`; a PRINCIPAL value (`createdBy := currentUser`) resolves to
// the request principal's id read from the ambient RequestContext — the .NET
// analogue of the Java backend's `currentUser.id()`.  Post capability-stamp-
// dedup the interceptor keeps its per-aggregate switch (compile-bound writes)
// but writes columns through EF's metadata accessor via the COMPILE-CHECKED
// lambda (`ctx.Entry(e).Property(x => x.CreatedAt).CurrentValue = …`), so the
// stamped entity fields stay `{ get; private set; }` (no `internal set` leak)
// with no marker interface and no string-keyed property lookup.  Compiled
// end-to-end by the LOOM_DOTNET_BUILD `stamps-principal.ddd` cell; this suite
// pins the emitted constructs in the fast suite.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SOURCE = `
system PS {
  user { id: guid  name: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Shop has handlers {
      stamp onCreate { createdAt := now()  createdBy := currentUser }
      stamp onUpdate { updatedAt := now() }
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        stamped createdAt: datetime
        stamped updatedAt: datetime?
        stamped createdBy: guid
      }
    }
  }
  api A has routes(of: D)
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: dotnet, contexts: [Shop], resources: [st], serves: A, port: 8081, auth: required }
}

language Domain { term Order { plural: Orders } }
`;

describe(".NET lifecycle stamping (AuditableInterceptor)", () => {
  it("keeps stamped entity fields `private set` (no marker, no `internal set` leak)", async () => {
    const files = await generateSystemFiles(SOURCE);
    // No marker interface is emitted — the concrete switch needs none.
    expect(dotnetHas(files, "api/Domain/Common/IAuditable.cs")).toBe(false);
    const entity = dotnetFile(files, "api/Domain/Orders/Order.cs")!;
    expect(entity).not.toMatch(/IAuditable/);
    // Stamped fields are `private set` — EF writes them via metadata.
    expect(entity).toMatch(/public DateTime CreatedAt \{ get; private set; \}/);
    expect(entity).toMatch(/public DateTime\? UpdatedAt \{ get; private set; \}/);
    expect(entity).toMatch(/public Guid CreatedBy \{ get; private set; \}/);
    expect(entity).not.toMatch(/CreatedAt \{ get; internal set; \}/);
    // A non-stamped field keeps its private setter too.
    expect(entity).toMatch(/public string Code \{ get; private set; \}/);
  });

  it("a CLAIM-valued principal stamp renders the claim off the ambient accessor", async () => {
    // `tenantId := currentUser.tenantId` — the interceptor has no
    // request-scoped `currentUser` local, so the member access must resolve
    // through the SAME ambient accessor the read-side query filter uses
    // (`RequestContext.Current!.CurrentUser!`), never an unbound identifier.
    const claim = `
system TS {
  user { id: guid  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Ledger has handlers {
      stamp onCreate { tenantId := currentUser.tenantId }
      aggregate Account is optimisticallyConcurrent {
        internal tenantId: string
        balance: int
        filter this.tenantId == currentUser.tenantId
      }
    }
  }
  api A has routes(of: D)
  storage primary { type: postgres }
  resource st { for: Ledger, kind: state, use: primary }
  deployable api { platform: dotnet, contexts: [Ledger], resources: [st], serves: A, port: 8081, auth: required }
}

language Domain { term Account { plural: Accounts } }
`;
    const files = await generateSystemFiles(claim);
    const src = dotnetFile(files, "api/Infrastructure/Persistence/AuditableInterceptor.cs")!;
    expect(src).toMatch(
      /ctx\.Entry\(e\)\.Property\(x => x\.TenantId\)\.CurrentValue = RequestContext\.Current!\.CurrentUser!\.TenantId;/,
    );
    // The ambient-accessor usings ride a claim-only stamp too.
    expect(src).toMatch(/using Api\.Kernel;/);
    expect(src).toMatch(/using Api\.Platform\.Auth;/);
    // No unbound `currentUser` identifier (the pre-fix, uncompilable emit).
    expect(src).not.toMatch(/= currentUser\./);
  });

  it("collects EVERY create rule when two capabilities each contribute one", async () => {
    // `contextStamps` composes ADDITIVELY: `is tenantOwned, timestamped, attributed` puts
    // TWO `create` rules on the aggregate.  The interceptor used to read them
    // with `.find()`, keeping whichever capability lowered first and silently
    // dropping the rest — so `createdAt`/`createdBy` were never stamped and
    // every create violated the NOT NULL columns this same backend emits.
    //
    // Every existing case in this file declares ONE `stamp onCreate` block, so
    // the first-vs-all distinction was invisible to all of them.
    const twoCaps = `
system PS {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context Orgs has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
      policy { write Org requires currentUser.isSystem }
    }
    context Shop has handlers {
      aggregate Thing is tenantOwned, timestamped, attributed, optimisticallyConcurrent has crud {
        name: string
        derived display: string = name
      }
    }
  }
  storage primary { type: postgres }
  resource so { for: Orgs, kind: state, use: primary }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: dotnet, contexts: [Orgs, Shop], resources: [so, st], auth: required, tenant: user.tenantId, port: 8081, serves: none
}
}

language Domain { term Org { plural: Orgs } term Thing { plural: Things } }
`;
    const files = await generateSystemFiles(twoCaps);
    const src = dotnetFile(files, "api/Infrastructure/Persistence/AuditableInterceptor.cs")!;
    // The block's extent is anchored on the OPENING brace's indentation and a
    // backreference to it, not on the first `\n<ws>}`.  The arm legitimately
    // contains NESTED blocks now — the F-018 missing-claim guard is one — and a
    // non-greedy match ended at the guard's closing brace, reporting every
    // stamp below it as "dropped" when all four were emitted.
    const addedBlock =
      /case Thing e:\s*\n\s*if \(entry\.State == EntityState\.Added\)\s*\n( +)\{([\s\S]*?)\n\1\}/.exec(
        src,
      );
    expect(addedBlock, "no EntityState.Added block emitted for Thing").not.toBeNull();
    const added = addedBlock![2]!;
    // tenantOwned's stamp AND auditable's two — not just whichever came first.
    for (const prop of ["TenantId", "CreatedAt", "CreatedBy"]) {
      expect(added, `create stamp for ${prop} was dropped`).toContain(`x => x.${prop}`);
    }
  });

  it("gates a currentUser stamp on a dotnet deployable WITHOUT auth fail-fast", async () => {
    const noAuth = SOURCE.replace(
      ", serves: A, port: 8081, auth: required }",
      ", serves: A, port: 8081 }",
    );
    const loom = await buildLoomModel(noAuth);
    const errors = validateLoomModel(loom).filter(
      (d) => d.code === "loom.stamp-principal-without-auth",
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]!.message).toContain("no auth");
  });
});
