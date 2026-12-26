import { type ArgRow, fx } from "./name-slot-census.rows.js";

/** A macro rejects an argument its definition does not declare (`loom.macro-arg-unknown`); a capability silently drops one. */
export const ARG_ROWS: Readonly<Record<string, ArgRow>> = {
  crud: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffold: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } ui U has scaffold(aggregates: [T], zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldAggregate: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } ui U has scaffoldAggregate(of: T, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  routes: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } api A has routes(of: D, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldContext: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } ui U has scaffoldContext(of: C, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  dashboard: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers, dashboard(zzzNotAParam: 1) { aggregate T is optimisticallyConcurrent, has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  disclosuresHandler: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers, disclosuresHandler(of: T, zzzNotAParam: 1) { aggregate T is optimisticallyConcurrent, has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  disclosuresRoute: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } api A has disclosuresRoute(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  getHandler: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers, getHandler(of: T, zzzNotAParam: 1) { aggregate T is optimisticallyConcurrent, has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  getRoute: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } api A has getRoute(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  handlers: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers(zzzNotAParam: 1) { aggregate T is optimisticallyConcurrent, has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  pagedHandler: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers, pagedHandler(of: InRegion, zzzNotAParam: 1) { aggregate T is optimisticallyConcurrent { region: string } criterion InRegion(rgn: string) of T = region == rgn } } }`,
      "zzzNotAParam",
    ),
  },
  pagedRoute: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent { region: string } criterion InRegion(rgn: string) of T = region == rgn } } api A has routes(of: D), pagedRoute(of: InRegion, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  pages: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } api A has routes(of: D) ui U has pages(of: [A], zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  home: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(`system S { ui U has home(zzzNotAParam: 1) { } }`, "zzzNotAParam"),
  },
  scaffoldSubdomain: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } } } ui U has scaffoldSubdomain(of: D, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldWorkflow: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has crud { name: string } workflow w { x: string } } } ui U has scaffoldWorkflow(of: w, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  shareable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } subdomain M { tenancy using Org context C { aggregate Org is optimisticallyConcurrent has crud { name: string } aggregate Note is tenantOwned, shareable(zzzNotAParam: 1), optimisticallyConcurrent has crud { text: string } aggregate NoteShare is tenantOwned, optimisticallyConcurrent { note: Note id  revoked: bool = false  operation revoke() { revoked := true } } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  tenantRegistry: {
    resolves: "loom.tenant-registry-authored",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } subdomain M { tenancy using Org context C { aggregate Org is tenantRegistry(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } aggregate Note is tenantOwned, optimisticallyConcurrent has crud { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  sharing: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has sharing(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDelete: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has softDelete(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  multitenancy: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers, multitenancy(zzzNotAParam: 1) { aggregate T is optimisticallyConcurrent, has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  partnership: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: string  tenantId: string } subdomain D { tenancy using Org { partnership using T(manage: m, zzzNotAParam: 1) } context C has handlers { aggregate Org is optimisticallyConcurrent { name: string } aggregate T is tenantOwned, optimisticallyConcurrent { name: string } } permissions { m } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantMembership: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent, has tenantMembership(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  timestamped: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is timestamped(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  attributed: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is attributed(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeletable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is softDeletable(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  appendOnly: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is appendOnly(zzzNotAParam: 1), optimisticallyConcurrent { name: string } }  } }`,
      "zzzNotAParam",
    ),
  },
  changeAudited: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T is changeAudited(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } response TResponse { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  disclosureAudited: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T is disclosureAudited(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } response TResponse { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  readAudited: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T is readAudited(zzzNotAParam: 1), optimisticallyConcurrent has crud { name: string } response TResponse { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  optimisticallyConcurrent: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent(zzzNotAParam: 1) has crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantOwned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } subdomain M { tenancy using Org context C { aggregate Org is optimisticallyConcurrent, has crud { name: string } aggregate Note is tenantOwned(zzzNotAParam: 1), optimisticallyConcurrent has crud { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
};
