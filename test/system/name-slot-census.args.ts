import { type ArgRow, fx } from "./name-slot-census.rows.js";

/** A macro rejects an argument its definition does not declare (`loom.macro-arg-unknown`); a capability silently drops one. */
export const ARG_ROWS: Readonly<Record<string, ArgRow>> = {
  crud: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffold: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } ui U with scaffold(aggregates: [T], zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldAggregate: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } ui U with scaffoldAggregate(of: T, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  routes: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } api A with routes(of: D, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldContext: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } ui U with scaffoldContext(of: C, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  dashboard: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers, dashboard(zzzNotAParam: 1) { aggregate T with crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDisclosures: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers, scaffoldDisclosures(of: T, zzzNotAParam: 1) { aggregate T with crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDisclosuresApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } api A with scaffoldDisclosuresApi(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  getHandler: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers, getHandler(of: T, zzzNotAParam: 1) { aggregate T with crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  getRoute: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } api A with getRoute(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  handlers: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers(zzzNotAParam: 1) { aggregate T with crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  pagedHandler: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers, pagedHandler(of: InRegion, zzzNotAParam: 1) { aggregate T { region: string } repository Ts for T { } criterion InRegion(rgn: string) of T = region == rgn } } }`,
      "zzzNotAParam",
    ),
  },
  pagedRoute: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T { region: string } repository Ts for T { } criterion InRegion(rgn: string) of T = region == rgn } } api A with routes(of: D), pagedRoute(of: InRegion, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldSubdomain: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } } } ui U with scaffoldSubdomain(of: D, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldWorkflow: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with crud { name: string } workflow w { x: string } } } ui U with scaffoldWorkflow(of: w, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  shareable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with shareable(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDelete: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with softDelete(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeleteByDefault: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers, softDeleteByDefault(zzzNotAParam: 1) { aggregate T with crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantMembership: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with tenantMembership(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  auditable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with auditable(zzzNotAParam: 1), crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeletable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with softDeletable(zzzNotAParam: 1), crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  appendOnly: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with appendOnly(zzzNotAParam: 1) { name: string } }  } }`,
      "zzzNotAParam",
    ),
  },
  changeAudited: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with changeAudited(zzzNotAParam: 1), crud { name: string } response TResponse { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  versioned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with handlers { aggregate T with versioned(zzzNotAParam: 1), crud { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantOwned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crud { name: string  implements tenantRegistry } aggregate Note with tenantOwned(zzzNotAParam: 1), crud { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  tenantRegistry: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crud, tenantRegistry(zzzNotAParam: 1) { name: string } aggregate Note with tenantOwned, crud { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  accessRecord: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crud { name: string  implements tenantRegistry } aggregate Note with tenantOwned, crud { text: string } aggregate AccessLog with tenantOwned, accessRecord(zzzNotAParam: 1) { } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
};
